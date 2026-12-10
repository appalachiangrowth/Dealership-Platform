/**
 * Lead notification e-mail (sent to the dealership when a website inquiry comes in) — pure functions, no database.
 *
 *   Header   — inquiry type (Vehicle / Financing / Trade-In / Website Inquiry)
 *              "Lead Submission from Appalachian Growth Solutions • <Dealership>"
 *   Contact Details — name, phone (tel:), email (mailto:), topic — shown ONCE (copies inside the message are removed)
 *   Vehicle Details — only with a vehicle: Vehicle, Stock, VIN, Mileage, Engine, Drive Train, Price, Listing
 *   Trade-In Details — only for trade-in submissions
 *   Comments — the customer's own words + any other answers (financing company, best time to call …)
 *   Footer   — Page, Submitted (readable date / time + time zone), visitor area
 *
 * Website forms send one free-text message; structured forms put "Key: Value" lines and UPPERCASE section headings
 * (FINANCING INQUIRY, INTERESTED VEHICLE, TRADE-IN VEHICLE …) in it. parseLeadMessage() sorts those lines out.
 */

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
const sectionOf = (h: string): Section =>
  /TRADE/.test(h) ? 'trade' : /VEHICLE|INTERESTED|\bCAR\b/.test(h) ? 'vehicle' : /CONTACT|CUSTOMER|APPLICANT|PERSONAL|YOUR INFO/.test(h) ? 'contact' : 'other';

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
    // trade-in: its own section, or "Trade-In Year: 2015" style keys anywhere
    const tradeKey = key.match(/^trade(?: in)?\s+(.+)$/);
    if (section === 'trade' || (tradeKey && !['in', 'in vehicle'].includes(tradeKey[1]))) {
      out.tradeIn.push([titleCase(section === 'trade' ? kv![1] : tradeKey ? tradeKey[1] : kv![1]), value]);
      continue;
    }
    const c = CONTACT_KEYS[key];
    if (c) {
      if (c === 'first') first = value;
      else if (c === 'last') last = value;
      else if (!out.contact[c]) out.contact[c] = value;
      continue;
    }
    const v = VEHICLE_KEYS[key];
    if (v && (section === 'vehicle' || v !== 'title' || key !== 'car')) {
      if (!out.vehicle[v]) out.vehicle[v] = value;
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
  page: string;
  createdAt: Date;
  timeZone: string;
  /** "Roanoke, Virginia, US" — where the visitor was (tracker), empty if unknown */
  visitorArea?: string;
  /** the vehicle record of the inquiry (database), when there is one */
  vehicle?: Partial<VehicleSpecs> | null;
}

