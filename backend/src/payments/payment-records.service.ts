import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { clean } from '../common/util.js';
import { assertTenant, scopeOf, scopeSql } from '../common/dealer-scope.js';
import { dayRange, validTimeZone, zonedMidnight } from '../activity/activity.util.js';
import type { AuthUser } from '../common/auth.types.js';

const PAGE_SIZE = 50;
/** the same calendar days as Visitor Intelligence: 12:00 AM → 12:00 AM in this time zone */
const TZ = validTimeZone(process.env.VISITOR_TIMEZONE || process.env.PLATFORM_TIMEZONE || 'America/New_York');

const SOURCES = ['purchase', 'request', 'quote'] as const;
const CATEGORIES = ['THEME', 'PAGE', 'CUSTOM_THEME', 'QUOTE'] as const;
const STATUSES = ['PAID', 'PENDING', 'FAILED', 'EXPIRED'] as const;
type Status = (typeof STATUSES)[number];

export type PaymentQuery = { q?: string; tenantId?: string; type?: string; status?: string; range?: string; from?: string; to?: string; page?: string };

type PaymentRow = {
  source: (typeof SOURCES)[number];
  id: string;
  category: (typeof CATEGORIES)[number];
  tenantId: string;
  /** null = the dealership was deleted; its online payments are kept */
  tenantName: string | null;
  item: string;
  /** stripe | paypal | square | zelle | manual */
  method: string;
  amountCents: number;
  currency: string;
  billing: string;
  status: Status;
  /** a Sandbox payment: no real money */
  test: boolean;
  /** what went wrong, if anything */
  note: string;
  /** when the payment page closes (online payments) */
  expiresAt: Date | null;
  /** paid: when it was paid; otherwise when it was started or sent */
  date: Date;
  /** the number to look the payment up with */
  ref: string;
};
type Group = { status: Status; test: boolean; currency: string; n: number; amountCents: number };

/**
 * Every payment record of the platform in one shape. Nothing is copied: it reads the three existing tables.
 *   purchase  ThemePurchase         designs bought online (Stripe, PayPal, Square) and Zelle transfers
 *   request   ThemeLicenseRequest   designs paid outside the website: waiting, or approved by a Platform Admin
 *             left out: declined, free of charge, and requests an online payment of the same design settles (counted once)
 *   quote     DesignRequestQuote    quotes sent to a dealer: waiting or paid (never drafts and withdrawn quotes)
 */
const ALL_PAYMENTS = Prisma.sql`
  SELECT 'purchase' AS source, p.id, 'THEME' AS category, p."tenantId", COALESCE(th.name, p."themeId") AS item, p.provider AS method,
         p."amountCents"::float8 AS "amountCents", UPPER(p.currency) AS currency, 'ONE_TIME' AS billing, p.status::text AS status,
         NOT p.livemode AS test, CASE WHEN p.status = 'FAILED' AND p.note = '' THEN p."reviewNote" ELSE p.note END AS note, p."expiresAt",
         COALESCE(p."paidAt", p."createdAt") AS date,
         COALESCE(p."stripeSessionId", p."externalPaymentId", p."externalOrderId", NULLIF(p.reference, ''), p.id) AS ref,
         CONCAT_WS(' ', p.id, p."stripeSessionId", p."stripePaymentIntentId", p."externalOrderId", p."externalPaymentId", p.reference) AS ids
    FROM "ThemePurchase" p LEFT JOIN "Theme" th ON th.id = p."themeId"
  UNION ALL
  SELECT 'request', r.id, 'THEME', r."tenantId", th.name, 'manual',
         ROUND(COALESCE(r."amountPaid", r.price) * 100)::float8, UPPER(r.currency), r.billing::text, r.status::text,
         FALSE, '', NULL::timestamp,
         CASE WHEN r.status = 'PAID' THEN COALESCE(r."reviewedAt", r."createdAt") ELSE r."createdAt" END,
         r.id, r.id
    FROM "ThemeLicenseRequest" r JOIN "Theme" th ON th.id = r."themeId"
   WHERE r.status IN ('PENDING', 'PAID') AND COALESCE(r."amountPaid", r.price) > 0
     AND NOT EXISTS (
       SELECT 1 FROM "ThemePurchase" p
        WHERE p."tenantId" = r."tenantId" AND p."themeId" = r."themeId"
          AND ((r.status = 'PENDING' AND p.status = 'PENDING')
            OR (r.status = 'PAID' AND p.status = 'PAID' AND ABS(EXTRACT(EPOCH FROM (p."paidAt" - r."reviewedAt"))) < 60)))
  UNION ALL
  SELECT 'quote', q.id,
         CASE COALESCE(d."requestCategory"::text, CASE WHEN d."requestType" = 'EXTRA_PAGE' THEN 'ADD_PAGE' ELSE 'CUSTOM_THEME' END)
           WHEN 'ADD_PAGE' THEN 'PAGE' WHEN 'CUSTOM_THEME' THEN 'CUSTOM_THEME' ELSE 'QUOTE' END,
         d."tenantId", CASE WHEN q."planLabel" = '' THEN d.title ELSE q."planLabel" || ' · ' || d.title END, 'manual',
         q."amountCents"::float8, UPPER(q.currency), q.billing::text, CASE WHEN q.status = 'PAID' THEN 'PAID' ELSE 'PENDING' END,
         FALSE, '', NULL::timestamp,
         COALESCE(q."paidAt", q."sentAt", q."createdAt"),
         COALESCE(NULLIF(q."paymentReference", ''), q.id), CONCAT_WS(' ', q.id, q."paymentReference")
    FROM "DesignRequestQuote" q JOIN "DesignRequest" d ON d.id = q."requestId"
   WHERE q.status IN ('SENT', 'PAID')`;

