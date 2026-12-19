/**
 * CarGurus ingestion — validation + dealer-data enrichment (ported 1:1 from CarGurusIngestionService.php).
 *  1. parse()        CSV / TSV / TXT text → header row + rows (delimiter auto-detected)
 *  2. mapHeaders()   pre-flight: the 12 mandatory vehicle columns must exist in the file
 *  3. ingestRows()   every row → record with normalized values, _raw, _issues, _warn
 *  4. dealerMeta()   dealership identity merged into every row (columns 14-20)
 *  5. csv()          the 26 CarGurus columns in the exact CarGurus order — ALWAYS all 26, never anything else
 *
 * COLUMNS is the single source of truth for every CarGurus CSV (SFTP feed, master CSV, audit preview, dry run):
 * 20 original columns + Engine, Fuel Type, Horsepower, Body Style, Drivetrain, Doors (empty when unknown).
 * Other vehicle details and the dealer's own extra file columns (Interior Color, MSRP, Condition…) never go in.
 *  6. audit()        summary for the Platform Admin banner
 *
 * Price: the vehicle's ORIGINAL listing price, exactly as entered — the processing / doc fee is never added to it.
 * Dealer comments: written by cargurusComments() (vehicles/listing-description.ts) in the dealership's format —
 * "2014 TOYOTA COROLLA LE PLUS <notes> Come check it out before it's gone. We have a $199 processing fee." and, after a
 * blank line, "197k miles White $6500 <VIN>". The fee is named in the text only, never added to the Price column.
 * The Facebook Marketplace rotating templates (facebook/fb-copy.ts) are never used for CarGurus.
 */
import { cargurusComments } from '../vehicles/listing-description.js';

export type ColumnKey =
  | 'vin' | 'make' | 'model' | 'year' | 'trim' | 'price' | 'mileage' | 'images' | 'ext' | 'comments' | 'stock' | 'trans' | 'options' | 'processing_fee'
  | 'dealer_id' | 'dealer_name' | 'dealer_street' | 'dealer_city' | 'dealer_state' | 'dealer_zip' | 'dealer_crm_email'
  | 'engine' | 'fuel_type' | 'horsepower' | 'body_style' | 'drivetrain' | 'doors';

export const COLUMNS: [ColumnKey, string, boolean, 'vehicle' | 'dealer'][] = [
  ['vin', 'VIN', true, 'vehicle'],
  ['make', 'Make', true, 'vehicle'],
  ['model', 'Model', true, 'vehicle'],
  ['year', 'Year', true, 'vehicle'],
  ['trim', 'Trim', true, 'vehicle'],
  ['price', 'Price', true, 'vehicle'],
  ['mileage', 'Mileage', true, 'vehicle'],
  ['images', 'Image URLs', true, 'vehicle'],
  ['ext', 'Exterior Color', true, 'vehicle'],
  ['comments', 'Dealer comments on vehicle', true, 'vehicle'],
  ['stock', 'Stock Number', true, 'vehicle'],
  ['trans', 'Transmission Type', true, 'vehicle'],
  ['options', 'Installed Options', false, 'vehicle'],
  ['dealer_id', 'Dealer ID', true, 'dealer'],
  ['dealer_name', 'Dealer Name', true, 'dealer'],
  ['dealer_street', 'Dealer Street Address', true, 'dealer'],
  ['dealer_city', 'Dealer City', true, 'dealer'],
  ['dealer_state', 'Dealer State', true, 'dealer'],
  ['dealer_zip', 'Dealer ZIP', true, 'dealer'],
  ['dealer_crm_email', 'Dealer CRM Email', true, 'dealer'],
  // columns 21-26: always in the file, empty when the vehicle has no value (not required by CarGurus)
  ['engine', 'Engine', false, 'vehicle'],
  ['fuel_type', 'Fuel Type', false, 'vehicle'],
  ['horsepower', 'Horsepower', false, 'vehicle'],
  ['body_style', 'Body Style', false, 'vehicle'],
  ['drivetrain', 'Drivetrain', false, 'vehicle'],
  ['doors', 'Doors', false, 'vehicle'],
];

/** the 6 detail columns 21-26 (record field names) */
export const DETAIL_KEYS = ['engine', 'fuel_type', 'horsepower', 'body_style', 'drivetrain', 'doors'] as const;
export type DetailKey = (typeof DETAIL_KEYS)[number];

const LABEL = Object.fromEntries(COLUMNS.map((c) => [c[0], c[1]])) as Record<ColumnKey, string>;
export const label = (k: ColumnKey) => LABEL[k];

type VehicleKey = 'vin' | 'make' | 'model' | 'year' | 'trim' | 'price' | 'mileage' | 'images' | 'ext' | 'comments' | 'stock' | 'trans' | 'options' | 'processing_fee' | DetailKey;

