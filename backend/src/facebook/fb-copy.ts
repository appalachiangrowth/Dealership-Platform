// @ts-nocheck
/* Facebook listing text: template or AI (ported unchanged from fb-poster/marketplace.js).
 * Vehicles here use the old marketplace.js shape: { year, make, model, trim, price, mileage, … }.
 * Settings `s` = Marketplace settings + the dealership's Business details (dealerName, phone, address, city, website). */

/**
 * Listing text: plain, natural English — the way a salesperson writes it. No emojis, no ALL-CAPS headers, no
 * bullet blocks. The default template is {story}: a few short paragraphs built from the vehicle's own details, with
 * small wording differences per vehicle (always the same for the same car), so listings never read as one
 * copy-pasted text across vehicles and dealerships.
 */
export const STORY_TEMPLATE = '{story}';

/**
 * Templates that were our earlier defaults (with icons, bullets, "VEHICLE DETAILS" headers): saved settings that still
 * hold one of them get the plain {story} text instead. Recognised by their wording, so this file needs no copy of them.
 */
function isLegacyDefault(tpl) {
  const t = String(tpl || '');
  if (!t.trim()) return true;
  if (t.includes('{features_block}') && /Message us today to schedule a test drive|VEHICLE DETAILS/.test(t)) return true;
  if (t.startsWith('{title}{price_line}\n\n{comments}\n\nVehicle details\n')) return true;
  return false;
}

export const DEFAULT_SETTINGS = {
  dealerName: '', phone: '', address: '', city: '', website: '',
  titleTemplate: '{year} {make} {model} {trim}',
  descriptionTemplate: STORY_TEMPLATE,
  /** the dealership's writing style, set by the platform owner (Platform Admin): auto_rotate | template_1 … template_10 */
  copyTemplate: 'auto_rotate',
  defaultHashtags: '#carsforsale #usedcars #cardealer',
  disclaimer: '',
  dailyLimit: 5,       // safety ceiling: at most 5 Marketplace listings per day (cannot be raised)
  autoPublish: 'on',   // on = the app clicks Next + Publish itself; off = you click them
  gapSeconds: 300,     // at least 5 minutes between listings (±20 % random)
  aiProvider: 'none', // none | openai | anthropic
  aiModel: '',
  aiKey: '',
};

