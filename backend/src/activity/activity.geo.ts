/**
 * Visitor area (city, state / region, country) from the visitor's IP address, for sites whose proxy does not add
 * location headers (plain Nginx on a VPS). Uses the offline database of the package geoip-lite (backend:
 * `npm i geoip-lite`, MaxMind GeoLite2 data shipped inside the package) — nothing is sent to another service. Without
 * the package the lookup returns null and the area stays whatever the headers gave. The IP itself is never stored.
 *
 * Accuracy: the free database places home internet addresses at the provider's nearest hub, so the city can be off by
 * one town (e.g. Reston, VA → Columbia, MD: same Washington DC metro). geoip-lite returns its own accuracy radius
 * ("area", km); when it is wider than VISITOR_CITY_MAX_KM (default 50) the city is left out and only the state /
 * region and country are kept, so dealers do not act on a city the database is guessing. Edge-proxy headers
 * (Cloudflare cf-ipcity …) always win over this lookup.
 */
import { createRequire } from 'node:module';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';

export type GeoSource = 'cf-header' | 'vercel-header' | 'nginx-geoip' | 'local-db' | 'none';

export interface GeoArea {
  city: string;
  region: string;
  country: string;
  lat?: number;
  lng?: number;
  /** Nielsen DMA (US metro) code from the database, when it has one */
  metro?: number;
  /** the database's own accuracy radius, km */
  accuracyKm?: number;
  /** the city was left out because the database's guess was too rough */
  cityUncertain?: boolean;
  source: GeoSource;
}

type GeoipLite = { lookup(ip: string): { country?: string; region?: string; city?: string; ll?: [number, number]; metro?: number; area?: number } | null };

const log = new Logger('VisitorGeo');
let lib: GeoipLite | null | undefined;

/**
 * The require() to load geoip-lite with. CommonJS build: the normal require. ES-module build (this backend today:
 * "type": "module"), where require does not exist: createRequire from the running entry file (dist/main.js) or, failing
 * that, the working directory — both resolve backend/node_modules. No import.meta, so this compiles for either target.
 */
function requireFns(): NodeJS.Require[] {
  if (typeof require === 'function') return [require];
  const bases = [process.argv[1], join(process.cwd(), 'package.json')].filter((x): x is string => !!x);
  const out: NodeJS.Require[] = [];
  for (const b of bases) {
    try {
      out.push(createRequire(b));
    } catch {
      /* not a usable path */
    }
  }
  return out;
}

function load(): GeoipLite | null {
  if (lib !== undefined) return lib;
  if (process.env.VISITOR_GEOIP === 'off') return (lib = null);
  let lastError = '';
  for (const req of requireFns()) {
    try {
      const mod = req('geoip-lite') as GeoipLite & { default?: GeoipLite };
      const g = typeof mod?.lookup === 'function' ? mod : mod?.default;
      if (g && typeof g.lookup === 'function') {
        log.log(`IP location lookup ready (geoip-lite, offline database${dataDate(req)})`);
        return (lib = g);
      }
      lastError = 'geoip-lite has no lookup()';
    } catch (e) {
      lastError = (e as Error).message;
    }
  }
  lib = null;
  log.warn(`IP location lookup off (${lastError || 'no module loader'}). Run \`npm i geoip-lite\` in backend/ so visitors without proxy location headers get a city / state / country.`);
  return lib;
}

/** " from 2024-03-12" — when the bundled database file was written (stale data = more wrong cities) */
function dataDate(req: NodeJS.Require): string {
  try {
    const dir = join(req.resolve('geoip-lite'), '..', '..', 'data', 'geoip-city.dat');
    const fs = req('node:fs') as typeof import('node:fs');
    const t = fs.statSync(dir).mtime;
    const ageDays = Math.round((Date.now() - t.getTime()) / 86_400_000);
    if (ageDays > 120) log.warn(`geoip-lite data is ${ageDays} days old: cities get less accurate as providers move addresses. Refresh it on the server: cd backend/node_modules/geoip-lite && npm run-script updatedb license_key=<free MaxMind key> (a download, no lookups are sent anywhere).`);
    return ` from ${t.toISOString().slice(0, 10)}`;
  } catch {
    return '';
  }
}

/** a v4 address written inside an IPv6 one: ::ffff:c000:201, 64:ff9b::1.2.3.4 (NAT64), 2002:0102:0304:: (6to4) */
function embeddedV4(s: string): string {
  const hex = (a: string, b: string) => {
    const x = parseInt(a, 16);
    const y = parseInt(b, 16);
    return [x >> 8, x & 255, y >> 8, y & 255].join('.');
  };
  let m = s.match(/^(?:::ffff:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/);
  if (m) return m[1];
  m = s.match(/^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (m) return hex(m[1], m[2]);
  m = s.match(/^2002:([0-9a-f]{1,4}):([0-9a-f]{1,4}):/);
  if (m) return hex(m[1], m[2]);
  return '';
}

/** "203.0.113.7" / "::ffff:203.0.113.7" / "[2001:db8::1]:443" / "fe80::1%eth0" → the bare address ('' if it is not an IP) */
export function cleanIp(v: unknown): string {
  let s = String(v ?? '').split(',')[0].trim();
  const v6port = s.match(/^\[([^\]]+)\](?::\d+)?$/);
  if (v6port) s = v6port[1];
  else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(s)) s = s.split(':')[0];
  s = s.replace(/%.*$/, '').toLowerCase();
  const v4 = embeddedV4(s);
  if (v4) s = v4;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) return s.split('.').every((n) => Number(n) <= 255) ? s : '';
  return /^[0-9a-f:]{2,45}$/.test(s) && s.includes(':') ? s : '';
}

