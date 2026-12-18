/**
 * Visitor activity: event types, input cleaning and the lead "intent" summary (pure functions, no database).
 */

/** events the storefront tracker may send */
export const CLIENT_EVENTS = [
  'PAGE_VIEW', 'VIEW_VDP', 'SCROLL_DEPTH', 'TIME_SPENT', 'WHATSAPP_CLICK', 'CALL_CLICK', 'FORM_START', 'GET_DIRECTIONS',
  // granular actions (detail = what was clicked / searched / filtered / submitted)
  'CLICK', 'EMAIL_CLICK', 'PHOTO_VIEW', 'SEARCH', 'FILTER', 'FORM_SUBMIT',
] as const;
/** every event type (LEAD_SUBMITTED is only written by the server, when an inquiry is saved) */
export const EVENT_TYPES = [...CLIENT_EVENTS, 'LEAD_SUBMITTED'] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/**
 * Event-type filter of the Platform Admin stream: one type, a comma-separated list
 * ("WHATSAPP_CLICK,CALL_CLICK") or a group name. Unknown names are dropped; an empty result = no filter.
 */
export const EVENT_GROUPS: Record<string, EventType[]> = {
  CONTACT_CLICKS: ['WHATSAPP_CLICK', 'CALL_CLICK'],
  CLICKS: ['CLICK', 'CALL_CLICK', 'WHATSAPP_CLICK', 'EMAIL_CLICK', 'GET_DIRECTIONS', 'PHOTO_VIEW'],
  LEAD_FORMS: ['FORM_START', 'LEAD_SUBMITTED'],
};
export function parseEventTypes(v: unknown): EventType[] {
  const out = new Set<EventType>();
  for (const raw of String(v ?? '').toUpperCase().split(',')) {
    const k = raw.trim();
    if (!k) continue;
    if (EVENT_GROUPS[k]) EVENT_GROUPS[k].forEach((x) => out.add(x));
    else if ((EVENT_TYPES as readonly string[]).includes(k)) out.add(k as EventType);
  }
  return [...out];
}

/** anonymous browser id made by the tracker: vis_<uuid> (other simple ids are accepted too) */
export const VISITOR_ID = /^[A-Za-z0-9_-]{8,80}$/;
export const cleanVisitorId = (v: unknown): string => {
  const s = String(v ?? '').trim();
  return VISITOR_ID.test(s) ? s : '';
};

/**
 * crawlers, uptime checkers, link previews, scripts and automated browsers. Bots almost always say so ("…bot/2.1",
 * "+https://…" info link); real browsers always start with "Mozilla/". Kept narrow enough not to catch in-app browsers
 * (Facebook, LinkedIn, Pinterest …) or phones named like a bot (Cubot).
 */
const BOT =
  /bot\/|bot;|\bbot\b|\+https?:|crawl|spider|slurp|scrap|facebookexternalhit|meta-externalagent|headless|phantom|selenium|webdriver|puppeteer|playwright|lighthouse|pagespeed|gtmetrix|pingdom|uptime|statuscake|site24x7|datadog|newrelic|validator|scanner|curl\/|wget|python|httpx|aiohttp|axios|node-fetch|undici|okhttp|go-http|java\/|libwww|httpclient|postman|insomnia|semrush|ahrefs|mj12|petalbot|bytespider|bingpreview|google-inspectiontool|googleother|google-read-aloud|gptbot|chatgpt-user|claudebot|ccbot|perplexity|amazonbot|applebot|duckduckbot|skypeuripreview|embedly|zgrab|masscan|nmap|nuclei|censys|shodan|expanse/i;
export const isBot = (ua: string) => !ua || ua.length < 20 || !/^Mozilla\//.test(ua) || BOT.test(ua);

/** mobile | desktop (tablets count as mobile) */
export const deviceOf = (ua: string): 'mobile' | 'desktop' => (/Mobi|Android|iPhone|iPad|iPod|Tablet|Silk|Kindle|Opera Mini/i.test(ua) ? 'mobile' : 'desktop');

export const clampInt = (v: unknown, min: number, max: number): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : null;
};