export const ALIASES: Record<VehicleKey, string[]> = {
  vin: ['vin', 'vinnumber', 'vehiclevin'],
  make: ['make', 'manufacturer'],
  model: ['model', 'modelname'],
  year: ['year', 'modelyear'],
  trim: ['trim', 'trimlevel', 'series'],
  price: ['price', 'sellingprice', 'saleprice', 'internetprice', 'askingprice', 'listprice'],
  processing_fee: ['processingfee', 'processing_fee', 'profee', 'docfee', 'documentationfee', 'dealerfee', 'adminfee'],
  mileage: ['mileage', 'miles', 'odometer'],
  images: ['imageurls', 'imageurl', 'images', 'photourls', 'photos', 'pictures'],
  ext: ['exteriorcolor', 'extcolor', 'exteriorcolour', 'color', 'colour'],
  comments: ['dealercommentsonvehicle', 'dealercomments', 'comments', 'description', 'vehiclecomments'],
  stock: ['stocknumber', 'stock', 'stockno', 'stocknum', 'stock#'],
  trans: ['transmissiontype', 'transmission', 'trans'],
  options: ['installedoptions', 'options', 'features'],
  engine: ['engine', 'enginedescription', 'enginesize'],
  fuel_type: ['fueltype', 'fuel'],
  horsepower: ['horsepower', 'hp'],
  body_style: ['bodystyle', 'body', 'bodytype'],
  drivetrain: ['drivetrain', 'drivetype', 'drive'],
  doors: ['doors', 'numberofdoors', 'doorcount'],
};

export const VEHICLE_MANDATORY: VehicleKey[] = ['vin', 'make', 'model', 'year', 'trim', 'price', 'mileage', 'images', 'ext', 'comments', 'stock', 'trans'];
const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'gif'];
export const MAX_ROWS = 5000;

export const US_STATES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware',
  DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa',
  KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota',
  MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey',
  NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon',
  PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah',
  VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', PR: 'Puerto Rico',
};

export interface CgRecord {
  _row: number;
  vin: string;
  make: string;
  model: string;
  year: number;
  trim: string;
  price: number;
  mileage: number;
  images: string[];
  ext: string;
  comments: string;
  stock: string;
  trans: string;
  options: string;
  /** columns 21-26 (absent on batches saved before the 26-column file: exported as "") */
  engine?: string;
  fuel_type?: string;
  horsepower?: string;
  body_style?: string;
  drivetrain?: string;
  doors?: string;
  _raw: Record<string, string>;
  _issues: Partial<Record<ColumnKey, string[]>>;
  _warn: Partial<Record<ColumnKey, string[]>>;
  /** additional columns of the dealer's file (header → value) — kept for the website only, NEVER in any CarGurus CSV */
  _extra?: Record<string, string>;
}

export interface DealerMeta {
  id: string;
  name: string;
  street: string;
  city: string;
  state: string;
  stateRaw: string;
  zip: string;
  zipRaw: string;
  crmEmail: string;
  crmFormat: string;
  phone: string;
  site: string;
  /** Business details › Default processing fee (named in the Dealer comments when a vehicle has no fee of its own) */
  fee?: string;
}