/** emojis, pictographs, flags, check marks, stars and their joiners */
const EMOJI_RE = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{2190}-\u{21FF}\u{2300}-\u{23FF}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}\u{20E3}\u{2122}\u{00AE}\u{00A9}]/gu;
/** plain text for Facebook: no emojis, no shouting headers, no stacked blank lines */
export function plainText(text) {
  return String(text || '')
    .replace(EMOJI_RE, '')
    .split('\n')
    .map((line) => {
      const l = line.replace(/[ \t]+/g, ' ').trim();
      // "VEHICLE DETAILS" / "CALL NOW" headers → "Vehicle details" (lines with a VIN or a code keep their capitals)
      const letters = l.replace(/[^A-Za-z]/g, '');
      if (letters.length >= 6 && letters === letters.toUpperCase() && /[A-Z]{3,}\s+[A-Z]{2,}/.test(l) && l.length <= 60 && !/\d{3,}/.test(l)) {
        return l.charAt(0) + l.slice(1).toLowerCase();
      }
      return l;
    })
    .join('\n')
    .replace(/([!?])\1+/g, '$1') // "Great deal!!!" → "Great deal!"
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function validate(v) {
  const errs = [];
  if (!v.year || v.year < 1900 || v.year > new Date().getFullYear() + 2) errs.push('valid year');
  if (!v.make) errs.push('make');
  if (!v.model) errs.push('model');
  if (!v.price) errs.push('price');
  if (v.mileage === null || v.mileage === undefined || !(Number(v.mileage) > 0)) errs.push('mileage (more than 0)');
  // Marketplace's vehicle form asks for these too (same list as the portal's "Marketplace ready")
  if (!String(v.bodyStyle || '').trim()) errs.push('body style');
  if (!String(v.exteriorColor || '').trim()) errs.push('exterior color');
  if (!String(v.interiorColor || '').trim()) errs.push('interior color');
  return errs;
}


const fmtNum = (n) => (n === null || n === undefined || n === '' ? '' : Number(n).toLocaleString('en-US'));

/**
 * small stable number from the vehicle (VIN / stock / id): the same car always gets the same wording — unless a salt
 * is given (v.copySalt: set for every new publish / retry), then a repost gets fresh wording and, with auto_rotate,
 * possibly another of the 10 styles, so Facebook never sees a word-for-word copy of an earlier listing
 */
function seedOf(v, s) {
  const key = [v.vin, v.stock, v.id, v.year, v.make, v.model, s && s.dealerName, v.copySalt].map((x) => String(x || '')).join('|');
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
const pick = (list, seed, salt) => list[((seed ^ Math.imul(salt + 1, 2654435761)) >>> 0) % list.length];
const listJoin = (items) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);
const article = (w) => (/^[aeiou]/i.test(String(w || '')) && !/^(one|uni|use)/i.test(String(w)) ? 'an' : 'a');
const DRIVE = { fwd: 'front-wheel drive', awd: 'all-wheel drive', rwd: 'rear-wheel drive', '4wd': 'four-wheel drive', '4x4': 'four-wheel drive' };
const driveText = (d) => DRIVE[String(d || '').trim().toLowerCase()] || String(d || '').trim();
/** a plain word in the middle of a sentence ("Black" → "black"); names with more capitals stay as written ("Crystal Black Pearl", "Apple CarPlay") */
const lc = (t) => {
  const w = String(t || '').trim();
  return /^[A-Z][a-z]+(?:[ -][a-z]+)*$/.test(w) ? w.toLowerCase() : w;
};

/** everything a template may use, already cleaned (missing details are empty, never "undefined") */
function factsOf(v, s) {
  const name = [v.year, v.make, v.model, v.trim].filter(Boolean).join(' ');
  const certified = !!(v.certified || v.condition === 'cpo');
  const ext = lc(String(v.exteriorColor || '').trim());
  const int = lc(String(v.interiorColor || '').trim());
  const mech = [];
  if (v.engine) mech.push(/engine|motor/i.test(v.engine) ? `${article(v.engine)} ${v.engine}` : `${article(v.engine)} ${v.engine} engine`);
  if (v.transmission) mech.push(`${article(lc(v.transmission))} ${lc(v.transmission).replace(/\s*transmission$/i, '')} transmission`);
  if (v.drivetrain) mech.push(driveText(v.drivetrain));
  const owners = String(v.owners ?? '').trim();
  const acc = String(v.accidents ?? '').trim();
  const hist = [];
  if (owners === '1') hist.push('one owner');
  else if (/^\d+$/.test(owners)) hist.push(`${owners} previous owners`);
  if (acc === '0') hist.push('no accidents reported');
  else if (/^\d+$/.test(acc)) hist.push(`${acc} accident${acc === '1' ? '' : 's'} reported`);
  const feats = [...new Set([...(v.features || []), ...(v.safetyFeatures || [])].map((f) => String(f).trim()).filter(Boolean))].map(lc);
  const safety = [...new Set((v.safetyFeatures || []).map((f) => String(f).trim()).filter(Boolean))].map(lc);
  const phone = String(s.phone || '').trim();
  const addr = [s.address, s.city].filter(Boolean).join(', ');
  const fee = v.processingFee ? ` plus a $${fmtNum(v.processingFee)} processing fee` : '';
  const cap = (t) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : t);
  return {
    name, dealer: String(s.dealerName || '').trim(), certified, isNew: v.condition === 'new', ext, int,
    miles: v.mileage ? fmtNum(v.mileage) : '', price: v.price ? `$${fmtNum(v.price)}` : '', fee,
    mech: listJoin(mech), mechParts: mech, hp: v.horsepower ? String(v.horsepower).replace(/\s*hp$/i, '') : '', mpg: String(v.mpg || '').trim(),
    fuel: v.fuelType && !/gas/i.test(v.fuelType) ? lc(v.fuelType) : '', body: lc(v.bodyStyle || ''),
    hist: listJoin(hist), feats, top: (n) => listJoin(feats.slice(0, n)) + (feats.length > n ? ', plus more' : ''), safety,
    doors: String(v.doors || '').trim(), seats: String(v.seats || '').trim(),
    notes: plainText(String(v.comments || '').slice(0, 1500)),
    ids: cap([v.stock && `stock number ${v.stock}`, v.vin && `VIN ${v.vin}`].filter(Boolean).join(', ')),
    phone, addr, cap,
  };
}
/** the closing line: call / text / visit — always polite, never "ACT NOW" */
function contact(f, seed, salt, styles) {
  const list = styles || [
    [`Call or text ${f.phone} to set up a test drive, or stop by ${f.addr}.`, `Call or text ${f.phone} to set up a test drive.`, `Send us a message to check availability, or stop by ${f.addr}.`],
    [`If you have questions or want to see it in person, call or text ${f.phone}. We are at ${f.addr}.`, `If you have questions or want to see it in person, call or text ${f.phone}.`, `If you want to see it in person, we are at ${f.addr}.`],
    [`Send us a message or call ${f.phone} to check availability. You can find us at ${f.addr}.`, `Send us a message or call ${f.phone} to check availability.`, `Send us a message to check availability. You can find us at ${f.addr}.`],
  ];
  const row = pick(list, seed, salt);
  if (f.phone && f.addr) return row[0];
  if (f.phone) return row[1];
  if (f.addr) return row[2];
  return 'Send us a message to check availability or set up a test drive.';
}
const priceLine = (f, seed, salt) => (f.price ? pick([`The price is ${f.price}${f.fee}.`, `Asking ${f.price}${f.fee}.`, `We are asking ${f.price}${f.fee}.`], seed, salt) : '');
const join = (...parts) => parts.filter(Boolean).join(' ');
const paras = (...ps) => ps.map((p) => (Array.isArray(p) ? join(...p) : p)).filter((p) => p && p.trim()).join('\n\n');

