/**
 * Lead notification e-mail (sent to the dealership when a website inquiry comes in) — pure functions, no database.
 *
 *   Header   — inquiry type (Vehicle / Financing / Trade-In / Website Inquiry)
 *              "Lead Submission from Appalachian Growth Solutions • <Dealership>"
 *   Contact Details — name, phone (tel:), email (mailto:), topic — shown ONCE (copies inside the message are removed)
 *   Trade-In Vehicle (Customer's Current Vehicle) — trade-ins: year, make, model, trim, mileage, VIN, condition …
 *   Trade-In Photos — the photos the customer attached (thumbnails + direct links)
 *   Vehicle Details / Vehicle Interested In (Dealership Inventory) — with a vehicle: Vehicle, Stock, VIN, Mileage,
 *              Engine, Drive Train, Price, Listing
 *   Comments — the customer's own words + any other answers (financing company, best time to call …)
 *   (no page / time / location footer)
 *
 * Website forms send one free-text message; structured forms put "Key: Value" lines and UPPERCASE section headings
 * (FINANCING INQUIRY, INTERESTED VEHICLE, TRADE-IN VEHICLE …) in it. parseLeadMessage() sorts those lines out.
 */

import { EMAIL_COLORS as C } from '../mail/email-colors.js';

export const LEAD_FROM_NAME = 'Appalachian Growth Solutions';

export type InquiryKind = 'vehicle' | 'financing' | 'tradein' | 'website';
const KIND_TITLE: Record<InquiryKind, string> = {
  vehicle: 'Vehicle Inquiry',
  financing: 'Financing Inquiry',
  tradein: 'Trade-In Inquiry',
  website: 'Website Inquiry',
};

/** the key vehicle specs of the e-mail (empty = not shown) */
export interface VehicleSpecs {
  title: string;
  stock: string;
  vin: string;
  mileage: string;
  engine: string;
  drivetrain: string;
  price: string;
  listing: string;
}
const EMPTY_SPECS: VehicleSpecs = { title: '', stock: '', vin: '', mileage: '', engine: '', drivetrain: '', price: '', listing: '' };

export interface ParsedMessage {
  /** contact fields found in the message (used only when the form's own field is empty) */
  contact: { name: string; phone: string; email: string };
  /** vehicle specs found in the message (the database record wins) */
  vehicle: VehicleSpecs & { year: string; make: string; model: string; trim: string };
  /** the customer's trade-in vehicle */
  tradeIn: [string, string][];
  /** other answers (financing company, best time to call …) */
  details: [string, string][];
  /** the customer's own words, without the lines moved above */
  comments: string;
  /** section headings seen (upper case), e.g. FINANCING INQUIRY */
  headings: string[];
  /** 'heading' = the vehicle fields were under a vehicle heading (INTERESTED VEHICLE …), 'top' = loose lines */
  vehicleSource: '' | 'heading' | 'top';
  /** the form's own photo line ("Photos: 8 selected (could not be uploaded …)"), '' if none */
  photosNote: string;
}

