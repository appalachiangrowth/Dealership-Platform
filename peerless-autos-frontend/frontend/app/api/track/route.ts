/**
 * POST /api/track — visitor activity from the tracker on every page (lib/activity-tracker.ts), single or batched:
 *   { dealerSlug, visitorId, events: [{ eventType, vehicleId, pagePath, scrollDepth, durationSec }] }
 * Passed on to the backend (/public/track) with the website host, so each dealership only ever gets its own
 * visitors. Always answers fast and never with an error the visitor could notice.
 *
 * Where the visitor is:
 *  1. the visitor's real IP, in this order: CF-Connecting-IP (Cloudflare) → the first public address in
 *     X-Forwarded-For → X-Real-IP; never a private / loopback address or this server's own address. It goes to the
 *     backend as X-Visitor-IP ("none" when there is no usable one, so the backend never falls back to the address
 *     of this server). The backend uses it for its offline lookup only; it is not stored.
 *  2. location headers an edge proxy already added (Cloudflare "visitor location headers", Vercel, Nginx GeoIP2):
 *     passed on with their source, and they win over the backend's offline database.
 * Bots, crawlers, link previews, prefetches and automated (headless / WebDriver) browsers are dropped here.
 */
import { networkInterfaces } from 'os';
import { backend, hostOf } from '@/lib/backend';

export const dynamic = 'force-dynamic';

const MAX_BODY = 64 * 1024;

/** crawlers, uptime checkers, link previews, scripts and automated browsers (the backend checks the same again) */
const BOT_UA =
  /bot\/|bot;|\bbot\b|\+https?:|crawl|spider|slurp|scrap|facebookexternalhit|meta-externalagent|headless|phantom|selenium|webdriver|puppeteer|playwright|lighthouse|pagespeed|gtmetrix|pingdom|uptime|statuscake|site24x7|datadog|newrelic|validator|scanner|curl\/|wget|python|httpx|aiohttp|axios|node-fetch|undici|okhttp|go-http|java\/|libwww|httpclient|postman|insomnia|semrush|ahrefs|mj12|petalbot|bytespider|bingpreview|google-inspectiontool|googleother|google-read-aloud|gptbot|chatgpt-user|claudebot|ccbot|perplexity|amazonbot|applebot|duckduckbot|skypeuripreview|embedly|zgrab|masscan|nmap|nuclei|censys|shodan|expanse/i;

/** "::ffff:1.2.3.4", "[2001:db8::1]:443", "1.2.3.4:5678", "fe80::1%eth0" → the bare address ('' if it is not an IP) */
function normIp(v: string | null | undefined): string {
  let s = String(v ?? '').trim();
  const v6port = s.match(/^\[([^\]]+)\](?::\d+)?$/);
  if (v6port) s = v6port[1];
  else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(s)) s = s.split(':')[0];
  s = s.replace(/%.*$/, '').replace(/^::ffff:/i, '').toLowerCase();
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) return s.split('.').every((n) => Number(n) <= 255) ? s : '';
  return /^[0-9a-f:]{2,45}$/.test(s) && s.includes(':') ? s : '';
}

/** loopback, private, link-local, carrier-grade NAT, documentation and reserved ranges: no location */
function isPrivateIp(ip: string): boolean {
  if (!ip) return true;
  const m = ip.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (m) {
    const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 192 && b === 0 && (c === 0 || c === 2)) || (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)
    );
  }
  return ip === '::' || ip === '::1' || /^(fc|fd|fe[89ab]|ff)/.test(ip) || ip.startsWith('2001:db8:');
}

/** this server's own addresses (network interfaces + SERVER_PUBLIC_IPS), so it is never taken for a visitor */
let self: Set<string> | null = null;
function selfIps(): Set<string> {
  if (self) return self;
  self = new Set<string>();
  for (const v of String(process.env.SERVER_PUBLIC_IPS || '').split(',')) {
    const ip = normIp(v);
    if (ip) self.add(ip);
  }
  try {
    for (const list of Object.values(networkInterfaces())) for (const n of list || []) self.add(normIp(n.address));
  } catch {
    /* not available */
  }
  return self;
}
const usable = (ip: string) => !!ip && !isPrivateIp(ip) && !selfIps().has(ip);

/** the visitor's real IP: CF-Connecting-IP → first public X-Forwarded-For entry → X-Real-IP ('' = none usable) */
function clientIp(h: Headers): string {
  const candidates = [
    h.get('cf-connecting-ip'),
    h.get('true-client-ip'),
    ...String(h.get('x-forwarded-for') || '').split(','),
    h.get('x-real-ip'),
  ].map(normIp);
  return candidates.find(usable) || '';
}

const dec = (v: string | null) => {
  const s = String(v || '').trim();
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** location an edge proxy already worked out (empty fields = none), and which proxy it came from */
function edgeGeo(h: Headers) {
  if (h.get('cf-ipcountry') || h.get('cf-ipcity')) {
    return { source: 'cf-header', city: dec(h.get('cf-ipcity')), region: dec(h.get('cf-region')), country: h.get('cf-ipcountry') || '' };
  }
  if (h.get('x-vercel-ip-country')) {
    return { source: 'vercel-header', city: dec(h.get('x-vercel-ip-city')), region: dec(h.get('x-vercel-ip-country-region')), country: h.get('x-vercel-ip-country') || '' };
  }
  if (h.get('x-geoip-country') || h.get('x-geoip-city')) {
    return { source: 'nginx-geoip', city: dec(h.get('x-geoip-city')), region: dec(h.get('x-geoip-region')), country: h.get('x-geoip-country') || '' };
  }
  return null;
}

export async function POST(req: Request) {
  const h = req.headers;
  const ua = h.get('user-agent') || '';
  // bots & automated browsers: nothing is recorded (also link-preview fetches and browser prefetches)
  if (!ua || ua.length < 20 || !/^Mozilla\//.test(ua) || BOT_UA.test(ua) || /HeadlessChrome/i.test(h.get('sec-ch-ua') || '') || /prefetch|prerender/i.test(h.get('sec-purpose') || h.get('purpose') || '')) {
    return new Response(null, { status: 204 });
  }
  const raw = await req.text().catch(() => '');
  if (!raw || raw.length > MAX_BODY) return new Response(null, { status: 204 });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return new Response(null, { status: 204 });
  }
  // the tracker marks automated browsers (navigator.webdriver, headless): dropped
  if (body && typeof body === 'object' && (body as { auto?: unknown }).auto) return new Response(null, { status: 204 });

  const ip = clientIp(h);
  const geo = edgeGeo(h);
  try {
    const res = await backend('/public/track', hostOf(req), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // "none" = no usable visitor address: the backend must not use the address of this server instead
        'X-Visitor-IP': ip || 'none',
        ...(ip ? { 'X-Forwarded-For': ip } : {}),
        'X-Visitor-User-Agent': ua.slice(0, 400),
        ...(geo?.city ? { 'X-Visitor-City': encodeURIComponent(geo.city.slice(0, 120)) } : {}),
        ...(geo?.region ? { 'X-Visitor-Region': encodeURIComponent(geo.region.slice(0, 120)) } : {}),
        ...(geo?.country ? { 'X-Visitor-Country': geo.country.slice(0, 8) } : {}),
        ...(geo ? { 'X-Visitor-Geo-Source': geo.source } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    return new Response(null, { status: res.status === 429 ? 429 : 204 });
  } catch {
    return new Response(null, { status: 204 });
  }
}