/**
 * The 10 writing styles a platform owner can assign per dealership (Platform Admin › dealership › Settings ›
 * Facebook description style). All plain English: no emojis, no ALL-CAPS headers, no links. Each one varies a few
 * words per vehicle (the same car always reads the same), and "auto_rotate" spreads a dealership's cars across all 10.
 */
export const COPY_TEMPLATES = [
  {
    id: 'template_1', name: 'Classic showroom', style: 'Balanced paragraphs: what it is, how it drives, highlights, price, contact.',
    write: (f, seed) => paras(
      [f.dealer ? pick([`This ${f.name} is available now at ${f.dealer}.`, `We just got this ${f.name} in at ${f.dealer}.`, `${f.dealer} has this ${f.name} ready for its next owner.`], seed, 1) : pick([`This ${f.name} is available now.`, `We just got this ${f.name} in.`], seed, 1),
        f.miles && (f.certified ? `It has ${f.miles} miles and is certified pre-owned.` : pick([`It has ${f.miles} miles on it.`, `The odometer shows ${f.miles} miles.`], seed, 2)),
        f.ext && f.int ? `It is finished in ${f.ext} with ${article(f.int)} ${f.int} interior.` : f.ext ? `It is finished in ${f.ext}.` : ''],
      [f.mech && pick([`It comes with ${f.mech}.`, `Mechanically, it has ${f.mech}.`], seed, 3), f.mpg && `Fuel economy is rated at ${f.mpg} MPG.`, f.hist && `History: ${f.hist}.`],
      f.feats.length ? pick([`Highlights include ${f.top(6)}.`, `It is equipped with ${f.top(6)}.`], seed, 4) : '',
      f.notes, [priceLine(f, seed, 5), f.ids && `${f.ids}.`], contact(f, seed, 6),
    ),
  },
  {
    id: 'template_2', name: 'Quick facts first', style: 'Opens with the key numbers in one sentence, then a short description.',
    write: (f, seed) => paras(
      join(`${f.name}${f.miles ? `, ${f.miles} miles` : ''}${f.price ? `, ${f.price}` : ''}${f.ext ? `, ${f.ext} outside` : ''}${f.int ? ` and ${f.int} inside` : ''}.`, f.fee && `A processing fee of ${f.fee.replace(/^ plus a /, '').replace(/ processing fee$/, '')} applies.`),
      [f.mech && `It has ${f.mech}.`, f.hp && `It makes about ${f.hp} horsepower.`, f.mpg && `Rated at ${f.mpg} MPG.`, f.hist && `${f.cap(f.hist)}.`],
      f.feats.length ? `Equipped with ${f.top(8)}.` : '', f.notes, f.ids && `${f.ids}.`, contact(f, seed, 2),
    ),
  },
  {
    id: 'template_3', name: 'Friendly and conversational', style: 'Warm, relaxed tone, like talking to a neighbor.',
    write: (f, seed) => paras(
      [pick([`If you have been looking for ${article(f.name)} ${f.name}, this one is worth a look.`, `Here is a nice ${f.name} we think you will like.`, `Looking for ${article(f.name)} ${f.name}? We have a good one.`], seed, 1),
        f.miles && `It has ${f.miles} miles${f.ext ? ` and the ${f.ext} paint looks sharp` : ''}.`, f.int && `Inside it has ${article(f.int)} ${f.int} interior.`],
      [f.mech && `It drives with ${f.mech}.`, f.hist && `The history report shows ${f.hist}.`],
      f.feats.length ? `A few things you will enjoy: ${f.top(5)}.` : '', f.notes,
      [f.price && `We are asking ${f.price}${f.fee}.`, f.ids && `${f.ids}.`],
      contact(f, seed, 3, [[`Give us a call or text at ${f.phone}, or come by ${f.addr} and take it for a drive.`, `Give us a call or text at ${f.phone} and we will set up a test drive.`, `Come by ${f.addr} and take it for a drive.`]]),
    ),
  },
  {
    id: 'template_4', name: 'Short and direct', style: 'Three or four short sentences. Only the essentials.',
    write: (f, seed) => paras(
      [`${f.name}${f.miles ? ` with ${f.miles} miles` : ''}.`, f.mech && `${f.cap(f.mech)}.`, f.hist && `${f.cap(f.hist)}.`],
      [f.price && `${f.price}${f.fee}.`, f.ids && `${f.ids}.`],
      contact(f, seed, 4, [[`Call or text ${f.phone}. ${f.addr}.`, `Call or text ${f.phone}.`, `Visit us at ${f.addr}.`]]),
    ),
  },
  {
    id: 'template_5', name: 'Daily driver', style: 'Focus on comfort, fuel economy and everyday use.',
    write: (f, seed) => paras(
      [pick([`This ${f.name} makes a comfortable daily driver.`, `If you need something dependable for every day, take a look at this ${f.name}.`], seed, 1), f.miles && `It has ${f.miles} miles.`],
      [f.mpg ? `It is rated at ${f.mpg} MPG, which helps on the daily commute.` : f.fuel ? `It runs on ${f.fuel}.` : '', f.mech && `It has ${f.mech}.`],
      f.feats.length ? `Everyday features include ${f.top(6)}.` : '', [f.ext && f.int && `${f.cap(f.ext)} outside, ${f.int} inside.`, f.hist && `${f.cap(f.hist)}.`],
      f.notes, [priceLine(f, seed, 2), f.ids && `${f.ids}.`], contact(f, seed, 5),
    ),
  },
  {
    id: 'template_6', name: 'Family and practical', style: 'Space, seating and safety come first.',
    write: (f, seed) => paras(
      [`This ${f.name} is a practical choice for families and busy schedules.`, f.seats && `It seats ${f.seats}${f.doors ? ` and has ${f.doors} doors` : ''}.`, f.body && !f.seats ? `It is ${article(f.body)} ${f.body}.` : ''],
      f.safety.length ? `Safety features include ${listJoin(f.safety.slice(0, 5))}.` : f.feats.length ? `It comes with ${f.top(5)}.` : '',
      [f.miles && `It has ${f.miles} miles.`, f.mech && `It is set up with ${f.mech}.`, f.hist && `History: ${f.hist}.`],
      f.notes, [priceLine(f, seed, 1), f.ids && `${f.ids}.`], contact(f, seed, 2),
    ),
  },
  {
    id: 'template_7', name: 'Price first', style: 'Leads with the price and the value, then the details.',
    write: (f, seed) => paras(
      f.price ? `${f.name} for ${f.price}${f.fee}.` : `${f.name}.`,
      [f.miles && `It has ${f.miles} miles${f.certified ? ' and is certified pre-owned' : ''}.`, f.hist && `${f.cap(f.hist)}.`, f.mech && `It comes with ${f.mech}.`],
      f.feats.length ? `Included: ${f.top(6)}.` : '', [f.ext && `Exterior: ${f.ext}.`, f.int && `Interior: ${f.int}.`],
      f.notes, f.ids && `${f.ids}.`, contact(f, seed, 3),
    ),
  },
  {
    id: 'template_8', name: 'History and condition', style: 'Opens with ownership history and condition.',
    write: (f, seed) => paras(
      [f.hist ? `${f.cap(f.hist)} on this ${f.name}.` : `Here is a clean ${f.name}.`, f.certified ? 'It is certified pre-owned.' : '', f.miles && `It shows ${f.miles} miles.`],
      [f.mech && `It has ${f.mech}.`, f.ext && f.int ? `The exterior is ${f.ext} and the interior is ${f.int}.` : ''],
      f.feats.length ? `Features include ${f.top(6)}.` : '', f.notes, [priceLine(f, seed, 1), f.ids && `${f.ids}.`], contact(f, seed, 2),
    ),
  },
  {
    id: 'template_9', name: 'Walkaround', style: 'Describes the vehicle outside, inside and under the hood, like a walkaround.',
    write: (f, seed) => paras(
      `Here is a quick walkaround of this ${f.name}.`,
      [f.ext && `Outside, it is finished in ${f.ext}.`, f.body && `It is ${article(f.body)} ${f.body}.`],
      [f.int && `Inside, it has ${article(f.int)} ${f.int} interior${f.seats ? ` with seating for ${f.seats}` : ''}.`, f.feats.length ? `You will find ${f.top(5)}.` : ''],
      [f.mech && `Under the hood, it has ${f.mech}.`, f.hp && `It makes about ${f.hp} horsepower.`, f.mpg && `It is rated at ${f.mpg} MPG.`],
      [f.miles && `It has ${f.miles} miles.`, f.hist && `History: ${f.hist}.`], f.notes, [priceLine(f, seed, 1), f.ids && `${f.ids}.`], contact(f, seed, 2),
    ),
  },
  {
    id: 'template_10', name: 'Personal note from the dealer', style: 'Written in the first person, like a note from the salesperson.',
    write: (f, seed) => paras(
      [pick([`We just took in this ${f.name} and wanted to share it.`, `I wanted to point out this ${f.name} we have on the lot.`], seed, 1), f.miles && `It has ${f.miles} miles${f.hist ? `, ${f.hist}` : ''}.`],
      [f.mech && `It has ${f.mech}.`, f.ext && f.int ? `It is ${f.ext} with ${article(f.int)} ${f.int} interior.` : ''],
      f.feats.length ? `Some of what it has: ${f.top(5)}.` : '', f.notes, [f.price && `We have it priced at ${f.price}${f.fee}.`, f.ids && `${f.ids}.`],
      contact(f, seed, 3, [[`If you would like to see it, call or text me at ${f.phone} or stop by ${f.addr}.`, `If you would like to see it, call or text me at ${f.phone}.`, `If you would like to see it, stop by ${f.addr}.`]]),
    ),
  },
];
export const COPY_TEMPLATE_IDS = ['auto_rotate', ...COPY_TEMPLATES.map((t) => t.id)];
/** the template a vehicle gets: the dealership's choice, or (auto_rotate) one of the 10 chosen by the vehicle */
export function templateFor(v, s) {
  const want = String((s && s.copyTemplate) || 'auto_rotate');
  const fixed = COPY_TEMPLATES.find((t) => t.id === want);
  if (fixed) return fixed;
  // spread the cars evenly: mix the bits of the vehicle's number before taking one of the 10
  let h = seedOf(v, s);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  h ^= h >>> 16;
  return COPY_TEMPLATES[(h >>> 0) % COPY_TEMPLATES.length];
}