const norm = (k: string) => k.toLowerCase().replace(/[^a-z0-9#]+/g, ' ').trim();

const CONTACT_KEYS: Record<string, 'name' | 'phone' | 'email' | 'first' | 'last'> = {
  name: 'name', 'full name': 'name', 'customer name': 'name', 'your name': 'name', 'applicant name': 'name',
  'first name': 'first', 'last name': 'last',
  phone: 'phone', 'phone number': 'phone', mobile: 'phone', 'mobile number': 'phone', cell: 'phone', 'cell phone': 'phone', telephone: 'phone', tel: 'phone',
  email: 'email', 'e mail': 'email', 'email address': 'email', 'your email': 'email',
};

type SpecKey = keyof VehicleSpecs | 'year' | 'make' | 'model' | 'trim';
const VEHICLE_KEYS: Record<string, SpecKey> = {
  vehicle: 'title', 'interested vehicle': 'title', 'vehicle of interest': 'title', 'vehicle interested in': 'title', car: 'title',
  year: 'year', make: 'make', model: 'model', trim: 'trim',
  stock: 'stock', 'stock #': 'stock', 'stock number': 'stock', 'stock no': 'stock', 'stock num': 'stock',
  vin: 'vin', 'vin #': 'vin', 'vin number': 'vin',
  mileage: 'mileage', miles: 'mileage', odometer: 'mileage',
  engine: 'engine',
  drivetrain: 'drivetrain', 'drive train': 'drivetrain', drive: 'drivetrain', 'drive type': 'drivetrain',
  price: 'price', 'asking price': 'price', 'sale price': 'price', 'internet price': 'price',
  listing: 'listing', url: 'listing', link: 'listing', 'vehicle url': 'listing', 'vehicle link': 'listing', 'listing url': 'listing',
};
/** vehicle fields that are left out of the e-mail on purpose (noise for the dealer) */
const NOISY_VEHICLE_KEYS = new Set([
  'vehicle type', 'type', 'body', 'body style', 'body type', 'interior', 'interior color', 'exterior', 'exterior color', 'color', 'colour',
  'transmission', 'state', 'condition', 'fuel', 'fuel type', 'doors', 'cylinders', 'mpg', 'title', 'category',
]);

/** "FINANCING INQUIRY", "--- Interested Vehicle ---", "## Trade-In", "Trade-In Vehicle:" → the heading text, else null */
function headingOf(line: string): string | null {
  const s = line.trim();
  if (!s) return null;
  const deco = s.match(/^(?:[-=#*_]{2,}\s*)?([A-Za-z][A-Za-z0-9 &/'()-]{2,48}?)\s*(?:[-=#*_]{2,})?:?$/);
  if (!deco) return null;
  const t = deco[1].trim();
  const decorated = /^[-=#*_]{2,}/.test(s) || /[-=#*_]{2,}$/.test(s);
  const upper = t === t.toUpperCase() && /[A-Z]{3,}/.test(t);
  const colonHeading = /:$/.test(s) && /\b(vehicle|trade|financ|contact|customer|applicant|information|details|inquiry)\b/i.test(t);
  return decorated || upper || colonHeading ? t.toUpperCase() : null;
}

type Section = 'contact' | 'vehicle' | 'trade' | 'other';
/**
 * CURRENT VEHICLE / YOUR VEHICLE / TRADE-IN VEHICLE → the customer's own car (trade);
 * INTERESTED VEHICLE / VEHICLE OF INTEREST → the dealership's car; TRADE-IN REQUEST (the form's title) → neither.
 */
const sectionOf = (h: string): Section =>
  /CURRENT|YOUR (CAR|VEHICLE)|MY (CAR|VEHICLE)|TRADE[- ]?IN (VEHICLE|CAR|DETAILS|INFO)|VEHICLE TO TRADE|TRADE VEHICLE|TRADING IN|^TRADE[- ]?IN$/.test(h)
    ? 'trade'
    : /INTERESTED|OF INTEREST|DESIRED|LOOKING FOR|SELECTED VEHICLE|INVENTORY|WANTED/.test(h)
      ? 'vehicle'
      : /TRADE|FINANC|CREDIT|INQUIRY|REQUEST|APPLICATION|FORM/.test(h)
        ? 'other'
        : /VEHICLE|\bCAR\b/.test(h)
          ? 'vehicle'
          : /CONTACT|CUSTOMER|APPLICANT|PERSONAL|YOUR INFO/.test(h)
            ? 'contact'
            : 'other';

const PHOTO_KEYS = new Set(['photos', 'photo', 'pictures', 'picture', 'images', 'image', 'vehicle photos', 'trade in photos', 'trade photos', 'attachments']);

const KV = /^\s*[-•*]?\s*([A-Za-z][A-Za-z0-9 #/().'&-]{0,40}?)\s*[:：]\s*(.*)$/;

const titleCase = (k: string) => k.trim().replace(/\s+/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** sort the lines of a website form message into contact / vehicle / trade-in / details / comments */
export function parseLeadMessage(message: string): ParsedMessage {
  const out: ParsedMessage = {
    contact: { name: '', phone: '', email: '' },
    vehicle: { ...EMPTY_SPECS, year: '', make: '', model: '', trim: '' },
    tradeIn: [],
    details: [],
    comments: '',
    headings: [],
    vehicleSource: '',
    photosNote: '',
  };
  let first = '', last = '';
  let section: Section = 'other';
  const free: string[] = [];
  for (const raw of String(message || '').replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (/^\s*[-=_*]{3,}\s*$/.test(line)) continue; // divider
    const h = headingOf(line);
    const kv = line.match(KV);
    // "Comments: text" / "Message: text" → the customer's own words
    if (kv && /^(comments?|message|notes?|additional (comments|information|notes)|questions?)$/.test(norm(kv[1]))) {
      if (kv[2].trim()) free.push(kv[2].trim());
      section = 'other';
      continue;
    }
    if (h && !(kv && kv[2].trim())) {
      out.headings.push(h);
      section = sectionOf(h);
      continue;
    }
    const isKv = !!kv && !/^\/\//.test(kv[2]) && kv[1].trim().split(/\s+/).length <= 5;
    if (!isKv) {
      if (line.trim()) free.push(line.trim());
      else if (free.length && free[free.length - 1] !== '') free.push('');
      continue;
    }
    const key = norm(kv![1]);
    const value = kv![2].trim();
    if (!value) continue;
    // name / phone / email: ONE Contact Details block, whichever section repeats them
    const c = CONTACT_KEYS[key];
    if (c) {
      if (c === 'first') first = value;
      else if (c === 'last') last = value;
      else if (!out.contact[c]) out.contact[c] = value;
      continue;
    }
    // the form's photo line: the uploaded photos get their own section instead
    if (PHOTO_KEYS.has(key)) {
      if (!/^(none|no|0|n\/a|-)$/i.test(value)) out.photosNote = value;
      continue;
    }
    // trade-in: its own section, or "Trade-In Year: 2015" style keys anywhere
    const tradeKey = key.match(/^trade(?: in)?\s+(.+)$/);
    if (section === 'trade' || (tradeKey && !['in', 'in vehicle'].includes(tradeKey[1]))) {
      out.tradeIn.push([titleCase(section === 'trade' ? kv![1] : tradeKey ? tradeKey[1] : kv![1]), value]);
      continue;
    }
    const v = VEHICLE_KEYS[key];
    if (v && (section === 'vehicle' || v !== 'title' || key !== 'car')) {
      if (!out.vehicle[v]) {
        out.vehicle[v] = value;
        if (out.vehicleSource !== 'heading') out.vehicleSource = section === 'vehicle' ? 'heading' : 'top';
      }
      continue;
    }
    if (section === 'vehicle' && NOISY_VEHICLE_KEYS.has(key)) continue;
    if (section !== 'vehicle' && ['transmission', 'interior', 'interior color', 'vehicle type', 'body style'].includes(key)) continue;
    out.details.push([titleCase(kv![1]), value]);
  }
  if (!out.contact.name && (first || last)) out.contact.name = [first, last].filter(Boolean).join(' ');
  const vh = out.vehicle;
  if (!vh.title) vh.title = [vh.year, vh.make, vh.model, vh.trim].filter(Boolean).join(' ');
  while (free.length && !free[free.length - 1]) free.pop();
  out.comments = free.join('\n').trim();
  return out;
}

/** the kind of inquiry, from the form's topic, the message's headings and whether a vehicle is attached */
export function inquiryKind(topic: string, parsed: ParsedMessage, hasVehicle: boolean): InquiryKind {
  const t = topic.toLowerCase();
  const hs = parsed.headings.join(' ');
  if (/trade/.test(t) || /TRADE/.test(hs) || (parsed.tradeIn.length > 0 && !/financ|credit/.test(t))) return 'tradein';
  if (/financ|credit|pre-?approv|loan/.test(t) || /FINANC|CREDIT|PRE-?APPROV/.test(hs)) return 'financing';
  if (hasVehicle || /vehicle|test drive|availability|car/.test(t) || /VEHICLE|INTERESTED/.test(hs)) return 'vehicle';
  return 'website';
}

export interface LeadEmailInput {
  dealerName: string;
  name: string;
  phone: string;
  email: string;
  topic: string;
  message: string;
  /** the vehicle record of the inquiry (database), when there is one */
  vehicle?: Partial<VehicleSpecs> | null;
  /** trade-in photos the customer uploaded: full https:// links */
  photos?: string[];
}

export interface LeadEmail {
  kind: InquiryKind;
  subject: string;
  text: string;
  html: string;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const httpUrl = (u: string) => (/^https?:\/\/[^\s<>"]+$/i.test(u.trim()) ? u.trim() : '');

/**
 * A listing link written by a website design: the theme scripts build "<this folder>/vehicle.html?id=…", which on a
 * clean vehicle address (/inventory/2017-toyota-tacoma-sr5) became /inventory/vehicle.html?id=… → Page not found.
 * Every storefront serves vehicle.html at the root (it 301s to the vehicle's clean address), so the folder is dropped.
 */
export function repairListingUrl(u: string): string {
  const url = httpUrl(u);
  return url.replace(/^(https?:\/\/[^/?#]+)\/(?:[^?#]*\/)?vehicle\.html?(?=[?#]|$)/i, '$1/vehicle.html');
}

/** the order of the trade-in vehicle's rows (anything else follows) */
const TRADE_ORDER = ['year', 'make', 'model', 'trim', 'mileage', 'miles', 'odometer', 'vin', 'condition', 'known mechanical issues', 'mechanical issues', 'additional vehicle information', 'additional information'];
/** answers that describe the customer's car: moved into the trade-in section when they arrive as loose lines */
const TRADE_HINT = /condition|mechanical|additional vehicle|payoff|pay off|owe|lien|loan balance|accident|title status|clean title|exterior color|interior color|color|keys|tires|damage|smok|warning light|modification|service history/;

/** "Mileage 98000" → "98,000 mi" (keeps text like "about 98k" as it is) */
const miles = (v: string) => (/^\d[\d,\s]*$/.test(v.trim()) ? `${Number(v.replace(/[^\d]/g, '')).toLocaleString('en-US')} mi` : v);

export function buildLeadEmail(i: LeadEmailInput): LeadEmail {
  const p = parseLeadMessage(i.message);
  const name = i.name || p.contact.name;
  const phone = i.phone || p.contact.phone;
  const email = i.email || p.contact.email;
  const db = i.vehicle || null;
  const kind = inquiryKind(i.topic, p, !!db);
  const photos = (i.photos || []).map(httpUrl).filter(Boolean).slice(0, 10);

  // trade-in: loose Year / Make / Model … lines (no INTERESTED VEHICLE heading) describe the customer's own car
  const trade: [string, string][] = [...p.tradeIn];
  const msgVehicle = { ...p.vehicle };
  let details = [...p.details];
  if (kind === 'tradein') {
    if (p.vehicleSource === 'top') {
      const v = p.vehicle;
      const loose: [string, string][] = [['Year', v.year], ['Make', v.make], ['Model', v.model], ['Trim', v.trim], ['Mileage', v.mileage], ['VIN', v.vin]];
      if (!v.year && !v.make && v.title) loose.unshift(['Vehicle', v.title]);
      for (const [k, val] of loose) if (val && !trade.some(([tk]) => norm(tk) === norm(k))) trade.push([k, val]);
      for (const k of Object.keys(msgVehicle) as (keyof typeof msgVehicle)[]) msgVehicle[k] = '';
    }
    const moved = details.filter(([k]) => TRADE_HINT.test(norm(k)));
    trade.push(...moved);
    details = details.filter((d) => !moved.includes(d));
  }
  const rank = (k: string) => {
    const at = TRADE_ORDER.indexOf(norm(k));
    return at < 0 ? 99 : at;
  };
  // "Vehicle: 2018 Toyota Camry SE" next to its own Year / Make / Model rows says the same thing twice
  const has = (k: string) => trade.some(([tk]) => norm(tk) === k);
  const tradeList = has('year') && has('make') && has('model') ? trade.filter(([k]) => !['vehicle', 'car'].includes(norm(k))) : trade;
  const tradeRows = tradeList
    .map(([k, v], at) => ({ k: k === 'Vin' ? 'VIN' : k, v: /^(mileage|miles|odometer)$/.test(norm(k)) ? miles(v) : v, at }))
    .sort((a, b) => rank(a.k) - rank(b.k) || a.at - b.at)
    .map(({ k, v }) => [k, v] as [string, string]);
  // without uploaded photos the form's own photo note stays (e.g. "8 selected (could not be uploaded …)")
  if (!photos.length && p.photosNote && kind === 'tradein') tradeRows.push(['Photos', p.photosNote]);

  const pick = (k: keyof VehicleSpecs) => String((db && db[k]) || msgVehicle[k] || '').trim();
  const specs: VehicleSpecs = {
    title: pick('title'), stock: pick('stock'), vin: pick('vin'), mileage: pick('mileage'), engine: pick('engine'),
    drivetrain: pick('drivetrain'), price: pick('price'), listing: repairListingUrl(pick('listing')),
  };
  if (!db && specs.mileage) specs.mileage = miles(specs.mileage);
  const hasVehicle = !!(specs.title || specs.stock || specs.vin);
  const title = KIND_TITLE[kind];
  const dealer = i.dealerName || 'your dealership';
  const who = name || phone || email || 'Website visitor';
  const genericTopic = !i.topic || /^website inquiry$/i.test(i.topic.trim());

  const subject =
    kind === 'vehicle' || kind === 'financing'
      ? `${title}${specs.title ? `: ${specs.title}` : ''} - ${who} (${dealer})`
      : kind === 'tradein'
        ? `${title} - ${who} (${dealer})`
        : `${title}${genericTopic ? '' : `: ${i.topic.trim()}`} - ${who} (${dealer})`;

  const contactRows: [string, string, string?][] = [
    ['Name', name],
    ['Phone', phone, phone ? `tel:${phone.replace(/[^\d+]/g, '')}` : undefined],
    ['Email', email, email ? `mailto:${email}` : undefined],
  ];
  // the topic, unless it only repeats the heading ("Vehicle inquiry - 2017 Honda …", "Financing inquiry")
  const topicSaysKind = new RegExp(`^(${title}|${title.replace('-', '[- ]?')})\\b`, 'i').test(i.topic.trim()) || (kind === 'tradein' && /^trade/i.test(i.topic.trim()));
  if (!genericTopic && !topicSaysKind) contactRows.push(['Topic', i.topic.trim()]);
  const vehicleRows: [string, string, string?][] = hasVehicle
    ? [
        ['Vehicle', specs.title],
        ['Stock', specs.stock],
        ['VIN', specs.vin],
        ['Mileage', specs.mileage],
        ['Engine', specs.engine],
        ['Drive Train', specs.drivetrain],
        ['Price', specs.price],
        ['Listing', specs.listing ? 'View listing' : '', specs.listing || undefined],
      ]
    : [];
  const vehicleTitle = kind === 'tradein' ? 'Vehicle Interested In (Dealership Inventory)' : 'Vehicle Details';
  const tradeTitle = "Trade-In Vehicle (Customer's Current Vehicle)";
  const brand = `Lead Submission from ${LEAD_FROM_NAME} • ${dealer}`;
  const commentsText = [p.comments, details.map(([k, v]) => `${k}: ${v}`).join('\n')].filter(Boolean).join('\n\n');

  /* ── plain text ── */
  const tRows = (rows: [string, string, string?][]) =>
    rows.filter(([, v]) => v).map(([k, v, href]) => `${k}: ${href && !href.startsWith('tel:') && !href.startsWith('mailto:') ? href : v}`).join('\n');
  const tSection = (h: string, body: string) => (body ? `\n${h.toUpperCase()}\n${'-'.repeat(h.length)}\n${body}\n` : '');
  const text = [
    `${title}\n${brand}\n${'='.repeat(Math.min(60, brand.length))}`,
    tSection('Contact Details', tRows(contactRows)),
    tSection(tradeTitle, tRows(tradeRows)),
    tSection('Trade-In Photos', photos.map((u, n) => `Photo ${n + 1}: ${u}`).join('\n')),
    tSection(vehicleTitle, tRows(vehicleRows)),
    tSection('Comments', commentsText || '(no comments)'),
    `\nReply to this email to answer ${name || 'the customer'} directly.\n`,
  ].join('');

  /* ── HTML (inline styles, tables: works in Gmail / Outlook / Apple Mail) ── */
  const link = (v: string, href?: string) => (href ? `<a href="${esc(href)}" style="color:${C.heading};text-decoration:underline;font-weight:600">${esc(v)}</a>` : esc(v));
  const hRows = (rows: [string, string, string?][]) =>
    rows
      .filter(([, v]) => v)
      .map(
        ([k, v, href]) =>
          `<tr><td style="padding:7px 0;width:150px;vertical-align:top;color:${C.muted};font-size:13px">${esc(k)}</td><td style="padding:7px 0;vertical-align:top;color:${C.text};font-size:14px;word-break:break-word">${link(v, href)}</td></tr>`,
      )
      .join('');
  const hSection = (h: string, inner: string) =>
    inner
      ? `<tr><td style="padding:20px 28px 4px"><div style="font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:${C.heading};padding-bottom:6px;border-bottom:1px solid ${C.border}">${esc(h)}</div>${inner}</td></tr>`
      : '';
  const table = (rows: string) => (rows ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:6px">${rows}</table>` : '');
  // thumbnails, 3 per row (card-size copies: /uploads/…?w=600), each linking to the full photo; then direct links
  const thumb = (u: string, n: number) =>
    `<td width="33%" style="padding:4px;vertical-align:top"><a href="${esc(u)}" style="text-decoration:none"><img src="${esc(u + (u.includes('?') ? '&' : '?') + 'w=600')}" alt="Trade-in photo ${n + 1}" width="168" style="display:block;width:100%;max-width:168px;height:auto;border-radius:6px;border:1px solid ${C.border}"></a></td>`;
  const grid: string[] = [];
  for (let r = 0; r < photos.length; r += 3) {
    const cells = photos.slice(r, r + 3).map((u, k) => thumb(u, r + k));
    while (cells.length < 3) cells.push('<td width="33%" style="padding:4px"></td>');
    grid.push(`<tr>${cells.join('')}</tr>`);
  }
  const photosHtml = photos.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:8px">${grid.join('')}</table>` +
      `<div style="margin-top:8px;font-size:13px;color:${C.muted}">Full size: ${photos.map((u, n) => `<a href="${esc(u)}" style="color:${C.heading};text-decoration:underline;font-weight:600">Photo ${n + 1}</a>`).join(' &middot; ')}</div>`
    : '';
  const commentsHtml =
    (p.comments ? `<div style="margin-top:10px;padding:12px 14px;background:${C.body};border:1px solid ${C.border};border-radius:6px;font-size:14px;line-height:1.55;color:${C.text};white-space:pre-wrap">${esc(p.comments)}</div>` : '') +
      table(hRows(details.map(([k, v]) => [k, v] as [string, string]))) ||
    `<div style="margin-top:10px;font-size:13px;color:${C.muted}">No comments.</div>`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:${C.background};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.background};padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:${C.body};border-radius:12px;overflow:hidden;border:1px solid ${C.border}">
<tr><td style="padding:22px 28px;border-bottom:1px solid ${C.border}">
<div style="font-size:22px;font-weight:800;color:${C.heading};letter-spacing:-.01em">${esc(title)}</div>
<div style="margin-top:4px;font-size:13px;color:${C.muted}">Lead Submission from <strong style="color:${C.text}">${esc(LEAD_FROM_NAME)}</strong> &bull; ${esc(dealer)}</div>
</td></tr>
${hSection('Contact Details', table(hRows(contactRows)))}
${hSection(tradeTitle, table(hRows(tradeRows)))}
${hSection('Trade-In Photos', photosHtml)}
${hSection(vehicleTitle, table(hRows(vehicleRows)))}
${hSection('Comments', commentsHtml)}
<tr><td style="padding:16px 28px 22px"><div style="font-size:12px;color:${C.muted}">Hit <strong>Reply</strong> to answer ${esc(name || 'the customer')} directly.</div></td></tr>
</table>
</td></tr></table></body></html>`;

  return { kind, subject: subject.slice(0, 250), text, html };
}

/** the database vehicle → the e-mail's specs */
export function vehicleSpecsOf(
  v: { year?: number | null; make?: string; model?: string; trim?: string; title?: string; stockNumber?: string; vin?: string; mileage?: number | null; engine?: string; drivetrain?: string; price?: unknown },
  listing = '',
): VehicleSpecs {
  const price = v.price != null && v.price !== '' ? Number(v.price) : NaN;
  return {
    title: [v.year, v.make, v.model, v.trim].filter(Boolean).join(' ') || v.title || '',
    stock: v.stockNumber || '',
    vin: v.vin || '',
    mileage: v.mileage != null ? `${v.mileage.toLocaleString('en-US')} mi` : '',
    engine: v.engine || '',
    drivetrain: v.drivetrain || '',
    price: Number.isFinite(price) && price > 0 ? price.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }) : '',
    listing,
  };
}
