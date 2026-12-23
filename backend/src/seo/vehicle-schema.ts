import { BadRequestException } from '@nestjs/common';

/**
 * Vehicle Schema (JSON-LD) of a vehicle page — pure helpers, no database. The website prints the result in the
 * server-rendered <head> (SeoMeta.schemaMarkup), Platform Admin › SEO & URLs › Vehicle Schema shows and checks it.
 * Everything comes from the vehicle and the dealership's Business details: an empty field is left out, never made up.
 *
 * An override is a small JSON object merged over the automatic schema (RFC 7396): only the fields in it are fixed,
 * all others keep following the inventory; null removes a field.
 */
export type Json = Record<string, unknown>;

/** the fields of feedVehicle (public/public.service.ts) used here: exactly what the vehicle page shows */
export interface SchemaVehicle {
  title: string; year: number | string; make: string; model: string; trim: string; type: string; body: string; price: number | string; mileage: number | string;
  stock: string; vin: string; ext: string; int: string; engine: string; hp: string; drivetrain: string; trans: string; fuel: string;
  doors: string; seats: string; owners: string; condition: string; description: string; images: string[];
}
export interface SchemaDealer { name: string; phone: string; street: string; city: string; state: string; zip: string; country: string; logo: string }

const s = (v: unknown) => String(v ?? '').trim();
const num = (v: unknown): number | null => {
  const t = s(v).replace(/[^0-9.]/g, '');
  const n = Number(t);
  return t !== '' && Number.isFinite(n) ? n : null;
};
const abs = (u: string, site: string) => (/^https?:\/\//i.test(u) ? u : `${site.replace(/\/+$/, '')}/${u.replace(/^\/+/, '')}`);
/** drops empty values, empty lists and objects that only have a @type left */
function tidy(o: Json): Json {
  const out: Json = {};
  for (const [k, v] of Object.entries(o)) {
    if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) continue;
    if (typeof v === 'object' && !Array.isArray(v)) {
      const t = tidy(v as Json);
      if (Object.keys(t).some((x) => x !== '@type')) out[k] = t;
    } else out[k] = v;
  }
  return out;
}

/** the name in the page's <h1> (same rule as the designs) */
export const vehicleName = (v: Pick<SchemaVehicle, 'title' | 'year' | 'make' | 'model' | 'trim'>) => [v.year, v.make, v.model, v.trim].map(s).filter(Boolean).join(' ') || s(v.title) || 'Vehicle';
/** a full VIN: 17 characters without I, O and Q */
export const validVin = (v: string) => /^[A-HJ-NPR-Z0-9]{17}$/i.test(s(v));

function driveOf(d: string): string {
  const t = d.toLowerCase();
  if (/4\s?wd|4x4|four/.test(t)) return 'https://schema.org/FourWheelDriveConfiguration';
  if (/awd|all[\s-]?wheel/.test(t)) return 'https://schema.org/AllWheelDriveConfiguration';
  if (/fwd|front/.test(t)) return 'https://schema.org/FrontWheelDriveConfiguration';
  if (/rwd|rear/.test(t)) return 'https://schema.org/RearWheelDriveConfiguration';
  return d;
}

export function autoVehicleSchema(v: SchemaVehicle, d: SchemaDealer, site: string, url: string, sold: boolean, fallbackDescription: string): Json {
  const kind = `${s(v.type)} ${s(v.body)}`.toLowerCase();
  const type = /motorcycle|motorbike/.test(kind) ? 'Motorcycle' : /trailer|boat|\brv\b|camper|motorhome/.test(kind) ? 'Vehicle' : 'Car';
  const price = num(v.price);
  const miles = num(v.mileage);
  const condition = /^\s*new\b/i.test(s(v.condition)) ? 'https://schema.org/NewCondition' : 'https://schema.org/UsedCondition';
  const whole = (x: string) => (/^\d{1,2}$/.test(s(x)) ? Number(x) : null);
  return tidy({
    '@context': 'https://schema.org',
    '@type': type,
    '@id': `${url}#vehicle`,
    name: vehicleName(v),
    url,
    description: s(v.description).slice(0, 5000) || fallbackDescription,
    image: v.images.filter(Boolean).slice(0, 20).map((u) => abs(u, site)),
    sku: s(v.stock),
    vehicleIdentificationNumber: validVin(v.vin) ? s(v.vin).toUpperCase() : '',
    brand: { '@type': 'Brand', name: s(v.make) },
    model: s(v.model),
    vehicleConfiguration: s(v.trim),
    vehicleModelDate: num(v.year) ? s(v.year) : '',
    mileageFromOdometer: miles === null ? null : { '@type': 'QuantitativeValue', value: miles, unitCode: 'SMI' },
    itemCondition: condition,
    bodyType: s(v.body),
    color: s(v.ext),
    vehicleInteriorColor: s(v.int),
    driveWheelConfiguration: s(v.drivetrain) ? driveOf(s(v.drivetrain)) : '',
    vehicleTransmission: s(v.trans),
    fuelType: s(v.fuel),
    vehicleEngine: { '@type': 'EngineSpecification', name: s(v.engine), enginePower: num(v.hp) ? { '@type': 'QuantitativeValue', value: num(v.hp), unitCode: 'BHP' } : null },
    numberOfDoors: whole(v.doors),
    vehicleSeatingCapacity: whole(v.seats),
    numberOfPreviousOwners: whole(v.owners),
    offers: {
      '@type': 'Offer',
      url,
      price: price && price > 0 ? price : null,
      priceCurrency: price && price > 0 ? 'USD' : '',
      availability: sold ? 'https://schema.org/SoldOut' : 'https://schema.org/InStock',
      itemCondition: condition,
      seller: {
        '@type': 'AutoDealer',
        name: d.name,
        url: `${site.replace(/\/+$/, '')}/`,
        telephone: d.phone,
        image: d.logo ? abs(d.logo, site) : '',
        address: { '@type': 'PostalAddress', streetAddress: d.street, addressLocality: d.city, addressRegion: d.state, postalCode: d.zip, addressCountry: /^(united states.*|usa|u\.s\.a?\.?)$/i.test(d.country) ? 'US' : d.country },
      },
    },
  });
}

