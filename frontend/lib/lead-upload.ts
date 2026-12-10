/**
 * Trade-in photos, server side (website app): which dealership a request is for, and sending photos to the backend
 * (POST /public/leads/upload). Used by app/api/leads/upload (photos uploaded by lib/lead-photos.ts before the inquiry)
 * and app/api/lead.php (photo files or data:image/… text a design puts into the inquiry itself).
 */
import { backend, hostOf, tenantOf } from '@/lib/backend';

/** single-dealer storefront (Peerless, Happy Motors): the one dealership it is pinned to (same as lib/backend.ts) */
const FIXED_TENANT_ID = String(process.env.NEXT_PUBLIC_TENANT || process.env.TENANT || '').trim().toLowerCase();
const DEALER_ID = /^[a-z0-9][a-z0-9-]{1,39}$/;
export const PHOTO_MAX_FILES = 10;
export const PHOTO_MAX_BYTES = 8 * 1024 * 1024;
const PHOTO_TYPE = /^image\/(jpe?g|png|webp)$/i;

/** the dealership: the site's pinned dealer, ?tenant= / pa_tenant cookie, else what the request says */
export function dealerOf(req: Request, ...more: unknown[]): string {
  const url = new URL(req.url);
  for (const v of [FIXED_TENANT_ID, tenantOf(req).id, url.searchParams.get('tenant'), url.searchParams.get('pa_tenant'), ...more]) {
    const s = String(v ?? '').trim().toLowerCase();
    if (DEALER_ID.test(s)) return s;
  }
  return '';
}

export const clientIp = (req: Request) => (req.headers.get('cf-connecting-ip') || req.headers.get('x-real-ip') || req.headers.get('x-forwarded-for') || '').split(',')[0].trim();

/** an image file the backend accepts (JPG / PNG / WebP, ≤ 8 MB) */
export const isPhoto = (f: unknown): f is Blob => typeof f === 'object' && f !== null && typeof (f as Blob).size === 'number' && typeof (f as Blob).arrayBuffer === 'function' && PHOTO_TYPE.test((f as Blob).type || '') && (f as Blob).size > 0 && (f as Blob).size <= PHOTO_MAX_BYTES;

/** "data:image/jpeg;base64,…" → a photo file (null if it is not a JPG / PNG / WebP of at most 8 MB) */
export function dataUrlPhoto(s: string, n: number): File | null {
  const m = /^data:(image\/(?:jpe?g|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(s.trim());
  if (!m) return null;
  const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
  if (!buf.length || buf.length > PHOTO_MAX_BYTES) return null;
  const type = m[1].toLowerCase().replace('jpg', 'jpeg');
  return new File([new Uint8Array(buf)], `photo-${n + 1}.${type.split('/')[1].replace('jpeg', 'jpg')}`, { type });
}

/** sends photos to the backend → their "/uploads/<dealer>/trade-in/…" addresses ([] when nothing could be stored) */
export async function uploadPhotos(req: Request, dealer: string, files: Blob[]): Promise<{ urls: string[]; status: number; message?: string }> {
  const list = files.filter(isPhoto).slice(0, PHOTO_MAX_FILES);
  if (!list.length) return { urls: [], status: 400, message: 'No photo received' };
  const fd = new FormData();
  list.forEach((f, i) => fd.append('photos', f, (f as File).name || `photo-${i + 1}.jpg`));
  if (dealer) fd.append('dealerSlug', dealer);
  const ip = clientIp(req);
  const host = hostOf(req);
  const res = await backend('/public/leads/upload', host, {
    method: 'POST',
    headers: { 'X-Site-Host': host, ...(ip ? { 'X-Forwarded-For': ip } : {}), ...(dealer ? { 'X-Dealer-Slug': dealer } : {}) },
    body: fd,
    query: dealer ? { tenant: dealer } : {},
    signal: AbortSignal.timeout(90000),
  });
  const j = (await res.json().catch(() => ({}))) as { urls?: unknown; message?: unknown };
  const urls = Array.isArray(j.urls) ? j.urls.filter((u): u is string => typeof u === 'string' && u.startsWith('/uploads/')).slice(0, PHOTO_MAX_FILES) : [];
  return { urls, status: res.status, message: typeof j.message === 'string' ? j.message : undefined };
}