export interface LeadEmail {
  kind: InquiryKind;
  subject: string;
  text: string;
  html: string;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const httpUrl = (u: string) => (/^https?:\/\/[^\s<>"]+$/i.test(u.trim()) ? u.trim() : '');

/** "Thu, Dec 10, 2026, 5:59 AM EST" */
export function formatWhen(d: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(d);
  } catch {
    return d.toUTCString();
  }
}

export function buildLeadEmail(i: LeadEmailInput): LeadEmail {
  const p = parseLeadMessage(i.message);
  const name = i.name || p.contact.name;
  const phone = i.phone || p.contact.phone;
  const email = i.email || p.contact.email;
  const db = i.vehicle || null;
  const pick = (k: keyof VehicleSpecs) => String((db && db[k]) || p.vehicle[k] || '').trim();
  const specs: VehicleSpecs = {
    title: pick('title'), stock: pick('stock'), vin: pick('vin'), mileage: pick('mileage'), engine: pick('engine'),
    drivetrain: pick('drivetrain'), price: pick('price'), listing: httpUrl(pick('listing')),
  };
  const hasVehicle = !!(specs.title || specs.stock || specs.vin);
  const kind = inquiryKind(i.topic, p, !!db);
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
  const pageUrl = httpUrl(i.page);
  const when = formatWhen(i.createdAt, i.timeZone);
  const footRows: [string, string, string?][] = [
    ['Page', i.page, pageUrl || undefined],
    ['Submitted', when],
    ['Visitor area', i.visitorArea || ''],
  ];
  const brand = `Lead Submission from ${LEAD_FROM_NAME} • ${dealer}`;

  /* ── plain text ── */
  const tRows = (rows: [string, string, string?][]) =>
    rows.filter(([, v]) => v).map(([k, v, href]) => `${k}: ${href && !href.startsWith('tel:') && !href.startsWith('mailto:') ? href : v}`).join('\n');
  const tSection = (h: string, body: string) => (body ? `\n${h.toUpperCase()}\n${'-'.repeat(h.length)}\n${body}\n` : '');
  const text = [
    `${title}\n${brand}\n${'='.repeat(Math.min(60, brand.length))}`,
    tSection('Contact Details', tRows(contactRows)),
    tSection('Vehicle Details', tRows(vehicleRows)),
    tSection('Trade-In Details', p.tradeIn.map(([k, v]) => `${k}: ${v}`).join('\n')),
    tSection('Comments', [p.comments, p.details.map(([k, v]) => `${k}: ${v}`).join('\n')].filter(Boolean).join('\n\n') || '(no comments)'),
    `\n${tRows(footRows)}\n`,
    `\nReply to this email to answer ${name || 'the customer'} directly.\n`,
  ].join('');

  /* ── HTML (inline styles, tables: works in Gmail / Outlook / Apple Mail) ── */
  const link = (v: string, href?: string) => (href ? `<a href="${esc(href)}" style="color:#1d4ed8;text-decoration:none;font-weight:600">${esc(v)}</a>` : esc(v));
  const hRows = (rows: [string, string, string?][]) =>
    rows
      .filter(([, v]) => v)
      .map(
        ([k, v, href]) =>
          `<tr><td style="padding:7px 0;width:120px;vertical-align:top;color:#64748b;font-size:13px">${esc(k)}</td><td style="padding:7px 0;vertical-align:top;color:#0f172a;font-size:14px;word-break:break-word">${link(v, href)}</td></tr>`,
      )
      .join('');
  const hSection = (h: string, inner: string) =>
    inner
      ? `<tr><td style="padding:20px 28px 4px"><div style="font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#1d4ed8;padding-bottom:6px;border-bottom:1px solid #e2e8f0">${esc(h)}</div>${inner}</td></tr>`
      : '';
  const table = (rows: string) => (rows ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:6px">${rows}</table>` : '');
  const commentsHtml =
    (p.comments ? `<div style="margin-top:10px;padding:12px 14px;background:#f8fafc;border-left:3px solid #1d4ed8;border-radius:4px;font-size:14px;line-height:1.55;color:#0f172a;white-space:pre-wrap">${esc(p.comments)}</div>` : '') +
    table(hRows(p.details.map(([k, v]) => [k, v] as [string, string]))) ||
    `<div style="margin-top:10px;font-size:13px;color:#94a3b8">No comments.</div>`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e2e8f0">
<tr><td style="background:#0f172a;padding:22px 28px">
<div style="font-size:22px;font-weight:800;color:#ffffff;letter-spacing:-.01em">${esc(title)}</div>
<div style="margin-top:4px;font-size:13px;color:#cbd5e1">Lead Submission from <strong style="color:#ffffff">${esc(LEAD_FROM_NAME)}</strong> &bull; ${esc(dealer)}</div>
</td></tr>
${hSection('Contact Details', table(hRows(contactRows)))}
${hSection('Vehicle Details', table(hRows(vehicleRows)))}
${hSection('Trade-In Details', table(hRows(p.tradeIn.map(([k, v]) => [k, v] as [string, string]))))}
${hSection('Comments', commentsHtml)}
<tr><td style="padding:20px 28px 24px"><div style="border-top:1px solid #e2e8f0;padding-top:12px">${table(hRows(footRows).replace(/font-size:14px/g, 'font-size:12px').replace(/color:#0f172a/g, 'color:#475569'))}</div>
<div style="margin-top:12px;font-size:12px;color:#94a3b8">Hit <strong>Reply</strong> to answer ${esc(name || 'the customer')} directly.</div></td></tr>
</table>
<div style="padding-top:12px;font-size:11px;color:#94a3b8">Sent by ${esc(LEAD_FROM_NAME)} for ${esc(dealer)}</div>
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
