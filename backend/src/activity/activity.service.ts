import { HttpException, HttpStatus, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { TenantsService } from '../tenants/tenants.service.js';
import { clean, rateLimit } from '../common/util.js';
import { Prisma } from '../generated/prisma/client.js';
import {
  CLIENT_EVENTS, SESSION_GAP_MS, browserOf, clampInt, cleanCountry, dayRange, demandPoints, deviceModelOf, osOf, parseEventTypes, cleanVisitorId, deviceOf, isBot, summarize, timeline, validTimeZone, ymdIn,
  type ActivityRow, type ActivitySummary, type DayRange,
} from './activity.util.js';
import { scopeSql, scopeWhere, type DealerScopeList } from '../common/dealer-scope.js';
import { countGeoSource, lookupArea, type GeoSource } from './activity.geo.js';
import { DEVICE_WINDOW_DAYS, deviceKeyOf, deviceMaxVisitors, emailKey, phoneKey, type PlatformIdentity } from './activity.identity.js';

/** one event as the storefront tracker sends it */
export interface TrackEventInput {
  eventType?: string;
  type?: string;
  vehicleId?: string;
  vehicleTitle?: string;
  pagePath?: string;
  path?: string;
  scrollDepth?: number;
  durationSec?: number;
  /** GET_DIRECTIONS: map app + destination, e.g. "Google Maps · 123 Main St"; CLICK: what was clicked; SEARCH / FILTER … */
  detail?: string;
  /** when it happened in the visitor's browser (ms since 1970): events are sent in batches every ~9 s */
  ts?: number;
}

export interface TrackInput extends TrackEventInput {
  dealerSlug?: string;
  visitorId?: string;
  events?: TrackEventInput[];
}

/** request facts the controller passes on (nothing here blocks: no IP look-ups, only headers already present) */
export interface TrackMeta {
  host: string;
  ip: string;
  userAgent: string;
  city: string;
  region: string;
  /** ISO 3166 alpha-2 from CF-IPCountry / X-Vercel-IP-Country / GeoIP2 (empty = unknown) */
  country?: string;
  /** which edge proxy sent city / region / country: cf-header | vercel-header | nginx-geoip ('' = none) */
  geoSource?: string;
}

const EDGE_SOURCES = new Set<GeoSource>(['cf-header', 'vercel-header', 'nginx-geoip']);

const MAX_EVENTS = 50;
const HOST_TTL = 60_000;
/** visitor activity older than this is deleted every night (VISITOR_ACTIVITY_DAYS, default 180) */
const KEEP_DAYS = Math.max(7, Number(process.env.VISITOR_ACTIVITY_DAYS) || 180);

/** stream filter: ?days= → events of the last N days (empty = any time) */
const FEED_DAYS = [1, 7, 30, 90];

/**
 * Visitor Intelligence counts whole calendar days, 12:00 AM → 12:00 AM, in this time zone
 * (VISITOR_TIMEZONE, else PLATFORM_TIMEZONE, else America/New_York).
 */
const TZ = validTimeZone(process.env.VISITOR_TIMEZONE || process.env.PLATFORM_TIMEZONE || 'America/New_York');

/** platform list filters: range (today | yesterday | 7 | 30 | 90 | custom + from / to) and dealership */
export interface RangeQuery {
  tenantId?: string;
  range?: string;
  days?: string;
  from?: string;
  to?: string;
}

const n0 = (v: unknown) => Number(v) || 0;

/** Visitors list filters (see people()) */
export interface PeopleQuery extends RangeQuery {
  segment?: string;
  intent?: string;
  /** vdp | call | whatsapp | contact | directions | lead | browse */
  event?: string;
  /** linked | anonymous */
  lead?: string;
  /** "unknown" | "US" | "US|Texas" | "US|Texas|Dallas" */
  area?: string;
  /** old name of area (country code only) */
  country?: string;
  q?: string;
  page?: string;
  pageSize?: string;
}

const ROW_SELECT = {
  eventType: true, vehicleId: true, vehicleTitle: true, pagePath: true, scrollDepth: true, durationSec: true, deviceType: true, city: true, region: true, createdAt: true,
} as const;

@Injectable()
export class ActivityService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('VisitorActivity');
  /** host → dealership id (null = unknown site), kept a minute: the tracker calls often */
  private hosts = new Map<string, { at: number; id: string | null }>();
  private timer: NodeJS.Timeout | null = null;
  /**
   * Optional VisitorActivity columns (npx prisma db push, or the files in prisma/sql): detail (2026-12-03),
   * country (2026-12-10). Until one exists, events are stored and listed without it, so tracking never breaks on a
   * database that has not been updated yet. A "no" is checked again after 5 minutes.
   */
  private cols = new Map<string, { at: number; ok: Promise<boolean> }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenants: TenantsService,
  ) {}

  onModuleInit() {
    // once a day: forget visitor activity past the retention period (the table only grows otherwise)
    this.timer = setInterval(() => void this.prune(), 24 * 3600_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async prune() {
    try {
      const r = await this.prisma.visitorActivity.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - KEEP_DAYS * 86400_000) } } });
      if (r.count) this.log.log(`Removed ${r.count} visitor events older than ${KEEP_DAYS} days`);
    } catch (e) {
      this.log.warn(`Prune failed: ${(e as Error).message}`);
    }
  }

  private hasColumn(name: 'detail' | 'country' | 'deviceKey'): Promise<boolean> {
    const c = this.cols.get(name);
    if (c && Date.now() - c.at < 5 * 60_000) return c.ok;
    const ok = this.prisma
      .$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM information_schema.columns WHERE table_name = 'VisitorActivity' AND column_name = ${name}`
      .then((r) => (r[0]?.n ?? 0) > 0)
      .catch(() => false);
    this.cols.set(name, { at: Date.now(), ok });
    void ok.then((yes) => {
      if (yes) this.cols.set(name, { at: Infinity, ok });
    });
    return ok;
  }

  private hasDetail() {
    return this.hasColumn('detail');
  }

  /** the visitor's country in raw SQL (NULL until the column exists) */
  private async countryExpr(alias = 'a'): Promise<Prisma.Sql> {
    return (await this.hasColumn('country')) ? Prisma.raw(`${alias}."country"`) : Prisma.raw('NULL::text');
  }

  /** the dealership of a website host, or of the dealer slug the tracker sent (null = unknown / suspended: ignored) */
  private async tenantFor(host: string, slug: string): Promise<string | null> {
    const key = `${host}|${slug}`;
    const hit = this.hosts.get(key);
    if (hit && Date.now() - hit.at < HOST_TTL) return hit.id;
    let t = host ? await this.tenants.resolveHost(host).catch(() => null) : null;
    if (!t && slug && /^[a-z0-9][a-z0-9-]{1,39}$/.test(slug)) t = await this.prisma.tenant.findUnique({ where: { id: slug } });
    const id = t && t.status !== 'SUSPENDED' ? t.id : null;
    if (this.hosts.size > 2000) this.hosts.clear();
    this.hosts.set(key, { at: Date.now(), id });
    return id;
  }

  /** POST /public/track — single or batched events from the storefront tracker */
  async track(b: TrackInput, m: TrackMeta) {
    const visitorId = cleanVisitorId(b?.visitorId);
    if (!visitorId) return { ok: true, stored: 0 };
    const ua = clean(m.userAgent, 400);
    if (isBot(ua)) return { ok: true, stored: 0 };
    // no usable visitor IP: limited per visitor only (one shared "no IP" bucket would block real visitors together)
    if ((m.ip && !rateLimit(`track|ip|${m.ip}`, 300, 60)) || !rateLimit(`track|v|${visitorId}`, 120, 60)) {
      throw new HttpException('Too many events', HttpStatus.TOO_MANY_REQUESTS);
    }
    const tenantId = await this.tenantFor(clean(m.host, 253), clean(b.dealerSlug, 40).toLowerCase());
    if (!tenantId) return { ok: true, stored: 0 };

    const raw = Array.isArray(b.events) ? b.events : b.eventType || b.type ? [b] : [];
    const allowed = new Set<string>(CLIENT_EVENTS);
    const events = raw
      .slice(0, MAX_EVENTS)
      .map((e) => ({
        eventType: clean(e?.eventType || e?.type, 32).toUpperCase(),
        vehicleId: clean(e?.vehicleId, 120) || null,
        vehicleTitle: clean(e?.vehicleTitle, 160) || null,
        pagePath: clean(e?.pagePath || e?.path, 300) || null,
        scrollDepth: clampInt(e?.scrollDepth, 0, 100),
        durationSec: clampInt(e?.durationSec, 0, 6 * 3600),
        detail: clean(e?.detail, 200) || null,
        ts: Number(e?.ts) || 0,
      }))
      .filter((e) => allowed.has(e.eventType));
    if (!events.length) return { ok: true, stored: 0 };

    // vehicle id / slug / old id from the design → the vehicle's own id and its real title
    const refs = [...new Set(events.map((e) => e.vehicleId).filter((x): x is string => !!x))];
    const byRef = new Map<string, { id: string; title: string }>();
    if (refs.length) {
      const vs = await this.prisma.vehicle.findMany({
        where: { tenantId, OR: [{ id: { in: refs } }, { slug: { in: refs } }, { legacyId: { in: refs } }] },
        select: { id: true, slug: true, legacyId: true, title: true, year: true, make: true, model: true, trim: true },
      });
      for (const v of vs) {
        const title = v.title || [v.year, v.make, v.model, v.trim].filter(Boolean).join(' ');
        for (const k of [v.id, v.slug, v.legacyId]) if (k) byRef.set(k, { id: v.id, title });
      }
    }

    // a visitor who already sent an inquiry: new activity belongs to that lead straight away
    const lead = await this.prisma.lead.findFirst({ where: { tenantId, visitorId }, orderBy: { createdAt: 'desc' }, select: { id: true } });
    const device = deviceOf(ua);
    // area: the edge proxy's headers first (Cloudflare / Vercel / GeoIP2), else the offline IP lookup (the IP is not
    // stored). Nothing found = unknown (null), never a default country or city.
    let city = clean(m.city, 80) || null;
    let region = clean(m.region, 80) || null;
    let headerCountry = cleanCountry(m.country);
    let source: GeoSource = headerCountry || city ? (EDGE_SOURCES.has(m.geoSource as GeoSource) ? (m.geoSource as GeoSource) : 'cf-header') : 'none';
    let cityUncertain = false;
    if (!city || !headerCountry) {
      const g = lookupArea(m.ip);
      // the database only fills in what the proxy left empty, and only when both agree on the country
      if (g && (!headerCountry || headerCountry === g.country)) {
        if (!headerCountry) source = 'local-db';
        headerCountry ||= g.country;
        if (!city) {
          city = clean(g.city, 80) || null;
          region = region || clean(g.region, 80) || null;
          cityUncertain = !!g.cityUncertain;
        }
      }
    }
    countGeoSource(source, cityUncertain);
    const country = headerCountry;
    // platform-wide recognition (Platform Admin only): a keyed hash of address + browser, never the address itself
    const deviceKey = deviceKeyOf(m.ip, ua);
    const [withDetail, withCountry, withDevice] = await Promise.all([
      events.some((e) => e.detail) ? this.hasDetail() : false,
      country ? this.hasColumn('country') : false,
      deviceKey ? this.hasColumn('deviceKey') : false,
    ]);
    // the moment of each event: the browser's time (batches arrive every ~9 s), never in the future or over 2 hours
    // back (a wrong phone clock); without it the arrival time + 1 ms per event, so the order is always kept
    const now = Date.now();
    const data: Prisma.VisitorActivityCreateManyInput[] = events.map((e, i) => {
      const v = e.vehicleId ? byRef.get(e.vehicleId) : undefined;
      const at = e.ts > now - 2 * 3600_000 && e.ts < now + 60_000 ? Math.min(e.ts, now) : now - (events.length - 1 - i);
      return {
        createdAt: new Date(at),
        tenantId, visitorId, leadId: lead?.id ?? null, eventType: e.eventType,
        vehicleId: v?.id ?? e.vehicleId, vehicleTitle: v?.title || e.vehicleTitle,
        pagePath: e.pagePath, scrollDepth: e.scrollDepth, durationSec: e.durationSec,
        city, region, userAgent: ua || null, deviceType: device,
        ...(withDetail && e.detail ? { detail: e.detail } : {}),
        ...(withCountry ? { country } : {}),
        ...(withDevice ? { deviceKey } : {}),
      };
    });
    await this.prisma.visitorActivity.createMany({ data });
    return { ok: true, stored: data.length };
  }

  /**
   * A new inquiry from a known visitor: earlier anonymous activity of that visitor (same dealership) becomes part of
   * the lead, and the inquiry itself is added to the journey. Never throws (the inquiry is already saved).
   */
  async onLeadCreated(tenantId: string, leadId: string, visitorIdRaw: string, o: { pagePath?: string; vehicleId?: string | null; vehicleTitle?: string; userAgent?: string }) {
    const visitorId = cleanVisitorId(visitorIdRaw);
    if (!visitorId) return;
    try {
      await this.prisma.visitorActivity.updateMany({ where: { tenantId, visitorId, leadId: null }, data: { leadId } });
      const ua = clean(o.userAgent, 400);
      await this.prisma.visitorActivity.create({
        data: {
          tenantId, visitorId, leadId, eventType: 'LEAD_SUBMITTED',
          vehicleId: o.vehicleId || null, vehicleTitle: clean(o.vehicleTitle, 160) || null, pagePath: pathOf(o.pagePath),
          userAgent: ua || null, deviceType: ua ? deviceOf(ua) : null,
        },
      });
    } catch (e) {
      this.log.warn(`Could not link visitor activity to lead ${leadId}: ${(e as Error).message}`);
    }
  }

  /** every event of a lead: linked rows + any row of its visitor id */
  private async leadRows(tenantId: string, leadId: string, visitorId: string | null) {
    const or: Prisma.VisitorActivityWhereInput[] = [{ leadId }];
    if (visitorId) or.push({ visitorId });
    return this.prisma.visitorActivity.findMany({ where: { tenantId, OR: or }, orderBy: { createdAt: 'asc' }, take: 2000, select: ROW_SELECT });
  }

  /** GET /dealer/leads/:id/activity — only the dealership's own lead */
  async leadActivity(tenantId: string, leadId: string) {
    const lead = await this.prisma.lead.findFirst({ where: { id: leadId, tenantId }, select: { id: true, visitorId: true } });
    if (!lead) throw new NotFoundException('Inquiry not found');
    const rows = await this.leadRows(tenantId, lead.id, lead.visitorId);
    return { leadId: lead.id, visitorId: lead.visitorId, hasActivity: rows.length > 0, summary: summarize(rows), timeline: timeline(rows) };
  }

  /** short summaries for a page of leads (Leads list badges): leadId → summary (leads without activity are left out) */
  async summariesFor(tenantId: string, leads: { id: string; visitorId: string | null }[]): Promise<Record<string, ActivitySummary>> {
    const ids = leads.map((l) => l.id);
    const visitors = [...new Set(leads.map((l) => l.visitorId).filter((v): v is string => !!v))];
    if (!ids.length) return {};
    const rows = await this.prisma.visitorActivity.findMany({
      where: { tenantId, OR: [{ leadId: { in: ids } }, ...(visitors.length ? [{ visitorId: { in: visitors } }] : [])] },
      select: { ...ROW_SELECT, leadId: true, visitorId: true },
      take: 20000,
    });
    const byVisitor = new Map(leads.filter((l) => l.visitorId).map((l) => [l.visitorId!, l.id]));
    const groups = new Map<string, ActivityRow[]>();
    for (const r of rows) {
      const id = (r.leadId && ids.includes(r.leadId) ? r.leadId : null) || byVisitor.get(r.visitorId);
      if (!id) continue;
      (groups.get(id) || groups.set(id, []).get(id)!).push(r);
    }
    const out: Record<string, ActivitySummary> = {};
    for (const [id, list] of groups) out[id] = summarize(list);
    return out;
  }

  /* ───────────────────────── Platform Admin ───────────────────────── */

  /**
   * Stream filters. eventType: one type, a comma list ("WHATSAPP_CLICK,CALL_CLICK") or a group (CONTACT_CLICKS,
   * LEAD_FORMS); days: 1 | 7 | 30 | 90 = only the last N days (anything else = any time).
   */
  /**
   * Platform Admin: who each visitor is across ALL dealerships (activity.identity.ts). For every (dealership, visitor)
   * pair: the name / phone / e-mail and every dealership the person sent an inquiry to — from the visitor's own inquiry
   * on that site, the same device key on another dealer's site, or the same e-mail / phone on another inquiry.
   * scope: a dealership-limited login only sees leads of its own dealerships. Never used by the Dealership Portal.
   */
  private async platformIdentities(pairs: { tenantId: string; visitorId: string; leadId?: string | null }[], scope: DealerScopeList = null): Promise<Map<string, PlatformIdentity>> {
    const out = new Map<string, PlatformIdentity>();
    const uniq = [...new Map(pairs.map((p) => [`${p.tenantId}|${p.visitorId}`, p])).values()];
    if (!uniq.length || (scope !== null && !scope.length)) return out;
    const inScope = (t: string) => scope === null || scope.includes(t);
    type L = { id: string; name: string | null; phone: string | null; email: string | null; tenantId: string; createdAt: Date };
    const leads = new Map<string, L>();
    const keep = (l: L) => (inScope(l.tenantId) ? (leads.set(l.id, l), true) : false);
    const sel = { id: true, name: true, phone: true, email: true, tenantId: true, createdAt: true } as const;
    const pairSql = Prisma.join(uniq.map((p) => Prisma.sql`(${p.tenantId}, ${p.visitorId})`));

    // 1. the visitor's own inquiries on this site (the events point to them, or they carry this visitor id)
    const leadIds = [...new Set(uniq.map((p) => p.leadId).filter((x): x is string => !!x))];
    const own = await this.prisma.lead.findMany({
      where: { OR: [...(leadIds.length ? [{ id: { in: leadIds } }] : []), ...uniq.map((p) => ({ tenantId: p.tenantId, visitorId: p.visitorId }))] },
      orderBy: { createdAt: 'desc' },
      select: { ...sel, visitorId: true },
    });
    const ownOf = new Map<string, string[]>();
    for (const l of own) {
      if (!keep(l)) continue;
      for (const p of uniq) {
        if (p.tenantId === l.tenantId && (p.leadId === l.id || p.visitorId === l.visitorId)) {
          const k = `${p.tenantId}|${p.visitorId}`;
          (ownOf.get(k) || ownOf.set(k, []).get(k)!).push(l.id);
        }
      }
    }

    // 2. the same device on other dealer sites (shared networks — many visitor ids on one key — are ignored)
    const deviceOf = new Map<string, string[]>();
    if (await this.hasColumn('deviceKey')) {
      const since = new Date(Date.now() - DEVICE_WINDOW_DAYS * 86400_000);
      const keys = await this.prisma.$queryRaw<{ tenantId: string; visitorId: string; deviceKey: string }[]>`
        SELECT DISTINCT a."tenantId", a."visitorId", a."deviceKey" FROM "VisitorActivity" a
        WHERE (a."tenantId", a."visitorId") IN (${pairSql}) AND a."deviceKey" IS NOT NULL AND a."createdAt" >= ${since}`;
      const all = [...new Set(keys.map((k) => k.deviceKey))];
      if (all.length) {
        const matches = await this.prisma.$queryRaw<(L & { deviceKey: string })[]>`
          WITH good AS (
            SELECT a."deviceKey" FROM "VisitorActivity" a
            WHERE a."deviceKey" IN (${Prisma.join(all)}) AND a."createdAt" >= ${since}
            GROUP BY a."deviceKey"
            HAVING COUNT(DISTINCT (a."tenantId", a."visitorId")) <= ${deviceMaxVisitors()}
          )
          SELECT DISTINCT a."deviceKey", l."id", l."name", l."phone", l."email", l."tenantId", l."createdAt"
          FROM "VisitorActivity" a
          JOIN good g ON g."deviceKey" = a."deviceKey"
          JOIN "Lead" l ON l."tenantId" = a."tenantId" AND (l."id" = a."leadId" OR l."visitorId" = a."visitorId")
          WHERE a."createdAt" >= ${since}`;
        const leadsOfKey = new Map<string, string[]>();
        for (const m of matches) if (keep(m)) (leadsOfKey.get(m.deviceKey) || leadsOfKey.set(m.deviceKey, []).get(m.deviceKey)!).push(m.id);
        for (const k of keys) {
          const ids = leadsOfKey.get(k.deviceKey);
          if (!ids?.length) continue;
          const key = `${k.tenantId}|${k.visitorId}`;
          (deviceOf.get(key) || deviceOf.set(key, []).get(key)!).push(...ids);
        }
      }
    }

    // 3. inquiries at other dealerships with the same e-mail or phone as the ones found
    const found = [...leads.values()];
    const emails = [...new Set(found.map((l) => emailKey(l.email)).filter((e) => e.includes('@')))];
    const phones = [...new Set(found.map((l) => phoneKey(l.phone)).filter((p) => p.length >= 7))];
    const contactOf = new Map<string, string[]>(); // lead id → leads with the same contact details
    if (emails.length || phones.length) {
      const conds: Prisma.Sql[] = [];
      if (emails.length) conds.push(Prisma.sql`LOWER(TRIM(l."email")) IN (${Prisma.join(emails)})`);
      if (phones.length) conds.push(Prisma.sql`RIGHT(REGEXP_REPLACE(l."phone", '[^0-9]', '', 'g'), 10) IN (${Prisma.join(phones)})`);
      const same = await this.prisma.$queryRaw<L[]>`
        SELECT l."id", l."name", l."phone", l."email", l."tenantId", l."createdAt" FROM "Lead" l
        WHERE ${Prisma.join(conds, ' OR ')} ORDER BY l."createdAt" DESC LIMIT 2000`;
      for (const x of same) {
        if (!keep(x)) continue;
        for (const l of found) {
          if (l.id !== x.id && ((emailKey(l.email).includes('@') && emailKey(l.email) === emailKey(x.email)) || (phoneKey(l.phone).length >= 7 && phoneKey(l.phone) === phoneKey(x.phone)))) {
            (contactOf.get(l.id) || contactOf.set(l.id, []).get(l.id)!).push(x.id);
          }
        }
      }
    }

    const tenantIds = [...new Set([...leads.values()].map((l) => l.tenantId))];
    const tenants = tenantIds.length ? await this.prisma.tenant.findMany({ where: { id: { in: tenantIds } }, select: { id: true, name: true } }) : [];
    const tName = new Map(tenants.map((t) => [t.id, t.name]));
    for (const p of uniq) {
      const k = `${p.tenantId}|${p.visitorId}`;
      const mine = ownOf.get(k) || [];
      const device = deviceOf.get(k) || [];
      const base = [...mine, ...device];
      if (!base.length) continue;
      const ids = new Set(base);
      for (const id of base) for (const c of contactOf.get(id) || []) ids.add(c);
      const list = [...ids].map((id) => leads.get(id)!).filter(Boolean).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      // the name: the visitor's own inquiry on this site first, else the newest inquiry anywhere
      const main = (mine.length ? list.find((l) => mine.includes(l.id)) : null) || list.find((l) => l.name) || list[0];
      const dealers: { tenantId: string; name: string }[] = [];
      for (const l of list) if (!dealers.some((d) => d.tenantId === l.tenantId)) dealers.push({ tenantId: l.tenantId, name: tName.get(l.tenantId) || l.tenantId });
      out.set(k, {
        name: main?.name || main?.phone || main?.email || null,
        phone: main?.phone || null,
        email: main?.email || null,
        via: mine.length ? 'lead' : device.length ? 'device' : 'contact',
        dealers,
      });
    }
    return out;
  }

  private feedWhere(q: { tenantId?: string; eventType?: string; linked?: string; visitorId?: string; days?: string }, scope: DealerScopeList = null) {
    const where: Prisma.VisitorActivityWhereInput = { ...scopeWhere(scope) };
    if (q.tenantId) where.tenantId = clean(q.tenantId, 40);
    // one visitor's own stream (an unknown / malformed id matches nothing rather than everything)
    if (q.visitorId !== undefined && q.visitorId !== '') where.visitorId = cleanVisitorId(q.visitorId) || '__none__';
    const types = parseEventTypes(clean(q.eventType, 200));
    if (types.length === 1) where.eventType = types[0];
    else if (types.length > 1) where.eventType = { in: types };
    const days = Number(q.days);
    if (FEED_DAYS.includes(days)) where.createdAt = { gte: new Date(Date.now() - days * 86400_000) };
    if (q.linked === 'lead') where.leadId = { not: null };
    if (q.linked === 'anonymous') where.leadId = null;
    return where;
  }

  /** GET /platform/visitors/feed — live activity stream across all dealerships */
  async feed(q: { tenantId?: string; eventType?: string; linked?: string; visitorId?: string; days?: string; page?: string; pageSize?: string }, scope: DealerScopeList = null) {
    const page = Math.max(1, parseInt(q.page || '1', 10) || 1);
    const pageSize = Math.min(100, Math.max(5, parseInt(q.pageSize || '25', 10) || 25));
    const where = this.feedWhere(q, scope);
    const withDetail = await this.hasDetail();
    const [items, total] = await Promise.all([
      this.prisma.visitorActivity.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true, tenantId: true, visitorId: true, leadId: true, eventType: true, vehicleId: true, vehicleTitle: true, pagePath: true,
          scrollDepth: true, durationSec: true, city: true, region: true, deviceType: true, createdAt: true,
          ...(withDetail ? { detail: true } : {}),
          tenant: { select: { name: true } },
          lead: { select: { id: true, name: true } },
        },
      }),
      this.prisma.visitorActivity.count({ where }),
    ]);
    const ids = await this.platformIdentities(items.map((i) => ({ tenantId: i.tenantId, visitorId: i.visitorId, leadId: i.leadId })), scope);
    return { items: items.map((i) => ({ ...i, identity: ids.get(`${i.tenantId}|${i.visitorId}`) || null })), total, page, pageSize };
  }

  /**
   * GET /platform/visitors/list — the unique visitors of one dealership (tenantId) or of every dealership, most recently
   * active first, straight from VisitorActivity (not from the latest N events, so older visitors are never missed).
   * Each visitor: dealership, event count, first / last seen, device and the inquiry (lead) it is linked to, if any.
   * ?q= searches the visitor id and the linked lead's name / phone / email.
   */
  async visitors(q: { tenantId?: string; q?: string; limit?: string }, scope: DealerScopeList = null) {
    const tenantId = clean(q.tenantId, 40);
    const limit = Math.min(1000, Math.max(10, parseInt(q.limit || '500', 10) || 500));
    const term = clean(q.q, 80);
    const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const conds: Prisma.Sql[] = [];
    if (tenantId) conds.push(Prisma.sql`a."tenantId" = ${tenantId}`);
    // a dealership-limited Platform Admin login: only its dealerships
    if (scope !== null) conds.push(scope.length ? Prisma.sql`a."tenantId" IN (${Prisma.join(scope)})` : Prisma.sql`FALSE`);
    if (term)
      conds.push(Prisma.sql`(
        a."visitorId" ILIKE ${like}
        OR a."leadId" IN (SELECT l."id" FROM "Lead" l WHERE l."name" ILIKE ${like} OR l."phone" ILIKE ${like} OR l."email" ILIKE ${like})
        OR (a."tenantId", a."visitorId") IN (
          SELECT l."tenantId", l."visitorId" FROM "Lead" l
          WHERE l."visitorId" IS NOT NULL AND (l."name" ILIKE ${like} OR l."phone" ILIKE ${like} OR l."email" ILIKE ${like})
        )
      )`);
    const where = conds.length ? Prisma.sql`WHERE ${Prisma.join(conds, ' AND ')}` : Prisma.empty;

    const [rows, totals] = await Promise.all([
      this.prisma.$queryRaw<{ tenantId: string; visitorId: string; events: number; firstSeen: Date; lastSeen: Date; leadId: string | null; deviceType: string | null }[]>`
        SELECT a."tenantId", a."visitorId",
          COUNT(*)::int AS events,
          MIN(a."createdAt") AS "firstSeen",
          MAX(a."createdAt") AS "lastSeen",
          (ARRAY_AGG(a."leadId" ORDER BY a."createdAt" DESC) FILTER (WHERE a."leadId" IS NOT NULL))[1] AS "leadId",
          (ARRAY_AGG(a."deviceType" ORDER BY a."createdAt" DESC) FILTER (WHERE a."deviceType" IS NOT NULL))[1] AS "deviceType"
        FROM "VisitorActivity" a
        ${where}
        GROUP BY a."tenantId", a."visitorId"
        ORDER BY "lastSeen" DESC
        LIMIT ${limit}`,
      this.prisma.$queryRaw<{ total: number }[]>`
        SELECT COUNT(*)::int AS total FROM (SELECT 1 FROM "VisitorActivity" a ${where} GROUP BY a."tenantId", a."visitorId") v`,
    ]);

    // leads: the one the events point to, else an inquiry that carries this visitor id
    const leadIds = [...new Set(rows.map((r) => r.leadId).filter((x): x is string => !!x))];
    const unlinked = rows.filter((r) => !r.leadId);
    const [byId, byVisitor, tenants] = await Promise.all([
      leadIds.length ? this.prisma.lead.findMany({ where: { id: { in: leadIds } }, select: { id: true, name: true, phone: true, email: true } }) : [],
      unlinked.length
        ? this.prisma.lead.findMany({
            where: { visitorId: { in: [...new Set(unlinked.map((r) => r.visitorId))] }, tenantId: { in: [...new Set(unlinked.map((r) => r.tenantId))] } },
            orderBy: { createdAt: 'desc' },
            select: { id: true, name: true, phone: true, email: true, tenantId: true, visitorId: true },
          })
        : [],
      this.prisma.tenant.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.tenantId))] } }, select: { id: true, name: true } }),
    ]);
    const leadById = new Map(byId.map((l) => [l.id, l]));
    const leadByVisitor = new Map<string, (typeof byVisitor)[number]>();
    for (const l of byVisitor) if (!leadByVisitor.has(`${l.tenantId}|${l.visitorId}`)) leadByVisitor.set(`${l.tenantId}|${l.visitorId}`, l);
    const names = new Map(tenants.map((x) => [x.id, x.name]));
    const ids = await this.platformIdentities(rows, scope);

    return {
      total: totals[0]?.total ?? rows.length,
      items: rows.map((r) => {
        const l = (r.leadId && leadById.get(r.leadId)) || leadByVisitor.get(`${r.tenantId}|${r.visitorId}`) || null;
        return {
          tenantId: r.tenantId,
          dealerName: names.get(r.tenantId) || r.tenantId,
          visitorId: r.visitorId,
          events: r.events,
          firstSeen: r.firstSeen,
          lastSeen: r.lastSeen,
          deviceType: r.deviceType,
          lead: l ? { id: l.id, name: l.name, phone: l.phone, email: l.email } : null,
          identity: ids.get(`${r.tenantId}|${r.visitorId}`) || null,
        };
      }),
    };
  }

  /* ─────────────── Visitor Intelligence: calendar-day analytics (12:00 AM → 12:00 AM) ─────────────── */

  private range(q: RangeQuery): DayRange {
    return dayRange(q, TZ);
  }

  /** raw SQL: one dealership, or a limited login's dealerships (column of alias a) */
  private tenantCond(tenantId: string, scope: DealerScopeList, alias = 'a'): Prisma.Sql {
    return tenantId ? Prisma.sql`AND ${Prisma.raw(`${alias}."tenantId"`)} = ${tenantId}` : scopeSql(scope, `${alias}."tenantId"`);
  }

  /**
   * One row per visitor (dealership + visitor id) active in the period ("vis"), with its actions in the period and
   * its whole history up to the end of the period: a visitor is a REPEAT visitor once it has 2+ visits
   * (a visit ends after 30 minutes without activity), also when the first visit was before the period.
   * linked = matched to an inquiry (events linked to a lead, or a lead carrying this visitor id).
   * High intent = a call / WhatsApp click, an inquiry, a linked lead, or 3+ vehicle page views.
   */
  private visitorCte(r: DayRange, cond: Prisma.Sql, cc: Prisma.Sql): Prisma.Sql {
    return Prisma.sql`
      inr AS (
        SELECT a."tenantId", a."visitorId",
          COUNT(*)::int AS events,
          MAX(a."createdAt") AS "lastSeen",
          COUNT(*) FILTER (WHERE a."eventType" = 'VIEW_VDP')::int AS vdp,
          COUNT(DISTINCT a."vehicleId") FILTER (WHERE a."eventType" = 'VIEW_VDP')::int AS vehicles,
          COUNT(*) FILTER (WHERE a."eventType" = 'CALL_CLICK')::int AS calls,
          COUNT(*) FILTER (WHERE a."eventType" = 'WHATSAPP_CLICK')::int AS whatsapp,
          COUNT(*) FILTER (WHERE a."eventType" = 'GET_DIRECTIONS')::int AS directions,
          COUNT(*) FILTER (WHERE a."eventType" = 'FORM_START')::int AS forms,
          COUNT(*) FILTER (WHERE a."eventType" = 'LEAD_SUBMITTED')::int AS inquiries,
          (ARRAY_AGG(${cc} ORDER BY a."createdAt" DESC) FILTER (WHERE ${cc} IS NOT NULL))[1] AS country,
          (ARRAY_AGG(a."city" ORDER BY a."createdAt" DESC) FILTER (WHERE a."city" IS NOT NULL))[1] AS city,
          (ARRAY_AGG(a."region" ORDER BY a."createdAt" DESC) FILTER (WHERE a."region" IS NOT NULL))[1] AS region,
          (ARRAY_AGG(a."deviceType" ORDER BY a."createdAt" DESC) FILTER (WHERE a."deviceType" IS NOT NULL))[1] AS "deviceType",
          (ARRAY_AGG(a."leadId" ORDER BY a."createdAt" DESC) FILTER (WHERE a."leadId" IS NOT NULL))[1] AS "leadId"
        FROM "VisitorActivity" a
        WHERE a."createdAt" >= ${r.from} AND a."createdAt" < ${r.to} ${cond}
        GROUP BY a."tenantId", a."visitorId"
      ),
      hist AS (
        SELECT s."tenantId", s."visitorId", SUM(s.ns)::int AS sessions, MIN(s."createdAt") AS "firstSeen"
        FROM (
          SELECT a."tenantId", a."visitorId", a."createdAt",
            CASE WHEN LAG(a."createdAt") OVER w IS NULL OR a."createdAt" - LAG(a."createdAt") OVER w > INTERVAL '30 minutes' THEN 1 ELSE 0 END AS ns
          FROM "VisitorActivity" a
          JOIN inr i ON i."tenantId" = a."tenantId" AND i."visitorId" = a."visitorId"
          WHERE a."createdAt" < ${r.to}
          WINDOW w AS (PARTITION BY a."tenantId", a."visitorId" ORDER BY a."createdAt")
        ) s
        GROUP BY s."tenantId", s."visitorId"
      ),
      vis AS (
        SELECT x.*, (x.calls + x.whatsapp + x.inquiries > 0 OR x.linked OR x.vdp >= 3) AS "highIntent"
        FROM (
          SELECT i.*, h.sessions, h."firstSeen", (h.sessions >= 2) AS repeat,
            (i."leadId" IS NOT NULL OR EXISTS (SELECT 1 FROM "Lead" l WHERE l."tenantId" = i."tenantId" AND l."visitorId" = i."visitorId")) AS linked
          FROM inr i
          JOIN hist h ON h."tenantId" = i."tenantId" AND h."visitorId" = i."visitorId"
        ) x
      )`;
  }

  /**
   * GET /platform/visitors/overview — KPIs for "today" (12:00 AM → 12:00 AM) and the chosen period, the dealership
   * breakdown (with call clicks), top 5 vehicles, repeat vs new visitors and visitors by country.
   * ?range= today | yesterday | 7 | 30 | 90 | custom (&from=&to= YYYY-MM-DD) &tenantId=
   */
  async overview(q: RangeQuery, scope: DealerScopeList = null) {
    const r = this.range(q);
    const today = this.range({ range: 'today' });
    const tenantId = clean(q.tenantId, 40);
    const t = this.tenantCond(tenantId, scope);
    const lw: Prisma.LeadWhereInput = tenantId ? { tenantId } : scopeWhere(scope);
    const cc = await this.countryExpr();
    const cte = this.visitorCte(r, t, cc);

    const [totals, todayRow, perDealer, topVehicles, segments, repeatVehicles, leadsByDealer, identified, tenants] = await Promise.all([
      this.prisma.$queryRaw<{ visitors: number; events: number; vdp: number; whatsapp: number; calls: number; directions: number }[]>`
        SELECT COUNT(DISTINCT (a."tenantId", a."visitorId"))::int AS visitors, COUNT(*)::int AS events,
          COUNT(*) FILTER (WHERE a."eventType" = 'VIEW_VDP')::int AS vdp,
          COUNT(*) FILTER (WHERE a."eventType" = 'WHATSAPP_CLICK')::int AS whatsapp,
          COUNT(*) FILTER (WHERE a."eventType" = 'CALL_CLICK')::int AS calls,
          COUNT(*) FILTER (WHERE a."eventType" = 'GET_DIRECTIONS')::int AS directions
        FROM "VisitorActivity" a
        WHERE a."createdAt" >= ${r.from} AND a."createdAt" < ${r.to} ${t}`,
      this.prisma.$queryRaw<{ visitors: number; events: number }[]>`
        SELECT COUNT(DISTINCT (a."tenantId", a."visitorId"))::int AS visitors, COUNT(*)::int AS events
        FROM "VisitorActivity" a
        WHERE a."createdAt" >= ${today.from} AND a."createdAt" < ${today.to} ${t}`,
      this.prisma.$queryRaw<{ tenantId: string; visitors: number; vdp: number; calls: number; whatsapp: number; directions: number; lastActive: Date }[]>`
        SELECT a."tenantId",
          COUNT(DISTINCT a."visitorId")::int AS visitors,
          COUNT(*) FILTER (WHERE a."eventType" = 'VIEW_VDP')::int AS vdp,
          COUNT(*) FILTER (WHERE a."eventType" = 'CALL_CLICK')::int AS calls,
          COUNT(*) FILTER (WHERE a."eventType" = 'WHATSAPP_CLICK')::int AS whatsapp,
          COUNT(*) FILTER (WHERE a."eventType" = 'GET_DIRECTIONS')::int AS directions,
          MAX(a."createdAt") AS "lastActive"
        FROM "VisitorActivity" a
        WHERE a."createdAt" >= ${r.from} AND a."createdAt" < ${r.to} ${t}
        GROUP BY a."tenantId"`,
      this.prisma.$queryRaw<{ tenantId: string; vehicleId: string; title: string | null; views: number; visitors: number }[]>`
        SELECT a."tenantId", a."vehicleId", MAX(a."vehicleTitle") AS title, COUNT(*)::int AS views, COUNT(DISTINCT a."visitorId")::int AS visitors
        FROM "VisitorActivity" a
        WHERE a."eventType" = 'VIEW_VDP' AND a."vehicleId" IS NOT NULL AND a."createdAt" >= ${r.from} AND a."createdAt" < ${r.to} ${t}
        GROUP BY a."tenantId", a."vehicleId"
        ORDER BY views DESC, visitors DESC
        LIMIT 5`,
      this.prisma.$queryRaw<{ tenantId: string; country: string; region: string; city: string; repeat: boolean; highIntent: boolean; linked: boolean; n: number; vdp: number }[]>`
        WITH ${cte}
        SELECT v."tenantId", COALESCE(v.country, '') AS country, COALESCE(v.region, '') AS region, COALESCE(v.city, '') AS city,
          v.repeat, v."highIntent", v.linked, COUNT(*)::int AS n, SUM(v.vdp)::int AS vdp
        FROM vis v
        GROUP BY 1, 2, 3, 4, 5, 6, 7`,
      this.prisma.$queryRaw<{ tenantId: string; vehicleId: string; title: string | null; visitors: number; views: number }[]>`
        WITH ${cte}
        SELECT a."tenantId", a."vehicleId", MAX(a."vehicleTitle") AS title, COUNT(DISTINCT a."visitorId")::int AS visitors, COUNT(*)::int AS views
        FROM "VisitorActivity" a
        JOIN vis v ON v."tenantId" = a."tenantId" AND v."visitorId" = a."visitorId" AND v.repeat
        WHERE a."eventType" = 'VIEW_VDP' AND a."vehicleId" IS NOT NULL AND a."createdAt" >= ${r.from} AND a."createdAt" < ${r.to}
        GROUP BY a."tenantId", a."vehicleId"
        ORDER BY visitors DESC, views DESC
        LIMIT 5`,
      this.prisma.lead.groupBy({ by: ['tenantId'], where: { ...lw, createdAt: { gte: r.from, lt: r.to } }, _count: { _all: true } }),
      this.prisma.lead.groupBy({ by: ['tenantId'], where: { ...lw, createdAt: { gte: r.from, lt: r.to }, visitorId: { not: null } }, _count: { _all: true } }),
      this.prisma.tenant.findMany({ where: scope === null ? {} : { id: { in: scope } }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    ]);

    const tot = totals[0] || { visitors: 0, events: 0, vdp: 0, whatsapp: 0, calls: 0, directions: 0 };
    const names = new Map(tenants.map((x) => [x.id, x.name]));
    const leadsOf = new Map(leadsByDealer.map((x) => [x.tenantId, x._count._all]));
    const idOf = new Map(identified.map((x) => [x.tenantId, x._count._all]));
    const identifiedLeads = [...idOf.values()].reduce((a, b) => a + b, 0);
    const allLeads = [...leadsOf.values()].reduce((a, b) => a + b, 0);
    const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : 0);

    // repeat / new / high intent and countries, from the per-visitor groups
    let repeat = 0, highIntent = 0, linked = 0, seg = 0;
    const repeatByDealer = new Map<string, number>();
    // country → region → city (a visitor counts once, at its latest area)
    type Node = { visitors: number; vdp: number; kids: Map<string, Node> };
    const tree = new Map<string, Node>();
    const node = (m: Map<string, Node>, k: string) => m.get(k) || m.set(k, { visitors: 0, vdp: 0, kids: new Map() }).get(k)!;
    for (const g of segments) {
      const n = n0(g.n);
      const vdp = n0(g.vdp);
      seg += n;
      if (g.repeat) {
        repeat += n;
        repeatByDealer.set(g.tenantId, (repeatByDealer.get(g.tenantId) || 0) + n);
      }
      if (g.highIntent) highIntent += n;
      if (g.linked) linked += n;
      for (const x of [node(tree, g.country), node(node(tree, g.country).kids, g.region), node(node(node(tree, g.country).kids, g.region).kids, g.city)]) {
        x.visitors += n;
        x.vdp += vdp;
      }
    }
    const byVisitors = <T extends { visitors: number }>(a: T, b: T) => b.visitors - a.visitors;
    const areaTree = [...tree]
      .map(([code, c]) => ({
        code,
        visitors: c.visitors,
        vdpViews: c.vdp,
        pct: pct(c.visitors, seg),
        regions: [...c.kids]
          .map(([name, r]) => ({ name, visitors: r.visitors, vdpViews: r.vdp, cities: [...r.kids].map(([city, x]) => ({ name: city, visitors: x.visitors, vdpViews: x.vdp })).sort(byVisitors) }))
          .sort(byVisitors),
      }))
      .sort(byVisitors);
    const cities = areaTree
      .flatMap((c) => c.regions.flatMap((r) => r.cities.map((x) => ({ country: c.code, region: r.name, city: x.name, visitors: x.visitors, vdpViews: x.vdpViews, pct: pct(x.visitors, seg) }))))
      .sort(byVisitors);

    const seen = new Set(perDealer.map((d) => d.tenantId));
    const dealers = [
      ...perDealer.map((d) => ({
        tenantId: d.tenantId, dealerSlug: d.tenantId, name: names.get(d.tenantId) || d.tenantId,
        visitors: d.visitors, repeatVisitors: repeatByDealer.get(d.tenantId) || 0, vdpViews: d.vdp, callClicks: d.calls, whatsappClicks: d.whatsapp,
        directionsClicks: d.directions, leads: leadsOf.get(d.tenantId) || 0, identifiedLeads: idOf.get(d.tenantId) || 0,
        conversion: pct(idOf.get(d.tenantId) || 0, d.visitors), lastActive: d.lastActive as Date | null,
      })),
      // dealerships with inquiries but no tracked visits in the period (e.g. tracker not live yet)
      ...[...leadsOf.keys()].filter((id) => !seen.has(id)).map((id) => ({
        tenantId: id, dealerSlug: id, name: names.get(id) || id, visitors: 0, repeatVisitors: 0, vdpViews: 0, callClicks: 0, whatsappClicks: 0,
        directionsClicks: 0, leads: leadsOf.get(id) || 0, identifiedLeads: idOf.get(id) || 0, conversion: 0, lastActive: null as Date | null,
      })),
    ].sort((a, b) => b.visitors - a.visitors || b.leads - a.leads);

    const withName = <T extends { tenantId: string }>(x: T) => ({ ...x, dealerName: names.get(x.tenantId) || x.tenantId });
    return {
      range: { key: r.key, from: r.fromYmd, to: r.toYmd, days: r.days, timeZone: r.timeZone },
      today: { date: today.fromYmd, timeZone: today.timeZone },
      tenantId: tenantId || null,
      kpis: {
        today: { visitors: todayRow[0]?.visitors ?? 0, events: todayRow[0]?.events ?? 0 },
        visitors: tot.visitors,
        events: tot.events,
        repeatVisitors: repeat,
        newVisitors: Math.max(0, seg - repeat),
        repeatPct: pct(repeat, seg),
        highIntent,
        linkedVisitors: linked,
        vdpViews: tot.vdp,
        whatsappClicks: tot.whatsapp,
        callClicks: tot.calls,
        directionsClicks: tot.directions,
        leads: allLeads,
        identifiedLeads,
        conversionRate: pct(identifiedLeads, tot.visitors),
      },
      dealers,
      topVehicles: topVehicles.map(withName),
      repeat: {
        visitors: repeat,
        pct: pct(repeat, seg),
        topVehicles: repeatVehicles.map(withName),
        dealers: [...repeatByDealer].map(([id, n]) => ({ tenantId: id, name: names.get(id) || id, visitors: n })).sort((a, b) => b.visitors - a.visitors),
      },
      areas: {
        /** false until locations come in (country column + proxy headers or the IP lookup) */
        tracked: areaTree.some((c) => !!c.code),
        countries: areaTree,
        /** every city / region / country combination, most visitors first */
        cities,
      },
      dealerships: tenants.map((x) => ({ id: x.id, name: x.name })),
    };
  }

  /**
   * GET /platform/visitors/people — each visitor of the period ONCE (instead of every raw event), most recently active
   * first: dealership, country, new / repeat, vehicles viewed, calls / WhatsApp / directions / inquiries, linked lead.
   * Filters: segment=all|repeat|new, intent=high, country=US|unknown, q= (vehicle, VIN, stock #, visitor id, lead name /
   * phone / email, city), page / pageSize. counts = the pill numbers for the period + dealership.
   */
  async people(q: PeopleQuery, scope: DealerScopeList = null) {
    const r = this.range(q);
    const tenantId = clean(q.tenantId, 40);
    const page = Math.max(1, parseInt(q.page || '1', 10) || 1);
    const pageSize = Math.min(100, Math.max(5, parseInt(q.pageSize || '20', 10) || 20));
    const cc = await this.countryExpr();
    const cte = this.visitorCte(r, this.tenantCond(tenantId, scope), cc);

    const f: Prisma.Sql[] = [];
    if (q.segment === 'repeat') f.push(Prisma.sql`v.repeat`);
    if (q.segment === 'new') f.push(Prisma.sql`NOT v.repeat`);
    if (q.intent === 'high') f.push(Prisma.sql`v."highIntent"`);
    // area: "unknown" | "US" | "US|Texas" | "US|Texas|Dallas" (empty parts = unknown region / city)
    const area = String(q.area ?? q.country ?? '');
    if (area === 'unknown') f.push(Prisma.sql`v.country IS NULL`);
    else if (area) {
      const [cRaw, rRaw, cityRaw] = area.split('|');
      const c = cleanCountry(cRaw);
      if (c) {
        f.push(Prisma.sql`v.country = ${c}`);
        if (rRaw !== undefined) f.push(Prisma.sql`COALESCE(v.region, '') = ${clean(rRaw, 80)}`);
        if (cityRaw !== undefined) f.push(Prisma.sql`COALESCE(v.city, '') = ${clean(cityRaw, 80)}`);
      }
    }
    // what they did in the period
    const ev: Record<string, Prisma.Sql> = {
      vdp: Prisma.sql`v.vdp > 0`,
      call: Prisma.sql`v.calls > 0`,
      whatsapp: Prisma.sql`v.whatsapp > 0`,
      contact: Prisma.sql`v.calls + v.whatsapp > 0`,
      directions: Prisma.sql`v.directions > 0`,
      lead: Prisma.sql`v.forms + v.inquiries > 0`,
      browse: Prisma.sql`v.vdp + v.calls + v.whatsapp + v.directions + v.forms + v.inquiries = 0`,
    };
    if (q.event && ev[q.event]) f.push(ev[q.event]);
    if (q.lead === 'linked') f.push(Prisma.sql`v.linked`);
    if (q.lead === 'anonymous') f.push(Prisma.sql`NOT v.linked`);
    const term = clean(q.q, 80);
    if (term) {
      const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      f.push(Prisma.sql`(
        v."visitorId" ILIKE ${like}
        OR v.city ILIKE ${like} OR v.region ILIKE ${like}
        OR EXISTS (
          SELECT 1 FROM "VisitorActivity" b LEFT JOIN "Vehicle" vh ON vh."id" = b."vehicleId"
          WHERE b."tenantId" = v."tenantId" AND b."visitorId" = v."visitorId" AND b."vehicleId" IS NOT NULL
            AND b."createdAt" >= ${r.from} AND b."createdAt" < ${r.to}
            AND (b."vehicleTitle" ILIKE ${like} OR vh."vin" ILIKE ${like} OR vh."stockNumber" ILIKE ${like})
        )
        OR EXISTS (
          SELECT 1 FROM "Lead" l
          WHERE l."tenantId" = v."tenantId" AND (l."id" = v."leadId" OR l."visitorId" = v."visitorId")
            AND (l."name" ILIKE ${like} OR l."phone" ILIKE ${like} OR l."email" ILIKE ${like})
        )
      )`);
    }
    const where = f.length ? Prisma.sql`WHERE ${Prisma.join(f, ' AND ')}` : Prisma.empty;

    type Row = {
      tenantId: string; visitorId: string; events: number; lastSeen: Date; firstSeen: Date; vdp: number; vehicles: number; calls: number; whatsapp: number;
      directions: number; forms: number; inquiries: number; country: string | null; city: string | null; region: string | null; deviceType: string | null;
      leadId: string | null; sessions: number; repeat: boolean; linked: boolean; highIntent: boolean; total: number;
    };
    const [rows, counts] = await Promise.all([
      this.prisma.$queryRaw<Row[]>`
        WITH ${cte}
        SELECT v.*, COUNT(*) OVER ()::int AS total
        FROM vis v
        ${where}
        ORDER BY v."lastSeen" DESC, v."visitorId"
        LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      this.prisma.$queryRaw<{ all: number; repeat: number; highIntent: number; linked: number }[]>`
        WITH ${cte}
        SELECT COUNT(*)::int AS "all", COUNT(*) FILTER (WHERE v.repeat)::int AS repeat, COUNT(*) FILTER (WHERE v."highIntent")::int AS "highIntent",
          COUNT(*) FILTER (WHERE v.linked)::int AS linked
        FROM vis v`,
    ]);

    const c = counts[0] || { all: 0, repeat: 0, highIntent: 0, linked: 0 };
    const base = {
      range: { key: r.key, from: r.fromYmd, to: r.toYmd, days: r.days, timeZone: r.timeZone },
      counts: { all: c.all, repeat: c.repeat, new: c.all - c.repeat, highIntent: c.highIntent, linked: c.linked, anonymous: c.all - c.linked },
      page,
      pageSize,
    };
    if (!rows.length) return { ...base, total: 0, items: [] };

    // vehicles each visitor viewed in the period (latest first), leads and dealership names
    const pairs = Prisma.join(rows.map((x) => Prisma.sql`(${x.tenantId}, ${x.visitorId})`));
    const leadIds = [...new Set(rows.map((x) => x.leadId).filter((x): x is string => !!x))];
    const unlinked = rows.filter((x) => !x.leadId);
    const [viewed, byId, byVisitor, tenants] = await Promise.all([
      this.prisma.$queryRaw<{ tenantId: string; visitorId: string; vehicleId: string; title: string | null; views: number; last: Date }[]>`
        SELECT a."tenantId", a."visitorId", a."vehicleId", MAX(a."vehicleTitle") AS title, COUNT(*)::int AS views, MAX(a."createdAt") AS last
        FROM "VisitorActivity" a
        WHERE (a."tenantId", a."visitorId") IN (${pairs}) AND a."eventType" = 'VIEW_VDP' AND a."vehicleId" IS NOT NULL
          AND a."createdAt" >= ${r.from} AND a."createdAt" < ${r.to}
        GROUP BY a."tenantId", a."visitorId", a."vehicleId"
        ORDER BY last DESC`,
      leadIds.length ? this.prisma.lead.findMany({ where: { id: { in: leadIds } }, select: { id: true, name: true, phone: true, email: true } }) : [],
      unlinked.length
        ? this.prisma.lead.findMany({
            where: { visitorId: { in: [...new Set(unlinked.map((x) => x.visitorId))] }, tenantId: { in: [...new Set(unlinked.map((x) => x.tenantId))] } },
            orderBy: { createdAt: 'desc' },
            select: { id: true, name: true, phone: true, email: true, tenantId: true, visitorId: true },
          })
        : [],
      this.prisma.tenant.findMany({ where: { id: { in: [...new Set(rows.map((x) => x.tenantId))] } }, select: { id: true, name: true } }),
    ]);
    const vehicleIds = [...new Set(viewed.map((x) => x.vehicleId))];
    const vehicles = vehicleIds.length
      ? await this.prisma.vehicle.findMany({ where: { id: { in: vehicleIds } }, select: { id: true, images: true, price: true, status: true } })
      : [];
    const vById = new Map(vehicles.map((x) => [x.id, x]));
    const viewedBy = new Map<string, typeof viewed>();
    for (const x of viewed) {
      const k = `${x.tenantId}|${x.visitorId}`;
      (viewedBy.get(k) || viewedBy.set(k, []).get(k)!).push(x);
    }
    const leadById = new Map(byId.map((l) => [l.id, l]));
    const leadByVisitor = new Map<string, (typeof byVisitor)[number]>();
    for (const l of byVisitor) if (!leadByVisitor.has(`${l.tenantId}|${l.visitorId}`)) leadByVisitor.set(`${l.tenantId}|${l.visitorId}`, l);
    const names = new Map(tenants.map((x) => [x.id, x.name]));
    const ids = await this.platformIdentities(rows, scope);

    return {
      ...base,
      total: rows[0].total,
      items: rows.map((x) => {
        const k = `${x.tenantId}|${x.visitorId}`;
        const l = (x.leadId && leadById.get(x.leadId)) || leadByVisitor.get(k) || null;
        return {
          tenantId: x.tenantId,
          dealerName: names.get(x.tenantId) || x.tenantId,
          visitorId: x.visitorId,
          country: x.country,
          city: x.city,
          region: x.region,
          device: x.deviceType,
          firstSeen: x.firstSeen,
          lastSeen: x.lastSeen,
          sessions: x.sessions,
          repeat: x.repeat,
          linked: x.linked || !!l,
          highIntent: x.highIntent,
          events: x.events,
          vdpViews: x.vdp,
          vehiclesViewed: x.vehicles,
          calls: x.calls,
          whatsapp: x.whatsapp,
          directions: x.directions,
          forms: x.forms,
          inquiries: x.inquiries,
          lead: l ? { id: l.id, name: l.name, phone: l.phone, email: l.email } : null,
          /** who this is across all dealerships (Platform Admin): name + "Lead by …" dealerships */
          identity: ids.get(k) || null,
          vehicles: (viewedBy.get(k) || []).slice(0, 6).map((v) => {
            const d = vById.get(v.vehicleId);
            return { id: v.vehicleId, title: v.title, views: v.views, image: d?.images?.[0] || null, price: d?.price != null ? Number(d.price) : null, status: d?.status || null };
          }),
        };
      }),
    };
  }

  /**
   * GET /platform/visitors/journey?tenantId=&visitorId= — one visitor's COMPLETE record for the Platform Admin popup:
   *  · events: every recorded event, oldest first, nothing merged or left out (page views, vehicle views, scroll depth,
   *    time spent, every click with what was clicked, photo views, searches, filters, forms, calls, WhatsApp, e-mail,
   *    directions, the inquiry), each with its visit number (a visit ends after 30 minutes without activity)
   *  · profile: device, browser, OS, phone model, referrer (where the first visit came from), area, first / last seen
   *  · summary (counts, intent score) and the short timeline the dealer portal also uses
   * The visitor's IP address is never stored, so it is not shown.
   */
  async journey(q: { tenantId?: string; visitorId?: string }, scope: DealerScopeList = null) {
    const tenantId = clean(q.tenantId, 40);
    const visitorId = cleanVisitorId(q.visitorId);
    if (!tenantId || !visitorId || (scope !== null && !scope.includes(tenantId))) throw new NotFoundException('Visitor not found');
    const [withCountry, withDetail] = await Promise.all([this.hasColumn('country'), this.hasColumn('detail')]);
    type Row = ActivityRow & { id: string; leadId: string | null; userAgent: string | null; country?: string | null };
    // the newest 5000 events, oldest first (a visitor almost never has more)
    const rows = ((await this.prisma.visitorActivity.findMany({
      where: { tenantId, visitorId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 5000,
      select: {
        ...ROW_SELECT, id: true, leadId: true, userAgent: true,
        ...(withCountry ? { country: true } : {}),
        ...(withDetail ? { detail: true } : {}),
      },
    })) as Row[]).reverse();
    if (!rows.length) throw new NotFoundException('Visitor not found');
    const leadId = [...rows].reverse().find((x) => x.leadId)?.leadId || null;
    const [lead, tenant, ids] = await Promise.all([
      leadId
        ? this.prisma.lead.findUnique({ where: { id: leadId }, select: { id: true, name: true, phone: true, email: true } })
        : this.prisma.lead.findFirst({ where: { tenantId, visitorId }, orderBy: { createdAt: 'desc' }, select: { id: true, name: true, phone: true, email: true } }),
      this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true } }),
      this.platformIdentities([{ tenantId, visitorId, leadId }], scope),
    ]);
    const latest = <K extends keyof Row>(k: K) => [...rows].reverse().map((x) => x[k]).find((x) => x !== null && x !== undefined && x !== '') ?? null;
    const ua = String(latest('userAgent') || '');
    // where the visit came from: the tracker writes "Referrer: <address>" on the first page view of a page load
    const ref = rows.find((r) => /^Referrer: /.test(String(r.detail || '')))?.detail?.slice('Referrer: '.length) || null;

    let visit = 0;
    let last = 0;
    const events = rows.map((r) => {
      const t = r.createdAt.getTime();
      if (!last || t - last > SESSION_GAP_MS) visit++;
      last = t;
      return {
        id: r.id, at: r.createdAt.toISOString(), visit, type: r.eventType, pagePath: r.pagePath ?? null,
        vehicleId: r.vehicleId, vehicleTitle: r.vehicleTitle ?? null, scrollDepth: r.scrollDepth, durationSec: r.durationSec,
        detail: r.detail ?? null, device: r.deviceType ?? null,
      };
    });
    const country = (latest('country') as string | null) || null;
    return {
      tenantId,
      dealerName: tenant?.name || tenantId,
      visitorId,
      country,
      lead,
      identity: ids.get(`${tenantId}|${visitorId}`) || null,
      profile: {
        device: latest('deviceType'),
        model: deviceModelOf(ua) || null,
        browser: browserOf(ua) || null,
        os: osOf(ua) || null,
        userAgent: ua || null,
        referrer: ref,
        city: latest('city'),
        region: latest('region'),
        country,
        firstSeen: rows[0].createdAt.toISOString(),
        lastSeen: rows[rows.length - 1].createdAt.toISOString(),
        visits: visit,
        events: rows.length,
        /** 5000 = only the newest 5000 events are shown (very rare) */
        truncated: rows.length >= 5000,
      },
      summary: summarize(rows),
      timeline: timeline(rows),
      events,
    };
  }

  /**
   * GET /platform/visitors/top-vehicles — buyer demand per vehicle for the period: page views, unique visitors,
   * visitors who came back to it (views 30+ minutes apart), call / WhatsApp / directions clicks on it, inquiries,
   * and a 0–100 demand score (demandPoints, relative to the best vehicle). ?tenantId= &range… &q= (title / VIN / stock #)
   */
  async topVehicles(q: RangeQuery & { q?: string; limit?: string }, scope: DealerScopeList = null) {
    const r = this.range(q);
    const tenantId = clean(q.tenantId, 40);
    const limit = Math.min(500, Math.max(5, parseInt(q.limit || '200', 10) || 200));
    const t = this.tenantCond(tenantId, scope);
    const lw: Prisma.LeadWhereInput = tenantId ? { tenantId } : scopeWhere(scope);

    const cc = await this.countryExpr();
    const [rows, leads, tenants, people, areaRows] = await Promise.all([
      this.prisma.$queryRaw<{ tenantId: string; vehicleId: string; title: string | null; views: number; visitors: number; calls: number; whatsapp: number; directions: number; inquiries: number; repeatViewers: number; lastViewed: Date }[]>`
        WITH ev AS (
          SELECT a."tenantId", a."vehicleId", a."visitorId", a."eventType", a."vehicleTitle", a."createdAt"
          FROM "VisitorActivity" a
          WHERE a."vehicleId" IS NOT NULL AND a."createdAt" >= ${r.from} AND a."createdAt" < ${r.to} ${t}
        ),
        rv AS (
          SELECT x."tenantId", x."vehicleId", COUNT(*)::int AS n
          FROM (
            SELECT e."tenantId", e."vehicleId", e."visitorId"
            FROM ev e WHERE e."eventType" = 'VIEW_VDP'
            GROUP BY 1, 2, 3
            HAVING MAX(e."createdAt") - MIN(e."createdAt") > INTERVAL '30 minutes'
          ) x
          GROUP BY 1, 2
        )
        SELECT e."tenantId", e."vehicleId", MAX(e."vehicleTitle") AS title,
          COUNT(*) FILTER (WHERE e."eventType" = 'VIEW_VDP')::int AS views,
          COUNT(DISTINCT e."visitorId") FILTER (WHERE e."eventType" = 'VIEW_VDP')::int AS visitors,
          COUNT(*) FILTER (WHERE e."eventType" = 'CALL_CLICK')::int AS calls,
          COUNT(*) FILTER (WHERE e."eventType" = 'WHATSAPP_CLICK')::int AS whatsapp,
          COUNT(*) FILTER (WHERE e."eventType" = 'GET_DIRECTIONS')::int AS directions,
          COUNT(*) FILTER (WHERE e."eventType" = 'LEAD_SUBMITTED')::int AS inquiries,
          COALESCE(MAX(rv.n), 0)::int AS "repeatViewers",
          MAX(e."createdAt") FILTER (WHERE e."eventType" = 'VIEW_VDP') AS "lastViewed"
        FROM ev e
        LEFT JOIN rv ON rv."tenantId" = e."tenantId" AND rv."vehicleId" = e."vehicleId"
        GROUP BY e."tenantId", e."vehicleId"
        HAVING COUNT(*) FILTER (WHERE e."eventType" = 'VIEW_VDP') > 0`,
      this.prisma.lead.groupBy({ by: ['vehicleId'], where: { ...lw, vehicleId: { not: null }, createdAt: { gte: r.from, lt: r.to } }, _count: { _all: true } }),
      this.prisma.tenant.findMany({ where: scope === null ? {} : { id: { in: scope } }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
      // people who viewed at least one vehicle (each counted once, however many cars they viewed)
      this.prisma.$queryRaw<{ n: number }[]>`
        SELECT COUNT(DISTINCT (a."tenantId", a."visitorId"))::int AS n
        FROM "VisitorActivity" a
        WHERE a."eventType" = 'VIEW_VDP' AND a."vehicleId" IS NOT NULL AND a."createdAt" >= ${r.from} AND a."createdAt" < ${r.to} ${t}`,
      // where each vehicle's viewers are (area of the view)
      this.prisma.$queryRaw<{ tenantId: string; vehicleId: string; country: string; region: string; city: string; visitors: number }[]>`
        SELECT a."tenantId", a."vehicleId", COALESCE(${cc}, '') AS country, COALESCE(a."region", '') AS region, COALESCE(a."city", '') AS city,
          COUNT(DISTINCT a."visitorId")::int AS visitors
        FROM "VisitorActivity" a
        WHERE a."eventType" = 'VIEW_VDP' AND a."vehicleId" IS NOT NULL AND a."createdAt" >= ${r.from} AND a."createdAt" < ${r.to} ${t}
        GROUP BY 1, 2, 3, 4, 5`,
    ]);
    const areasOf = new Map<string, { country: string; region: string; city: string; visitors: number }[]>();
    for (const a of areaRows) {
      const k = `${a.tenantId}|${a.vehicleId}`;
      (areasOf.get(k) || areasOf.set(k, []).get(k)!).push(a);
    }

    const ids = [...new Set(rows.map((x) => x.vehicleId))];
    const vehicles = ids.length
      ? await this.prisma.vehicle.findMany({
          where: { id: { in: ids } },
          select: { id: true, tenantId: true, slug: true, title: true, year: true, make: true, model: true, trim: true, stockNumber: true, vin: true, price: true, mileage: true, status: true, images: true },
        })
      : [];
    const vById = new Map(vehicles.map((x) => [x.id, x]));
    const leadsOf = new Map(leads.map((x) => [x.vehicleId as string, x._count._all]));
    const names = new Map(tenants.map((x) => [x.id, x.name]));

    const term = clean(q.q, 80).toLowerCase();
    let items = rows.map((x) => {
      const v = vById.get(x.vehicleId);
      const leads = Math.max(leadsOf.get(x.vehicleId) || 0, x.inquiries);
      const name = v ? [v.year, v.make, v.model].filter(Boolean).join(' ') : '';
      return {
        tenantId: x.tenantId,
        dealerName: names.get(x.tenantId) || x.tenantId,
        vehicleId: x.vehicleId,
        title: name || v?.title || x.title || 'Vehicle',
        trim: v?.trim || '',
        stockNumber: v?.stockNumber || '',
        vin: v?.vin || '',
        price: v?.price != null ? Number(v.price) : null,
        mileage: v?.mileage ?? null,
        status: v?.status || null,
        image: v?.images?.[0] || null,
        slug: v?.slug || null,
        /** false = the vehicle was removed from inventory (title from the tracked events) */
        inInventory: !!v,
        views: x.views,
        visitors: x.visitors,
        repeatViewers: x.repeatViewers,
        calls: x.calls,
        whatsapp: x.whatsapp,
        directions: x.directions,
        leads,
        lastViewed: x.lastViewed,
        ...topArea(areasOf.get(`${x.tenantId}|${x.vehicleId}`) || []),
        points: demandPoints({ ...x, leads }),
        demand: 0,
      };
    });
    if (term) items = items.filter((x) => [x.title, x.trim, x.stockNumber, x.vin, x.dealerName].some((s) => s.toLowerCase().includes(term)));
    items.sort((a, b) => b.points - a.points || b.views - a.views);
    const best = items[0]?.points || 0;
    for (const x of items) x.demand = best ? Math.max(1, Math.round((x.points / best) * 100)) : 0;
    const sum = (k: 'views' | 'visitors' | 'calls' | 'whatsapp' | 'leads') => items.reduce((a, x) => a + x[k], 0);

    return {
      range: { key: r.key, from: r.fromYmd, to: r.toYmd, days: r.days, timeZone: r.timeZone },
      tenantId: tenantId || null,
      totals: { vehicles: items.length, views: sum('views'), visitors: term ? sum('visitors') : people[0]?.n ?? 0, contacts: sum('calls') + sum('whatsapp'), leads: sum('leads') },
      items: items.slice(0, limit),
      dealerships: tenants.map((x) => ({ id: x.id, name: x.name })),
    };
  }

  /**
   * GET /platform/visitors/vehicle-areas?tenantId=&vehicleId= (+ range) — every city / state / country this vehicle was
   * viewed from: views, unique visitors, call / WhatsApp / directions clicks and inquiries per area (area of each event).
   */
  async vehicleAreas(q: RangeQuery & { vehicleId?: string }, scope: DealerScopeList = null) {
    const r = this.range(q);
    const tenantId = clean(q.tenantId, 40);
    const vehicleId = clean(q.vehicleId, 120);
    if (!tenantId || !vehicleId || (scope !== null && !scope.includes(tenantId))) throw new NotFoundException('Vehicle not found');
    const cc = await this.countryExpr();
    const rows = await this.prisma.$queryRaw<{ country: string; region: string; city: string; views: number; visitors: number; calls: number; whatsapp: number; directions: number; leads: number }[]>`
      SELECT COALESCE(${cc}, '') AS country, COALESCE(a."region", '') AS region, COALESCE(a."city", '') AS city,
        COUNT(*) FILTER (WHERE a."eventType" = 'VIEW_VDP')::int AS views,
        COUNT(DISTINCT a."visitorId") FILTER (WHERE a."eventType" = 'VIEW_VDP')::int AS visitors,
        COUNT(*) FILTER (WHERE a."eventType" = 'CALL_CLICK')::int AS calls,
        COUNT(*) FILTER (WHERE a."eventType" = 'WHATSAPP_CLICK')::int AS whatsapp,
        COUNT(*) FILTER (WHERE a."eventType" = 'GET_DIRECTIONS')::int AS directions,
        COUNT(*) FILTER (WHERE a."eventType" = 'LEAD_SUBMITTED')::int AS leads
      FROM "VisitorActivity" a
      WHERE a."tenantId" = ${tenantId} AND a."vehicleId" = ${vehicleId} AND a."createdAt" >= ${r.from} AND a."createdAt" < ${r.to}
      GROUP BY 1, 2, 3
      ORDER BY visitors DESC, views DESC`;
    const total = rows.reduce((a, x) => a + x.visitors, 0);
    return {
      range: { key: r.key, from: r.fromYmd, to: r.toYmd, days: r.days, timeZone: r.timeZone },
      tenantId,
      vehicleId,
      items: rows.map((x) => ({ ...x, pct: total ? Math.round((x.visitors / total) * 1000) / 10 : 0 })),
    };
  }

  /** today's calendar day in the Visitor Intelligence time zone (for the admin's date pickers) */
  todayInfo() {
    return { today: ymdIn(TZ), timeZone: TZ };
  }
}

/** a vehicle's main area (most visitors; a known one before "unknown") and how many other known areas there are */
function topArea(list: { country: string; region: string; city: string; visitors: number }[]) {
  const known = list.filter((a) => a.country).sort((a, b) => b.visitors - a.visitors);
  const top = known[0] || null;
  return {
    topArea: top ? { country: top.country, region: top.region, city: top.city, visitors: top.visitors } : null,
    areaCount: known.length,
    unknownVisitors: list.filter((a) => !a.country).reduce((n, a) => n + a.visitors, 0),
  };
}

/** "https://site.com/inventory/x?y" → "/inventory/x?y" */
function pathOf(u?: string): string | null {
  const s = clean(u, 500);
  if (!s) return null;
  try {
    const x = new URL(s, 'http://x');
    return (x.pathname + x.search).slice(0, 300);
  } catch {
    return s.slice(0, 300);
  }
}