export const headerRow = () => COLUMNS.map((c) => c[1]);
export const vehicleTemplate = () => COLUMNS.filter((c) => c[3] === 'vehicle').map((c) => c[1]);
export const columnsInfo = () => COLUMNS.map(([key, lab, mandatory, source]) => ({ key, label: lab, mandatory, source }));
export const norm = (h: string) => String(h).trim().toLowerCase().replace(/[^a-z0-9#]/g, '');

/**
 * Dealer comments for CarGurus never mention the processing fee (CarGurus gets the original price; the fee is the
 * dealership's business, shown at the sale). Removes the fee wording only (amounts, "plus $499 doc fee", whole fee
 * sentences or lines) and tidies the punctuation and spacing left behind. The price is never touched here.
 */
const FEE_WORDS = String.raw`(?:processing|doc(?:ument(?:ation)?)?|dealer|admin(?:istrative)?|handling)[ \t]*fees?`;
const MONEY = String.raw`\$?[ \t]*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?(?:[ \t]*(?:usd|dollars))?`;
const FEE_INLINE = [
  // "Processing fee: $499", "plus processing fee of $499", "Doc fee - $499", "processing fee is $499" (fee word first,
  // so a base price written before it — "Price $20,000 processing fee $499" — is never taken)
  new RegExp(String.raw`[ \t]*[(\[]?[ \t]*(?:,[ \t]*)?(?:(?:plus|and|with|incl(?:\.|uding)?)\b|\+)?[ \t]*(?:(?:a|an|the|our)[ \t]+)?${FEE_WORDS}[ \t]*(?:of|is|=|:|-|–|—)?[ \t]*${MONEY}[ \t]*[)\]]?`, 'gi'),
  // "plus $499 processing fee", "+ $499 doc fee", "($499 dealer fee)" — only with a connector or bracket in front
  new RegExp(String.raw`[ \t]*(?:,[ \t]*)?(?:[(\[]|(?:plus|and|with|incl(?:\.|uding)?)\b|\+)[ \t]*${MONEY}[ \t]*${FEE_WORDS}[ \t]*[)\]]?`, 'gi'),
];
const FEE_MENTION = new RegExp(String.raw`\b${FEE_WORDS}\b`, 'i');

export function stripFeeText(input: unknown): string {
  let s = String(input ?? '');
  if (!s.trim() || !/fee/i.test(s)) return s.trim();
  for (const re of FEE_INLINE) s = s.replace(re, ' ');
  // any sentence / line that still talks about the fee goes as a whole
  s = s
    .split(/\r?\n/)
    .map((line) =>
      line
        .split(/(?<=[.!?])\s+/)
        .filter((sentence) => !FEE_MENTION.test(sentence))
        .join(' '),
    )
    .join('\n');
  return s
    .replace(/[ \t]+/g, ' ')
    .replace(/ +([.,;:!?)\]])/g, '$1') // "Price $20,000 ." -> "Price $20,000."
    .replace(/([(\[]) +/g, '$1')
    .replace(/\(\s*\)|\[\s*\]/g, '') // empty brackets
    .replace(/([.,;:!?])(?:[ \t]*[.,;:])+/g, '$1') // ". ." / ", ." / ".," -> one mark
    .replace(/[ \t]*([|•·\/]|\s-\s|\s–\s|\s—\s)[ \t]*(?:(?:[|•·\/]|-|–|—)[ \t]*)+/g, (_m, sep) => ` ${String(sep).trim()} `) // "a | | b" -> "a | b"
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '' && !/^[-–—•*|·,.;:]+$/.test(l)) // empty lines and orphaned separator lines
    .join('\n')
    .replace(/^[\s\-–—•*|·,;:]+|[\s\-–—•*|·,;:]+$/g, '') // leading / trailing separators
    .trim();
}

/** A stored CarGurus CSV with the processing fee wording taken out of "Dealer comments on vehicle" (prices untouched). */
export function scrubFeedCsv(text: string | null | undefined): string | null {
  if (text === null || text === undefined) return null;
  if (!/fee/i.test(text)) return text;
  const [h, rows] = parse(text);
  const ic = h.findIndex((x) => norm(x) === norm('Dealer comments on vehicle'));
  if (ic < 0 || !h.length) return text;
  const out = [h, ...rows.map((r) => r.map((v, i) => (i === ic ? stripFeeText(v) : v)))];
  return out.map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
}

/** Why CarGurus could not download this photo link ('' = it is a public internet address). */
export function publicUrlProblem(u: string): string {
  let host = '';
  try {
    host = new URL(u).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  } catch {
    return 'Not a valid address';
  }
  if (!host) return 'Not a valid address';
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.test'))
    return 'Photo link points to this computer / a private name, CarGurus cannot download it (set the dealership website address)';
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host === '::1' || /^f[cd][0-9a-f]{2}:/i.test(host))
    return 'Photo link uses a private network address, CarGurus cannot download it';
  if (!host.includes('.') && !host.includes(':')) return 'Photo link has no public domain, CarGurus cannot download it';
  return '';
}

export interface FeedCheck {
  id: string;
  label: string;
  ok: boolean;
  detail?: string;
}

/**
 * Reads a finished CarGurus file back the way CarGurus would and checks it: exact header, every row the same width
 * (nothing shifted by a comma / quote / new line), unique VINs, real prices and mileage, public photo links, and no
 * processing-fee wording in the comments. errors block an upload; warnings are shown.
 */
