import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { TenantsService } from '../tenants/tenants.service.js';
import { primarySitesDomain } from '../common/util.js';
import * as cg from '../cargurus/ingestion.js';
import type { Tenant, TenantDomain, TenantSettings, Vehicle } from '../generated/prisma/client.js';

const xmlEsc = (s: unknown) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

const tag = (name: string, value: unknown, ind = '    ') => `${ind}<${name}>${xmlEsc(value)}</${name}>`;
const list = (name: string, item: string, arr: string[], ind = '    ') =>
  arr.length ? `${ind}<${name}>\n${arr.map((v) => `${ind}  <${item}>${xmlEsc(v)}</${item}>`).join('\n')}\n${ind}</${name}>` : `${ind}<${name}/>`;

/**
 * Additional columns of a dealer's file that are also vehicle fields: the master CSV shows the vehicle's CURRENT value
 * (so later edits in the vehicle editor are included). Any other column keeps the value from the file.
 */
const EXTRA_FIELD: Record<string, keyof Vehicle & string> = {
  interiorcolor: 'interiorColor', intcolor: 'interiorColor', interiorcolour: 'interiorColor', interior: 'interiorColor',
  bodystyle: 'bodyStyle', body: 'bodyStyle', bodytype: 'bodyStyle', vehicletype: 'vehicleType', type: 'vehicleType',
  engine: 'engine', enginedescription: 'engine', horsepower: 'horsepower', hp: 'horsepower', drivetrain: 'drivetrain', drivetype: 'drivetrain',
  fueltype: 'fuelType', fuel: 'fuelType', mpg: 'mpg', fueleconomy: 'mpg', fueltanksize: 'fuelTank', tanksize: 'fuelTank',
  doors: 'doors', seats: 'seats', seating: 'seats', owners: 'owners', previousowners: 'owners', accidents: 'accidents',
  condition: 'condition', newused: 'condition', certified: 'certified', cpo: 'certified', iscertified: 'certified', msrp: 'msrp',
  deal: 'dealLabel', deallabel: 'dealLabel', dealbadge: 'dealLabel', safety: 'safetyFeatures', safetyfeatures: 'safetyFeatures',
  status: 'status', title: 'title',
};

/** A vehicle's additional file columns with up-to-date values (header → text). */
export function vehicleExtra(v: Vehicle): Record<string, string> {
  let stored = (v as unknown as { extra?: unknown }).extra;
  if (typeof stored === 'string') {
    try {
      stored = JSON.parse(stored);
    } catch {
      stored = null;
    }
  }
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) stored = {};
  const out: Record<string, string> = {};
  for (const [h, raw] of Object.entries(stored as Record<string, unknown>)) {
    const nh = cg.norm(h);
    // the processing fee is never an extra column (and never added to the price)
    if (['processingfee', 'processing_fee', 'profee', 'docfee', 'documentationfee', 'dealerfee', 'adminfee'].includes(nh)) {
      continue;
    }
    const f = EXTRA_FIELD[nh];
    if (!f) {
      out[h] = String(raw ?? '');
      continue;
    }
    const cur = (v as unknown as Record<string, unknown>)[f];
    out[h] =
      cur === null || cur === undefined
        ? ''
        : Array.isArray(cur)
          ? cur.join(' | ')
          : typeof cur === 'boolean'
            ? cur ? 'Yes' : 'No'
            : f === 'status'
              ? String(cur).toLowerCase()
              : String(cur);
  }
  // Vehicle details entered in the editor (Horsepower, Engine, Body Style …) are added too, even when the dealer's
  // file never had that column — so the CarGurus audit page and master CSV always show the vehicle's full details.
  const covered = new Set<string>(Object.keys(out).map((h) => EXTRA_FIELD[cg.norm(h)] || cg.norm(h)));
  for (const [label, f] of STANDARD_EXTRA) {
    if (covered.has(f) || covered.has(cg.norm(label))) continue;
    const cur = (v as unknown as Record<string, unknown>)[f];
    if (cur === null || cur === undefined || cur === '') continue;
    out[label] = typeof cur === 'boolean' ? (cur ? 'Yes' : 'No') : String(cur);
  }
  return out;
}

