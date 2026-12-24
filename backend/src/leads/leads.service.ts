import { BadRequestException, HttpException, HttpStatus, Injectable, Logger, NotFoundException, PayloadTooLargeException, UnsupportedMediaTypeException } from '@nestjs/common';
import { existsSync } from 'fs';
import { mkdir, writeFile } from 'fs/promises';
import { join } from 'path';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { MailService } from '../mail/mail.service.js';
import { ActivityService } from '../activity/activity.service.js';
import { cleanVisitorId, type ActivitySummary } from '../activity/activity.util.js';
import { clean, cleanMl, isEmail, randomHex, rateLimit, sitesDomains, toCsv } from '../common/util.js';
import { DEFAULT_INVENTORY_BASE } from '../seo/seo.util.js';
import { UPLOAD_ROOT, sniffImage } from '../media/media.service.js';
import { toJpeg } from '../media/jpeg.js';
import { LEAD_FROM_NAME, buildLeadEmail, parseLeadMessage, repairListingUrl, vehicleSpecsOf } from './lead-email.js';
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
  /** trade-in photos uploaded first with POST /public/leads/upload ("/uploads/<dealer>/trade-in/…") */
  photos?: string[];
  /** dealership id the storefront belongs to: used only when the website host matches no dealership (public.controller) */
  dealerSlug?: string;
  dealerId?: string;
}

const STATUSES: LeadStatus[] = ['UNREAD', 'READ', 'REPLIED', 'CLOSED'];

/** display name of lead e-mails (the sender address stays the configured SMTP sender) */
const LEAD_SENDER_NAME = (process.env.LEAD_EMAIL_FROM_NAME || '').trim() || LEAD_FROM_NAME;

/**
 * trade-in photos: at most 20 per inquiry, 10 MB each, 25 MB together (the websites send optimized JPEGs, the whole batch
 * under 10 MB). Stored as JPEG, without the camera's location data. JPG / PNG / WebP are kept as they are if the
 * converter is missing; iPhone HEIC / HEIF, AVIF, GIF, BMP, TIFF MUST be converted (refused with a clear message if not).
 */
export const LEAD_PHOTO_MAX_FILES = 20;
export const LEAD_PHOTO_MAX_BYTES = 10 * 1024 * 1024;
export const LEAD_PHOTO_MAX_TOTAL = 25 * 1024 * 1024;
const LEAD_PHOTO_KEEP = ['jpg', 'png', 'webp'];
const LEAD_PHOTO_CONVERT = ['heic', 'avif', 'gif', 'bmp', 'tiff'];

/** the photo line of an inquiry ("Photos: 5 attached" / "none" written by the design) -> "Photos: N uploaded" (added when missing) */
export function leadPhotoLine(message: string, n: number): string {
  if (!n) return message;
  const re = /^[ \t]*(photos?|pictures?|images?)[ \t]*:[^\n]*$/im;
  return re.test(message) ? message.replace(re, `Photos: ${n} uploaded`) : `${message}${message ? '\n' : ''}Photos: ${n} uploaded`;
}

/** full address of an uploaded photo for the e-mail: the dealer's website serves /uploads/… (frontend next.config.ts) */
function absoluteUrl(page: string, path: string): string {
  try {
    const base = /^https?:\/\//i.test(page) ? new URL(page).origin : (process.env.PUBLIC_UPLOADS_URL || process.env.API_PUBLIC_URL || '').replace(/\/+$/, '');
    return base ? base + path : '';
  } catch {
    return '';
  }
}

const VEHICLE_EMAIL_SELECT = {
  id: true, slug: true, legacyId: true, title: true, year: true, make: true, model: true, trim: true, stockNumber: true, vin: true,
  mileage: true, engine: true, drivetrain: true, price: true,
} as const;

const isLocalHost = (h: string) => /(^|\.)localhost$|^127\.|^0\.0\.0\.0$|^\[?::1\]?$/i.test(h);

/**
 * The vehicle a website address points at: vehicle.html?id=<id> (any folder), #/vehicle/<id>, or the clean address
 * /<base>/<slug> → "<id>" / "<slug>"; "" when the address is not a vehicle page.
 */
