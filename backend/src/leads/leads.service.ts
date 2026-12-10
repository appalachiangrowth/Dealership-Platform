import { BadRequestException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { MailService } from '../mail/mail.service.js';
import { ActivityService } from '../activity/activity.service.js';
import { cleanVisitorId, type ActivitySummary } from '../activity/activity.util.js';
import { clean, cleanMl, isEmail, rateLimit, toCsv } from '../common/util.js';
import { LEAD_FROM_NAME, buildLeadEmail, parseLeadMessage, vehicleSpecsOf, type VehicleSpecs } from './lead-email.js';
import type { LeadStatus, Prisma } from '../generated/prisma/client.js';
import type { AuthUser } from '../common/auth.types.js';

export interface PublicLeadInput {
  name?: string;
  email?: string;
  phone?: string;
  topic?: string;
  message?: string;
  page?: string;
  vehicleId?: string;
  website?: string; // honeypot
  /** anonymous website visitor id (storefront tracker): links the inquiry to the visitor's browsing history */
  visitorId?: string;
  /** dealership id the storefront belongs to: used only when the website host matches no dealership (public.controller) */
  dealerSlug?: string;
  dealerId?: string;
}

const STATUSES: LeadStatus[] = ['UNREAD', 'READ', 'REPLIED', 'CLOSED'];

/** time zone of the "Submitted" time in lead e-mails (same setting as Visitor Intelligence) */
const LEAD_TZ = (() => {
  const tz = process.env.LEAD_EMAIL_TIMEZONE || process.env.VISITOR_TIMEZONE || process.env.PLATFORM_TIMEZONE || 'America/New_York';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
})();

/** display name of lead e-mails (the sender address stays the configured SMTP sender) */
const LEAD_SENDER_NAME = (process.env.LEAD_EMAIL_FROM_NAME || '').trim() || LEAD_FROM_NAME;

const VEHICLE_EMAIL_SELECT = {
  id: true, slug: true, legacyId: true, title: true, year: true, make: true, model: true, trim: true, stockNumber: true, vin: true,
  mileage: true, engine: true, drivetrain: true, price: true,
} as const;

@Injectable()
export class LeadsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly activity: ActivityService,
  ) {}

  /** Inquiry from the public website. Saved first (never lost), then e-mailed to the dealership. */
  async submit(tenantId: string, b: PublicLeadInput, ip: string, userAgent = '') {
    if (b.website) return { ok: true }; // bots fill the hidden field
    if (!rateLimit(`lead|${tenantId}|${ip}`, 5, 600)) throw new HttpException('Too many messages, please try again later.', HttpStatus.TOO_MANY_REQUESTS);
    const name = clean(b.name, 120);
    const email = clean(b.email, 160).toLowerCase();
    const phone = clean(b.phone, 40);
    const message = cleanMl(b.message, 4000);
    const topic = clean(b.topic, 160) || 'Website inquiry';
    if (!name || (!email && !phone) || !message) throw new BadRequestException('Please fill in your name, a phone number or email, and a message.');
    if (email && !isEmail(email)) throw new BadRequestException('Please check your email address.');
    let vehicleId: string | null = null;
    let vehicleLabel = '';
    const vehicleRef = clean(b.vehicleId, 120);
    type EmailVehicle = Prisma.VehicleGetPayload<{ select: typeof VEHICLE_EMAIL_SELECT }>;
    let vehicle: EmailVehicle | null = null;
    if (vehicleRef) {
      vehicle = await this.prisma.vehicle.findFirst({ where: { tenantId, OR: [{ id: vehicleRef }, { slug: vehicleRef }, { legacyId: vehicleRef }] }, select: VEHICLE_EMAIL_SELECT });
    }
    // no vehicle id sent: the stock # / VIN written in the form, if it is one of this dealership's vehicles
    if (!vehicle) {
      const pv = parseLeadMessage(message).vehicle;
      const vin = pv.vin.replace(/[\s-]/g, '').toUpperCase();
      if (/^[A-HJ-NPR-Z0-9]{11,17}$/.test(vin)) vehicle = await this.prisma.vehicle.findFirst({ where: { tenantId, vin }, select: VEHICLE_EMAIL_SELECT });
      if (!vehicle && pv.stock) vehicle = await this.prisma.vehicle.findFirst({ where: { tenantId, stockNumber: pv.stock.slice(0, 60) }, select: VEHICLE_EMAIL_SELECT });
    }
    if (vehicle) {
      vehicleId = vehicle.id;
      vehicleLabel = [vehicle.year, vehicle.make, vehicle.model, vehicle.trim].filter(Boolean).join(' ') + (vehicle.stockNumber ? ` (stock ${vehicle.stockNumber})` : '');
    }
    const visitorId = cleanVisitorId(b.visitorId) || null;
    const lead = await this.prisma.lead.create({
      data: { tenantId, name, email, phone, topic, message, page: clean(b.page, 300), vehicleId, visitorId, source: vehicleId || topic.startsWith('Vehicle') ? 'VEHICLE' : 'CONTACT' },
    });
    // the visitor's earlier (anonymous) website activity becomes part of this lead + the inquiry joins the journey
    if (visitorId) await this.activity.onLeadCreated(tenantId, lead.id, visitorId, { pagePath: lead.page, vehicleId, vehicleTitle: vehicleLabel.replace(/ \(stock [^)]*\)$/, ''), userAgent });
    const s = await this.prisma.tenantSettings.findUnique({ where: { tenantId } });
    const to = s?.leadTo || s?.email || '';
    let emailed = false;
    if (to) {
      const dealerName = s?.name || (await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true } }))?.name || tenantId;
      const mail = buildLeadEmail({
        dealerName,
        name,
        phone,
        email,
        topic,
        message,
        page: lead.page,
        createdAt: lead.createdAt,
        timeZone: LEAD_TZ,
        visitorArea: visitorId ? await this.visitorArea(tenantId, visitorId) : '',
        vehicle: vehicle ? vehicleSpecsOf(vehicle, this.listingUrl(lead.page, vehicle)) : null,
      });
      // From: "Appalachian Growth Solutions" <configured sender>; Reply goes straight to the customer
      emailed = (await this.mail.send({ tenantId, to, subject: mail.subject, text: mail.text, html: mail.html, replyTo: email || undefined, fromName: LEAD_SENDER_NAME })).sent;
      if (emailed) await this.prisma.lead.update({ where: { id: lead.id }, data: { emailed: true } });
    }
    return { ok: true, emailed };
  }

  /** the inquiry was sent from the vehicle's own page (VDP): that page is its listing link */
  private listingUrl(page: string, v: { id: string; slug: string; legacyId: string | null; stockNumber: string; vin: string }): VehicleSpecs['listing'] {
    if (!/^https?:\/\//i.test(page)) return '';
    let path = '';
    try {
      const u = new URL(page);
      path = decodeURIComponent(u.pathname + u.search).toLowerCase();
    } catch {
      return '';
    }
    const refs = [v.slug, v.id, v.legacyId, v.stockNumber, v.vin].filter((x): x is string => !!x && x.length >= 3).map((x) => x.toLowerCase());
    return refs.some((r) => path.includes(r)) ? page : '';
  }

  /** "Roanoke, Virginia, US": where the visitor was, from the website tracker ('' if unknown) */
  private async visitorArea(tenantId: string, visitorId: string): Promise<string> {
    const where = { tenantId, visitorId, OR: [{ city: { not: null } }, { region: { not: null } }] };
    const row = await this.prisma.visitorActivity
      .findFirst({ where, orderBy: { createdAt: 'desc' }, select: { city: true, region: true, country: true } })
      // database without the country column yet (prisma/sql/2026-12-10_visitor_country.sql)
      .catch(() => this.prisma.visitorActivity.findFirst({ where, orderBy: { createdAt: 'desc' }, select: { city: true, region: true } }).catch(() => null));
    if (!row) return '';
    const country = 'country' in row ? (row as { country?: string | null }).country : null;
    return [row.city, row.region && row.region !== row.city ? row.region : '', country].filter(Boolean).join(', ');
  }

  async list(tenantId: string, q: { status?: string; q?: string; page?: string; pageSize?: string }) {
    const page = Math.max(1, parseInt(q.page || '1', 10) || 1);
    const pageSize = Math.min(200, Math.max(1, parseInt(q.pageSize || '50', 10) || 50));
    const where: Prisma.LeadWhereInput = { tenantId };
    const st = (q.status || '').toUpperCase() as LeadStatus;
    if (STATUSES.includes(st)) where.status = st;
    const term = clean(q.q, 80);
    if (term) {
      where.OR = ['name', 'email', 'phone', 'message', 'topic'].map((f) => ({ [f]: { contains: term, mode: 'insensitive' } }));
    }
    const [rows, total, unread] = await Promise.all([
      this.prisma.lead.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { vehicle: { select: { id: true, year: true, make: true, model: true, slug: true } }, _count: { select: { replies: true } } },
      }),
      this.prisma.lead.count({ where }),
      this.prisma.lead.count({ where: { tenantId, status: 'UNREAD' } }),
    ]);
    // website activity per lead (intent badge, repeat visitor, vehicles viewed) — never breaks the list
    const activity: Record<string, ActivitySummary> = await this.activity
      .summariesFor(tenantId, rows.map((l) => ({ id: l.id, visitorId: l.visitorId })))
      .catch(() => ({}));
    const items = rows.map((l) => {
      const a = activity[l.id];
      return { ...l, activity: a ? { intentScore: a.intentScore, score: a.score, vehiclesViewed: a.vehiclesViewed, totalViews: a.totalViews, isRepeatVisitor: a.isRepeatVisitor, sessions: a.sessions } : null };
    });
    return { items, total, page, pageSize, unread };
  }

  async get(tenantId: string, id: string) {
    const l = await this.prisma.lead.findFirst({
      where: { id, tenantId },
      include: { replies: { orderBy: { createdAt: 'asc' } }, vehicle: true },
    });
    if (!l) throw new NotFoundException('Inquiry not found');
    if (l.status === 'UNREAD') {
      await this.prisma.lead.update({ where: { id }, data: { status: 'READ' } });
      l.status = 'READ';
    }
    return l;
  }

  async update(tenantId: string, id: string, b: { status?: string; notes?: string }, user: AuthUser) {
    await this.get(tenantId, id);
    const data: Prisma.LeadUpdateInput = {};
    if (b.status) {
      const st = b.status.toUpperCase() as LeadStatus;
      if (!STATUSES.includes(st)) throw new BadRequestException('Unknown status');
      data.status = st;
    }
    if (b.notes !== undefined) data.notes = cleanMl(b.notes, 4000);
    const l = await this.prisma.lead.update({ where: { id }, data });
    await this.audit.record('lead.update', { tenantId, actor: user.login, detail: { id, status: l.status } });
    return l;
  }

  async remove(tenantId: string, id: string, user: AuthUser) {
    await this.get(tenantId, id);
    await this.prisma.lead.delete({ where: { id } });
    await this.audit.record('lead.delete', { tenantId, actor: user.login, detail: { id } });
    return { ok: true };
  }

  /** Reply by e-mail; the customer's reply comes back to the dealership's inquiry address. */
  async reply(tenantId: string, id: string, b: { body?: string }, user: AuthUser) {
    const lead = await this.get(tenantId, id);
    const body = cleanMl(b.body, 8000);
    if (!body) throw new BadRequestException('Write a message first');
    if (!lead.email) throw new BadRequestException('This customer did not leave an email address');
    const s = await this.prisma.tenantSettings.findUnique({ where: { tenantId } });
    const replyTo = s?.leadTo || s?.email || user.email;
    const res = await this.mail.send({ tenantId, to: lead.email, subject: `Re: ${lead.topic}`, text: `${body}\n\n— ${s?.name || ''}\n${s?.phone || ''}`, replyTo });
    if (!res.sent) throw new BadRequestException(`The email could not be sent: ${res.error}`);
    const reply = await this.prisma.leadReply.create({
      data: { leadId: id, body, sentBy: user.login, toEmail: lead.email, fromEmail: res.from || '', replyTo, emailed: true },
    });
    await this.prisma.lead.update({ where: { id }, data: { status: 'REPLIED' } });
    await this.audit.record('lead.reply', { tenantId, actor: user.login, detail: { id } });
    return reply;
  }

  async exportCsv(tenantId: string) {
    const rows = await this.prisma.lead.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' }, include: { vehicle: true } });
    return toCsv([
      ['Date', 'Name', 'Email', 'Phone', 'Topic', 'Message', 'Vehicle', 'Status', 'Notes', 'Page'],
      ...rows.map((l) => [
        l.createdAt.toISOString(),
        l.name,
        l.email,
        l.phone,
        l.topic,
        l.message,
        l.vehicle ? [l.vehicle.year, l.vehicle.make, l.vehicle.model].filter(Boolean).join(' ') : '',
        l.status,
        l.notes,
        l.page,
      ]),
    ]);
  }

  async leadEmail(tenantId: string) {
    const s = await this.prisma.tenantSettings.findUnique({ where: { tenantId }, select: { leadTo: true, email: true } });
    return { leadTo: s?.leadTo || '', fallback: s?.email || '' };
  }

  async setLeadEmail(tenantId: string, b: { leadTo?: string }, user: AuthUser) {
    const e = clean(b.leadTo, 160).toLowerCase();
    if (e && !isEmail(e)) throw new BadRequestException('Please enter a valid email address');
    await this.prisma.tenantSettings.upsert({ where: { tenantId }, create: { tenantId, leadTo: e }, update: { leadTo: e } });
    await this.audit.record('lead.email', { tenantId, actor: user.login, detail: { leadTo: e } });
    return this.leadEmail(tenantId);
  }

  async testEmail(tenantId: string, user: AuthUser) {
    if (!rateLimit(`testmail|${tenantId}`, 5, 600)) throw new HttpException('Please wait a few minutes.', HttpStatus.TOO_MANY_REQUESTS);
    const { leadTo, fallback } = await this.leadEmail(tenantId);
    const to = leadTo || fallback;
    if (!to) throw new BadRequestException('Set the inquiry email address first');
    const res = await this.mail.send({ tenantId, to, subject: 'Test email from your website', text: `This is a test. Website inquiries will arrive at ${to}.\n\nSent by ${user.name || user.login}.` });
    if (!res.sent) throw new BadRequestException(`The email could not be sent: ${res.error}`);
    return { ok: true, to };
  }
}
