/**
 * The dealership vehicle description, in the dealer's own house format. One writer, shared word for word by the
 * backend (backend/src/vehicles/listing-description.ts) and the three dealer portals (lib/listing-description.ts):
 *
 *   2014 TOYOTA COROLLA LE PLUS Clean Title. Only 2 owners per Autocheck. … Come check it out before it's gone. We have a $199 processing fee.
 *
 *   197k miles White $6500 2T1BURHE3EC110183
 *
 * Paragraph 1: YEAR MAKE MODEL TRIM in capitals, the dealer's own notes word for word (or short factual sentences
 * written from the vehicle's details when there are none), "Come check it out before it's gone." and
 * "We have a $<fee> processing fee." (the vehicle's fee, else the dealership's Default processing fee; left out when
 * there is no fee).
 * Paragraph 2: mileage in k, exterior color, the ORIGINAL price (never with the fee) and the VIN.
 * Used by Add / Edit vehicle (VIN lookup, manual form, AI photos / walkaround video) and the CarGurus "Dealer comments".
 * The Facebook Marketplace rotating templates (backend/src/facebook/fb-copy.ts) are separate and never used here.
 *
 * Building it again from its own output gives the same text (the header, the closing lines and the spec line of the
 * old text are recognised and replaced), so a price, mileage or fee change simply rewrites those parts.
 */

export interface ListingFacts {
  year?: unknown;
  make?: unknown;
  model?: unknown;
  trim?: unknown;
  bodyStyle?: unknown;
  vehicleType?: unknown;
  condition?: unknown;
  certified?: unknown;
  exteriorColor?: unknown;
  interiorColor?: unknown;
  engine?: unknown;
  horsepower?: unknown;
  transmission?: unknown;
  drivetrain?: unknown;
  fuelType?: unknown;
  mileage?: unknown;
  /** the ORIGINAL listing price (never with the processing fee) */
  price?: unknown;
  vin?: unknown;
  /** the vehicle's own processing fee ('' / 0 = use the dealership's default) */
  processingFee?: unknown;
  owners?: unknown;
  accidents?: unknown;
  /** installed equipment / options (array, or text separated by commas, | ; or new lines) */
  features?: unknown;
  safetyFeatures?: unknown;
  /** the dealer's own words: kept word for word as the body of paragraph 1 */
  notes?: unknown;
}

export interface ListingDealer {
  name?: unknown;
  city?: unknown;
  state?: unknown;
  phone?: unknown;
  /** Business details › Default processing fee */
  fee?: unknown;
}

export const CLOSING = "Come check it out before it's gone.";

const str = (x: unknown) => String(x ?? '').replace(/\s+/g, ' ').trim();
const num = (x: unknown) => {
  const n = Number(String(x ?? '').replace(/,/g, '').replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const money = (n: number) => `$${Number.isInteger(n) ? String(n) : n.toFixed(2)}`;

const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}\u{20E3}\u{2190}-\u{21FF}✓✔✅❌★☆•►▶◆■□●○]/gu;
/** the closing line the writer adds itself (and look-alike pressure lines), so it is never there twice */
const CLOSING_RE = /\b(?:come (?:check|see|take a look|by)|check it out|before it'?s (?:gone|sold)|won'?t last|will not last|wont last|don'?t miss|going fast|hurry)\b/i;
const FEE_RE = /\b(?:processing|doc(?:ument(?:ation)?)?|dealer|admin(?:istrative)?|handling)\s*fees?\b/i;
/** price amounts and the VIN: they belong in the spec line */
const PRICE_RE = /\$\s?\d/;
const VIN_RE = /\b[A-HJ-NPR-Z0-9]{17}\b/i;
/** an old spec line: "197k miles White $6500 2T1BU…" (any order / part of it) */
const SPEC_LINE = /^\s*(?:[\d,.]+\s*k?\s*(?:mi|miles)\b)?[\w\s/-]{0,25}(?:\$\s?[\d,.]+)?\s*(?:[A-HJ-NPR-Z0-9]{17})?\s*$/i;

/** "197k miles" (thousands rounded), "850 miles" below 1,000 */
export function milesText(m: unknown): string {
  const n = num(m);
  if (!n) return '';
  return n >= 1000 ? `${Math.round(n / 1000)}k miles` : `${Math.round(n)} miles`;
}

/** "white" / "DARK GRAY" → "White" / "Dark Gray" */
export function colorText(c: unknown): string {
  return str(c)
    .toLowerCase()
    .replace(/\b[a-z]/g, (x) => x.toUpperCase());
}

/** Paragraph 2: "197k miles White $6500 2T1BURHE3EC110183" (parts that are missing are left out) */
export function specLine(f: ListingFacts): string {
  const color = colorText(f.exteriorColor);
  const price = num(f.price);
  const vin = str(f.vin).replace(/\s+/g, '').toUpperCase();
  return [milesText(f.mileage), color && color.toLowerCase() !== 'other' ? color : '', price ? money(Math.round(price * 100) / 100) : '', vin].filter(Boolean).join(' ');
}

/** "2014 TOYOTA COROLLA LE PLUS" */
export function headerText(f: ListingFacts): string {
  const year = /^\d{4}$/.test(str(f.year)) ? str(f.year) : '';
  return [year, str(f.make), str(f.model), str(f.trim)].filter(Boolean).join(' ').toUpperCase();
}

const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The dealer's own words, kept as they wrote them: only what the writer adds itself is taken out (their
 * "2019 KIA NIRO LX" heading, "Come check it out…" lines, fee sentences, and the price / VIN / spec line), emojis
 * are dropped, "!!!" becomes ".", and every sentence starts with a capital letter and ends with a full stop.
 */