const isObj = (x: unknown): x is Json => !!x && typeof x === 'object' && !Array.isArray(x);

/** RFC 7396 merge patch */
export function mergeSchema(base: Json, patch: Json): Json {
  const out: Json = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else out[k] = isObj(v) ? mergeSchema(isObj(out[k]) ? (out[k] as Json) : {}, v) : v;
  }
  return out;
}

/** the stored override as an object; {} when there is none (or it can no longer be read) */
export function readOverride(text: string): Json {
  try {
    const o = JSON.parse(text || '{}') as unknown;
    return isObj(o) ? o : {};
  } catch {
    return {};
  }
}

/** checks an override typed in Platform Admin; '' = none */
export function cleanOverride(v: unknown): string {
  const text = String(v ?? '').replace(/\r\n?/g, '\n').trim();
  if (!text || text === '{}') return '';
  if (text.length > 20_000) throw new BadRequestException('The override is longer than 20 000 characters.');
  let o: unknown;
  try {
    // a key named "__proto__" would not survive the merge
    o = JSON.parse(text, (k, val) => (k === '__proto__' ? undefined : (val as unknown)));
  } catch (e) {
    throw new BadRequestException(`The override is not valid JSON (${(e as Error).message}).`);
  }
  if (!isObj(o)) throw new BadRequestException('The override must be a JSON object, for example {"color": "Super White"}.');
  if (!Object.keys(o).length) return '';
  if ('@context' in o && !/^https?:\/\/schema\.org\/?$/i.test(s(o['@context']))) throw new BadRequestException('"@context" must be https://schema.org.');
  if ('@type' in o && !(typeof o['@type'] === 'string' && o['@type'].trim()) && !(Array.isArray(o['@type']) && o['@type'].length)) throw new BadRequestException('"@type" cannot be removed.');
  return JSON.stringify(o, null, 2);
}

export type SchemaStatus = 'valid' | 'warning' | 'missing';
export interface SchemaCheck { field: string; label: string; level: 'ok' | 'recommended' | 'required' | 'differs'; note: string }

/** which fields are filled in, which are missing, and overrides that no longer match what the page shows */
export function checkSchema(final: Json, auto: Json, vin: string): { status: SchemaStatus; checks: SchemaCheck[] } {
  const at = (o: Json, path: string) => path.split('.').reduce<unknown>((x, k) => (isObj(x) ? x[k] : undefined), o);
  const has = (x: unknown) => x !== undefined && x !== null && x !== '' && !(Array.isArray(x) && !x.length);
  const checks: SchemaCheck[] = [];
  const add = (field: string, label: string, required: boolean, missing: string) => {
    const x = at(final, field);
    const mine = at(auto, field);
    if (!has(x)) checks.push({ field, label, level: required ? 'required' : 'recommended', note: missing });
    else if (['offers.price', 'mileageFromOdometer.value', 'vehicleIdentificationNumber', 'name', 'offers.availability'].includes(field) && has(mine) && s(x) !== s(mine))
      checks.push({ field, label, level: 'differs', note: `The page shows ${s(mine).replace('https://schema.org/', '')}, the override says ${s(x).replace('https://schema.org/', '')}.` });
    else checks.push({ field, label, level: 'ok', note: '' });
  };
  add('name', 'Name', true, 'Add year, make and model.');
  add('image', 'Photos', true, 'Add at least one photo.');
  add('offers.price', 'Price', true, 'Add a price.');
  add('offers.availability', 'Availability', true, 'Do not remove it in the override.');
  add('brand.name', 'Make', true, 'Add the make.');
  add('model', 'Model', true, 'Add the model.');
  add('vehicleModelDate', 'Year', true, 'Add the year.');
  add('mileageFromOdometer.value', 'Mileage', true, 'Add the mileage.');
  add('vehicleIdentificationNumber', 'VIN', true, vin ? 'This VIN is not a full 17-character VIN, so it is left out.' : 'Add the VIN.');
  add('offers.seller.name', 'Dealer name', true, 'Add the name in Business details.');
  add('description', 'Description', false, 'Add a description.');
  add('bodyType', 'Body style', false, 'Add the body style.');
  add('color', 'Exterior color', false, 'Add the exterior color.');
  add('driveWheelConfiguration', 'Drivetrain', false, 'Add the drivetrain.');
  add('vehicleTransmission', 'Transmission', false, 'Add the transmission.');
  add('vehicleEngine.name', 'Engine', false, 'Add the engine.');
  add('fuelType', 'Fuel type', false, 'Add the fuel type.');
  add('offers.seller.address.streetAddress', 'Dealer address', false, 'Add the address in Business details.');
  add('offers.seller.telephone', 'Dealer phone', false, 'Add the phone number in Business details.');
  const status: SchemaStatus = checks.some((c) => c.level === 'required') ? 'missing' : checks.some((c) => c.level !== 'ok') ? 'warning' : 'valid';
  return { status, checks };
}