/** Vehicle details beyond the CarGurus columns (website / other uses only — never written to a CarGurus CSV). */
const STANDARD_EXTRA: [string, keyof Vehicle & string][] = [
  ['Vehicle Type', 'vehicleType'],
  ['Body Style', 'bodyStyle'],
  ['Condition', 'condition'],
  ['Certified', 'certified'],
  ['MSRP', 'msrp'],
  ['Interior Color', 'interiorColor'],
  ['Engine', 'engine'],
  ['Horsepower', 'horsepower'],
  ['Drivetrain', 'drivetrain'],
  ['Fuel Type', 'fuelType'],
  ['MPG', 'mpg'],
  ['Fuel Tank Size', 'fuelTank'],
  ['Doors', 'doors'],
  ['Seats', 'seats'],
  ['Owners', 'owners'],
  ['Accidents', 'accidents'],
];

/**
 * Inventory feeds per dealership, built live from the database:
 *  - inventory.xml (public)
 *  - CarGurus CSV of the website inventory (the 26 CarGurus columns, only vehicles passing every CarGurus check)
 * ONE eligibility rule for the XML: published + valid 17-char VIN + at least one public photo + no duplicates.
 */
@Injectable()
export class FeedsService {
  constructor(private readonly prisma: PrismaService, private readonly tenants: TenantsService) {}

  siteUrl(t: Tenant & { domains?: TenantDomain[] }, s: Pick<TenantSettings, 'siteUrl'> | null): string {
    if (s?.siteUrl) return s.siteUrl.replace(/\/+$/, '');
    const primary = t.domains?.find((d) => d.isPrimary) ?? t.domains?.[0];
    if (primary && !primary.domain.endsWith('localhost')) return `https://${primary.domain}`;
    // live server: the dealer's sub-domain <id>.<SITES_DOMAIN>
    if (primarySitesDomain() && !process.env.SITE_PATTERN) return `https://${t.id}.${primarySitesDomain()}`;
    // on this computer the dealer websites are the website app (port 3002); SITE_PATTERN can change it
    return (process.env.SITE_PATTERN || 'http://{id}.localhost:3002').replace('{id}', t.id).replace(/\/+$/, '');
  }