export function validateFeedPayload(text: string) {
  const checks: FeedCheck[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];
  const add = (id: string, labelText: string, bad: string[], blocking = true, max = 5) => {
    const ok = bad.length === 0;
    checks.push({ id, label: labelText, ok, detail: ok ? undefined : bad.slice(0, max).join(' · ') + (bad.length > max ? ` · +${bad.length - max} more` : '') });
    if (!ok) (blocking ? errors : warnings).push(`${labelText}: ${bad.slice(0, max).join(' · ')}${bad.length > max ? ` (+${bad.length - max} more)` : ''}`);
  };
  const raw = String(text || '');
  add('encoding', 'UTF-8 text without byte-order mark', raw.charCodeAt(0) === 0xfeff ? ['file starts with a BOM'] : []);
  add('lineEnd', 'File ends with a line break', raw && !raw.endsWith('\n') ? ['last line has no line break'] : [], false);
  // strict RFC 4180 read with a comma (no delimiter guessing)
  const rows = parseDelimited(raw.replace(/\r\n?/g, '\n'), ',').filter((r) => r.some((c) => c !== ''));
  const header = rows[0] || [];
  const data = rows.slice(1);
  const expected = headerRow();
  add('header', `Header row is exactly the ${expected.length} CarGurus columns in order`, header.join('|') === expected.join('|') ? [] : [`got "${header.join(', ')}"`]);
  const col = (name: string) => header.indexOf(name);
  const width = header.length;
  add('width', `Every row has ${width} columns (nothing shifted by commas, quotes or line breaks)`, data.map((r, i) => (r.length !== width ? `row ${i + 2}: ${r.length} columns` : '')).filter(Boolean));
  // CarGurus needs every vehicle on one physical line — no line breaks even inside quoted descriptions
  const lc = lineCheck(raw);
  add('oneLine', 'Every vehicle is on one line (no line breaks inside any value)', [
    ...lc.multiLine.map((x) => `${x} has a line break`),
    ...(lc.lines !== lc.expectedLines ? [`${lc.lines} lines for ${lc.vehicles} vehicles + header (expected ${lc.expectedLines})`] : []),
  ]);
  const at = (r: string[], name: string) => (col(name) > -1 ? String(r[col(name)] ?? '') : '');
  const vins = new Map<string, number>();
  const dupVin: string[] = [];
  const badVin: string[] = [];
  const badPrice: string[] = [];
  const badMiles: string[] = [];
  const badYear: string[] = [];
  const badImg: string[] = [];
  const httpImg: string[] = [];
  const noImg: string[] = [];
  const emptyReq: string[] = [];
  const maxYear = new Date().getFullYear() + 2;
  // vehicle details may be empty (sent as they are); the dealer columns come from the dealership profile
  const required = ['VIN', 'Make', 'Model', 'Year', 'Trim', 'Price', 'Mileage', 'Image URLs', 'Exterior Color', 'Dealer comments on vehicle', 'Stock Number', 'Transmission Type'];
  const dealerRequired = ['Dealer ID', 'Dealer Name', 'Dealer Street Address', 'Dealer City', 'Dealer State', 'Dealer ZIP', 'Dealer CRM Email'];
  const emptyDealer: string[] = [];
  data.forEach((r, i) => {
    const line = i + 2;
    const vin = at(r, 'VIN').toUpperCase();
    if (vin && !/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) badVin.push(`row ${line}: "${vin}"`);
    if (vin) {
      if (vins.has(vin)) dupVin.push(`${vin} (rows ${vins.get(vin)} and ${line})`);
      else vins.set(vin, line);
    }
    const price = at(r, 'Price');
    if (price && (!/^\d+(\.\d{1,2})?$/.test(price) || +price <= 0)) badPrice.push(`row ${line}: "${price}"`);
    const miles = at(r, 'Mileage');
    if (miles && !/^\d+$/.test(miles)) badMiles.push(`row ${line}: "${miles}"`);
    const y = at(r, 'Year');
    if (y && (!/^\d{4}$/.test(y) || +y < 1980 || +y > maxYear)) badYear.push(`row ${line}: "${y}"`);
    const imgs = at(r, 'Image URLs').split(',').map((x) => x.trim()).filter(Boolean);
    if (!imgs.length) noImg.push(`row ${line}`);
    for (const u of imgs) {
      if (!/^https?:\/\/\S+$/i.test(u)) badImg.push(`row ${line}: "${u.slice(0, 80)}" is not an absolute link`);
      else {
        const pr = publicUrlProblem(u);
        if (pr) badImg.push(`row ${line}: ${u.slice(0, 80)} (${pr.split(',')[0]})`);
        else if (/^http:/i.test(u)) httpImg.push(`row ${line}`);
      }
    }
    for (const name of required) if (col(name) > -1 && !at(r, name).trim()) emptyReq.push(`row ${line}: ${name}`);
    for (const name of dealerRequired) if (col(name) > -1 && !at(r, name).trim()) emptyDealer.push(`row ${line}: ${name}`);
  });
  // vehicle details: reported, never blocking — every vehicle is sent as it is (missing details are empty columns)
  add('vin', 'Every VIN given is 17 valid characters', badVin, false);
  add('vinUnique', 'No VIN appears twice', dupVin, false);
  add('price', 'Prices given are plain numbers above 0 (the original listing price, no processing fee added)', badPrice, false);
  add('mileage', 'Mileages given are whole numbers', badMiles, false);
  add('year', `Years given are between 1980 and ${maxYear}`, badYear, false);
  add('required', 'Vehicle details CarGurus shows best are filled in', emptyReq, false);
  add('images', 'Every vehicle has at least one photo', noImg, false);
  add('imagesPublic', 'Photo links are absolute, public internet addresses', [...new Set(badImg)], false);
  add('imagesHttps', 'Photo links use https', [...new Set(httpImg)], false);
  // the dealer columns (dealership profile) stay required
  add('dealer', 'Dealer columns are filled in (dealership profile)', emptyDealer);
  return { header, dataRows: data.length, checks, errors, warnings };
}

