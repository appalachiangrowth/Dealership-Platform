/**
 * Vehicle search and related vehicles for the public websites (every design, installed or future).
 *
 * Search: every word of the search must match, in any order, without regard to case, accents or punctuation.
 *   2017 → the model year · 201 → 2010–2019 · tac → Tacoma · f150 / f-150 / f 150 → F-150 · chevy → Chevrolet
 *   stock number: from its start, or any part from 3 characters · VIN: from its start, its end (4+) or any part (5+)
 * The browser copy for designs that filter inventory.json themselves is in the websites' lib/vehicle-search.ts: keep both alike.
 */
export interface SearchFields {
  year: number | null;
  make: string;
  model: string;
  trim: string;
  title: string;
  vehicleType: string;
  bodyStyle: string;
  condition: string;
  stockNumber: string;
  vin: string;
  exteriorColor: string;
  engine: string;
  drivetrain: string;
  transmission: string;
  fuelType: string;
}

export interface SearchDoc {
  year: string;
  /** " make model trim …": every word starts after a space, so a prefix is found with indexOf(" " + word) */
  strong: string;
  weak: string;
  stock: string;
  vin: string;
}

const MAX_TOKENS = 8;
const FILLER = new Set(['for', 'sale', 'the', 'and', 'with', 'vehicle', 'vehicles']);
const ALIAS: Record<string, string> = { chevy: 'chevrolet', vw: 'volkswagen', mercedesbenz: 'mercedes', pickup: 'truck', pickups: 'truck', crossover: 'suv', crossovers: 'suv' };

const plain = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const compact = (s: string) => plain(s).replace(/[^a-z0-9]+/g, '');

/** the words of the fields, plus each word joined with those after it ("F-150 XLT" → f, f150, f150xlt, 150, 150xlt, xlt) */
function words(fields: string[]): string {
  const out = new Set<string>();
  for (const f of fields) {
    const w = plain(f || '').split(/[^a-z0-9]+/).filter(Boolean).slice(0, 20);
    for (let i = 0; i < w.length; i++) {
      let run = '';
      for (let j = i; j < w.length && j < i + 4; j++) {
        run += w[j];
        out.add(run);
      }
    }
  }
  return ' ' + [...out].join(' ') + ' ';
}

function driveWords(d: string): string {
  const x = plain(d);
  if (/4x4|4wd|four/.test(x)) return '4x4 4wd';
  if (/awd|all/.test(x)) return 'awd';
  if (/fwd|front/.test(x)) return 'fwd';
  return /rwd|rear/.test(x) ? 'rwd' : '';
}

/** suv | truck | van | wagon | sedan | coupe | hatchback | convertible | car | "" — the body type used for "same type" */
export function bodyKind(bodyStyle: string, vehicleType: string): string {
  for (const t of [plain(bodyStyle || ''), plain(vehicleType || '')]) {
    if (/suv|crossover|sport utility/.test(t)) return 'suv';
    if (/truck|pickup/.test(t)) return 'truck';
    if (/van/.test(t)) return 'van';
    for (const k of ['wagon', 'sedan', 'coupe', 'hatchback', 'convertible']) if (t.includes(k)) return k;
  }
  return plain(vehicleType || bodyStyle || '').trim();
}

export function searchDoc(v: SearchFields): SearchDoc {
  return {
    year: v.year ? String(v.year) : '',
    strong: words([v.make, `${v.model} ${v.trim}`, v.title.replace(/^\s*(19|20)\d\d\b/, '')]),
    weak: words([v.vehicleType, v.bodyStyle, bodyKind(v.bodyStyle, v.vehicleType), v.condition, v.exteriorColor, v.engine, v.drivetrain, driveWords(v.drivetrain), v.transmission, v.fuelType]),
    stock: compact(v.stockNumber || ''),
    vin: compact(v.vin || ''),
  };
}

/** the words of a search; [] = nothing to search for */
export function searchTokens(q: string): string[] {
  const all = plain(String(q || '').slice(0, 120)).split(/[\s,;/|]+/).map((t) => t.replace(/[^a-z0-9]+/g, '')).filter(Boolean);
  const real = all.filter((t) => !FILLER.has(t));
  return (real.length ? real : all).slice(0, MAX_TOKENS).map((t) => ALIAS[t] || t);
}

function tokenScore(d: SearchDoc, t: string): number {
  if (d.year && d.year === t) return 100;
  const exact = d.strong.includes(` ${t} `);
  // a whole model year means that year: "2017" never matches part of a VIN or stock number
  if (/^(19|20)\d\d$/.test(t)) return exact ? 60 : d.stock === t ? 40 : 0;
  if (exact) return 80;
  if (d.stock === t || d.vin === t) return 90;
  if (d.strong.includes(` ${t}`)) return 60;
  if (d.year && d.year.startsWith(t)) return 50;
  if (d.stock.startsWith(t)) return 40;
  if (t.length >= 3 && d.stock.includes(t)) return 35;
  if (d.vin.startsWith(t) || (t.length >= 4 && d.vin.endsWith(t)) || (t.length >= 5 && d.vin.includes(t))) return 30;
  return t.length >= 3 && d.weak.includes(` ${t}`) ? 20 : 0;
}

/** 0 = no match; higher = closer. Every word has to match something. */
export function searchScore(d: SearchDoc, tokens: string[]): number {
  let sum = 0;
  for (const t of tokens) {
    // "trucks" → truck, "Civics" → Civic
    const s = tokenScore(d, t) || (t.length > 3 && t.endsWith('s') ? tokenScore(d, t.slice(0, -1)) : 0);
    if (!s) return 0;
    sum += s;
  }
  return sum;
}

export interface RelatedFields {
  id: string;
  make: string;
  kind: string;
  year: number | null;
  price: number | null;
}

/** 1 same make and type · 2 same make · 3 same type · 4 anything else */
function tier(v: RelatedFields, x: RelatedFields): number {
  const make = !!v.make && v.make === x.make;
  const kind = !!v.kind && v.kind === x.kind;
  return make && kind ? 1 : make ? 2 : kind ? 3 : 4;
}

/** difference in year and price; 3 model years weigh as much as a quarter of the price. Unknown values count as far. */
function distance(v: RelatedFields, x: RelatedFields): number {
  const year = v.year && x.year ? Math.abs(v.year - x.year) / 3 : v.year ? 3 : 0;
  const price = v.price && x.price ? Math.abs(v.price - x.price) / Math.max(2500, v.price * 0.25) : v.price ? 3 : 0;
  return year + price;
}

/** the vehicles closest to `v`, never `v` itself; `all` = vehicles that are for sale, newest first (the order of ties) */
export function rankRelated<T extends RelatedFields>(v: RelatedFields, all: T[], limit: number): T[] {
  return all
    .filter((x) => x.id !== v.id)
    .map((x) => ({ x, t: tier(v, x), d: distance(v, x) }))
    .sort((a, b) => a.t - b.t || a.d - b.d)
    .slice(0, limit)
    .map((r) => r.x);
}

export const makeKey = compact;
