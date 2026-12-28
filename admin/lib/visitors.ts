/**
 * Visitor Intelligence helpers shared by /platform/visitors and /platform/visitors/top-vehicles:
 * the calendar-day period (12:00 AM → 12:00 AM), its query string and labels, countries.
 */

export type RangeKey = 'today' | 'yesterday' | '7' | '30' | '90' | 'all' | 'custom';
export type Period = { range: RangeKey; from: string; to: string };

export const PERIODS: { key: RangeKey; label: string }[] = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: '7', label: 'Last 7 days' },
  { key: '30', label: 'Last 30 days' },
  { key: 'custom', label: 'Custom' },
];

/** Payments: the same periods and "All time" */
export const PERIODS_WITH_ALL: typeof PERIODS = [...PERIODS.slice(0, -1), { key: 'all', label: 'All time' }, ...PERIODS.slice(-1)];

export const DEFAULT_PERIOD: Period = { range: '7', from: '', to: '' };

/** the backend query for a period (custom needs both dates) */
export function periodQuery(p: Period): string {
  if (p.range === 'custom' && p.from && p.to) return `range=custom&from=${p.from}&to=${p.to}`;
  return `range=${p.range === 'custom' ? '7' : p.range}`;
}

const md = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** "Today", "Last 7 days", "Dec 1 – Dec 9" … from the range the backend answered with */
export function periodLabel(r?: { key: string; from: string; to: string } | null): string {
  if (!r) return '';
  if (r.key === 'today') return 'Today';
  if (r.key === 'yesterday') return 'Yesterday';
  if (r.key === 'custom') return r.from === r.to ? md(r.from) : `${md(r.from)} – ${md(r.to)}`;
  return `Last ${r.key} days`;
}

/** "Dec 3 – Dec 9" (each day 12:00 AM → 12:00 AM) */
export const periodDates = (r?: { from: string; to: string } | null) => (!r ? '' : r.from === r.to ? md(r.from) : `${md(r.from)} – ${md(r.to)}`);

/** read ?range=&from=&to=&tenantId= of the address bar (links between the two pages keep the filters) */
export function readUrlFilters(): { period: Period; tenantId: string } {
  if (typeof window === 'undefined') return { period: DEFAULT_PERIOD, tenantId: '' };
  const s = new URLSearchParams(window.location.search);
  const r = s.get('range') as RangeKey | null;
  const ok = !!r && PERIODS.some((p) => p.key === r);
  return {
    period: ok ? { range: r!, from: s.get('from') || '', to: s.get('to') || '' } : DEFAULT_PERIOD,
    tenantId: s.get('tenantId') || '',
  };
}

/** keep the filters in the address bar without a navigation */
export function writeUrlFilters(p: Period, tenantId: string) {
  if (typeof window === 'undefined') return;
  const s = new URLSearchParams();
  s.set('range', p.range);
  if (p.range === 'custom' && p.from && p.to) {
    s.set('from', p.from);
    s.set('to', p.to);
  }
  if (tenantId) s.set('tenantId', tenantId);
  window.history.replaceState(null, '', `${window.location.pathname}?${s.toString()}`);
}

export const filtersHref = (path: string, p: Period, tenantId: string) =>
  `${path}?range=${p.range}${p.range === 'custom' && p.from && p.to ? `&from=${p.from}&to=${p.to}` : ''}${tenantId ? `&tenantId=${encodeURIComponent(tenantId)}` : ''}`;

let regionNames: Intl.DisplayNames | null = null;
/** "US" → "United States"; '' → "Unknown" */
export function countryName(code?: string | null): string {
  if (!code) return 'Unknown';
  try {
    regionNames ||= new Intl.DisplayNames(['en'], { type: 'region' });
    return regionNames.of(code) || code;
  } catch {
    return code;
  }
}

export const shortVisitor = (id: string) => id.replace(/^vis_/, '').slice(0, 6).toUpperCase();

export const duration = (sec: number) =>
  sec < 60 ? `${sec}s` : sec < 3600 ? `${Math.floor(sec / 60)}m ${sec % 60}s` : `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;

/** "Dallas, TX, US" · "Punjab, PK" · "US" · "Unknown area" */
export function areaLabel(a?: { city?: string | null; region?: string | null; country?: string | null } | null, withCountry = true): string {
  if (!a) return 'Unknown area';
  const city = (a.city || '').trim();
  const region = (a.region || '').trim();
  const parts = [city, region && region !== city ? region : '', withCountry ? a.country || '' : ''].filter(Boolean);
  return parts.length ? parts.join(', ') : a.country ? countryName(a.country) : 'Unknown area';
}

/** area filter value: "US" · "US|TX" · "US|TX|Dallas" · "unknown" */
export const areaValue = (country: string, region?: string, city?: string) =>
  !country ? 'unknown' : region === undefined ? country : city === undefined ? `${country}|${region}` : `${country}|${region}|${city}`;

/** human label of an area filter value */
export function areaValueLabel(v: string): string {
  if (!v) return 'All areas';
  if (v === 'unknown') return 'Unknown area';
  const [country, region, city] = v.split('|');
  if (city !== undefined) return areaLabel({ city: city || '(no city)', region, country });
  if (region !== undefined) return areaLabel({ region: region || '(no state)', country });
  return countryName(country);
}

export const EVENT_FILTERS: [string, string][] = [
  ['', 'All events'],
  ['vdp', 'Vehicle views (VDP)'],
  ['call', 'Call clicks'],
  ['whatsapp', 'WhatsApp clicks'],
  ['contact', 'Call or WhatsApp clicks'],
  ['directions', 'Directions clicks'],
  ['lead', 'Form / lead submissions'],
  ['browse', 'Page browse only'],
];

export const LEAD_FILTERS: [string, string][] = [
  ['', 'All visitors'],
  ['linked', 'Leads linked only'],
  ['anonymous', 'Anonymous visitors only'],
];