/** RFC-4180 style CSV line splitter for one delimiter (handles quotes and new lines inside quotes). */
function parseDelimited(text: string, delim: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

export function parse(text: string): [string[], string[][]] {
  const t = String(text).replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const first = t.split('\n', 1)[0];
  let best = ',';
  let bestN = 0;
  for (const d of [',', '\t', ';', '|']) {
    const n = parseDelimited(first, d)[0]?.length ?? 0;
    if (n > bestN) {
      bestN = n;
      best = d;
    }
  }
  const rows = parseDelimited(t, best)
    .map((r) => r.map((c) => c.trim()))
    .filter((r) => r.some((c) => c !== ''));
  if (!rows.length) return [[], []];
  return [rows[0], rows.slice(1)];
}

export function mapHeaders(headers: string[]) {
  const map: Partial<Record<VehicleKey, number>> = {};
  headers.forEach((h, i) => {
    const n = norm(h);
    for (const [k, al] of Object.entries(ALIASES) as [VehicleKey, string[]][]) if (map[k] === undefined && al.includes(n)) map[k] = i;
  });
  const missing: string[] = [];
  const found: { field: string; level: string; found: string }[] = [];
  for (const k of Object.keys(ALIASES) as VehicleKey[]) {
    const mand = VEHICLE_MANDATORY.includes(k);
    if (mand && map[k] === undefined) missing.push(label(k));
    found.push({ field: label(k), level: mand ? 'required' : 'optional', found: map[k] !== undefined ? headers[map[k]!] : '' });
  }
  return { map, missing, found };
}

const short = (u: string) => (u.length > 70 ? u.slice(0, 67) + '...' : u);

export function vinCheckDigitOk(vin: string): boolean {
  const letters = 'ABCDEFGHJKLMNPRSTUVWXYZ';
  const vals = [1, 2, 3, 4, 5, 6, 7, 8, 1, 2, 3, 4, 5, 7, 9, 2, 3, 4, 5, 6, 7, 8, 9];
  const w = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];
  let sum = 0;
  for (let i = 0; i < 17; i++) {
    const c = vin[i];
    sum += (/\d/.test(c) ? Number(c) : vals[letters.indexOf(c)]) * w[i];
  }
  const r = sum % 11;
  return vin[8] === (r === 10 ? 'X' : String(r));
}

/**
 * headers === null: rows are objects with canonical keys (website inventory), numbered 1..n.
 * Otherwise line numbers match the file (header = line 1).
 */