/** Platform Admin › Payments: all payment records in one list, read-only. Nothing here changes a payment. */
@Injectable()
export class PaymentRecordsService {
  constructor(private readonly prisma: PrismaService) {}

  /** one page, newest first, and the totals of ALL payments that match the same filters */
  async list(q: PaymentQuery, user: AuthUser) {
    const page = Math.min(100_000, Math.max(1, parseInt(String(q.page || '1'), 10) || 1));
    const range = this.range(q);
    const from = this.filtered(q, range, user);
    const [rows, groups, dealerships] = await Promise.all([
      this.prisma.$queryRaw<PaymentRow[]>`SELECT ${COLUMNS} ${from} ORDER BY a.date DESC, a.id LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`,
      this.prisma.$queryRaw<Group[]>`SELECT a.status, a.test, a.currency, COUNT(*)::int AS n, SUM(a."amountCents") AS "amountCents" ${from} GROUP BY 1, 2, 3 ORDER BY 3`,
      this.prisma.tenant.findMany({ where: { id: { in: scopeOf(user) ?? undefined } }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    ]);

    // test (Sandbox) payments are no money: counted apart from the real ones
    const totals = (test: boolean) => {
      const of = (s: Status) => groups.filter((g) => g.test === test && g.status === s);
      const count = (s: Status) => of(s).reduce((n, g) => n + g.n, 0);
      const sums = (s: Status) => of(s).map((g) => ({ currency: g.currency, amountCents: g.amountCents }));
      return { revenue: sums('PAID'), awaiting: sums('PENDING'), paid: count('PAID'), pending: count('PENDING'), failed: count('FAILED'), expired: count('EXPIRED') };
    };
    return {
      items: rows,
      total: groups.reduce((n, g) => n + g.n, 0),
      page,
      pageSize: PAGE_SIZE,
      summary: { live: totals(false), test: totals(true) },
      range: range && { from: range.fromYmd, to: range.toYmd },
      timeZone: TZ,
      dealerships,
    };
  }

  /** everything stored about one payment */
  async detail(source: string, id: string, user: AuthUser) {
    const [row] = await this.prisma.$queryRaw<PaymentRow[]>`
      SELECT ${COLUMNS} FROM (${ALL_PAYMENTS}) a LEFT JOIN "Tenant" t ON t.id = a."tenantId" WHERE a.source = ${source} AND a.id = ${id}`;
    if (!row) throw new NotFoundException('Payment not found');
    assertTenant(user, row.tenantId);
    const more = row.source === 'purchase' ? this.purchase(id) : row.source === 'request' ? this.request(id) : this.quote(id);
    return { ...row, ...(await more) };
  }

  private async purchase(id: string) {
    const p = await this.prisma.themePurchase.findUniqueOrThrow({ where: { id } });
    const ids = (...list: (string | null)[]) => list.filter((x): x is string => !!x);
    const [licence, stripeEvents, otherEvents] = await Promise.all([
      this.prisma.themeLicense.findUnique({ where: { tenantId_themeId: { tenantId: p.tenantId, themeId: p.themeId } }, select: { createdAt: true } }),
      this.prisma.stripeWebhookEvent.findMany({ where: { objectId: { in: ids(p.stripeSessionId, p.stripePaymentIntentId) } }, orderBy: { processedAt: 'asc' }, take: 50 }),
      this.prisma.paymentWebhookEvent.findMany({ where: { objectId: { in: ids(p.externalOrderId, p.externalPaymentId) } }, orderBy: { processedAt: 'asc' }, take: 50 }),
    ]);
    return {
      stripeSessionId: p.stripeSessionId,
      stripePaymentIntentId: p.stripePaymentIntentId,
      externalOrderId: p.externalOrderId,
      externalPaymentId: p.externalPaymentId,
      reference: p.reference,
      startedBy: p.initiatedBy,
      dealerNote: p.payerNote,
      hasProof: !!p.proofFile,
      reviewedBy: p.reviewedBy,
      adminNote: p.reviewNote,
      createdAt: p.createdAt,
      paidAt: p.paidAt,
      reviewedAt: p.reviewedAt,
      updatedAt: p.updatedAt,
      /** the dealership owns the design now (by this payment or another way) */
      unlockedAt: licence?.createdAt ?? null,
      events: [...stripeEvents, ...otherEvents].map((e) => ({ id: e.id, type: e.type, processedAt: e.processedAt })),
    };
  }

  private async request(id: string) {
    const r = await this.prisma.themeLicenseRequest.findUniqueOrThrow({ where: { id } });
    const licence = await this.prisma.themeLicense.findUnique({ where: { tenantId_themeId: { tenantId: r.tenantId, themeId: r.themeId } }, select: { createdAt: true } });
    return {
      startedBy: r.requestedByName || r.requestedBy,
      dealerNote: r.note,
      reviewedBy: r.reviewedBy,
      adminNote: r.reviewNote,
      createdAt: r.createdAt,
      reviewedAt: r.reviewedAt,
      unlockedAt: licence?.createdAt ?? null,
    };
  }

  private async quote(id: string) {
    const q = await this.prisma.designRequestQuote.findUniqueOrThrow({ where: { id }, include: { request: { select: { title: true, status: true, submittedBy: true } } } });
    return {
      requestTitle: q.request.title,
      requestStatus: q.request.status,
      planLabel: q.planLabel,
      reference: q.paymentReference,
      startedBy: q.request.submittedBy,
      createdBy: q.createdBy,
      reviewedBy: q.paidBy,
      adminNote: q.notes,
      createdAt: q.createdAt,
      sentAt: q.sentAt,
      reportedAt: q.paymentReportedAt,
      paidAt: q.paidAt,
      updatedAt: q.updatedAt,
    };
  }

  /** null = all time */
  private range(q: PaymentQuery) {
    if (!q.range || q.range === 'all') return null;
    const r = dayRange(q, TZ);
    // Visitor Intelligence stops at one year; payments do not
    if (r.key === 'custom' && q.from && q.to && q.from < r.fromYmd) return { ...r, fromYmd: q.from, from: zonedMidnight(TZ, q.from) };
    return r;
  }

  /** FROM … WHERE: the filters, always inside the dealerships this login may see */
  private filtered(q: PaymentQuery, range: { from: Date; to: Date } | null, user: AuthUser): Prisma.Sql {
    const and: Prisma.Sql[] = [];
    const tenantId = clean(q.tenantId, 80);
    if (tenantId) and.push(Prisma.sql`AND a."tenantId" = ${tenantId}`);
    const type = CATEGORIES.find((c) => c === q.type);
    if (type) and.push(Prisma.sql`AND a.category = ${type}`);
    const wanted = String(q.status || '').split(',');
    const statuses = STATUSES.filter((s) => wanted.includes(s));
    if (statuses.length) and.push(Prisma.sql`AND a.status IN (${Prisma.join(statuses)})`);
    if (range) and.push(Prisma.sql`AND a.date >= ${range.from} AND a.date < ${range.to}`);
    const term = clean(q.q, 250);
    if (term) {
      const like = `%${term.replace(/[\\%_]/g, '\\$&')}%`;
      and.push(Prisma.sql`AND (t.name ILIKE ${like} OR a."tenantId" ILIKE ${like} OR a.item ILIKE ${like} OR a.ids ILIKE ${like})`);
    }
    return Prisma.sql`FROM (${ALL_PAYMENTS}) a LEFT JOIN "Tenant" t ON t.id = a."tenantId" WHERE TRUE ${scopeSql(scopeOf(user), 'a."tenantId"')} ${and.length ? Prisma.join(and, ' ') : Prisma.empty}`;
  }
}

const COLUMNS = Prisma.sql`a.source, a.id, a.category, a."tenantId", t.name AS "tenantName", a.item, a.method, a."amountCents", a.currency, a.billing, a.status, a.test, a.note, a."expiresAt", a.date, a.ref`;