/** a visit ends after 30 minutes without activity */
export const SESSION_GAP_MS = 30 * 60_000;

export type Intent = 'HOT' | 'WARM' | 'COLD';

export interface ActivityRow {
  eventType: string;
  vehicleId: string | null;
  vehicleTitle?: string | null;
  pagePath?: string | null;
  scrollDepth: number | null;
  durationSec: number | null;
  /** clicked element, search text, filter, directions destination … (VisitorActivity.detail) */
  detail?: string | null;
  deviceType?: string | null;
  city?: string | null;
  region?: string | null;
  createdAt: Date;
}

export interface ActivitySummary {
  totalViews: number;
  vdpViews: number;
  vehiclesViewed: number;
  maxScrollDepth: number;
  totalTimeSec: number;
  sessions: number;
  isRepeatVisitor: boolean;
  whatsappClicks: number;
  callClicks: number;
  formStarts: number;
  directionsClicks: number;
  device: string | null;
  city: string | null;
  region: string | null;
  firstSeen: string | null;
  lastSeen: string | null;
  /** 0–100, see intentScore() */
  score: number;
  intentScore: Intent;
}

/**
 * Intent score (0–100 points):
 *   vehicle pages viewed      4 each (max 20)       · distinct vehicles      3 each (max 15)
 *   WhatsApp / call clicks   12 each (max 24)       · forms started          4 (once)
 *   asked for directions      8 (once)
 *   repeat visitor (2+ visits on separate sessions) 15
 *   time on site ≥ 2 min 5 · ≥ 5 min 10              · read a page to 75 %+   5 · to 100 % 7
 *   HOT ≥ 45 · WARM ≥ 20 · otherwise COLD
 */
export function intentScore(s: Omit<ActivitySummary, 'score' | 'intentScore'>): { score: number; intentScore: Intent } {
  let p = 0;
  p += Math.min(20, s.vdpViews * 4);
  p += Math.min(15, s.vehiclesViewed * 3);
  p += Math.min(24, (s.whatsappClicks + s.callClicks) * 12);
  if (s.formStarts > 0) p += 4;
  if (s.directionsClicks > 0) p += 8;
  if (s.isRepeatVisitor) p += 15;
  p += s.totalTimeSec >= 300 ? 10 : s.totalTimeSec >= 120 ? 5 : 0;
  p += s.maxScrollDepth >= 100 ? 7 : s.maxScrollDepth >= 75 ? 5 : 0;
  const score = Math.min(100, p);
  return { score, intentScore: score >= 45 ? 'HOT' : score >= 20 ? 'WARM' : 'COLD' };
}

