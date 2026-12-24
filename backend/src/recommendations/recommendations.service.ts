import { BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { MailService } from '../mail/mail.service.js';
import { LeadsService } from '../leads/leads.service.js';
import { LEAD_FROM_NAME, vehicleSpecsOf } from '../leads/lead-email.js';
import { searchDoc, searchScore, searchTokens } from '../public/vehicle-search.js';
import { clean, cleanMl, isEmail, rateLimit } from '../common/util.js';
import type { AuthUser } from '../common/auth.types.js';
import type { Prisma, RecommendationStatus } from '../generated/prisma/client.js';
import { buildRecommendationEmail } from './recommendation-email.js';
import { milesBetween, pointOf } from './dealer-distance.js';
import { NetworkSearchService, round } from './network-search.service.js';

/** the dealer portal's address for the link in the e-mail */
const PORTAL_URL = (process.env.DEALER_PORTAL_URL || 'https://dealer.appalachiangrowthsolutions.com').replace(/\/+$/, '');
/** per dealership and hour, so a mistake cannot flood other dealers' mailboxes */
const HOURLY_LIMIT = 40;
const REPLIES: RecommendationStatus[] = ['VIEWED', 'INTERESTED', 'DECLINED'];

const DEALER = {
  id: true, name: true, domains: { select: { domain: true, isPrimary: true } },
  settings: { select: { name: true, logo: true, phone: true, email: true, leadTo: true, city: true, state: true, zip: true, lat: true, lng: true } },
} satisfies Prisma.TenantSelect;
const VEHICLE = {
  id: true, tenantId: true, title: true, year: true, make: true, model: true, trim: true, price: true, mileage: true, stockNumber: true, images: true, status: true,
  seo: { select: { slug: true } },
} satisfies Prisma.VehicleSelect;
const ROW = { fromDealer: { select: DEALER }, toDealer: { select: DEALER }, vehicle: { select: VEHICLE } } satisfies Prisma.VehicleRecommendationInclude;

type DealerRow = Prisma.TenantGetPayload<{ select: typeof DEALER }>;
type VehicleRow = Prisma.VehicleGetPayload<{ select: typeof VEHICLE }>;
type Row = Prisma.VehicleRecommendationGetPayload<{ include: typeof ROW }>;
type Side = 'received' | 'sent';

const nameOf = (v: { year: number | null; make: string; model: string; trim: string; title: string }) => [v.year, v.make, v.model, v.trim].filter(Boolean).join(' ') || v.title || 'Vehicle';
const dealerName = (d: DealerRow) => d.settings?.name || d.name;
const domainOf = (d: { domains: { domain: string; isPrimary: boolean }[] }) => {
  const own = d.domains.filter((x) => !x.domain.endsWith('localhost'));
  return (own.find((x) => x.isPrimary) || own[0])?.domain || '';
};
const dealerView = (d: DealerRow) => ({
  id: d.id,
  name: dealerName(d),
  logo: d.settings?.logo || '',
  domain: domainOf(d),
  phone: d.settings?.phone || '',
  email: d.settings?.email || '',
  city: d.settings?.city || '',
  state: d.settings?.state || '',
});
/** a dealership somebody recommended a vehicle to: its name stays private until it answers "Interested" */
const hiddenDealer = (d: DealerRow) => ({ ...dealerView(d), id: '', name: '', logo: '', domain: '', email: '' });

@Injectable()
export class RecommendationsService {
  private readonly log = new Logger('Recommendations');
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly leads: LeadsService,
    private readonly network: NetworkSearchService,
  ) {}

  /** own vehicles for sale: by name, stock number, VIN, or the link of a vehicle page */
  async pickVehicles(tenantId: string, q?: string) {
    const term = clean(q, 500);
    const where: Prisma.VehicleWhereInput = { tenantId, status: 'PUBLISHED' };
    const card = (v: VehicleRow) => ({ id: v.id, title: nameOf(v), price: v.price, mileage: v.mileage, stockNumber: v.stockNumber, thumbnail: v.images[0] || '' });
    if (/^https?:\/\//i.test(term)) {
      let ref = '';
      try {
        const u = new URL(term);
        // /inventory/<slug>, vehicle.html?id=<id> or index.html#/vehicle/<id>
        const path = u.hash.startsWith('#/') ? u.hash : u.pathname;
        ref = u.searchParams.get('id') || decodeURIComponent(path.replace(/\/+$/, '').split('/').pop() || '');
      } catch {
        /* not a complete address */
      }
      if (!ref) return { items: [] };
      const v = await this.prisma.vehicle.findFirst({ where: { ...where, OR: [{ id: ref }, { slug: ref }, { legacyId: ref }, { seo: { slug: ref.toLowerCase() } }] }, select: VEHICLE });
      return { items: v ? [card(v)] : [] };
    }
    const tokens = searchTokens(term);
    if (!tokens.length) return { items: (await this.prisma.vehicle.findMany({ where, select: VEHICLE, orderBy: { createdAt: 'desc' }, take: 8 })).map(card) };
    const all = await this.prisma.vehicle.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, year: true, make: true, model: true, trim: true, title: true, vehicleType: true, bodyStyle: true, condition: true,
        stockNumber: true, vin: true, exteriorColor: true, engine: true, drivetrain: true, transmission: true, fuelType: true,
      },
    });
    const best = all.map((v) => ({ id: v.id, s: searchScore(searchDoc(v), tokens) })).filter((x) => x.s).sort((a, b) => b.s - a.s).slice(0, 8).map((x) => x.id);
    const rows = await this.prisma.vehicle.findMany({ where: { ...where, id: { in: best } }, select: VEHICLE });
    return { items: best.map((id) => rows.find((r) => r.id === id)).filter((r): r is VehicleRow => !!r).map(card) };
  }

  async count(tenantId: string) {
    return { pending: await this.prisma.vehicleRecommendation.count({ where: { toDealerId: tenantId, status: 'PENDING' } }) };
  }

  async list(tenantId: string, side: Side, q: { page?: string; pageSize?: string; id?: string }) {
    const pageSize = Math.min(50, Math.max(1, parseInt(q.pageSize || '20', 10) || 20));
    let page = Math.max(1, parseInt(q.page || '1', 10) || 1);
    const where: Prisma.VehicleRecommendationWhereInput = side === 'received' ? { toDealerId: tenantId } : { fromDealerId: tenantId };
    if (q.id) {
      const at = await this.prisma.vehicleRecommendation.findFirst({ where: { ...where, id: clean(q.id, 80) }, select: { createdAt: true } });
      if (at) page = Math.floor((await this.prisma.vehicleRecommendation.count({ where: { ...where, createdAt: { gt: at.createdAt } } })) / pageSize) + 1;
    }
    const [rows, total] = await Promise.all([
      this.prisma.vehicleRecommendation.findMany({ where, include: ROW, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.vehicleRecommendation.count({ where }),
    ]);
    return { items: await this.views(rows, side), total, page, pageSize };
  }

  async create(tenantId: string, b: Record<string, unknown>, u: AuthUser) {
    const vehicleId = clean(b.vehicleId, 80);
    const message = cleanMl(b.message, 1000);
    if (!vehicleId) throw new BadRequestException('Choose a vehicle.');
    // an own vehicle, or one that is for sale at another active dealership (anything else is "not found")
    const vehicle = await this.prisma.vehicle.findFirst({ where: { id: vehicleId, OR: [{ tenantId }, { status: 'PUBLISHED', tenant: { status: 'ACTIVE' } }] }, select: VEHICLE });
    if (!vehicle) throw new NotFoundException('This vehicle is no longer for sale.');
    const own = vehicle.tenantId === tenantId;
    if (own && !b.toDealerId) throw new BadRequestException('Choose a dealership.');
    // a vehicle found at another dealership goes to that dealership
    const toDealerId = own ? await this.network.tenantOfRef(clean(b.toDealerId, 80)) : vehicle.tenantId;
    if (toDealerId === tenantId) throw new BadRequestException('You cannot recommend a vehicle to your own dealership.');
    if (vehicle.status !== 'PUBLISHED') throw new BadRequestException('Only vehicles that are for sale on your website can be recommended.');
    if (!toDealerId || !(await this.prisma.tenant.count({ where: { id: toDealerId, status: 'ACTIVE' } }))) throw new NotFoundException('This dealership is not available.');
    const open = await this.prisma.vehicleRecommendation.findFirst({ where: { fromDealerId: tenantId, toDealerId, vehicleId, status: { in: ['PENDING', 'VIEWED'] } }, select: { id: true } });
    if (open) throw new ConflictException('You already sent this dealership a recommendation for this vehicle. They have not answered yet.');
    if (!rateLimit(`recommend:${tenantId}`, HOURLY_LIMIT, 3600)) throw new HttpException('You have sent many recommendations in a short time. Please try again later.', HttpStatus.TOO_MANY_REQUESTS);

    const row = await this.prisma.vehicleRecommendation.create({ data: { fromDealerId: tenantId, toDealerId, vehicleId, vehicleTitle: nameOf(vehicle), message }, include: ROW });
    await this.audit.record('recommendation.create', { tenantId, actor: u.login, detail: { id: row.id, to: toDealerId, vehicle: row.vehicleTitle } });
    // in the background: a slow or broken mail server never holds up or fails the recommendation
    void this.notify(row).catch((e: Error) => this.log.error(`e-mail for ${row.id}: ${e.message}`));
    return (await this.views([row], 'sent'))[0];
  }

  /** the receiving dealership's answer. VIEWED never overwrites an answer; an answer can be changed. */
  async setStatus(tenantId: string, id: string, status: unknown, u: AuthUser) {
    const next = String(status || '').toUpperCase() as RecommendationStatus;
    if (!REPLIES.includes(next)) throw new BadRequestException('Unknown status');
    const own = { id, toDealerId: tenantId };
    if (!(await this.prisma.vehicleRecommendation.count({ where: own }))) throw new NotFoundException('Recommendation not found');
    const now = new Date();
    if (next === 'VIEWED') {
      // the platform team looking in (support mode) is not the dealership opening it
      if (u.kind === 'dealer') await this.prisma.vehicleRecommendation.updateMany({ where: { ...own, status: 'PENDING' }, data: { status: next, viewedAt: now } });
    } else {
      await this.prisma.vehicleRecommendation.updateMany({ where: { ...own, viewedAt: null }, data: { viewedAt: now } });
      const r = await this.prisma.vehicleRecommendation.updateMany({ where: { ...own, status: { not: next } }, data: { status: next } });
      if (r.count) await this.audit.record('recommendation.status', { tenantId, actor: u.login, detail: { id, status: next } });
    }
    const row = await this.prisma.vehicleRecommendation.findUniqueOrThrow({ where: { id }, include: ROW });
    return (await this.views([row], 'received'))[0];
  }

  /** rows as the portal shows them: the OTHER dealership + the vehicle as it is now */
  private async views(rows: Row[], side: Side) {
    // the vehicle is the sender's own, or one the sender found at the receiving dealership
    const byOwner = new Map<string, { id: string; slug: string }[]>();
    for (const r of rows) if (r.vehicle?.status === 'PUBLISHED') byOwner.set(r.vehicle.tenantId, [...(byOwner.get(r.vehicle.tenantId) || []), { id: r.vehicle.id, slug: r.vehicle.seo?.slug || '' }]);
    const urls = new Map<string, string>();
    await Promise.all([...byOwner].map(async ([t, list]) => (await this.leads.listingUrls(t, list)).urls.forEach((url, id) => urls.set(id, url))));
    const hidden = (r: Row) => side === 'sent' && r.status !== 'INTERESTED';
    const photos = await this.network.photos(rows.flatMap((r) => (r.vehicle && hidden(r) && r.vehicle.tenantId !== r.fromDealerId ? [r.vehicle] : [])));
    return rows.map((r) => {
      const v = r.vehicle;
      const mine = !!v && v.tenantId === (side === 'sent' ? r.fromDealerId : r.toDealerId);
      const secret = hidden(r) && !mine; // their vehicle: nothing that leads to its dealership
      // a vehicle that went back to draft is private again: the receiver keeps only its name
      const show = v && (mine || v.status !== 'DRAFT');
      return {
        id: r.id,
        status: r.status,
        message: r.message,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        viewedAt: r.viewedAt,
        dealer: {
          ...(side === 'received' ? dealerView(r.fromDealer) : hidden(r) ? hiddenDealer(r.toDealer) : dealerView(r.toDealer)),
          miles: round(milesBetween(pointOf(r.fromDealer.settings), pointOf(r.toDealer.settings))),
        },
        vehicle: {
          /** the vehicle belongs to the dealership that is looking at this list */
          mine,
          title: show && !secret ? nameOf(v) : r.vehicleTitle || 'Vehicle',
          /** for_sale | sold | unavailable (draft or deleted) */
          state: v?.status === 'PUBLISHED' ? 'for_sale' : v?.status === 'SOLD' ? 'sold' : 'unavailable',
          id: show ? v.id : null,
          year: show ? v.year : null,
          make: show ? v.make : '',
          model: show ? v.model : '',
          trim: show ? v.trim : '',
          price: show ? v.price : null,
          mileage: show ? v.mileage : null,
          stockNumber: show ? v.stockNumber : '',
          thumbnail: !show ? '' : secret ? photos.get(v.id) || '' : v.images[0] || '',
          url: (v && !secret && urls.get(v.id)) || '',
        },
      };
    });
  }

  /** to the address the receiving dealership gets its website inquiries at, always from the platform's own mail account */
  private async notify(row: Row) {
    const v = row.vehicle!;
    const from = dealerView(row.fromDealer);
    const s = row.toDealer.settings;
    const to = s?.leadTo || s?.email || '';
    if (!to) return this.log.warn(`no e-mail for ${row.id}: ${row.toDealerId} has no e-mail address set`);
    const { origin, urls } = await this.leads.listingUrls(v.tenantId, [{ id: v.id, slug: v.seo?.slug || '' }]);
    const spec = vehicleSpecsOf(v);
    const image = v.images[0] || '';
    const photo = /^https?:\/\//i.test(image) ? image : image.startsWith('/uploads/') && origin ? `${origin}${image}?w=600` : '';
    const reply = row.fromDealer.settings?.leadTo || from.email;
    const mail = buildRecommendationEmail({
      fromName: from.name, fromPhone: from.phone, fromEmail: from.email,
      own: v.tenantId === row.toDealerId,
      title: spec.title, shortTitle: [v.year, v.make, v.model].filter(Boolean).join(' ') || spec.title,
      price: spec.price, mileage: spec.mileage, stock: spec.stock, message: row.message,
      photo, portalUrl: `${PORTAL_URL}/dealer/recommendations?id=${encodeURIComponent(row.id)}`, listingUrl: urls.get(v.id) || '',
    });
    const r = await this.mail.send({ to, subject: mail.subject, text: mail.text, html: mail.html, replyTo: isEmail(reply) ? reply : undefined, fromName: LEAD_FROM_NAME });
    if (!r.sent) this.log.error(`e-mail for ${row.id} to ${row.toDealerId} was not sent: ${r.error}`);
  }
}
