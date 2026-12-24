import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { Prisma, ThemePurchase } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { TenantsService } from '../tenants/tenants.service.js';
import { rateLimit } from '../common/util.js';
import type { AuthUser } from '../common/auth.types.js';
import { themeVisibleTo } from '../themes/themes.service.js';
import { methodsFor, onlinePrice, type PaymentMethod } from './providers.config.js';

/** what a dealer sees when online payment fails: never the provider's own (detailed) message */
export const SAFE_PAYMENT_ERROR = 'Online payment is not available right now. Please try again in a few minutes or choose another way to pay.';

export type Tx = Prisma.TransactionClient;
/** what the provider says was paid, compared with our own purchase row before anything is unlocked */
export type PaidFacts = { paymentId: string; amountCents: number | null; currency: string; livemode: boolean; problems?: (string | false)[] };
export type Settled = 'paid' | 'already' | 'mismatch';

const LABEL: Record<PaymentMethod, string> = { stripe: 'Stripe', paypal: 'PayPal', square: 'Square', zelle: 'Zelle' };

/**
 * Shared by PayPal, Square and Zelle (paid themes only): who may buy, the price from the database, and the one place
 * where a payment unlocks a design. Stripe keeps its own flow in theme-checkout.service.ts.
 */
@Injectable()
export class ThemePaymentsService {
  private readonly log = new Logger('ThemePayments');

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly tenants: TenantsService,
  ) {}

  /** checks that this login may buy this design with this method now; the price comes from the database only */
  async sellable(method: Exclude<PaymentMethod, 'stripe'>, tenantId: string, user: AuthUser, themeId: unknown, ip: string) {
    // the dealership's own logins only: a Platform Admin in support mode unlocks a design with "Grant licence"
    if (user.kind !== 'dealer' || user.tenantId !== tenantId) throw new ForbiddenException('Only the dealership’s own logins can buy a design online.');
    if (!rateLimit(`pay-${method}|${tenantId}|${user.id}`, 10, 600) || !rateLimit(`pay-ip|${ip || 'unknown'}`, 40, 600)) {
      throw new HttpException('Too many payment attempts. Please wait a few minutes and try again.', 429);
    }
    if (typeof themeId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(themeId)) throw new BadRequestException('Choose a design first.');
    const tenant = await this.tenants.get(tenantId);
    const theme = await this.prisma.theme.findUnique({ where: { id: themeId } });
    if (!theme || !theme.enabled || !themeVisibleTo(theme, tenantId, tenant.themeId)) throw new NotFoundException('Design not found');
    if (!theme.paid) throw new BadRequestException('This design is free: you can use it right away.');
    const price = onlinePrice(theme);
    if (!price) throw new BadRequestException('This design cannot be bought online. Please contact us to unlock it.');
    if (!methodsFor(theme).includes(method)) throw new ServiceUnavailableException(`${LABEL[method]} is not available for this design. Please choose another way to pay.`);
    if (await this.owned(tenantId, themeId)) throw new ConflictException('You already own this design. Choose “Use this design”.');
    await this.assertNoZelleWaiting(tenantId, themeId);
    return { tenant, theme, ...price };
  }

  async owned(tenantId: string, themeId: string): Promise<boolean> {
    return !!(await this.prisma.themeLicense.findUnique({ where: { tenantId_themeId: { tenantId, themeId } }, select: { id: true } }));
  }

  /** a Zelle transfer being checked: paying again with another method would be a double payment */
  async assertNoZelleWaiting(tenantId: string, themeId: string) {
    const z = await this.prisma.themePurchase.findFirst({ where: { tenantId, themeId, provider: 'zelle', status: 'PENDING' }, select: { id: true } });
    if (z) throw new ConflictException('We are already checking your Zelle payment for this design. It is unlocked as soon as the payment is confirmed.');
  }

  /**
   * One webhook event, once: the event row and the work are written in ONE transaction, so a repeated delivery changes
   * nothing and a failure leaves nothing behind (the provider then delivers it again).
   */
  async once(provider: 'paypal' | 'square', eventId: string, type: string, objectId: string, work: (tx: Tx) => Promise<Settled | null>): Promise<{ duplicate: boolean; settled: Settled | null }> {
    return this.prisma.$transaction(async (tx: Tx) => {
      const { count } = await tx.paymentWebhookEvent.createMany({
        data: [{ id: `${provider}:${eventId}`, provider, type: type.slice(0, 100), objectId: objectId.slice(0, 200) }],
        skipDuplicates: true,
      });
      if (!count) return { duplicate: true, settled: null };
      return { duplicate: false, settled: await work(tx) };
    });
  }

  /** a payment confirmed by the provider → the dealership owns the design; refused when anything differs from our row */
  async settle(tx: Tx, p: ThemePurchase, paid: PaidFacts): Promise<Settled> {
    const label = LABEL[p.provider as PaymentMethod] || p.provider;
    const problems = [
      paid.amountCents !== p.amountCents && 'amount',
      paid.currency.toLowerCase() !== p.currency && 'currency',
      paid.livemode !== p.livemode && 'livemode',
      ...(paid.problems || []),
    ].filter(Boolean);
    if (problems.length) {
      this.log.error(`${label} payment ${paid.paymentId} does not match purchase ${p.id} (${problems.join(', ')}): NOT unlocked`);
      await tx.themePurchase.updateMany({
        where: { id: p.id, status: { not: 'PAID' } },
        data: { status: 'FAILED', externalPaymentId: paid.paymentId || null, note: `Mismatch: ${problems.join(', ')} — check payment ${paid.paymentId}` },
      });
      return 'mismatch';
    }
    const first = await tx.themePurchase.updateMany({
      where: { id: p.id, status: { not: 'PAID' } },
      data: { status: 'PAID', paidAt: new Date(), ...(paid.paymentId ? { externalPaymentId: paid.paymentId } : {}) },
    });
    if (!first.count) return 'already'; // unlocked by an earlier event or check of the same payment
    await this.unlock(tx, p, label, paid.paymentId || p.reference);
    return 'paid';
  }

  /** the licence, and any open "please unlock this" request for the design. The purchase is already marked PAID. */
  async unlock(tx: Tx, p: ThemePurchase, label: string, ref: string, by = p.provider) {
    const amount = p.amountCents / 100;
    const note = `Paid with ${label} (${ref})`;
    const { count } = await tx.themeLicense.createMany({
      data: [{ tenantId: p.tenantId, themeId: p.themeId, amount, currency: p.currency.toUpperCase(), billing: 'ONE_TIME', note, grantedBy: by }],
      skipDuplicates: true,
    });
    if (!count) {
      this.log.warn(`purchase ${p.id}: ${p.tenantId} already owned ${p.themeId} — paid twice, refund ${label} ${ref}`);
      await tx.themePurchase.update({ where: { id: p.id }, data: { note: 'Already owned when paid: refund this payment' } });
    }
    await tx.themeLicenseRequest.updateMany({
      where: { tenantId: p.tenantId, themeId: p.themeId, status: 'PENDING' },
      data: { status: 'PAID', reviewedBy: by, reviewNote: note, reviewedAt: new Date(), amountPaid: amount },
    });
    this.log.log(`theme ${p.themeId} unlocked for ${p.tenantId} (${label} purchase ${p.id})`);
  }

  async recordPaid(p: ThemePurchase, actor: string = p.provider) {
    await this.audit.record('theme.purchase.paid', { tenantId: p.tenantId, actor, detail: { provider: p.provider, theme: p.themeId, purchase: p.id, amountCents: p.amountCents, currency: p.currency } });
  }

  async recordStart(p: { id: string; tenantId: string; themeId: string; provider: string; amountCents: number; currency: string }, actor: string) {
    await this.audit.record('theme.checkout', { tenantId: p.tenantId, actor, detail: { provider: p.provider, theme: p.themeId, purchase: p.id, amountCents: p.amountCents, currency: p.currency } });
  }

  /** this dealership's own purchase; another dealership's looks exactly like an unknown one */
  async purchase(tenantId: string, id: unknown): Promise<ThemePurchase> {
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) throw new BadRequestException('Unknown payment');
    const p = await this.prisma.themePurchase.findUnique({ where: { id } });
    if (!p || p.tenantId !== tenantId) throw new NotFoundException('Payment not found');
    return p;
  }

  async statusOf(id: string) {
    const p = await this.prisma.themePurchase.findUniqueOrThrow({ where: { id } });
    const theme = await this.prisma.theme.findUnique({ where: { id: p.themeId }, select: { name: true } });
    return { status: p.status, purchaseId: p.id, themeId: p.themeId, themeName: theme?.name || p.themeId, unlocked: await this.owned(p.tenantId, p.themeId) };
  }

  /** logs the details server-side, tells the dealer only the safe message */
  fail(step: string, e: unknown, ctx: Record<string, unknown> = {}): never {
    this.log.error(`${step} failed: ${String((e as Error)?.message || e).slice(0, 400)} ${JSON.stringify(ctx)}`);
    throw new ServiceUnavailableException(SAFE_PAYMENT_ERROR);
  }
}