/** totals for one visitor / lead (rows in any order) */
export function summarize(rows: ActivityRow[]): ActivitySummary {
  const list = [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const vehicles = new Set<string>();
  let totalViews = 0, vdpViews = 0, maxScrollDepth = 0, totalTimeSec = 0, whatsappClicks = 0, callClicks = 0, formStarts = 0, directionsClicks = 0, sessions = 0;
  let last = 0;
  let device: string | null = null, city: string | null = null, region: string | null = null;
  for (const r of list) {
    const t = r.createdAt.getTime();
    if (!last || t - last > SESSION_GAP_MS) sessions++;
    last = t;
    switch (r.eventType) {
      case 'PAGE_VIEW':
        totalViews++;
        break;
      case 'VIEW_VDP':
        totalViews++;
        vdpViews++;
        if (r.vehicleId) vehicles.add(r.vehicleId);
        break;
      case 'SCROLL_DEPTH':
        maxScrollDepth = Math.max(maxScrollDepth, r.scrollDepth || 0);
        break;
      case 'TIME_SPENT':
        totalTimeSec += r.durationSec || 0;
        break;
      case 'WHATSAPP_CLICK':
        whatsappClicks++;
        break;
      case 'CALL_CLICK':
        callClicks++;
        break;
      case 'FORM_START':
        formStarts++;
        break;
      case 'GET_DIRECTIONS':
        directionsClicks++;
        break;
    }
    if (r.deviceType) device = r.deviceType;
    if (r.city) city = r.city;
    if (r.region) region = r.region;
  }
  const base = {
    totalViews, vdpViews, vehiclesViewed: vehicles.size, maxScrollDepth, totalTimeSec, sessions, isRepeatVisitor: sessions >= 2,
    whatsappClicks, callClicks, formStarts, directionsClicks, device, city, region,
    firstSeen: list.length ? list[0].createdAt.toISOString() : null,
    lastSeen: list.length ? list[list.length - 1].createdAt.toISOString() : null,
  };
  return { ...base, ...intentScore(base) };
}

export interface TimelineItem {
  at: string;
  type: string;
  label: string;
  pagePath: string | null;
  vehicleId: string | null;
  vehicleTitle: string | null;
  scrollDepth: number | null;
  durationSec: number | null;
  device: string | null;
  /** first event of a new visit */
  newVisit: boolean;
}

const pageName = (p: string | null | undefined) => {
  const s = String(p || '/').split('?')[0].split('#')[0];
  if (s === '/' || s === '' || /^\/index(\.html)?$/.test(s)) return 'Home page';
  return s.replace(/\.html$/, '');
};

/**
 * Chronological journey: each page / vehicle view carries the deepest scroll and the time spent on it
 * ("Viewed 2022 Honda Civic — 85% scroll, 1m 35s"); clicks and the inquiry are their own entries.
 */
export function timeline(rows: ActivityRow[]): TimelineItem[] {
  const list = [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const out: TimelineItem[] = [];
  /** latest view per page path of the current visit */
  let views = new Map<string, TimelineItem>();
  let last = 0;
  for (const r of list) {
    const t = r.createdAt.getTime();
    const newVisit = !last || t - last > SESSION_GAP_MS;
    if (newVisit) views = new Map();
    last = t;
    const key = `${r.pagePath || ''}|${r.vehicleId || ''}`;
    const item = (label: string): TimelineItem => ({
      at: r.createdAt.toISOString(), type: r.eventType, label, pagePath: r.pagePath ?? null, vehicleId: r.vehicleId, vehicleTitle: r.vehicleTitle ?? null,
      scrollDepth: null, durationSec: null, device: r.deviceType ?? null, newVisit,
    });
    switch (r.eventType) {
      case 'PAGE_VIEW':
      case 'VIEW_VDP': {
        const it = item(r.eventType === 'VIEW_VDP' ? `Viewed ${r.vehicleTitle || 'a vehicle'}` : `Visited ${pageName(r.pagePath)}`);
        out.push(it);
        views.set(key, it);
        break;
      }
      case 'SCROLL_DEPTH':
      case 'TIME_SPENT': {
        const v = views.get(key) || [...views.values()].reverse().find((x) => x.pagePath === (r.pagePath ?? null));
        if (v) {
          if (r.eventType === 'SCROLL_DEPTH') v.scrollDepth = Math.max(v.scrollDepth || 0, r.scrollDepth || 0);
          else v.durationSec = (v.durationSec || 0) + (r.durationSec || 0);
        }
        break;
      }
      case 'WHATSAPP_CLICK':
        out.push(item('Clicked WhatsApp'));
        break;
      case 'CALL_CLICK':
        out.push(item('Clicked to call'));
        break;
      case 'FORM_START':
        out.push(item('Started filling in a form'));
        break;
      case 'GET_DIRECTIONS':
        out.push(item(`Got directions to the dealership${r.vehicleTitle ? ` (while viewing ${r.vehicleTitle})` : ''}`));
        break;
      case 'EMAIL_CLICK':
        out.push(item('Clicked to email'));
        break;
      case 'FORM_SUBMIT':
        out.push(item('Sent a form'));
        break;
      case 'SEARCH':
        out.push(item(`Searched${r.detail ? ` “${r.detail}”` : ''}`));
        break;
      case 'FILTER':
        out.push(item(`Filtered the inventory${r.detail ? `: ${r.detail}` : ''}`));
        break;
      // CLICK / PHOTO_VIEW: only in the full event log (Platform Admin › visitor), the lead journey stays short
      case 'LEAD_SUBMITTED':
        out.push(item(`Submitted an inquiry${r.vehicleTitle ? ` about ${r.vehicleTitle}` : ''}`));
        break;
    }
  }
  return out;
}

/* ───────────────────────── Countries & calendar days (Visitor Intelligence) ───────────────────────── */

/** ISO 3166 alpha-2 from a proxy header (CF-IPCountry, X-Vercel-IP-Country, GeoIP2); "XX" / "T1" (Tor) / junk → '' */
export const cleanCountry = (v: unknown): string => {
  const s = String(v ?? '').trim().toUpperCase();
  return /^[A-Z]{2}$/.test(s) && !['XX', 'T1', 'ZZ', 'A1', 'A2', 'O1'].includes(s) ? s : '';
};

/** a valid IANA time zone, else UTC */
export function validTimeZone(tz: unknown): string {
  const s = String(tz ?? '').trim();
  if (!s) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: s });
    return s;
  } catch {
    return 'UTC';
  }
}

