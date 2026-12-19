/**
 * Platform-wide visitor identity (Platform Admin › Visitor Intelligence only — never the Dealership Portal).
 *
 * Every dealer website is its own address, so the browser keeps a separate visitor id on each one: Sam who sent an
 * inquiry on Blue Motors has a different visitor id on Peerless Auto Sales, and there he used to show as
 * "Unidentified". Two signals link him across dealerships:
 *
 *  1. device key — a keyed hash (HMAC-SHA256) of the visitor's network address + exact browser, stored with each
 *     tracked event from now on. The address itself cannot be read back from it. Same key on another dealer's site
 *     = very likely the same person on the same device and network. A key seen with more than DEVICE_MAX_VISITORS
 *     different visitor ids (an office, a school, a phone carrier's shared address) is ignored, so strangers on a
 *     shared network are never merged. Keys older than DEVICE_WINDOW_DAYS are not used.
 *  2. contact — the same e-mail or phone number on inquiries at several dealerships (exact match).
 *
 * The result only says who the visitor is and at which dealerships they sent inquiries ("Lead by Blue Motors").
 * A dealership-limited Platform Admin login only ever sees leads of its own dealerships.
 */
import { createHmac } from 'node:crypto';
import { cleanIp, isVisitorIp } from './activity.geo.js';

const DEVICE_MAX_VISITORS = Math.max(2, Number(process.env.VISITOR_DEVICE_MAX_VISITORS) || 4);
export const DEVICE_WINDOW_DAYS = Math.max(7, Number(process.env.VISITOR_DEVICE_WINDOW_DAYS) || 90);

/** the secret for the device hash: VISITOR_DEVICE_SECRET, else the login secret (both stay in backend .env) */
const secret = () => process.env.VISITOR_DEVICE_SECRET || process.env.JWT_SECRET || '';

/**
 * device key of one visit (null without a public address / browser / secret). IPv6: the /64 network only — phones
 * change the rest of the address every few hours.
 */
export function deviceKeyOf(ipRaw: string, userAgent: string): string | null {
  const ip = cleanIp(ipRaw);
  const s = secret();
  const ua = String(userAgent || '').trim();
  if (!s || !ua || !ip || !isVisitorIp(ip)) return null;
  const net = ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip;
  return createHmac('sha256', s).update(`${net}|${ua}`).digest('hex').slice(0, 40);
}

export const deviceMaxVisitors = () => DEVICE_MAX_VISITORS;

/** "  (540) 555-0101 " → "5405550101" (last 10 digits); e-mail lower-case */
export const phoneKey = (p: unknown) => String(p ?? '').replace(/\D/g, '').slice(-10);
export const emailKey = (e: unknown) => String(e ?? '').trim().toLowerCase();

export interface PlatformIdentity {
  /** the person's name (else phone / e-mail) from their inquiries */
  name: string | null;
  phone: string | null;
  email: string | null;
  /** how they were recognized here: their own inquiry on this site, the same device elsewhere, or the same contact details */
  via: 'lead' | 'device' | 'contact';
  /** every dealership they sent an inquiry to (newest first) */
  dealers: { tenantId: string; name: string }[];
}