function listingRef(url: string): string {
  const u0 = repairListingUrl(url);
  if (!u0) return '';
  try {
    const u = new URL(u0);
    const id = u.searchParams.get('id');
    if (/\/vehicle(?:\.html?)?$/i.test(u.pathname) && id) return id.trim();
    const hash = u.hash.match(/#\/?vehicles?\/([^/?#]+)/i);
    if (hash) return decodeURIComponent(hash[1]);
    const parts = u.pathname.split('/').filter(Boolean);
    return parts.length === 2 && /^[a-z0-9-]{3,160}$/i.test(parts[1]) && !/\.html?$/i.test(parts[1]) ? decodeURIComponent(parts[1]) : '';
  } catch {
    return '';
  }
}

@Injectable()
export class LeadsService {
  private readonly log = new Logger('Leads');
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
    let message = cleanMl(b.message, 4000);
    const topic = clean(b.topic, 160) || 'Website inquiry';
    if (!name || (!email && !phone) || !message) throw new BadRequestException('Please fill in your name, a phone number or email, and a message.');
    if (email && !isEmail(email)) throw new BadRequestException('Please check your email address.');
    let vehicleId: string | null = null;
    let vehicleLabel = '';
    const vehicleRef = clean(b.vehicleId, 120);
    type EmailVehicle = Prisma.VehicleGetPayload<{ select: typeof VEHICLE_EMAIL_SELECT }>;
    let vehicle: EmailVehicle | null = null;
    if (vehicleRef) {
      vehicle = await this.vehicleByRef(tenantId, vehicleRef);
    }
    // no vehicle id sent: the stock # / VIN written in the form, if it is one of this dealership's vehicles
    if (!vehicle) {
      const pv = parseLeadMessage(message).vehicle;
      // the listing link the design wrote into the form (financing / trade-in forms: "Listing: …vehicle.html?id=…")
      const ref = listingRef(pv.listing) || listingRef(String(b.page || ''));
      if (ref) vehicle = await this.vehicleByRef(tenantId, ref);
      const vin = pv.vin.replace(/[\s-]/g, '').toUpperCase();
      if (!vehicle && /^[A-HJ-NPR-Z0-9]{11,17}$/.test(vin)) vehicle = await this.prisma.vehicle.findFirst({ where: { tenantId, vin }, select: VEHICLE_EMAIL_SELECT });
      if (!vehicle && pv.stock) vehicle = await this.prisma.vehicle.findFirst({ where: { tenantId, stockNumber: pv.stock.slice(0, 60) }, select: VEHICLE_EMAIL_SELECT });
    }
    if (vehicle) {
      vehicleId = vehicle.id;
      vehicleLabel = [vehicle.year, vehicle.make, vehicle.model, vehicle.trim].filter(Boolean).join(' ') + (vehicle.stockNumber ? ` (stock ${vehicle.stockNumber})` : '');
    }
    const visitorId = cleanVisitorId(b.visitorId) || null;
    const photos = this.ownPhotos(tenantId, b.photos);
    // every inquiry with photos says how many really arrived (whatever the design wrote)
    message = leadPhotoLine(message, photos.length);
    const lead = await this.prisma.lead.create({
      data: { tenantId, name, email, phone, topic, message, page: clean(b.page, 300), vehicleId, visitorId, photos, source: vehicleId || topic.startsWith('Vehicle') ? 'VEHICLE' : 'CONTACT' },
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
        vehicle: vehicle ? vehicleSpecsOf(vehicle, await this.listingUrl(tenantId, lead.page, vehicle.id)) : null,
        photos: photos.map((u) => absoluteUrl(lead.page, u)).filter(Boolean),
      });
      // From: "Appalachian Growth Solutions" <configured sender>; Reply goes straight to the customer
      emailed = (await this.mail.send({ tenantId, to, subject: mail.subject, text: mail.text, html: mail.html, replyTo: email || undefined, fromName: LEAD_SENDER_NAME })).sent;
      if (emailed) await this.prisma.lead.update({ where: { id: lead.id }, data: { emailed: true } });
    }
    return { ok: true, emailed };
  }

  /**
   * POST /public/leads/upload — trade-in photos from the website, BEFORE the inquiry is sent (the form then sends their
   * addresses in "photos"). Up to 20 photos, 10 MB each, 25 MB together. Each is checked by its bytes (not its name),
   * converted to JPEG (drops the camera's GPS data, phone photos stand upright; iPhone HEIC / HEIF via heic-convert) and
   * stored as uploads/<dealer>/trade-in/<YYYY>/<MM>/<random>.jpeg. All or nothing: every photo is checked and converted
   * before any is stored, so "Photos: N uploaded" is always true. Rate-limited per visitor IP and per dealership.
   */
  async uploadPhotos(tenantId: string, files: { buffer: Buffer; originalname?: string; size: number }[], ip: string): Promise<{ urls: string[] }> {
    const list = (files || []).filter((f) => f?.buffer?.length);
    if (!list.length) throw new BadRequestException('No photo received');
    if (list.length > LEAD_PHOTO_MAX_FILES) throw new BadRequestException(`Please attach at most ${LEAD_PHOTO_MAX_FILES} photos.`);
    if (list.reduce((n, f) => n + f.buffer.length, 0) > LEAD_PHOTO_MAX_TOTAL) throw new PayloadTooLargeException('The photos are too large together (25 MB at most).');
    if (!rateLimit(`leadphotos|${ip}`, 8, 600) || !rateLimit(`leadphotos|t|${tenantId}`, 120, 3600)) {
      throw new HttpException('Too many uploads, please try again later.', HttpStatus.TOO_MANY_REQUESTS);
    }
    // 1. check every photo by its bytes
    const kinds = list.map((f, i) => {
      if (f.size > LEAD_PHOTO_MAX_BYTES || f.buffer.length > LEAD_PHOTO_MAX_BYTES) throw new PayloadTooLargeException(`Photo ${i + 1} is too large (10 MB at most).`);
      const kind = sniffImage(f.buffer);
      if (!kind || ![...LEAD_PHOTO_KEEP, ...LEAD_PHOTO_CONVERT].includes(kind.ext)) throw new UnsupportedMediaTypeException(`Photo ${i + 1} is not a supported image. Please use JPG, PNG, WebP or iPhone HEIC photos.`);
      return kind.ext;
    });
    // 2. convert all to JPEG (before storing anything)
    const ready: { buffer: Buffer; ext: string }[] = [];
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      const ext = kinds[i];
      let jpg: { buffer: Buffer } | null = null;
      try {
        jpg = await toJpeg(f.buffer);
      } catch (e) {
        this.log.warn(`Trade-in photo ${i + 1} (${ext}) could not be converted: ${(e as Error).message}`);
      }
      if (jpg) ready.push({ buffer: jpg.buffer, ext: 'jpeg' });
      else if (LEAD_PHOTO_KEEP.includes(ext)) ready.push({ buffer: f.buffer, ext: ext === 'jpg' ? 'jpeg' : ext });
      else throw new UnsupportedMediaTypeException(`Photo ${i + 1} (${ext.toUpperCase()}) could not be converted. Please send it as JPG, or take a screenshot of it.`);
    }
    // 3. store
    const d = new Date();
    const sub = [tenantId, 'trade-in', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0')].join('/');
    await mkdir(join(UPLOAD_ROOT, sub), { recursive: true });
    const urls: string[] = [];
    for (const r of ready) {
      const name = `${randomHex(8)}.${r.ext}`;
      await writeFile(join(UPLOAD_ROOT, sub, name), r.buffer);
      urls.push(`/uploads/${sub}/${name}`);
    }
    return { urls };
  }

  /** the photo addresses sent with an inquiry: only this dealership's own trade-in uploads that exist (max 20) */
  private ownPhotos(tenantId: string, raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    const re = new RegExp(`^/uploads/${tenantId.replace(/[^a-z0-9-]/g, '')}/trade-in/\\d{4}/\\d{2}/[a-f0-9]{16}\\.(jpeg|jpg|png|webp)$`);
    const out: string[] = [];
    for (const v of raw) {
      let u = String(v ?? '').trim();
      // a full link to the website's /uploads/… is fine too
      const at = u.indexOf('/uploads/');
      if (at > 0) u = u.slice(at);
      u = u.split(/[?#]/)[0];
      if (re.test(u) && !out.includes(u) && existsSync(join(UPLOAD_ROOT, u.slice('/uploads/'.length)))) out.push(u);
      if (out.length >= LEAD_PHOTO_MAX_FILES) break;
    }
    return out;
  }

  /** a vehicle of this dealership by its id / slug / legacy id or its clean address slug (SEO & URLs) */
  private async vehicleByRef(tenantId: string, ref: string) {
    const r = ref.slice(0, 160);
    const v = await this.prisma.vehicle.findFirst({ where: { tenantId, OR: [{ id: r }, { slug: r }, { legacyId: r }] }, select: VEHICLE_EMAIL_SELECT });
    if (v) return v;
    const sv = await this.prisma.seoVehicle.findUnique({ where: { tenantId_slug: { tenantId, slug: r.toLowerCase() } }, select: { vehicleId: true } });
    return sv ? this.prisma.vehicle.findFirst({ where: { tenantId, id: sv.vehicleId }, select: VEHICLE_EMAIL_SELECT }) : null;
  }

  /**
   * "View listing" in the lead e-mail — the same for every inquiry type (vehicle, financing, trade-in) and every
   * dealership (shared address ?tenant=…, own sub-domain or own domain like peerlessautosales1.com):
   *  · the website: the one the visitor sent the form from (page) — the dealer's live domain; else the dealership's
   *    own domain (Platform Admin › Dealers › Domains), its website address, or the shared address with ?tenant=
   *  · the page: the vehicle's clean address /<inventory base>/<clean slug> (SEO & URLs — the address the storefronts
   *    really serve), else vehicle.html?id=<id>, which every storefront 301s to that clean address
   *  · ?tenant=<dealer> only on the shared address (sites.…), never on a dealer's own domain
   */
  private async listingUrl(tenantId: string, page: string, vehicleId: string): Promise<string> {
    try {
      const site = await this.siteOf(tenantId, page);
      if (!site.origin) return '';
      const [seo, sv] = await Promise.all([
        this.prisma.seoSettings.findUnique({ where: { tenantId }, select: { inventoryBase: true } }),
        this.prisma.seoVehicle.findUnique({ where: { vehicleId }, select: { slug: true, tenantId: true } }),
      ]);
      const base = (seo?.inventoryBase || DEFAULT_INVENTORY_BASE).replace(/^\/+|\/+$/g, '') || DEFAULT_INVENTORY_BASE;
      const u = new URL(sv?.slug && sv.tenantId === tenantId ? `/${base}/${encodeURIComponent(sv.slug)}` : '/vehicle.html', site.origin);
      if (!(sv?.slug && sv.tenantId === tenantId)) u.searchParams.set('id', vehicleId);
      if (site.tenant) u.searchParams.set('tenant', site.tenant);
      return u.toString();
    } catch (e) {
      this.log.warn(`listing link for vehicle ${vehicleId}: ${(e as Error).message}`);
      return '';
    }
  }

  /** public addresses of several vehicles of one dealership (vehicle id → address, "" = the dealership has no website) */
  async listingUrls(tenantId: string, vehicles: { id: string; slug: string }[]): Promise<{ origin: string; urls: Map<string, string> }> {
    const [site, seo] = await Promise.all([this.siteOf(tenantId, ''), this.prisma.seoSettings.findUnique({ where: { tenantId }, select: { inventoryBase: true } })]);
    const base = (seo?.inventoryBase || DEFAULT_INVENTORY_BASE).replace(/^\/+|\/+$/g, '') || DEFAULT_INVENTORY_BASE;
    const urls = new Map<string, string>();
    for (const v of vehicles) {
      if (!site.origin) continue;
      const u = new URL(v.slug ? `/${base}/${encodeURIComponent(v.slug)}` : '/vehicle.html', site.origin);
      if (!v.slug) u.searchParams.set('id', v.id);
      if (site.tenant) u.searchParams.set('tenant', site.tenant);
      urls.set(v.id, u.toString());
    }
    return { origin: site.origin, urls };
  }

  /** the dealership's live website for links in e-mails: { origin, tenant: the ?tenant= the address needs or "" } */
  private async siteOf(tenantId: string, page: string): Promise<{ origin: string; tenant: string }> {
    const shared = sitesDomains();
    const sharedTenant = (host: string) => (shared.includes(host) ? tenantId : '');
    if (/^https?:\/\//i.test(page)) {
      try {
        const u = new URL(page);
        const host = u.hostname.toLowerCase();
        if (!isLocalHost(host)) return { origin: u.origin, tenant: u.searchParams.get('tenant') ? tenantId : sharedTenant(host) };
      } catch {
        /* not an address: the dealership's own website below */
      }
    }
    const [domains, s] = await Promise.all([
      this.prisma.tenantDomain.findMany({ where: { tenantId }, orderBy: { isPrimary: 'desc' }, select: { domain: true } }),
      this.prisma.tenantSettings.findUnique({ where: { tenantId }, select: { siteUrl: true } }),
    ]);
    const own = domains.map((d) => d.domain.toLowerCase()).find((d) => !isLocalHost(d) && !shared.includes(d));
    if (own) return { origin: `https://${own}`, tenant: '' };
    if (s?.siteUrl && /^https?:\/\//i.test(s.siteUrl)) {
      try {
        const u = new URL(s.siteUrl);
        if (!isLocalHost(u.hostname)) return { origin: u.origin, tenant: sharedTenant(u.hostname.toLowerCase()) };
      } catch {
        /* ignore a broken website address */
      }
    }
    return shared[0] ? { origin: `https://${shared[0]}`, tenant: tenantId } : { origin: '', tenant: '' };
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
