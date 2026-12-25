import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { ThemePurchase } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { isEmail } from '../common/util.js';
import type { AuthUser } from '../common/auth.types.js';
import { portalBaseFor, type RequestFrom } from './stripe.config.js';
import { squareConfig, squareReady } from './providers.config.js';
import { ThemePaymentsService, type PaidFacts, type Settled } from './theme-payments.service.js';

type SquareMoney = { amount?: number; currency?: string };
type SquarePayment = { id?: string; status?: string; order_id?: string; location_id?: string; amount_money?: SquareMoney };
type SquareOrder = { id?: string; state?: string; tenders?: { payment_id?: string; id?: string }[] };
export type SquareEvent = { event_id?: string; type?: string; data?: { object?: { payment?: SquarePayment } } };

/** the Square API version this code was written for (sent with every request, so a new version changes nothing here) */
const SQUARE_VERSION = '2026-12-16';

/**
 * Square Checkout for paid themes (cards, Apple Pay, Google Pay, Cash App Pay): one single-use payment link per
 * purchase. A design is unlocked by the verified payment webhook, or by asking Square for the payment (server to
 * server) when the dealer is back before the webhook — never by the return address itself.
 */
@Injectable()
export class SquareService {
  private readonly log = new Logger('Square');

  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: ThemePaymentsService,
  ) {}

  private async call<T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<T> {
    const c = squareConfig();
    const res = await fetch(c.base + path, {
      method,
      headers: { Authorization: `Bearer ${c.accessToken}`, 'Square-Version': SQUARE_VERSION, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(method === 'GET' ? 5_000 : 12_000),
    });
    const j = (await res.json().catch(() => ({}))) as { errors?: { code?: string; field?: string; detail?: string }[] };
    if (!res.ok) throw new Error(`Square ${res.status} ${(j.errors || []).map((e) => [e.code, e.field, e.detail].filter(Boolean).join(' ')).join('; ')}`);
    return j as T;
  }

  /** the Square payment page for one design; the browser sends only the design id */
  async createLink(tenantId: string, user: AuthUser, themeId: unknown, from: RequestFrom, ip: string) {
    const s = await this.payments.sellable('square', tenantId, user, themeId, ip);
    const c = squareConfig();
    const livemode = c.mode === 'live';
    const base = portalBaseFor(from, s.tenant.domains);
    if (!base) this.payments.fail('Square link', new Error('FRONTEND_URL is not set'));
    const back = (id: string) => `${base}/dealer/design?payment=success&provider=square&purchase=${id}`;

    // a payment page for this design that is still open (another tab, a double click): use it again
    const open = await this.prisma.themePurchase.findFirst({
      where: { tenantId, themeId: s.theme.id, provider: 'square', status: 'PENDING', livemode, amountCents: s.amountCents, currency: s.currency, NOT: { checkoutUrl: '' } },
      orderBy: { createdAt: 'desc' },
    });
    if (open) {
      try {
        const state = await this.verify(open);
        if (state === 'paid') return { url: back(open.id) };
        if (state === 'open') return { url: open.checkoutUrl };
        await this.prisma.themePurchase.updateMany({ where: { id: open.id, status: 'PENDING' }, data: { status: 'EXPIRED' } });
      } catch (e) {
        this.payments.fail('Square open link', e, { purchase: open.id });
      }
    }
    // links with an old price
    await this.retireLinks(tenantId, s.theme.id);

    const id = randomUUID();
    const currency = s.currency.toUpperCase();
    let link: { id?: string; url?: string; order_id?: string } | undefined;
    try {
      const r = await this.call<{ payment_link?: { id?: string; url?: string; order_id?: string } }>('POST', '/v2/online-checkout/payment-links', {
        idempotency_key: id,
        order: {
          location_id: c.locationId,
          reference_id: id,
          line_items: [{ name: `Website design: ${s.theme.name}`.slice(0, 500), quantity: '1', base_price_money: { amount: s.amountCents, currency } }],
        },
        checkout_options: {
          redirect_url: back(id),
          allow_tipping: false,
          ask_for_shipping_address: false,
          accepted_payment_methods: { apple_pay: true, google_pay: true, cash_app_pay: true, afterpay_clearpay: false },
        },
        payment_note: `Website design ${s.theme.name} for ${s.tenant.name}`.slice(0, 500),
        ...(user.email && isEmail(user.email) ? { pre_populated_data: { buyer_email: user.email } } : {}),
      });
      link = r.payment_link;
    } catch (e) {
      this.payments.fail('Square create link', e, { tenantId, themeId: s.theme.id });
    }
    if (!link?.id || !link.order_id || !isSquareUrl(link.url)) this.payments.fail('Square create link', new Error('incomplete answer'), { tenantId, themeId: s.theme.id });
    const p = await this.prisma.themePurchase.create({
      data: {
        id,
        provider: 'square',
        tenantId,
        themeId: s.theme.id,
        externalOrderId: link.order_id,
        externalLinkId: link.id,
        checkoutUrl: link.url,
        amountCents: s.amountCents,
        currency: s.currency,
        livemode,
        initiatedById: user.id,
        initiatedBy: user.login,
      },
    });
    await this.payments.recordStart(p, user.login);
    return { url: link.url };
  }

  /** asks Square whether this purchase was paid; unlocks the design when it was */
  async verify(p: ThemePurchase): Promise<'paid' | 'open' | 'canceled'> {
    const { order } = await this.call<{ order?: SquareOrder }>('GET', `/v2/orders/${encodeURIComponent(p.externalOrderId || '')}`);
    // a tender alone does not mean "paid": the payment itself must be COMPLETED
    for (const t of order?.tenders || []) {
      const payId = t.payment_id || t.id;
      if (!payId) continue;
      const { payment } = await this.call<{ payment?: SquarePayment }>('GET', `/v2/payments/${encodeURIComponent(payId)}`);
      if (payment?.status !== 'COMPLETED') continue;
      const settled = await this.prisma.$transaction((tx) => this.payments.settle(tx, p, this.facts(p, payment)));
      if (settled === 'paid') {
        await this.payments.recordPaid(p);
        await this.retireLinks(p.tenantId, p.themeId);
      }
      return 'paid';
    }
    return order?.state === 'CANCELED' ? 'canceled' : 'open';
  }

  private facts(p: ThemePurchase, pay: SquarePayment): PaidFacts {
    const c = squareConfig();
    return {
      paymentId: String(pay.id || ''),
      amountCents: Number.isInteger(pay.amount_money?.amount) ? Number(pay.amount_money!.amount) : null,
      currency: String(pay.amount_money?.currency || ''),
      livemode: c.mode === 'live',
      problems: [!pay.id && 'payment', pay.order_id !== p.externalOrderId && 'order', pay.location_id !== c.locationId && 'location'],
    };
  }

  /** closes the payment pages still open for a design (paid another way, or its price changed): nobody pays twice */
  async retireLinks(tenantId: string, themeId: string) {
    if (!squareReady()) return;
    const rows = await this.prisma.themePurchase.findMany({
      where: { tenantId, themeId, provider: 'square', status: 'PENDING', livemode: squareConfig().mode === 'live', NOT: { externalLinkId: '' } },
      take: 10,
    });
    for (const p of rows) {
      try {
        const r = await this.call<{ cancelled_order_id?: string }>('DELETE', `/v2/online-checkout/payment-links/${encodeURIComponent(p.externalLinkId)}`);
        // no cancelled order in the answer = it was paid meanwhile: the webhook settles it
        if (r.cancelled_order_id) await this.prisma.themePurchase.updateMany({ where: { id: p.id, status: 'PENDING' }, data: { status: 'EXPIRED' } });
      } catch (e) {
        this.log.warn(`payment link of purchase ${p.id} could not be closed: ${String((e as Error).message).slice(0, 200)}`);
      }
    }
  }

  // ───────────────────────── webhook ─────────────────────────

  /** base64 HMAC-SHA256 over the exact notification URL + the raw body, compared in constant time */
  verifySignature(raw: Buffer, signature: string | undefined): boolean {
    const c = squareConfig();
    if (!signature || !c.signatureKey || !c.webhookUrl) return false;
    const want = createHmac('sha256', c.signatureKey).update(c.webhookUrl, 'utf8').update(raw).digest();
    const got = Buffer.from(signature, 'base64');
    return got.length === want.length && timingSafeEqual(got, want);
  }

  /** one verified event */
  async handleEvent(event: SquareEvent): Promise<string> {
    const pay = event.data?.object?.payment;
    if (!event.event_id || (event.type !== 'payment.updated' && event.type !== 'payment.created') || !pay?.order_id) return 'ignored';
    // a declined card can be tried again on the same page: only a completed payment counts
    if (pay.status !== 'COMPLETED') return 'ignored';
    // the same Square account may take other payments too (point of sale): only our own orders matter here
    const p = await this.prisma.themePurchase.findUnique({ where: { provider_externalOrderId: { provider: 'square', externalOrderId: pay.order_id } } });
    if (!p) return 'ignored';
    const { duplicate, settled }: { duplicate: boolean; settled: Settled | null } = await this.payments.once('square', event.event_id, event.type, String(pay.id || ''), (tx) =>
      this.payments.settle(tx, p, this.facts(p, pay)),
    );
    if (settled === 'paid') {
      await this.payments.recordPaid(p);
      await this.retireLinks(p.tenantId, p.themeId);
    }
    return duplicate ? 'duplicate' : settled || 'processed';
  }

  ready = squareReady;
}

function isSquareUrl(u: unknown): u is string {
  try {
    const x = new URL(String(u));
    return x.protocol === 'https:' && ['square.link', 'squareup.com', 'squareupsandbox.com'].some((d) => x.hostname === d || x.hostname.endsWith(`.${d}`));
  } catch {
    return false;
  }
}
