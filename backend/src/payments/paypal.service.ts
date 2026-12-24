import { createVerify, randomUUID, X509Certificate } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { ThemePurchase } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthUser } from '../common/auth.types.js';
import { centsOf, paypalConfig, paypalReady } from './providers.config.js';
import { SquareService } from './square.service.js';
import { ThemePaymentsService, type PaidFacts, type Settled } from './theme-payments.service.js';

type Money = { value?: string; currency_code?: string };
type Capture = { id?: string; status?: string; amount?: Money; custom_id?: string; supplementary_data?: { related_ids?: { order_id?: string } } };
type Order = { id?: string; status?: string; purchase_units?: { custom_id?: string; payments?: { captures?: Capture[] } }[] };
export type PaypalEvent = { id?: string; event_type?: string; resource?: Capture & Order };

class PaypalError extends Error {
  constructor(
    readonly status: number,
    readonly issue: string,
    debugId: string,
  ) {
    super(`PayPal ${status} ${issue} ${debugId}`);
  }
}

/**
 * PayPal Checkout for paid themes (PayPal, Venmo, Pay in 4): Orders API v2. The dealer approves in PayPal's own window;
 * the money is captured here, on the server, and the captured amount is compared with our purchase row before the design
 * is unlocked. The webhook does the same work when the dealer closed the page too early.
 */
