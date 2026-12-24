import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { clean } from '../common/util.js';
import { loadSharp } from '../media/jpeg.js';
import { UPLOAD_ROOT } from '../media/media.service.js';
import { searchDoc, searchScore, searchTokens, type SearchDoc } from '../public/vehicle-search.js';
import { byMiles, milesBetween, pointOf, type Point } from './dealer-distance.js';

/** where another dealership is. Never its name, id, website or e-mail address: those stay private while browsing. */
export interface Place {
  city: string;
  state: string;
  phone: string;
  /** straight-line miles from the dealership that is looking; null = the place of one of the two is not known */
  miles: number | null;
}
interface Entry {
  id: string;
  tenantId: string;
  year: number | null;
  label: string;
  doc: SearchDoc;
}
interface Dealer {
  city: string;
  state: string;
  phone: string;
  at: Point | null;
}
interface Index {
  vehicles: Entry[];
  dealers: Map<string, Dealer>;
}

/** the search index is kept this long, so typing answers from memory; what is sold meanwhile is checked again below */
const INDEX_MS = 20_000;
const SUGGESTIONS = 8;
const PAGE = 20;

/** "2017 Toyota Tacoma SR5" (a dealer's own title may contain its name, so it is only used when there is nothing else) */
const labelOf = (v: { year: number | null; make: string; model: string; trim: string }) => [v.year, v.make, v.model, v.trim].map((x) => String(x ?? '').trim()).filter(Boolean).join(' ') || 'Vehicle';

/** Recommendations › find a vehicle at the other dealerships on the platform. */
@Injectable()
export class NetworkSearchService {
  private index: { at: number; data: Promise<Index> } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  private load(): Promise<Index> {
    if (this.index && Date.now() - this.index.at < INDEX_MS) return this.index.data;
    const data = this.build();
    const mine = { at: Date.now(), data };
    this.index = mine;
    data.catch(() => {
      if (this.index === mine) this.index = null;
    });
    return data;
  }

  private async build(): Promise<Index> {
    const [vehicles, tenants] = await Promise.all([
      this.prisma.vehicle.findMany({
        where: { status: 'PUBLISHED', tenant: { status: 'ACTIVE' } },
        select: {
          id: true, tenantId: true, year: true, make: true, model: true, trim: true, vehicleType: true, bodyStyle: true, condition: true,
          stockNumber: true, vin: true, exteriorColor: true, engine: true, drivetrain: true, transmission: true, fuelType: true,
        },
      }),
      this.prisma.tenant.findMany({ where: { status: 'ACTIVE' }, select: { id: true, settings: { select: { city: true, state: true, phone: true, zip: true, lat: true, lng: true } } } }),
    ]);
    return {
      vehicles: vehicles.map((v) => ({ id: v.id, tenantId: v.tenantId, year: v.year, label: labelOf(v), doc: searchDoc({ ...v, title: '' }) })),
      dealers: new Map(tenants.map((t) => [t.id, { city: t.settings?.city || '', state: t.settings?.state || '', phone: t.settings?.phone || '', at: pointOf(t.settings) }])),
    };
  }

  private async matches(tenantId: string, q: unknown) {
    const tokens = searchTokens(clean(q, 120));
    const index = await this.load();
    const here = index.dealers.get(tenantId)?.at || null;
    if (!tokens.length) return { hits: [], index, here };
    const miles = new Map<string, number | null>();
    for (const [id, d] of index.dealers) miles.set(id, milesBetween(here, d.at));
    const hits = index.vehicles
      .filter((v) => v.tenantId !== tenantId)
      .map((v) => ({ v, score: searchScore(v.doc, tokens), miles: miles.get(v.tenantId) ?? null }))
      .filter((x) => x.score > 0);
    return { hits, index, here };
  }

  /** while typing: the matching vehicles, the same one at several dealerships as one line */
  async suggest(tenantId: string, q: unknown) {
    const { hits } = await this.matches(tenantId, q);
    const groups = new Map<string, { label: string; year: number; score: number; count: number; miles: number | null }>();
    for (const { v, score, miles } of hits) {
      const key = v.label.toLowerCase();
      const g = groups.get(key);
      if (!g) groups.set(key, { label: v.label, year: v.year || 0, score, count: 1, miles });
      else {
        g.count++;
        g.score = Math.max(g.score, score);
        if (byMiles(miles, g.miles) < 0) g.miles = miles;
      }
    }
    const items = [...groups.values()].sort((a, b) => b.score - a.score || byMiles(a.miles, b.miles) || b.year - a.year || a.label.localeCompare(b.label)).slice(0, SUGGESTIONS);
    return { total: hits.length, items: items.map((g) => ({ label: g.label, count: g.count, miles: round(g.miles) })) };
  }