  absUrl(u: string, site: string): string {
    if (/^https?:\/\//i.test(u)) return u;
    return site + (u.startsWith('/') ? u : '/' + u);
  }

  async context(tenantId: string) {
    const t = await this.tenants.get(tenantId);
    const s = await this.prisma.tenantSettings.findUnique({ where: { tenantId } });
    const site = this.siteUrl(t, s);
    return { t, s, site };
  }

  dealerMeta(t: Tenant, s: TenantSettings | null, site: string): cg.DealerMeta {
    const fee = parseFloat(String(s?.defaultProcessingFee || s?.dealDocFee || '').replace(/[^0-9.]/g, ''));
    return {
      ...this.buildMeta(t, s, site),
      // Business details › Default processing fee: named in the Dealer comments of vehicles without their own fee
      fee: Number.isFinite(fee) && fee > 0 ? String(Math.round(fee * 100) / 100) : '',
    };
  }

  private buildMeta(t: Tenant, s: TenantSettings | null, site: string): cg.DealerMeta {
    return cg.buildDealerMeta({
      dealerCode: t.dealerCode,
      name: s?.name || t.name,
      street: s?.street || '',
      city: s?.city || '',
      state: s?.state || '',
      zip: s?.zip || '',
      crmEmail: s?.dealerCrmEmail || s?.leadTo || s?.email || '',
      crmFormat: s?.dealerCrmFormat || 'text',
      phone: s?.phone || '',
      site,
    });
  }

  /**
   * Published vehicles as CarGurus rows (canonical keys) — exactly what the dealer entered, like the old platform:
   * an empty Stock Number stays empty so the vehicle is flagged "Missing Stock Number" (the XML feed still falls back
   * to the last 8 characters of the VIN).
   */
  inventoryRows(vehicles: Vehicle[], site: string) {
    return vehicles.map((v) => {
      // CarGurus gets the ORIGINAL listing price: the vehicle's processing fee is never added to it (it is only named
      // in the Dealer comments: "We have a $199 processing fee.")
      const rawPrice = v.price !== null && v.price !== undefined ? Number(v.price) : 0;
      let ex: unknown = (v as unknown as { extra?: unknown }).extra;
      if (typeof ex === 'string') {
        try {
          ex = JSON.parse(ex);
        } catch {
          ex = null;
        }
      }
      const fee = ex && typeof ex === 'object' && !Array.isArray(ex) ? Number((ex as Record<string, unknown>).processingFee) || 0 : 0;
      return {
        vin: v.vin,
        make: v.make,
        model: v.model,
        year: v.year ? String(v.year) : '',
        trim: v.trim,
        price: rawPrice > 0 ? String(rawPrice) : (v.price !== null ? String(v.price) : ''),
        processing_fee: fee > 0 ? String(fee) : '',
        mileage: v.mileage !== null ? String(v.mileage) : '',
        // , ; | separate photos in the CarGurus file: inside one address they are percent-encoded so a link is never split
        images: v.images.map((u) => this.absUrl(u, site).replace(/,/g, '%2C').replace(/;/g, '%3B').replace(/\|/g, '%7C')),
        ext: v.exteriorColor,
        // the dealer's own description: the CarGurus file gets the dealership format built from it at export
        // (cg.commentsFor: header, notes, closing line, fee sentence, then mileage / color / price / VIN)
        comments: v.description,
        stock: v.stockNumber,
        trans: v.transmission,
        options: [...v.features, ...v.safetyFeatures],
        // CarGurus columns 21-26
        engine: v.engine,
        fuel_type: v.fuelType,
        horsepower: v.horsepower,
        body_style: v.bodyStyle,
        drivetrain: v.drivetrain,
        doors: v.doors,
      };
    });
  }

  async xml(tenantId: string) {
    const { t, s, site } = await this.context(tenantId);
    const vehicles = await this.prisma.vehicle.findMany({ where: { tenantId, status: 'PUBLISHED' }, orderBy: { createdAt: 'desc' } });
    const skipped: string[] = [];
    const items: { v: Vehicle; vin: string; stock: string; images: string[] }[] = [];
    const seen = new Set<string>();
    for (const v of vehicles) {
      const name = [v.year, v.make, v.model].filter(Boolean).join(' ');
      const vin = v.vin.toUpperCase();
      if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) {
        skipped.push(`${name} - missing or invalid VIN`);
        continue;
      }
      const images = v.images.map((u) => this.absUrl(u, site));
      if (!images.length) {
        skipped.push(`${name} - no public image URL`);
        continue;
      }
      if (seen.has(vin)) {
        skipped.push(`${name} - duplicate VIN`);
        continue;
      }
      seen.add(vin);
      items.push({ v, vin, stock: v.stockNumber || vin.slice(-8), images });
    }
    const m = this.dealerMeta(t, s, site);
    const updated = vehicles.reduce((a, v) => (v.updatedAt > a ? v.updatedAt : a), new Date(0));
    let x = '<?xml version="1.0" encoding="UTF-8"?>\n';
    x += `<inventory dealer="${xmlEsc(m.name)}" dealerId="${xmlEsc(m.id)}" updated="${updated.toISOString()}" vehicleCount="${items.length}" excludedCount="${skipped.length}" dealerPhone="${xmlEsc(m.phone)}" dealerWebsite="${xmlEsc(site)}" dealerLatitude="${xmlEsc(s?.lat)}" dealerLongitude="${xmlEsc(s?.lng)}" dealerRadius="${xmlEsc(s?.dealerRadius)}" completeInventoryBatch="${xmlEsc(s?.feedCompleteBatch || 'Y')}">\n`;
    for (const { v, vin, stock, images } of items) {
      x +=
        [
          '  <vehicle>',
          tag('id', v.legacyId || v.id),
          tag('vin', vin),
          tag('stockNumber', stock),
          tag('year', v.year ?? ''),
          tag('make', v.make),
          tag('model', v.model),
          tag('trim', v.trim),
          tag('vehicleType', v.vehicleType),
          tag('bodyStyle', v.bodyStyle),
          tag('condition', v.condition || 'Used'),
          tag('price', v.price ?? ''),
          tag('msrp', v.msrp ?? ''),
          tag('mileage', v.mileage ?? ''),
          tag('certified', v.certified ? 'true' : 'false'),
          tag('exteriorColor', v.exteriorColor),
          tag('interiorColor', v.interiorColor),
          tag('engine', v.engine),
          tag('horsepower', v.horsepower),
          tag('drivetrain', v.drivetrain),
          tag('transmission', v.transmission),
          tag('fuelType', v.fuelType),
          tag('mpg', v.mpg),
          tag('fuelTankSize', v.fuelTank),
          tag('doors', v.doors),
          tag('seats', v.seats),
          tag('owners', v.owners),
          tag('accidents', v.accidents),
          tag('dealLabel', v.dealLabel),
          tag('featured', v.featured ? 'true' : 'false'),
          tag('status', 'published'),
          tag('description', cg.stripFeeText(v.description)), // website description, without fee wording
          list('features', 'feature', v.features),
          list('safetyFeatures', 'feature', v.safetyFeatures),
          tag('vehicleUrl', `${site}/index.html#/vehicle/${encodeURIComponent(v.legacyId || v.id)}`),
          list('images', 'imageUrl', images),
          '  </vehicle>',
        ].join('\n') + '\n';
    }
    return { xml: x + '</inventory>\n', eligible: items.length, skipped };
  }

