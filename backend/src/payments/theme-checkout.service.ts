import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type Stripe from 'stripe';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { TenantsService } from '../tenants/tenants.service.js';
import { rateLimit } from '../common/util.js';
import type { AuthUser } from '../common/auth.types.js';
import { themeVisibleTo } from '../themes/themes.service.js';
import { portalBaseFor, stripeClient, stripeMode, stripeReady } from './stripe.config.js';

/** what a dealer sees when online payment fails: never Stripe's own (detailed) message */
const SAFE_ERROR = 'Online payment is not available right now. Please try again in a few minutes.';
/** a Checkout Session can be reused (same tab or another) while it is open, so a dealer never pays twice */
const SESSION_MINUTES = 60;

const isSessionId = (s: unknown): s is string => typeof s === 'string' && /^cs_(?:test|live)_[A-Za-z0-9]{10,200}$/.test(s);
const isThemeId = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(s);
const isEmail = (s: unknown): s is string => typeof s === 'string' && /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(s);
/** the id of an expandable Stripe field (string or object) */
const idOf = (x: unknown) => (typeof x === 'string' ? x : x && typeof x === 'object' && 'id' in x ? String((x as { id: unknown }).id) : null);

/**
 * Paid themes, bought online with Stripe Checkout (one-time payments only; nothing else on the platform is sold this
 * way). The dealer's browser sends only the theme id; the price, the dealership and the return addresses are decided
 * here. A theme is unlocked only by a verified webhook (handleEvent) — never by the browser coming back.
 */