  /** the vehicles, nearest dealership first */
  async search(tenantId: string, q: unknown, pageRaw?: string) {
    const page = Math.max(1, parseInt(pageRaw || '1', 10) || 1);
    const { hits, index, here } = await this.matches(tenantId, q);
    hits.sort((a, b) => byMiles(a.miles, b.miles) || b.score - a.score || (b.v.year || 0) - (a.v.year || 0) || a.v.id.localeCompare(b.v.id));
    const shown = hits.slice((page - 1) * PAGE, page * PAGE);
    const rows = await this.prisma.vehicle.findMany({
      where: { id: { in: shown.map((x) => x.v.id) }, status: 'PUBLISHED', tenant: { status: 'ACTIVE' } },
      select: { id: true, tenantId: true, price: true, mileage: true, stockNumber: true, vin: true, images: true },
    });
    const photos = await this.photos(rows);
    return {
      /** false: the place of this dealership is not known, so nothing could be sorted by distance */
      located: !!here,
      total: hits.length,
      page,
      pageSize: PAGE,
      items: shown.flatMap(({ v, miles }) => {
        const r = rows.find((x) => x.id === v.id);
        const d = index.dealers.get(v.tenantId);
        if (!r || !d) return [];
        return [{ id: v.id, title: v.label, price: r.price, mileage: r.mileage, stockNumber: r.stockNumber, vin: r.vin, thumbnail: photos.get(v.id) || '', place: { city: d.city, state: d.state, phone: d.phone, miles: round(miles) } satisfies Place }];
      }),
    };
  }

  /* ───────── dealerships without their name ───────── */

  /** the other active dealerships, nearest first; `id` is a code that only means something here */
  async dealers(tenantId: string) {
    const { dealers } = await this.load();
    const here = dealers.get(tenantId)?.at || null;
    const items = [...dealers]
      .filter(([id]) => id !== tenantId)
      .map(([id, d]) => ({ id: refOf(id), city: d.city, state: d.state, phone: d.phone, exact: milesBetween(here, d.at) }))
      .sort((a, b) => byMiles(a.exact, b.exact) || a.state.localeCompare(b.state) || a.city.localeCompare(b.city) || a.phone.localeCompare(b.phone));
    return { located: !!here, items: items.map(({ exact, ...d }) => ({ ...d, miles: round(exact) })) };
  }

  /** the dealership behind a code of dealers(); null when unknown */
  async tenantOfRef(ref: string): Promise<string | null> {
    const rows = await this.prisma.tenant.findMany({ where: { status: 'ACTIVE' }, select: { id: true } });
    return rows.find((t) => refOf(t.id) === ref)?.id || null;
  }

  /* ───────── photos without the dealership's name ───────── */

  /**
   * The first photo of each vehicle for a dealership that is only browsing: the clean copy when the photo carries the
   * dealer's own banner, served from an address without the dealership's id. No clean copy = no photo.
   */
  async photos(rows: { id: string; tenantId: string; images: string[] }[]): Promise<Map<string, string>> {
    const maps = await this.brandMaps([...new Set(rows.map((r) => r.tenantId))]);
    const out = new Map<string, string>();
    for (const r of rows) {
      const src = cleanPhoto(r.images[0], maps.get(r.tenantId));
      if (src) out.set(r.id, src.startsWith('/uploads/') ? `/dealer/recommendations/photo/${r.id}?v=${createHmac('sha256', secret()).update(src).digest('hex').slice(0, 10)}` : src);
    }
    return out;
  }

  private async brandMaps(tenantIds: string[]) {
    const rows = await this.prisma.tenantSettings.findMany({ where: { tenantId: { in: tenantIds } }, select: { tenantId: true, brandMap: true } });
    return new Map(rows.map((s) => [s.tenantId, (s.brandMap || {}) as BrandMap]));
  }

  async photo(vehicleId: string): Promise<Buffer> {
    const v = await this.prisma.vehicle.findFirst({ where: { id: vehicleId, status: 'PUBLISHED', tenant: { status: 'ACTIVE' } }, select: { tenantId: true, images: true } });
    const src = v ? cleanPhoto(v.images[0], (await this.brandMaps([v.tenantId])).get(v.tenantId)) : '';
    const sharp = await loadSharp();
    const root = resolve(UPLOAD_ROOT);
    const file = resolve(join(root, src.slice('/uploads/'.length)));
    if (!src.startsWith('/uploads/') || !sharp || !file.startsWith(root + sep)) throw new NotFoundException('No photo');
    try {
      const img = sharp(await readFile(file)).rotate().flatten({ background: '#FFFFFF' }).resize(480, 480, { fit: 'inside', withoutEnlargement: true });
      return (await img.jpeg({ quality: 78, mozjpeg: true }).toBuffer({ resolveWithObject: true })).data;
    } catch {
      throw new NotFoundException('No photo');
    }
  }
}

type BrandMap = Record<string, { orig?: string; src?: string } | undefined>;

function cleanPhoto(url: string | undefined, map: BrandMap | undefined): string {
  if (!url) return '';
  const branded = map?.[url];
  // never the bannered picture itself
  const src = branded ? [branded.orig, branded.src].find((x) => x && x !== url) || '' : url;
  return /^(\/uploads\/|https:\/\/)/.test(src) ? src : '';
}

const secret = () => process.env.JWT_SECRET || 'dev';
const refOf = (tenantId: string) => createHmac('sha256', secret()).update(`recommendation-dealer:${tenantId}`).digest('hex').slice(0, 24);
export const round = (miles: number | null) => (miles === null ? null : Math.round(miles));