  /** Informational CarGurus CSV of the website inventory + which vehicles are left out and why. */
  /** the vehicles for sale that go to CarGurus (vehicles switched off for CarGurus stay on the website only) */
  async cargurusFromInventory(tenantId: string) {
    const { t, s, site } = await this.context(tenantId);
    // every vehicle for sale goes to CarGurus — added by hand, CSV or AI, with or without photos / details. Whether
    // CarGurus is used at all is the dealership's switch in Business details (CargurusService.cargurusOn), not a
    // per-vehicle choice; drafts and sold vehicles are not for sale (and have no page on the website to link to).
    const vehicles = await this.prisma.vehicle.findMany({ where: { tenantId, status: 'PUBLISHED' }, orderBy: { createdAt: 'desc' } });
    // the 26 CarGurus columns only: the vehicles' other details / additional columns are not attached
    const records = cg.ingestRows(null, this.inventoryRows(vehicles, site));
    const meta = this.dealerMeta(t, s, site);
    const skipped = records
      .map((r, i) => ({ id: vehicles[i].id, name: [r.year || '', r.make, r.model].join(' ').trim(), issues: Object.values(r._issues).flat() }))
      .filter((x) => x.issues.length);
    // nobody is left out of the file: missing details are empty columns (`skipped` = vehicles with details to complete)
    return { csv: cg.csv(records, meta), records, meta, skipped, vehicles };
  }

  async status(tenantId: string) {
    const { xml, eligible, skipped } = await this.xml(tenantId);
    const cgInv = await this.cargurusFromInventory(tenantId);
    const { s, site } = await this.context(tenantId);
    return {
      xmlUrl: `${site}/inventory.xml`,
      csvPrivateUrl: s?.feedToken ? `${site}/feeds/cargurus.csv?key=<your private key>` : '',
      xmlEligible: eligible,
      xmlSkipped: skipped,
      cargurusEligible: cgInv.records.length - cgInv.skipped.length,
      cargurusSkipped: cgInv.skipped,
      bytes: xml.length,
      siteUrlSet: !!s?.siteUrl,
    };
  }
}