/** the listing text as a salesperson would write it, in the dealership's assigned style ({story} in templates) */
export function storyText(v, s) {
  const t = templateFor(v, s);
  return plainText(t.write(factsOf(v, s), seedOf(v, s)));
}

/** Platform Admin preview: every style written out for one sample vehicle (with the dealership's own details) */
export function templateSamples(dealer = {}) {
  const s = { dealerName: dealer.dealerName || 'Blue Ridge Motors', phone: dealer.phone || '(540) 555-0134', address: dealer.address || '1200 Williamson Rd', city: dealer.city || 'Roanoke, VA' };
  const v = {
    id: 'sample', stock: 'P2231', vin: '2HGFC2F59KH512345', year: 2019, make: 'Honda', model: 'Civic', trim: 'EX', price: 17995, mileage: 48210, condition: 'used',
    bodyStyle: 'Sedan', exteriorColor: 'Crystal Black Pearl', interiorColor: 'Black', transmission: 'CVT', fuelType: 'Gasoline', drivetrain: 'FWD', engine: '2.0L 4-cylinder',
    features: ['Apple CarPlay', 'Android Auto', 'Sunroof', 'Heated seats', 'Backup camera', 'Remote start'], safetyFeatures: ['Lane keeping assist', 'Adaptive cruise control', 'Collision mitigation braking'],
    owners: '1', accidents: '0', mpg: '32/42', seats: '5', doors: '4', comments: '', certified: false,
  };
  return COPY_TEMPLATES.map((t) => ({ id: t.id, name: t.name, style: t.style, sample: plainText(t.write(factsOf(v, s), seedOf(v, s))) }));
}