export function cleanDealerNotes(notes: unknown, f: ListingFacts = {}): string[] {
  let t = String(notes ?? '')
    .replace(/\r/g, '')
    .replace(EMOJI, ' ')
    .trim();
  if (!t) return [];
  // the heading at the very start ("2014 TOYOTA COROLLA LE PLUS Clean Title." → "Clean Title.")
  const before = t;
  // the header this writer puts first (exactly), then looser forms of the year / make / model heading
  const head = headerText(f);
  if (head && t.toUpperCase().startsWith(head.toUpperCase())) t = t.slice(head.length).replace(/^[\s,:.-]+/, '');
  const name = [f.year, f.make, f.model].map(str).filter(Boolean);
  if (name.length >= 2) t = t.replace(new RegExp(`^\\s*${name.map(esc).join('\\s+')}(?:\\s+${esc(str(f.trim))})?(?=[\\s,:.-]|$)[\\s,:.-]*`, 'i'), '');
  t = t.replace(/^\s*(?:19|20)\d{2}\s+(?:[A-Z0-9][A-Z0-9/&().,-]*\s+){1,6}(?=[A-Z][a-z])/, '');
  if (t !== before) t = t.replace(/^(?:[A-Z0-9][A-Z0-9/&(),-]*\s+){1,6}(?=[A-Z][a-z])/, '');
  const parts = t
    .split(/\n+|(?<=[.!?])\s+/)
    .map((x) => x.trim())
    .filter(Boolean);
  const out: string[] = [];
  for (const p0 of parts) {
    if (CLOSING_RE.test(p0) || FEE_RE.test(p0) || PRICE_RE.test(p0) || VIN_RE.test(p0)) continue;
    if (SPEC_LINE.test(p0) && /\b(?:mi|miles)\b/i.test(p0)) continue;
    let p = p0
      .replace(/[*_~^#<>{}[\]]+/g, ' ')
      .replace(/([!?.])\1+/g, '$1')
      .replace(/!/g, '.')
      .replace(/\s+/g, ' ')
      .replace(/^[\s,;:.-]+|[\s,;:-]+$/g, '')
      .trim();
    if (p.replace(/[^A-Za-z]/g, '').length < 2) continue;
    p = p.charAt(0).toUpperCase() + p.slice(1);
    if (!/[.?]$/.test(p)) p += '.';
    out.push(p.replace(/\s+([.,;:?])/g, '$1'));
  }
  return out;
}

function items(x: unknown): string[] {
  const raw = Array.isArray(x) ? x.map((y) => String(y ?? '')) : String(x ?? '').split(/\s*[|;\n]\s*|,\s*/);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    const t = str(r).replace(/^[-•*·]+\s*/, '').replace(/[.;:,]+$/, '');
    if (!t || t.length > 60 || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
  }
  return out;
}

/** Short factual sentences from the details, used when the dealer wrote no notes (nothing is guessed or invented). */
export function factSentences(f: ListingFacts): string[] {
  const out: string[] = [];
  const drive: string[] = [];
  const engine = str(f.engine);
  if (engine) drive.push(/engine|motor/i.test(engine) ? engine : `${engine} engine`);
  const trans = str(f.transmission);
  if (trans) drive.push(/transmission|cvt/i.test(trans) ? trans.toLowerCase().replace(/\bcvt\b/, 'CVT') : `${trans.toLowerCase()} transmission`);
  const dt = str(f.drivetrain);
  if (dt) drive.push(/^[A-Z0-9]{2,4}$/.test(dt) ? dt : dt.toLowerCase());
  if (drive.length) {
    const s = drive.join(', ');
    out.push(`${s.charAt(0).toUpperCase()}${s.slice(1)}.`);
  }
  const owners = str(f.owners);
  if (/^\d+$/.test(owners) && owners !== '0') out.push(owners === '1' ? 'Only 1 owner.' : `Only ${owners} owners.`);
  const acc = str(f.accidents);
  if (acc === '0') out.push('No accidents reported.');
  else if (/^\d+$/.test(acc)) out.push(`${acc} accident${acc === '1' ? '' : 's'} reported.`);
  const seen = new Set<string>();
  const kit = [...items(f.features), ...items(f.safetyFeatures)].filter((x) => !seen.has(x.toLowerCase()) && !!seen.add(x.toLowerCase())).slice(0, 8);
  if (kit.length) {
    const s = kit.map((x, i) => (i === 0 || /^[A-Z]{2,}|^(Bluetooth|Apple|Android|CarPlay|Sirius|OnStar|Bose)/.test(x) ? x : x.charAt(0).toLowerCase() + x.slice(1))).join(', ');
    out.push(`${s.charAt(0).toUpperCase()}${s.slice(1)}.`);
  }
  return out;
}

/** The two paragraphs (empty array when there is not even a make or model). */
export function listingParagraphs(f: ListingFacts, dealer: ListingDealer = {}): string[] {
  if (!str(f.make) && !str(f.model)) return [];
  const notes = cleanDealerNotes(f.notes, f);
  const body = notes.length ? notes : factSentences(f);
  const fee = num(f.processingFee) || num(dealer.fee);
  const p1 = [headerText(f), ...body, CLOSING, fee ? `We have a ${money(Math.round(fee * 100) / 100)} processing fee.` : ''].filter(Boolean).join(' ');
  return [p1, specLine(f)].filter(Boolean);
}

/** The description: paragraph 1, a blank line, the spec line. */
export function listingDescription(f: ListingFacts, dealer: ListingDealer = {}): string {
  return listingParagraphs(f, dealer).join('\n\n');
}

/** CarGurus "Dealer comments on vehicle": the same description (≤ 2,000 characters, cut at a whole sentence). */
export function cargurusComments(f: ListingFacts, dealer: ListingDealer = {}, max = 2000): string {
  const paras = listingParagraphs(f, dealer);
  let t = paras.join('\n\n');
  if (t.length > max && paras.length) {
    const tail = paras.length > 1 ? `\n\n${paras[paras.length - 1]}` : '';
    const cut = paras[0].slice(0, max - tail.length);
    t = (cut.slice(0, cut.lastIndexOf('. ') + 1) || cut) + tail;
  }
  return t;
}

/** true for text already in this format (header + closing line) */
export const isListingText = (t: unknown) => /^(?:19|20)\d{2} [A-Z0-9]/.test(String(t ?? '').trim()) && String(t ?? '').includes(CLOSING);

/**
 * Clean-up of the short sentences the AI writes for a vehicle (used as the notes of the description when the dealer
 * wrote none): no emojis, markdown or exclamation marks, no fee, price, VIN or closing lines (the writer adds those),
 * one paragraph.
 */
export function cleanListingText(input: unknown): string {
  return String(input ?? '')
    .replace(/\r/g, '')
    .replace(EMOJI, ' ')
    .replace(/\*\*|__|^#+\s*|^[-•*]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .replace(/([!?.])\1+/g, '$1')
    .replace(/!/g, '.')
    .split(/(?<=[.?])\s+/)
    .filter((s) => s.trim() && !FEE_RE.test(s) && !PRICE_RE.test(s) && !VIN_RE.test(s) && !CLOSING_RE.test(s))
    .join(' ')
    .trim();
}