/** loopback, private, link-local, carrier-grade NAT, documentation, benchmark, multicast and reserved addresses */
export function isPrivateIp(ipRaw: string): boolean {
  const s = cleanIp(ipRaw);
  if (!s || s === 'localhost') return true;
  const m = s.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (m) {
    const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 192 && b === 0 && (c === 0 || c === 2)) || (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)
    );
  }
  return s === '::' || s === '::1' || /^(fc|fd|fe[89ab]|ff)/.test(s) || s.startsWith('2001:db8:');
}

/** this server's own addresses (network interfaces + SERVER_PUBLIC_IPS): never a visitor */
let self: Set<string> | null = null;
export function isServerIp(ipRaw: string): boolean {
  if (!self) {
    self = new Set<string>();
    for (const v of String(process.env.SERVER_PUBLIC_IPS || '').split(',')) {
      const ip = cleanIp(v);
      if (ip) self.add(ip);
    }
    try {
      for (const list of Object.values(networkInterfaces())) for (const n of list || []) self.add(cleanIp(n.address));
    } catch {
      /* not available */
    }
  }
  return self.has(cleanIp(ipRaw));
}

/** a visitor address worth a lookup: public and not this server */
export const isVisitorIp = (ip: string) => !!cleanIp(ip) && !isPrivateIp(ip) && !isServerIp(ip);

/** subdivision codes geoip-lite returns → names, where a code means little to a dealer (US / CA codes stay: TX, ON) */
const REGION_NAMES: Record<string, Record<string, string>> = {
  PK: { PB: 'Punjab', SD: 'Sindh', KP: 'Khyber Pakhtunkhwa', BA: 'Balochistan', IS: 'Islamabad', GB: 'Gilgit-Baltistan', JK: 'Azad Kashmir', TA: 'FATA' },
  IN: { MH: 'Maharashtra', DL: 'Delhi', KA: 'Karnataka', TN: 'Tamil Nadu', UP: 'Uttar Pradesh', GJ: 'Gujarat', WB: 'West Bengal', TG: 'Telangana', RJ: 'Rajasthan', PB: 'Punjab', HR: 'Haryana', KL: 'Kerala' },
  GB: { ENG: 'England', SCT: 'Scotland', WLS: 'Wales', NIR: 'Northern Ireland' },
};

/** above this accuracy radius (km) the database's city is not trusted (state / region + country are kept) */
const CITY_MAX_KM = Math.max(1, Number(process.env.VISITOR_CITY_MAX_KM) || 50);

const cache = new Map<string, { at: number; area: GeoArea | null }>();
const TTL = 6 * 3600_000;

/* which source placed visitors (logged once an hour), so it is easy to see if the proxy headers are arriving */
const stats: Record<string, number> = {};
let statsAt = Date.now();
export function countGeoSource(source: GeoSource, cityUncertain = false) {
  stats[source] = (stats[source] || 0) + 1;
  if (cityUncertain) stats['local-db (state only)'] = (stats['local-db (state only)'] || 0) + 1;
  if (Date.now() - statsAt > 3600_000) {
    log.log(`visitor locations in the last hour by source: ${Object.entries(stats).map(([k, v]) => `${k} ${v}`).join(' · ') || 'none'}`);
    for (const k of Object.keys(stats)) delete stats[k];
    statsAt = Date.now();
  }
}

/** city / region / country of an IP from the offline database (null: private / server address, unknown, or no geoip-lite) */
export function lookupArea(ipRaw: string): GeoArea | null {
  const ip = cleanIp(ipRaw);
  if (!ip || !isVisitorIp(ip)) return null;
  const hit = cache.get(ip);
  if (hit && Date.now() - hit.at < TTL) return hit.area;
  const g = load();
  if (!g) return null;
  let area: GeoArea | null = null;
  try {
    const r = g.lookup(ip);
    if (r && r.country) {
      const region = r.region ? REGION_NAMES[r.country]?.[r.region] || r.region : '';
      const accuracyKm = Number(r.area) || undefined;
      const cityUncertain = !!r.city && !!accuracyKm && accuracyKm > CITY_MAX_KM;
      area = {
        city: cityUncertain ? '' : r.city || '',
        region,
        country: r.country,
        ...(r.ll && Number.isFinite(r.ll[0]) ? { lat: r.ll[0], lng: r.ll[1] } : {}),
        ...(r.metro ? { metro: r.metro } : {}),
        ...(accuracyKm ? { accuracyKm } : {}),
        ...(cityUncertain ? { cityUncertain } : {}),
        source: 'local-db',
      };
    }
  } catch {
    area = null;
  }
  if (cache.size > 5000) cache.clear();
  cache.set(ip, { at: Date.now(), area });
  return area;
}