export function ingestRows(headers: string[] | null, rows: (string[] | Record<string, unknown>)[], map?: Partial<Record<VehicleKey, number>>): CgRecord[] {
  if (headers && !map) map = mapHeaders(headers).map;
  const out: CgRecord[] = [];
  const seenVin: Record<string, number> = {};
  const seenStock: Record<string, number> = {};
  const maxYear = new Date().getUTCFullYear() + 1;
  rows.forEach((r, i) => {
    const line = headers === null ? i + 1 : i + 2;
    const raw: Record<string, string> = {};
    for (const k of Object.keys(ALIASES) as VehicleKey[]) {
      let v: unknown;
      if (headers === null) {
        v = (r as Record<string, unknown>)[k] ?? '';
        if (Array.isArray(v)) v = v.join('|');
      } else v = map![k] !== undefined ? (r as string[])[map![k]!] ?? '' : '';
      raw[k] = String(v ?? '').trim();
    }
    const iss: Partial<Record<ColumnKey, string[]>> = {};
    const wrn: Partial<Record<ColumnKey, string[]>> = {};
    const add = (k: ColumnKey, m: string) => (iss[k] ||= []).push(m);
    const warn = (k: ColumnKey, m: string) => (wrn[k] ||= []).push(m);

    const vin = raw.vin.replace(/[\s-]+/g, '').toUpperCase();
    if (vin === '') add('vin', 'Missing VIN');
    else if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) add('vin', `Invalid VIN "${vin}": must be exactly 17 letters/digits, without I, O or Q`);
    else if (!vinCheckDigitOk(vin)) warn('vin', 'VIN fails the check-digit test (normal for some imported vehicles): please double-check it');
    if (vin !== '' && seenVin[vin]) add('vin', `Duplicate VIN (also on row ${seenVin[vin]})`);
    else if (vin !== '') seenVin[vin] = line;

    const make = raw.make.replace(/\s+/g, ' ');
    const model = raw.model.replace(/\s+/g, ' ');
    if (!make) add('make', 'Missing Make');
    if (!model) add('model', 'Missing Model');

    const y = raw.year;
    if (y === '') add('year', 'Missing Year');
    else if (!/^\d{4}$/.test(y) || +y < 1980 || +y > maxYear) add('year', `Invalid Year "${y}": use a 4-digit year between 1980 and ${maxYear}`);

    // the ORIGINAL listing price: a processing / doc fee column (or vehicle setting) is never added to it
    const pRaw = raw.price.replace(/,/g, '').replace(/[^0-9.]/g, '');
    const basePrice = pRaw !== '' && !isNaN(+pRaw) ? +pRaw : 0;

    if (raw.price === '') add('price', 'Missing Price');
    else if (pRaw === '' || isNaN(+pRaw) || basePrice <= 0) add('price', `Invalid Price "${raw.price}": must be a number greater than 0`);

    const mRaw = raw.mileage;
    const m = mRaw.replace(/\s*(mi|miles|km)\.?$/i, '').replace(/,/g, '').replace(/[^0-9.]/g, '');
    if (mRaw === '') add('mileage', 'Missing Mileage');
    else if (m === '' || isNaN(+m) || Math.floor(+m) !== +m) add('mileage', `Invalid Mileage "${mRaw}": must be a whole number (odometer reading)`);
    else if (+m === 0) warn('mileage', 'Mileage is 0: only correct for brand-new vehicles');

    const st = raw.stock;
    if (st === '') add('stock', 'Missing Stock Number');
    else if (!/^[A-Za-z0-9\-_./#]{1,40}$/.test(st)) add('stock', `Invalid Stock Number "${st}": letters, digits and - _ . / # only (max 40)`);
    if (st !== '' && seenStock[st.toLowerCase()]) add('stock', `Duplicate Stock Number (also on row ${seenStock[st.toLowerCase()]})`);
    else if (st !== '') seenStock[st.toLowerCase()] = line;

    const imgs: string[] = [];
    if (raw.images === '') add('images', 'Missing Image URLs');
    else {
      for (let u of raw.images.split(/\s*[,|;\n]\s*|\s+(?=https?:\/\/)/i)) {
        u = u.trim().replace(/^["']|["']$/g, '');
        if (!u) continue;
        if (!/^https?:\/\/[^\s/$.?#][^\s]*$/i.test(u)) {
          add('images', `Not a valid image URL: "${short(u)}" (must start with http:// or https://)`);
          continue;
        }
        let path = '';
        try {
          path = new URL(u).pathname;
        } catch {
          path = '';
        }
        const ext = (path.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
        if (ext && !IMAGE_EXT.includes(ext) && /^[a-z0-9]{2,5}$/.test(ext)) {
          add('images', `Image URL format not supported (.${ext}): only JPEG, JPG, PNG or GIF - ${short(u)}`);
          continue;
        }
        const pub = publicUrlProblem(u);
        if (pub) {
          add('images', `${pub}: ${short(u)}`);
          continue;
        }
        if (/^http:\/\//i.test(u)) warn('images', `Photo is not on https (CarGurus prefers secure links): ${short(u)}`);
        if (!ext) warn('images', `Format cannot be confirmed from the link (no .jpg/.png/.gif ending): ${short(u)}`);
        if (!imgs.includes(u)) imgs.push(u);
      }
      if (!imgs.length && !iss.images) add('images', 'Missing Image URLs');
    }

    const rec: CgRecord = {
      _row: line,
      vin,
      make,
      model,
      year: /^\d{4}$/.test(y) ? +y : 0,
      trim: raw.trim.replace(/\s+/g, ' '),
      price: basePrice > 0 ? Math.round(basePrice * 100) / 100 : 0,
      mileage: m !== '' && !isNaN(+m) ? Math.trunc(+m) : 0,
      images: imgs,
      ext: raw.ext.replace(/\s+/g, ' '),
      comments: stripFeeText(raw.comments).replace(/\s+/g, ' ').trim(),
      stock: st,
      trans: raw.trans.replace(/\s+/g, ' '),
      options: raw.options
        .split(/\s*[|;,\n]\s*/)
        .map((s) => s.trim())
        .filter(Boolean)
        .join(', '),
      engine: raw.engine.replace(/\s+/g, ' '),
      fuel_type: raw.fuel_type.replace(/\s+/g, ' '),
      horsepower: raw.horsepower.replace(/\s+/g, ' '),
      body_style: raw.body_style.replace(/\s+/g, ' '),
      drivetrain: raw.drivetrain.replace(/\s+/g, ' '),
      doors: raw.doors.replace(/\s+/g, ' '),
      _raw: raw,
      _issues: iss,
      _warn: wrn,
    };
    // Dealer comments are always written for the vehicle (cargurusComments), so an empty description is no problem
    for (const k of ['trim', 'ext', 'trans'] as const) if (rec[k] === '') add(k, `Missing ${label(k)}`);
    out.push(rec);
  });
  return out;
}

export const recordValid = (r: CgRecord) => !r._issues || Object.keys(r._issues).length === 0;

export function dealerIssues(m: DealerMeta) {
  const i: Partial<Record<ColumnKey, string[]>> = {};
  const add = (k: ColumnKey, s: string) => (i[k] ||= []).push(s);
  if (!m.id) add('dealer_id', 'Missing Dealer ID (set it in Platform Admin > dealership > Settings)');
  else if (!/^[A-Za-z0-9][A-Za-z0-9_-]{1,29}$/.test(m.id)) add('dealer_id', 'Invalid Dealer ID');
  if (!m.name) add('dealer_name', 'Missing Dealer Name (Business details)');
  if (!m.street) add('dealer_street', 'Missing Dealer Street Address (Business details)');
  if (!m.city) add('dealer_city', 'Missing Dealer City (Business details)');
  if (!m.state) add('dealer_state', 'Missing Dealer State (Business details)');
  else if (!US_STATES[m.state]) add('dealer_state', `Dealer State must be a 2-letter US state code (e.g. VA, WV, NC), not "${m.stateRaw}"`);
  if (!m.zipRaw) add('dealer_zip', 'Missing Dealer ZIP (Business details)');
  else if (!/^\d{5}$/.test(m.zip)) add('dealer_zip', `Dealer ZIP must be a 5-digit ZIP code, not "${m.zipRaw}"`);
  if (!m.crmEmail) add('dealer_crm_email', "Missing Dealer CRM Email (Platform Admin > dealership > Settings, or the dealer's inquiry email)");
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(m.crmEmail)) add('dealer_crm_email', 'Dealer CRM Email is not a valid email address');
  return i;
}

export function profile(m: DealerMeta) {
  const iss = dealerIssues(m);
  const keys: ColumnKey[] = ['dealer_id', 'dealer_name', 'dealer_street', 'dealer_city', 'dealer_state', 'dealer_zip', 'dealer_crm_email'];
  const missing = keys.filter((k) => iss[k]).map((k) => ({ field: label(k), issue: iss[k]![0] }));
  const done = keys.length - missing.length;
  return { complete: missing.length === 0, percent: Math.round((100 * done) / keys.length), done, total: keys.length, missing, issues: iss };
}

/** The vehicle's original listing price: the price as entered (batches saved before this change stored the price
 *  with the processing fee added — their entered price, `_raw.price`, is used instead). Never a fee on top. */
export function originalPrice(r: CgRecord): number {
  const raw = r._raw ? String(r._raw.price ?? '').replace(/,/g, '').replace(/[^0-9.]/g, '') : '';
  const entered = raw !== '' && !isNaN(+raw) ? +raw : 0;
  return entered > 0 ? Math.round(entered * 100) / 100 : Number(r.price) || 0;
}

/**
 * CarGurus "Dealer comments on vehicle" for a record: the dealership description (vehicles/listing-description.ts) —
 * "YEAR MAKE MODEL TRIM <the dealer's notes> Come check it out before it's gone. We have a $<fee> processing fee."
 * then a blank line and "<mileage>k miles <Color> $<original price> <VIN>". Rebuilt every time from the record (the
 * writer recognises its own header / closing / spec line), so it always shows the current price, mileage and fee.
 */
export function commentsFor(r: CgRecord, m: Partial<DealerMeta> | null | undefined): string {
  return cargurusComments(
    {
      year: r.year || '',
      make: r.make,
      model: r.model,
      trim: r.trim,
      exteriorColor: r.ext,
      engine: r.engine,
      transmission: r.trans,
      drivetrain: r.drivetrain,
      mileage: r._raw ? r._raw.mileage : r.mileage,
      price: originalPrice(r),
      vin: r.vin,
      processingFee: r._raw ? r._raw.processing_fee : '',
      features: String(r.options ?? '').split(/\s*,\s*/).filter(Boolean),
      notes: String(r.comments ?? ''),
    },
    { name: m?.name, city: m?.city, state: m?.state, phone: m?.phone, fee: m?.fee },
  );
}

export function exportValues(r: CgRecord, m: DealerMeta): string[] {
  // never throws on a vehicle with missing details or photos (older stored batches may lack fields too): every
  // missing value is "" and the row always has exactly the 26 columns
  const s = (x: unknown) => (x === null || x === undefined ? '' : String(x));
  // the original listing price — no processing / doc fee is ever added
  const price = originalPrice(r);
  // mileage: "" when the vehicle has none (0 only when 0 was given)
  const milesGiven = r._raw ? s(r._raw.mileage).trim() !== '' : Number.isFinite(Number(r.mileage)) && r.mileage !== null && r.mileage !== undefined;
  const miles = Number(r.mileage);
  const out = [
    s(r.vin),
    s(r.make),
    s(r.model),
    r.year ? s(r.year) : '',
    s(r.trim),
    price > 0 ? (Number.isInteger(price) ? String(price) : price.toFixed(2)) : '',
    milesGiven && Number.isFinite(miles) ? String(Math.trunc(miles)) : '',
    (Array.isArray(r.images) ? r.images : []).filter(Boolean).map((u) => s(u).replace(/,/g, '%2C')).join(','),
    s(r.ext),
    commentsFor(r, m),
    s(r.stock),
    s(r.trans),
    s(r.options),
    s(m?.id),
    s(m?.name),
    s(m?.street),
    s(m?.city),
    s(m?.state),
    s(m?.zip),
    s(m?.crmEmail),
    // 21-26: always present, "" when unknown
    ...DETAIL_KEYS.map((k) => String(r[k] ?? '').replace(/\s+/g, ' ').trim()),
  ];
  return COLUMNS.map((_, i) => out[i] ?? '');
}

/**
 * One CarGurus CSV value on ONE physical line: every line break (\r\n, \r, \n, and the Unicode line / paragraph
 * separators) becomes a single space, runs of spaces / tabs collapse to one space, and the ends are trimmed.
 * CarGurus' parser needs each vehicle on a single continuous line, even inside quotes (their report, Dec 2026).
 * Only the CarGurus files use this — the descriptions in the database and on the website keep their line breaks.
 */
export function oneLineText(v: unknown): string {
  return String(v ?? '')
    .replace(/\r\n|\r|\n|\u2028|\u2029|\u0085/g, ' ')
    .replace(/[ \t\f\v\u00a0]+/g, ' ')
    .trim();
}

/** one CarGurus CSV cell: one line (oneLineText), quoted when it has a comma or a quote (quotes doubled, RFC 4180) */
export function csvCell(v: unknown): string {
  const t = oneLineText(v);
  return /[",]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
}

/**
 * Any CarGurus CSV text rewritten so every record is on ONE physical line: read (quotes and line breaks inside
 * quotes understood), every cell made one line, written back with "\n" between records and a final "\n".
 * Used on every file that leaves the platform for CarGurus (SFTP / FTP upload, private CSV link, dry run), so feeds
 * approved before this rule are cleaned on the way out too. Idempotent; the header and column order are untouched.
 */
export function oneLineCsv(text: string | null | undefined): string {
  const t = String(text ?? '');
  if (!t.trim()) return t;
  const rows = parseDelimited(t.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'), ',').filter((r) => r.some((c) => c !== ''));
  return rows.map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
}

/**
 * The single-line check of a CarGurus file: physical lines vs records (header + one line per vehicle) and the
 * records that still span several lines. ok = every vehicle on exactly one line.
 */
export function lineCheck(text: string | null | undefined) {
  const raw = String(text ?? '');
  const lines = raw.split('\n').filter((x, i, a) => !(i === a.length - 1 && x === '')).length;
  const rows = parseDelimited(raw.replace(/\r\n?/g, '\n'), ',').filter((r) => r.some((c) => c !== ''));
  const vehicles = Math.max(0, rows.length - 1);
  const multi: string[] = [];
  const iv = (rows[0] || []).indexOf('VIN');
  rows.slice(1).forEach((r, i) => {
    if (r.some((c) => /[\r\n\u2028\u2029\u0085]/.test(c))) multi.push(`row ${i + 2}${iv > -1 && r[iv] ? ` (VIN ${r[iv]})` : ''}`);
  });
  const carriageReturns = (raw.match(/\r/g) || []).length;
  return { lines, vehicles, expectedLines: vehicles + 1, multiLine: multi, carriageReturns, ok: lines === vehicles + 1 && !multi.length && !carriageReturns };
}

/**
 * Every CarGurus CSV (SFTP feed, Platform Admin master CSV, website CarGurus file): exactly the 26 COLUMNS in
 * CarGurus order, and nothing else — the dealer's additional columns are never written.
 */
export function csv(records: CgRecord[], m: DealerMeta, _onlyValid = false): string {
  // every vehicle is written, also with missing photos / details (empty columns): `_onlyValid` is no longer used
  void _onlyValid;
  const lines = [headerRow().map(csvCell).join(',')];
  for (const r of records || []) {
    if (!r) continue;
    lines.push(exportValues(r, m).map(csvCell).join(','));
  }
  return lines.join('\n') + '\n';
}

/** the header of feeds approved before the 26-column file (first 20 columns) */
export const LEGACY_HEADER = COLUMNS.slice(0, 20).map((c) => c[1]);

/** Dealer columns of the CarGurus file (filled in automatically from the dealership profile, never kept as extra). */
export const DEALER_COLUMN_NORMS = new Set(COLUMNS.filter((c) => c[3] === 'dealer').map((c) => norm(c[1])));

export function audit(records: CgRecord[], m: DealerMeta) {
  const checks = VEHICLE_MANDATORY.map((k) => ({ key: k, label: label(k), failed: 0 }));
  let issues = 0;
  let invalid = 0;
  let warnings = 0;
  for (const r of records) {
    if (!recordValid(r)) invalid++;
    for (const k of Object.keys(r._issues || {})) {
      issues++;
      const c = checks.find((x) => x.key === k);
      if (c) c.failed++;
    }
    for (const list of Object.values(r._warn || {})) warnings += list!.length;
  }
  const pr = profile(m);
  return {
    total: records.length,
    valid: records.length - invalid,
    invalid,
    issues,
    warnings,
    checks,
    passedChecks: checks.filter((c) => c.failed === 0).length,
    allPassed: issues === 0,
    profile: pr,
    ready: issues === 0 && pr.complete,
  };
}

export function issueList(records: CgRecord[], limit = 500) {
  const o: { row: number; field: string; issue: string; vehicle: string }[] = [];
  for (const r of records)
    for (const [k, list] of Object.entries(r._issues || {}))
      for (const msg of list!) {
        o.push({ row: r._row, field: label(k as ColumnKey), issue: msg, vehicle: [r.year || '', r.make, r.model].join(' ').trim() });
        if (o.length >= limit) return o;
      }
  return o;
}

export function warningList(records: CgRecord[], limit = 200) {
  const o: { row: number; field: string; issue: string }[] = [];
  for (const r of records)
    for (const [k, list] of Object.entries(r._warn || {}))
      for (const msg of list!) {
        o.push({ row: r._row, field: label(k as ColumnKey), issue: msg });
        if (o.length >= limit) return o;
      }
  return o;
}

export function buildDealerMeta(p: { dealerCode: string; name: string; street: string; city: string; state: string; zip: string; crmEmail: string; crmFormat: string; phone: string; site: string }): DealerMeta {
  let state = p.state.trim().toUpperCase();
  if (state.length > 2) {
    const hit = Object.entries(US_STATES).find(([, n]) => n.toLowerCase() === p.state.trim().toLowerCase());
    if (hit) state = hit[0];
  }
  const zipRaw = p.zip.trim();
  const zm = zipRaw.match(/^(\d{5})(-\d{4})?$/);
  return {
    id: p.dealerCode,
    name: p.name.trim(),
    street: p.street.trim(),
    city: p.city.trim(),
    state,
    stateRaw: p.state,
    zip: zm ? zm[1] : zipRaw,
    zipRaw,
    crmEmail: p.crmEmail.trim(),
    crmFormat: p.crmFormat === 'adf' ? 'ADF/XML' : 'Plain text',
    phone: p.phone,
    site: p.site,
  };
}