function tokens(v, s) {
  const features = (v.features || []).slice(0, 25);
  const safety = (v.safetyFeatures || []).filter((x) => !features.includes(x)).slice(0, 15);
  const owners = String(v.owners ?? '').trim();
  const acc = String(v.accidents ?? '').trim();
  const history = [
    owners && /^\d+$/.test(owners) ? (owners === '1' ? '1 owner' : `${owners} owners`) : owners,
    acc === '0' ? 'no accidents reported' : acc && /^\d+$/.test(acc) ? `${acc} accident${acc === '1' ? '' : 's'} reported` : acc,
  ].filter(Boolean).join(', ');
  const condText = v.certified || v.condition === 'cpo' ? 'Certified pre-owned' : v.condition === 'new' ? 'New' : v.conditionText || 'Used';
  return {
    story: storyText(v, s),
    price_line: v.price ? ' - $' + fmtNum(v.price) : '',
    comments: String(v.comments || '').trim().slice(0, 1500),
    condition_text: condText,
    horsepower: v.horsepower ? String(v.horsepower).replace(/\s*hp$/i, '') + ' hp' : '',
    mpg: v.mpg || '', doors: v.doors || '', seats: v.seats || '',
    history: history ? history.charAt(0).toUpperCase() + history.slice(1) : '',
    safety_block: safety.length ? '\nSafety: ' + safety.join(', ') + '\n' : '',
    // "Installed options" (the CarGurus name): features and safety features together, one plain line
    options_block: features.length + safety.length ? '\nInstalled options: ' + [...features, ...safety].join(', ') + '\n' : '',
    year: v.year || '', make: v.make || '', model: v.model || '', trim: v.trim || '',
    price: v.price ? '$' + fmtNum(v.price) : '', mileage: fmtNum(v.mileage), vin: v.vin || '', stock: v.stock || '',
    processing_fee: v.processingFee ? '$' + fmtNum(v.processingFee) : '',
    exterior: v.exteriorColor || '', interior: v.interiorColor || '', transmission: v.transmission || '',
    fuel: v.fuelType || '', drivetrain: v.drivetrain || '', engine: v.engine || '', body: v.bodyStyle || '',
    condition: v.condition || '', title: v.title || '',
    features: features.join(', '),
    features_block: features.length ? '\nFeatures and options: ' + features.join(', ') + '\n' : '',
    dealer_name: s.dealerName || '', dealer_phone: s.phone || '', dealer_address: [s.address, s.city].filter(Boolean).join(', '),
    dealer_website: s.website || '',
  };
}
// Fill {tokens}. Segments ("Label: {token}" between | separators) whose tokens are all empty are dropped,
// and a line is dropped when all of its token segments are empty (so no "Engine: " with nothing after it).
function fill(tpl, t) {
  const val = (k) => (t[k] !== undefined && t[k] !== null ? String(t[k]) : '');
  const out = [];
  for (const raw of String(tpl || '').split('\n')) {
    if (!/\{\w+\}/.test(raw)) { out.push(raw); continue; }
    // a bullet in front (a dot or "- ") stays even when the first segment is dropped
    const bullet = (raw.match(/^\s*(?:[\u2022\-*]|[\u{1F300}-\u{1FAFF}\u2600-\u27BF]\uFE0F?)\s+(?=[^{]*:|\{)/u) || [''])[0];
    const line = raw.slice(bullet.length);
    const segs = line.split('|').filter((seg) => {
      const ks = [...seg.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
      return !ks.length || ks.some((k) => val(k).trim() !== '');
    });
    if (!segs.some((seg) => /\{\w+\}/.test(seg))) continue;
    out.push(bullet + segs.map((s) => s.trim()).join(' | ').replace(/\{(\w+)\}/g, (_, k) => val(k)));
  }
  return out.join('\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/ {2,}/g, ' ').trim();
}
export function cleanTags(raw) {
  const seen = new Set(), out = [];
  for (const p of String(raw || '').split(/[\s,;]+/)) {
    const t = p.replace(/^#+/, '').replace(/[^\p{L}\p{N}_]/gu, '');
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase()); out.push('#' + t);
    if (out.length >= 15) break;
  }
  return out.join(' ');
}
export function templateCopy(v, s) {
  const t = tokens(v, s);
  const title = plainText(fill(s.titleTemplate || DEFAULT_SETTINGS.titleTemplate, t)).replace(/\s+/g, ' ').trim().slice(0, 100);
  t.title = title;
  // saved settings that still hold one of our earlier default templates get the plain {story} text
  const tpl = isLegacyDefault(s.descriptionTemplate) ? STORY_TEMPLATE : s.descriptionTemplate;
  let description = plainText(fill(tpl, t));
  if (t.processing_fee && !/processing fee/i.test(description)) description += `\n\nProcessing fee: ${t.processing_fee}`;
  // a few relevant hashtags (the dealer's own + make and model), not a wall of tags
  const slug = (x) => String(x || '').replace(/[^A-Za-z0-9]/g, '');
  const tags = [s.defaultHashtags, slug(v.make), slug(v.make) + slug(v.model)].filter(Boolean).join(' ');
  return { title, description, hashtags: cleanTags(tags).split(' ').slice(0, 6).join(' '), source: 'template' };
}

export async function aiCopy(v, s) {
  const facts = {
    year: v.year, make: v.make, model: v.model, trim: v.trim, price: v.price, processingFee: v.processingFee, mileage: v.mileage, condition: v.condition,
    bodyStyle: v.bodyStyle, exteriorColor: v.exteriorColor, interiorColor: v.interiorColor, transmission: v.transmission,
    fuelType: v.fuelType, drivetrain: v.drivetrain, engine: v.engine, features: v.features, vin: v.vin, stock: v.stock,
    horsepower: v.horsepower, mpg: v.mpg, doors: v.doors, seats: v.seats, owners: v.owners, accidents: v.accidents,
    safetyFeatures: v.safetyFeatures, dealerComments: v.comments, website: s.website,
    dealer: { name: s.dealerName, phone: s.phone, address: [s.address, s.city].filter(Boolean).join(', ') },
  };
  const prompt =
    'Write a Facebook Marketplace vehicle listing for a car dealership using ONLY these facts (never invent features, ' +
    'history, warranties or financing terms not given):\n' + JSON.stringify(facts) +
    '\n\nReturn strict JSON only: {"title": string (max 80 chars: Year Make Model Trim), ' +
    '"description": string (120-220 words of natural, friendly plain English, the way an experienced salesperson writes: ' +
    '3 to 5 short paragraphs covering what the vehicle is, mileage and condition, colors, engine / transmission / drivetrain, ' +
    'history, a few key highlights, the price, stock number and VIN, and one polite sentence inviting the buyer to call, text or visit. ' +
    'NO emojis, NO symbols or icons, NO ALL-CAPS words or headers, NO bullet points, NO hype like "must see" or "won\'t last", ' +
    'NO links), "hashtags": string (3-5 relevant hashtags separated by spaces)}';
  let text = '';
  if (s.aiProvider === 'openai') {
    const r = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.aiKey}` },
      body: JSON.stringify({ model: s.aiModel || 'gpt-4o-mini', messages: [{ role: 'user', content: prompt }], response_format: { type: 'json_object' } }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error('OpenAI: ' + ((j.error && j.error.message) || r.status));
    text = j.choices[0].message.content;
  } else if (s.aiProvider === 'anthropic') {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': s.aiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: s.aiModel || 'claude-haiku-5-5', max_tokens: 1200, messages: [{ role: 'user', content: prompt }] }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error('Anthropic: ' + ((j.error && j.error.message) || r.status));
    text = (j.content || []).map((c) => c.text || '').join('');
  } else {
    throw new Error('No AI provider configured');
  }
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('AI did not return JSON');
  const out = JSON.parse(m[0]);
  if (!out.title || !out.description) throw new Error('AI response missing title/description');
  return { title: plainText(String(out.title)).slice(0, 100), description: plainText(String(out.description)).slice(0, 6000), hashtags: cleanTags(out.hashtags), source: 'ai' };
}


// Text that goes into Facebook's Description box (always plain: no emojis, no shouting headers)
export function fbDescription(v, s) {
  const parts = [];
  if (v.title) parts.push(v.title);
  if (v.description) {
    let desc = v.title && v.description.startsWith(v.title) ? v.description.slice(v.title.length).trim() : v.description;
    const fee = v.processingFee ? Number(v.processingFee) : 0;
    if (fee > 0 && !/processing fee/i.test(desc)) {
      desc += `\nProcessing fee: $${fmtNum(fee)}`;
    }
    parts.push(desc);
  }
  if (v.hashtags) parts.push(cleanTags(v.hashtags));
  if (s.disclaimer) parts.push(s.disclaimer);
  return plainText(parts.filter(Boolean).join('\n\n')).slice(0, 9000);
}