@Injectable()
export class PaypalService {
  private readonly log = new Logger('PayPal');
  private token: { key: string; value: string; until: number } | null = null;
  private readonly certs = new Map<string, X509Certificate>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: ThemePaymentsService,
    private readonly square: SquareService,
  ) {}

  private async accessToken(): Promise<string> {
    const c = paypalConfig();
    const key = `${c.base}|${c.clientId}|${c.secret}`;
    if (this.token && this.token.key === key && this.token.until > Date.now()) return this.token.value;
    const res = await fetch(`${c.base}/v1/oauth2/token`, {
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`${c.clientId}:${c.secret}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials',
      signal: AbortSignal.timeout(8_000),
    });
    const j = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
    if (!res.ok || !j.access_token) throw new PaypalError(res.status, j.error || 'NO_TOKEN', '');
    this.token = { key, value: j.access_token, until: Date.now() + Math.max(60, (j.expires_in || 600) - 120) * 1000 };
    return j.access_token;
  }

  private async call<T>(method: 'GET' | 'POST', path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
    const res = await fetch(paypalConfig().base + path, {
      method,
      headers: { Authorization: `Bearer ${await this.accessToken()}`, 'Content-Type': 'application/json', Prefer: 'return=representation', ...headers },
      ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
      signal: AbortSignal.timeout(method === 'GET' ? 5_000 : 15_000),
    });
    const j = (await res.json().catch(() => ({}))) as { name?: string; debug_id?: string; details?: { issue?: string }[] };
    if (!res.ok) {
      if (res.status === 401) this.token = null;
      throw new PaypalError(res.status, j.details?.[0]?.issue || j.name || 'ERROR', j.debug_id || '');
    }
    return j as T;
  }

  /** the PayPal order for one design; the browser sends only the design id */
  async createOrder(tenantId: string, user: AuthUser, themeId: unknown, ip: string) {
    const s = await this.payments.sellable('paypal', tenantId, user, themeId, ip);
    const id = randomUUID();
    let order: Order;
    try {
      order = await this.call<Order>(
        'POST',
        '/v2/checkout/orders',
        {
          intent: 'CAPTURE',
          purchase_units: [
            {
              reference_id: 'default',
              custom_id: id,
              invoice_id: `THEME-${id}`,
              description: `Website design: ${s.theme.name}`.slice(0, 127),
              amount: { currency_code: s.currency.toUpperCase(), value: (s.amountCents / 100).toFixed(2) },
            },
          ],
          // one order for PayPal, Venmo and Pay Later: the button the dealer picks decides
          application_context: { shipping_preference: 'NO_SHIPPING', user_action: 'PAY_NOW' },
        },
        { 'PayPal-Request-Id': `order-${id}` },
      );
    } catch (e) {
      this.payments.fail('PayPal create order', e, { tenantId, themeId: s.theme.id });
    }
    if (!order.id) this.payments.fail('PayPal create order', new Error('no order id'), { tenantId, themeId: s.theme.id });
    const p = await this.prisma.themePurchase.create({
      data: {
        id,
        provider: 'paypal',
        tenantId,
        themeId: s.theme.id,
        externalOrderId: order.id,
        amountCents: s.amountCents,
        currency: s.currency,
        livemode: paypalConfig().mode === 'live',
        initiatedById: user.id,
        initiatedBy: user.login,
      },
    });
    await this.payments.recordStart(p, user.login);
    return { orderId: order.id, purchaseId: id };
  }

  /** the dealer approved the payment: take it now. { restart: true } = the bank said no, let the dealer pick another card */
  async capture(tenantId: string, orderId: unknown) {
    if (typeof orderId !== 'string' || !/^[A-Z0-9]{5,40}$/i.test(orderId)) throw new BadRequestException('Unknown payment');
    const p = await this.prisma.themePurchase.findUnique({ where: { provider_externalOrderId: { provider: 'paypal', externalOrderId: orderId } } });
    if (!p || p.tenantId !== tenantId) throw new NotFoundException('Payment not found');
    let restart = false;
    if (p.status !== 'PAID') {
      if (await this.payments.owned(p.tenantId, p.themeId)) throw new ConflictException('You already own this design. You were not charged.');
      await this.payments.assertNoZelleWaiting(p.tenantId, p.themeId);
      try {
        restart = (await this.take(p)) === 'restart';
      } catch (e) {
        this.payments.fail('PayPal capture', e, { purchase: p.id });
      }
    }
    return { restart, ...(await this.payments.statusOf(p.id)) };
  }

  /** captures an approved order (PayPal takes the money of one order only once) and unlocks the design */
  private async take(p: ThemePurchase): Promise<Settled | 'pending' | 'restart' | 'failed'> {
    const path = `/v2/checkout/orders/${encodeURIComponent(p.externalOrderId || '')}`;
    let order: Order;
    try {
      order = await this.call<Order>('POST', `${path}/capture`);
    } catch (e) {
      const issue = e instanceof PaypalError ? e.issue : '';
      if (issue === 'INSTRUMENT_DECLINED' || issue === 'PAYER_ACTION_REQUIRED') return 'restart';
      if (issue !== 'ORDER_ALREADY_CAPTURED') throw e;
      order = await this.call<Order>('GET', path);
    }
    return this.applyOrder(p, order);
  }

  /** server-side check of an order nobody told us about yet (the dealer is waiting, the webhook is late) */
  async verify(p: ThemePurchase) {
    const order = await this.call<Order>('GET', `/v2/checkout/orders/${encodeURIComponent(p.externalOrderId || '')}`);
    if (order.purchase_units?.[0]?.payments?.captures?.length) await this.applyOrder(p, order);
  }

  private async applyOrder(p: ThemePurchase, order: Order): Promise<Settled | 'pending' | 'failed'> {
    const unit = order.purchase_units?.[0];
    const captures = unit?.payments?.captures || [];
    const c = captures.find((x) => x.status === 'COMPLETED') || captures[0];
    if (!c) return 'pending';
    if (c.status === 'DECLINED' || c.status === 'FAILED') {
      await this.prisma.themePurchase.updateMany({ where: { id: p.id, status: 'PENDING' }, data: { status: 'FAILED', externalPaymentId: c.id || null } });
      return 'failed';
    }
    if (c.status !== 'COMPLETED') return 'pending'; // e.g. an eCheck: PAYMENT.CAPTURE.COMPLETED comes later
    const facts = this.facts(p, c, order.id, c.custom_id ?? unit?.custom_id);
    const settled = await this.prisma.$transaction((tx) => this.payments.settle(tx, p, facts));
    await this.after(p, settled);
    return settled;
  }

  private facts(p: ThemePurchase, c: Capture, orderId: string | undefined, customId: string | undefined): PaidFacts {
    return {
      paymentId: String(c.id || ''),
      amountCents: centsOf(c.amount?.value),
      currency: String(c.amount?.currency_code || ''),
      livemode: paypalConfig().mode === 'live',
      problems: [!c.id && 'capture', orderId !== p.externalOrderId && 'order', customId !== p.id && 'custom_id'],
    };
  }

  private async after(p: ThemePurchase, settled: Settled | null) {
    if (settled !== 'paid') return;
    await this.payments.recordPaid(p);
    await this.square.retireLinks(p.tenantId, p.themeId);
  }

  // ───────────────────────── webhook ─────────────────────────

  /**
   * The signature of one delivery, checked here on the exact raw bytes: SHA256-RSA over
   * "transmission id|time|our webhook id|crc32(body)", with the certificate PayPal names (only from PayPal's own host).
   */
  async verifySignature(raw: Buffer, h: Record<string, string | string[] | undefined>): Promise<boolean> {
    const get = (k: string) => (typeof h[k] === 'string' ? (h[k] as string) : '');
    const [id, time, sig, certUrl, algo] = ['paypal-transmission-id', 'paypal-transmission-time', 'paypal-transmission-sig', 'paypal-cert-url', 'paypal-auth-algo'].map(get);
    if (!id || !time || !sig || !certUrl || algo.toUpperCase() !== 'SHA256WITHRSA') return false;
    const cert = await this.certificate(certUrl);
    if (!cert) return false;
    const message = `${id}|${time}|${paypalConfig().webhookId}|${crc32(raw)}`;
    return createVerify('RSA-SHA256').update(message).verify(cert.publicKey, sig, 'base64');
  }

  private async certificate(url: string): Promise<X509Certificate | null> {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return null;
    }
    const live = paypalConfig().mode === 'live';
    const hosts = live ? ['api.paypal.com', 'api-m.paypal.com'] : ['api.sandbox.paypal.com', 'api-m.sandbox.paypal.com'];
    if (u.protocol !== 'https:' || u.port || u.username || !hosts.includes(u.hostname) || !u.pathname.startsWith('/v1/notifications/certs/')) return null;
    let cert = this.certs.get(u.href);
    if (!cert) {
      const res = await fetch(u.href, { redirect: 'error', signal: AbortSignal.timeout(8_000) });
      if (res.status >= 400 && res.status < 500) return null;
      if (!res.ok) throw new Error(`PayPal certificate: HTTP ${res.status}`);
      try {
        cert = new X509Certificate(await res.text());
      } catch {
        return null;
      }
      if (this.certs.size > 20) this.certs.clear();
      this.certs.set(u.href, cert);
    }
    const now = Date.now();
    return Date.parse(cert.validFrom) <= now && now <= Date.parse(cert.validTo) ? cert : null;
  }

  /** one verified event */
  async handleEvent(event: PaypalEvent): Promise<string> {
    const { id, event_type: type, resource: r } = event;
    if (!id || !type || !r) return 'ignored';
    const isCapture = type === 'PAYMENT.CAPTURE.COMPLETED' || type === 'PAYMENT.CAPTURE.DENIED' || type === 'PAYMENT.CAPTURE.DECLINED';
    if (!isCapture && type !== 'CHECKOUT.ORDER.APPROVED') return 'ignored';
    const orderId = isCapture ? r.supplementary_data?.related_ids?.order_id : r.id;
    const customId = isCapture ? r.custom_id : r.purchase_units?.[0]?.custom_id;
    // the same PayPal account may take other payments too: only our own orders matter here
    const p = customId ? await this.prisma.themePurchase.findFirst({ where: { id: customId, provider: 'paypal' } }) : null;
    if (!p) return 'ignored';

    if (type === 'CHECKOUT.ORDER.APPROVED') {
      // the dealer approved but the page was closed before the capture: take the payment now, unless it is not needed
      if (p.status !== 'PENDING' || orderId !== p.externalOrderId || (await this.payments.owned(p.tenantId, p.themeId))) return 'ignored';
      if (await this.prisma.themePurchase.findFirst({ where: { tenantId: p.tenantId, themeId: p.themeId, provider: 'zelle', status: 'PENDING' }, select: { id: true } })) return 'ignored';
      const taken = await this.take(p);
      await this.payments.once('paypal', id, type, String(orderId), async () => null);
      return `capture ${taken}`;
    }
    const { duplicate, settled } = await this.payments.once('paypal', id, type, String(orderId || r.id || ''), async (tx) => {
      if (type === 'PAYMENT.CAPTURE.COMPLETED') return this.payments.settle(tx, p, this.facts(p, r, orderId, customId));
      await tx.themePurchase.updateMany({ where: { id: p.id, status: 'PENDING' }, data: { status: 'FAILED', externalPaymentId: r.id || null } });
      return null;
    });
    await this.after(p, settled);
    return duplicate ? 'duplicate' : settled || 'processed';
  }

  ready = paypalReady;
}

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
/** CRC-32 of the raw body, as an unsigned number (part of PayPal's signature) */
export function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