/** tz offset (ms, local − UTC) at an instant */
function offsetMs(tz: string, at: number): number {
  const p: Record<string, string> = {};
  for (const x of new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(at))) p[x.type] = x.value;
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - Math.floor(at / 1000) * 1000;
}

/** "2026-12-10" → the instant of 12:00 AM that day in tz (daylight-saving safe) */
export function zonedMidnight(tz: string, ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d);
  let t = guess - offsetMs(tz, guess);
  t = guess - offsetMs(tz, t);
  return new Date(t);
}

/** the calendar day (YYYY-MM-DD) of an instant in tz */
export const ymdIn = (tz: string, at: number | Date = Date.now()): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));

export const addDaysYmd = (ymd: string, n: number): string => {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const okYmd = (s: unknown): s is string => typeof s === 'string' && YMD.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

export type RangeKey = 'today' | 'yesterday' | '7' | '30' | '90' | 'custom';

/** a period made of whole calendar days, 12:00 AM → 12:00 AM: from (inclusive) … to (exclusive) */
export interface DayRange {
  key: RangeKey;
  timeZone: string;
  fromYmd: string;
  /** last day included */
  toYmd: string;
  from: Date;
  to: Date;
  days: number;
}

/**
 * ?range= today | yesterday | 7 | 30 | 90 | custom (&from=YYYY-MM-DD&to=YYYY-MM-DD); old ?days= 1 | 7 | 30 | 90 still works.
 * "Last 7 days" = today and the 6 days before it, each from midnight to midnight in the platform time zone.
 */
export function dayRange(q: { range?: string; days?: string; from?: string; to?: string }, tz: string, now = Date.now()): DayRange {
  const today = ymdIn(tz, now);
  let key = String(q.range || '') as RangeKey;
  if (!['today', 'yesterday', '7', '30', '90', 'custom'].includes(key)) {
    const d = String(q.days || '');
    key = d === '1' ? 'today' : (['7', '30', '90'].includes(d) ? d : '7') as RangeKey;
  }
  let fromYmd = today;
  let toYmd = today;
  if (key === 'yesterday') fromYmd = toYmd = addDaysYmd(today, -1);
  else if (key === '7' || key === '30' || key === '90') fromYmd = addDaysYmd(today, -(Number(key) - 1));
  else if (key === 'custom') {
    if (!okYmd(q.from) || !okYmd(q.to)) {
      key = '7';
      fromYmd = addDaysYmd(today, -6);
    } else {
      fromYmd = q.from <= q.to ? q.from : q.to;
      toYmd = q.from <= q.to ? q.to : q.from;
      if (toYmd > today) toYmd = today;
      if (fromYmd > toYmd) fromYmd = toYmd;
      // at most a year
      if (addDaysYmd(fromYmd, 365) < toYmd) fromYmd = addDaysYmd(toYmd, -365);
    }
  }
  const days = Math.round((Date.parse(`${toYmd}T00:00:00Z`) - Date.parse(`${fromYmd}T00:00:00Z`)) / 86400_000) + 1;
  return { key, timeZone: tz, fromYmd, toYmd, from: zonedMidnight(tz, fromYmd), to: zonedMidnight(tz, addDaysYmd(toYmd, 1)), days };
}

/**
 * Vehicle demand (Top viewed vehicles): raw points, shown as 0–100 relative to the best vehicle of the list.
 *   page views 1 · unique visitors 3 · visitors who came back to it 6 · call / WhatsApp clicks 10 · directions 5 · leads 20
 */
export const demandPoints = (v: { views: number; visitors: number; repeatViewers: number; calls: number; whatsapp: number; directions: number; leads: number }) =>
  v.views + v.visitors * 3 + v.repeatViewers * 6 + (v.calls + v.whatsapp) * 10 + v.directions * 5 + v.leads * 20;

/* ───────────────────────── device / browser / OS (Platform Admin › visitor) ───────────────────────── */

/** "Chrome 131" · "Safari 17" · "Edge 131" · "Firefox 133" · "Samsung Internet 26" … ('' if unknown) */
export function browserOf(ua: string): string {
  const u = ua || '';
  const v = (re: RegExp) => (u.match(re)?.[1] || '').split('.')[0];
  if (/FBAN|FBAV|FB_IAB/.test(u)) return 'Facebook app';
  if (/Instagram/.test(u)) return 'Instagram app';
  if (/SamsungBrowser\/([\d.]+)/.test(u)) return `Samsung Internet ${v(/SamsungBrowser\/([\d.]+)/)}`;
  if (/Edg(?:A|iOS)?\/([\d.]+)/.test(u)) return `Edge ${v(/Edg(?:A|iOS)?\/([\d.]+)/)}`;
  if (/OPR\/([\d.]+)/.test(u)) return `Opera ${v(/OPR\/([\d.]+)/)}`;
  if (/Firefox\/([\d.]+)|FxiOS\/([\d.]+)/.test(u)) return `Firefox ${v(/(?:Firefox|FxiOS)\/([\d.]+)/)}`;
  if (/CriOS\/([\d.]+)|Chrome\/([\d.]+)/.test(u)) return `Chrome ${v(/(?:CriOS|Chrome)\/([\d.]+)/)}`;
  if (/Version\/([\d.]+).*Safari/.test(u)) return `Safari ${v(/Version\/([\d.]+)/)}`;
  return '';
}

/** "Windows 10/11" · "macOS 14" · "iOS 17.2" · "Android 14" · "Linux" … ('' if unknown) */
export function osOf(ua: string): string {
  const u = ua || '';
  if (/Windows NT 10/.test(u)) return 'Windows 10/11';
  const win = u.match(/Windows NT ([\d.]+)/);
  if (win) return `Windows ${({ '6.3': '8.1', '6.2': '8', '6.1': '7' } as Record<string, string>)[win[1]] || win[1]}`;
  const ios = u.match(/(?:iPhone|iPad|iPod).*? OS (\d+)[_.](\d+)/);
  if (ios) return `iOS ${ios[1]}.${ios[2]}`;
  const and = u.match(/Android (\d+(?:\.\d+)?)/);
  if (and) return `Android ${and[1]}`;
  const mac = u.match(/Mac OS X (\d+)[_.](\d+)/);
  if (mac) return `macOS ${mac[1] === '10' ? `10.${mac[2]}` : mac[1]}`;
  if (/CrOS/.test(u)) return 'ChromeOS';
  if (/Linux/.test(u)) return 'Linux';
  return '';
}

/** "iPhone" · "iPad" · "Samsung SM-S918B" · "Pixel 8" … for a phone / tablet ('' for computers / unknown) */
export function deviceModelOf(ua: string): string {
  const u = ua || '';
  if (/iPhone/.test(u)) return 'iPhone';
  if (/iPad/.test(u)) return 'iPad';
  const m = u.match(/Android [\d.]+; (?:[a-z]{2}-[a-z]{2}; )?([^;)]+?)(?: Build|\))/i);
  if (m && !/^(K|wv|Mobile)$/i.test(m[1].trim())) return m[1].trim().replace(/^SM-/, 'Samsung SM-').slice(0, 40);
  return '';
}
