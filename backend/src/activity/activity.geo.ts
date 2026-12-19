/**
 * Visitor area (city, state / region, country) from the visitor's IP address, for sites whose proxy does not add
 * location headers (plain Nginx on a VPS). Uses the offline database of the optional package geoip-lite
 * (backend: `npm i geoip-lite`) — nothing is sent to another service. Without the package the lookup returns null
 * and the area stays whatever the headers gave. The IP itself is never stored.
 */
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';

export interface GeoArea {
  city: string;
  region: string;
  country: string;
}

type GeoipLite = { lookup(ip: string): { country?: string; region?: string; city?: string } | null };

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
        log.log('IP location lookup ready (geoip-lite)');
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

/** loopback, private, link-local, CGNAT and other addresses that have no location */
export function isPrivateIp(ip: string): boolean {
  const s = ip.replace(/^::ffff:/i, '');
  if (!s || s === '::1' || s === 'localhost') return true;
  const m = s.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  return /^(fc|fd|fe80)/i.test(s);
}

/** "203.0.113.7" / "::ffff:203.0.113.7" / "[2001:db8::1]:443" → the bare address ('' if it is not an IP) */
export function cleanIp(v: unknown): string {
  let s = String(v ?? '').split(',')[0].trim();
  const v6port = s.match(/^\[([^\]]+)\](?::\d+)?$/);
  if (v6port) s = v6port[1];
  else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(s)) s = s.split(':')[0];
  s = s.replace(/^::ffff:/i, '');
  return /^[0-9a-f:.]{3,45}$/i.test(s) && (s.includes('.') || s.includes(':')) ? s : '';
}

/** subdivision codes geoip-lite returns → names, where a code means little to a dealer (US / CA codes stay: TX, ON) */
const REGION_NAMES: Record<string, Record<string, string>> = {
  PK: { PB: 'Punjab', SD: 'Sindh', KP: 'Khyber Pakhtunkhwa', BA: 'Balochistan', IS: 'Islamabad', GB: 'Gilgit-Baltistan', JK: 'Azad Kashmir', TA: 'FATA' },
  IN: { MH: 'Maharashtra', DL: 'Delhi', KA: 'Karnataka', TN: 'Tamil Nadu', UP: 'Uttar Pradesh', GJ: 'Gujarat', WB: 'West Bengal', TG: 'Telangana', RJ: 'Rajasthan', PB: 'Punjab', HR: 'Haryana', KL: 'Kerala' },
  GB: { ENG: 'England', SCT: 'Scotland', WLS: 'Wales', NIR: 'Northern Ireland' },
};

const cache = new Map<string, { at: number; area: GeoArea | null }>();
const TTL = 6 * 3600_000;

/** city / region / country of an IP (null: private address, unknown, or geoip-lite not installed) */
export function lookupArea(ipRaw: string): GeoArea | null {
  const ip = cleanIp(ipRaw);
  if (!ip || isPrivateIp(ip)) return null;
  const hit = cache.get(ip);
  if (hit && Date.now() - hit.at < TTL) return hit.area;
  const g = load();
  if (!g) return null;
  let area: GeoArea | null = null;
  try {
    const r = g.lookup(ip);
    if (r && r.country) {
      const region = r.region ? REGION_NAMES[r.country]?.[r.region] || r.region : '';
      area = { city: r.city || '', region, country: r.country };
    }
  } catch {
    area = null;
  }
  if (cache.size > 5000) cache.clear();
  cache.set(ip, { at: Date.now(), area });
  return area;
}