@Injectable()
export class ThemeCheckoutService {
  private readonly log = new Logger('StripeThemes');

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly tenants: TenantsService,
  ) {}

  // ───────────────────────── checkout (dealer portal) ─────────────────────────

  /**
   * Starts (or reopens) a Stripe Checkout Session for one paid theme. tenantId and user come from the verified login
   * token (AuthGuard); origin only chooses among the FRONTEND_URL portal addresses.
   */
  async createCheckout(tenantId: string, user: AuthUser, themeIdRaw: unknown, origin: string | undefined, ip: string) {
    // the dealership's own logins only: a Platform Admin in support mode unlocks a design with "Grant licence"
    if (user.kind !== 'dealer' || user.tenantId !== tenantId) {
      throw new ForbiddenException('Only the dealership’s own logins can buy a design online.');
    }
    if (!stripeReady()) throw new ServiceUnavailableException('Online payment is not set up yet. Please contact us to unlock this design.');
    if (!rateLimit(`stripe-checkout|${tenantId}|${user.id}`, 6, 600) || !rateLimit(`stripe-checkout-ip|${ip || 'unknown'}`, 20, 600)) {
      throw new HttpException('Too many payment attempts. Please wait a few minutes and try again.', 429);
    }
    if (!isThemeId(themeIdRaw)) throw new BadRequestException('Choose a design first.');
    const themeId = themeIdRaw;

    // the theme and its price come from the database only
    const tenant = await this.tenants.get(tenantId);
    const theme = await this.prisma.theme.findUnique({ where: { id: themeId } });
    if (!theme || !theme.enabled || !themeVisibleTo(theme, tenantId, tenant.themeId)) throw new NotFoundException('Design not found');
    if (!theme.paid) throw new BadRequestException('This design is free: you can use it right away.');
    if (theme.billing !== 'ONE_TIME') throw new BadRequestException('This design is billed per month or year. Please contact us to unlock it.');
    const amountCents = Math.round(Number(theme.price) * 100);
    if (!Number.isFinite(amountCents) || amountCents < 50) throw new BadRequestException('This design has no online price yet. Please contact us to unlock it.');
    const currency = String(theme.currency || 'USD').toLowerCase();
    if (!/^[a-z]{3}$/.test(currency)) throw new BadRequestException('This design has no online price yet. Please contact us to unlock it.');

    // already owned: never sell it twice
    const owned = await this.prisma.themeLicense.findUnique({ where: { tenantId_themeId: { tenantId, themeId } } });
    if (owned) throw new ConflictException('You already own this design. Choose “Use this design”.');
    // a Zelle transfer for it is being checked: a card payment now would be a double payment
    const zelle = await this.prisma.themePurchase.findFirst({ where: { tenantId, themeId, provider: 'zelle', status: 'PENDING' }, select: { id: true } });
    if (zelle) throw new ConflictException('We are already checking your Zelle payment for this design. It is unlocked as soon as the payment is confirmed.');

    const base = portalBaseFor(origin);
    if (!base) throw new ServiceUnavailableException(SAFE_ERROR);
    const successUrl = `${base}/dealer/design?payment=success&session_id={CHECKOUT_SESSION_ID}`;
    const cancelUrl = `${base}/dealer/design?payment=canceled`;
    const stripe = stripeClient();
    const livemode = stripeMode() === 'live';

    // a payment page for this design that is still open (another tab, a double click): reopen it instead
    const open = await this.prisma.themePurchase.findFirst({
      where: { tenantId, themeId, provider: 'stripe', status: 'PENDING', livemode, amountCents, currency, expiresAt: { gt: new Date(Date.now() + 2 * 60_000) } },
      orderBy: { createdAt: 'desc' },
    });
    if (open?.stripeSessionId) {
      try {
        const s = await stripe.checkout.sessions.retrieve(open.stripeSessionId);
        if (s.status === 'open' && s.url) return { url: s.url };
        // paid, the webhook is on its way: back to the portal, which waits for the unlock
        if (s.status === 'complete') return { url: successUrl.replace('{CHECKOUT_SESSION_ID}', encodeURIComponent(s.id)) };
        await this.prisma.themePurchase.updateMany({ where: { id: open.id, status: 'PENDING' }, data: { status: 'EXPIRED' } });
      } catch (e) {
        this.fail('retrieve open session', e, { tenantId, themeId, purchase: open.id });
      }
    }

    const purchaseId = randomUUID();
    const metadata = { purchaseId, tenantId, themeId, kind: 'theme' };
    let session: Stripe.Checkout.Session;
    try {
      session = await stripe.checkout.sessions.create(
        {
          mode: 'payment',
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency,
                unit_amount: amountCents,
                product_data: {
                  name: `${theme.name} — website design`,
                  ...(theme.description ? { description: theme.description.slice(0, 300) } : {}),
                  metadata: { themeId },
                },
              },
            },
          ],
          client_reference_id: purchaseId,
          metadata,
          payment_intent_data: { metadata, description: `Website design “${theme.name}” for ${tenant.name}`.slice(0, 500) },
          ...(isEmail(user.email) ? { customer_email: user.email } : {}),
          success_url: successUrl,
          cancel_url: cancelUrl,
          expires_at: Math.floor(Date.now() / 1000) + SESSION_MINUTES * 60,
        },
        { idempotencyKey: `theme-checkout:${purchaseId}` },
      );
    } catch (e) {
      this.fail('create session', e, { tenantId, themeId });
    }
    if (!session.url) this.fail('create session', new Error('Checkout Session has no url'), { tenantId, themeId, session: session.id });

    await this.prisma.themePurchase.create({
      data: {
        id: purchaseId,
        tenantId,
        themeId,
        stripeSessionId: session.id,
        amountCents,
        currency,
        livemode: session.livemode,
        expiresAt: new Date((session.expires_at || Math.floor(Date.now() / 1000) + SESSION_MINUTES * 60) * 1000),
        initiatedById: user.id,
        initiatedBy: user.login,
      },
    });
    await this.audit.record('theme.checkout', { tenantId, actor: user.login, detail: { theme: themeId, amountCents, currency, session: session.id } });
    return { url: session.url };
  }

  /** After the dealer comes back from Stripe: is the design unlocked yet? Only this dealership's own purchases. */
  async status(tenantId: string, sessionId: unknown) {
    if (!isSessionId(sessionId)) throw new BadRequestException('Unknown payment');
    const p = await this.prisma.themePurchase.findUnique({ where: { stripeSessionId: sessionId } });
    // another dealership's payment looks exactly like an unknown one
    if (!p || p.tenantId !== tenantId) throw new NotFoundException('Payment not found');
    const [theme, license] = await Promise.all([
      this.prisma.theme.findUnique({ where: { id: p.themeId }, select: { name: true } }),
      this.prisma.themeLicense.findUnique({ where: { tenantId_themeId: { tenantId, themeId: p.themeId } } }),
    ]);
    return { status: p.status, themeId: p.themeId, themeName: theme?.name || p.themeId, unlocked: !!license };
  }

  // ───────────────────────── webhook ─────────────────────────

  /**
   * One verified Stripe event (the signature was checked by the controller). Each event id is stored once
   * (StripeWebhookEvent, primary key): a repeated delivery returns 'duplicate' without touching anything. The event
   * row and the unlock are written in ONE transaction, so a failure leaves nothing behind and Stripe retries.
   */
  async handleEvent(event: Stripe.Event): Promise<'processed' | 'duplicate' | 'ignored'> {
    // a Sandbox event never counts on a Live server (and the other way round)
    const mode = stripeMode();
    if (mode && event.livemode !== (mode === 'live')) {
      this.log.warn(`event ${event.id} (${event.type}) ignored: livemode=${event.livemode} but the server uses ${mode} keys`);
      return 'ignored';
    }
    const obj = event.data?.object as { id?: unknown } | undefined;
    let unlocked: Unlocked | null = null;
    let result: 'processed' | 'ignored';
    try {
      result = await this.prisma.$transaction(async (tx: Tx) => {
        await tx.stripeWebhookEvent.create({
          data: { id: event.id, type: event.type.slice(0, 100), livemode: event.livemode, objectId: String(obj?.id ?? '').slice(0, 200) },
        });
        switch (event.type) {
          case 'checkout.session.completed':
          case 'checkout.session.async_payment_succeeded':
            unlocked = await this.fulfil(tx, event.data.object as Stripe.Checkout.Session, event.id);
            return 'processed';
          case 'checkout.session.async_payment_failed':
            await this.close(tx, event.data.object as Stripe.Checkout.Session, 'FAILED');
            return 'processed';
          case 'checkout.session.expired':
            await this.close(tx, event.data.object as Stripe.Checkout.Session, 'EXPIRED');
            return 'processed';
          default:
            // payment_intent.* and everything else: recorded, nothing to do (themes are unlocked from the Session)
            return 'ignored';
        }
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') return 'duplicate';
      throw e;
    }
    const u = unlocked as Unlocked | null;
    if (u) await this.audit.record('theme.purchase.paid', { tenantId: u.tenantId, actor: 'stripe', detail: { ...u.detail, event: event.id } });
    return result;
  }

  /** a paid Checkout Session → the dealership owns the design */
  private async fulfil(tx: Tx, session: Stripe.Checkout.Session, eventId: string): Promise<Unlocked | null> {
    if (session.mode !== 'payment') return null;
    // never for an unpaid or still-processing payment (bank debits: async_payment_succeeded comes later)
    if (session.payment_status !== 'paid') {
      this.log.log(`session ${session.id} completed with payment_status=${session.payment_status}: waiting`);
      return null;
    }
    const p = await tx.themePurchase.findUnique({ where: { stripeSessionId: session.id } });
    if (!p) {
      this.log.warn(`paid session ${session.id} has no theme purchase on this server (event ${eventId}): ignored`);
      return null;
    }
    // the session must be exactly the one this server created, for this dealership, design and amount
    const md = (session.metadata || {}) as Record<string, string>;
    const problems = [
      md.kind !== 'theme' && 'kind',
      md.purchaseId !== p.id && 'purchaseId',
      session.client_reference_id !== p.id && 'client_reference_id',
      md.tenantId !== p.tenantId && 'tenantId',
      md.themeId !== p.themeId && 'themeId',
      session.amount_total !== p.amountCents && 'amount',
      String(session.currency || '').toLowerCase() !== p.currency && 'currency',
      session.livemode !== p.livemode && 'livemode',
    ].filter(Boolean);
    if (problems.length) {
      this.log.error(`session ${session.id} does not match purchase ${p.id} (${problems.join(', ')}): NOT unlocked`);
      await tx.themePurchase.update({ where: { id: p.id }, data: { status: 'FAILED', note: `Mismatch: ${problems.join(', ')}` } });
      return null;
    }
    const first = await tx.themePurchase.updateMany({
      where: { id: p.id, status: { not: 'PAID' } },
      data: { status: 'PAID', paidAt: new Date(), stripePaymentIntentId: idOf(session.payment_intent) },
    });
    if (!first.count) return null; // already unlocked by an earlier event for the same session
    const owned = await tx.themeLicense.findUnique({ where: { tenantId_themeId: { tenantId: p.tenantId, themeId: p.themeId } } });
    if (owned) {
      // bought twice (e.g. unlocked by the platform while the payment page was open): keep the licence, flag a refund
      this.log.warn(`purchase ${p.id}: ${p.tenantId} already owned ${p.themeId} — paid twice, refund payment ${idOf(session.payment_intent)}`);
      await tx.themePurchase.update({ where: { id: p.id }, data: { note: 'Already owned when paid: refund this payment' } });
    } else {
      await tx.themeLicense.create({
        data: {
          tenantId: p.tenantId,
          themeId: p.themeId,
          amount: p.amountCents / 100,
          currency: p.currency.toUpperCase(),
          billing: 'ONE_TIME',
          note: `Paid online with Stripe (${session.id})`,
          grantedBy: 'stripe',
        },
      });
    }
    // a manual unlock request for the same design is settled by this payment
    await tx.themeLicenseRequest.updateMany({
      where: { tenantId: p.tenantId, themeId: p.themeId, status: 'PENDING' },
      data: { status: 'PAID', reviewedBy: 'stripe', reviewNote: `Paid online with Stripe (${session.id})`, reviewedAt: new Date(), amountPaid: p.amountCents / 100 },
    });
    this.log.log(`theme ${p.themeId} unlocked for ${p.tenantId} (purchase ${p.id}, event ${eventId})`);
    return { tenantId: p.tenantId, detail: { theme: p.themeId, purchase: p.id, session: session.id, amountCents: p.amountCents, currency: p.currency } };
  }

  private async close(tx: Tx, session: Stripe.Checkout.Session, status: 'FAILED' | 'EXPIRED') {
    await tx.themePurchase.updateMany({ where: { stripeSessionId: session.id, status: 'PENDING' }, data: { status } });
  }

  /** logs the details server-side, tells the dealer only the safe message */
  private fail(step: string, e: unknown, ctx: Record<string, unknown>): never {
    const err = e as { type?: string; code?: string; statusCode?: number; requestId?: string; message?: string };
    this.log.error(`${step} failed: ${[err.type, err.code, err.statusCode, err.requestId].filter(Boolean).join(' ')} ${String(err.message || e).slice(0, 300)} ${JSON.stringify(ctx)}`);
    throw new ServiceUnavailableException(SAFE_ERROR);
  }
}

type Tx = Prisma.TransactionClient;
type Unlocked = { tenantId: string; detail: Record<string, unknown> };
