/**
 * POST /api/leads/upload — trade-in photos from the website's forms (lib/lead-photos.ts), sent before the inquiry.
 * Passed on to the backend (/public/leads/upload) with the website host and the dealership id, exactly like
 * api/lead.php; the backend checks, converts and stores the photos and answers { urls: [...] }.
 * Multipart field "photos", up to 10 photos of at most 8 MB (the whole request at most 85 MB).
 */
import { backend, hostOf, tenantOf } from '@/lib/backend';

export const dynamic = 'force-dynamic';

/** single-dealer storefront (Peerless, Happy Motors): the one dealership it is pinned to (same as lib/backend.ts) */
const FIXED_TENANT_ID = String(process.env.NEXT_PUBLIC_TENANT || process.env.TENANT || '').trim().toLowerCase();
const DEALER_ID = /^[a-z0-9][a-z0-9-]{1,39}$/;
const MAX_BODY = 85 * 1024 * 1024;

function dealerOf(req: Request): string {
  for (const v of [FIXED_TENANT_ID, tenantOf(req).id]) {
    const s = String(v ?? '').trim().toLowerCase();
    if (DEALER_ID.test(s)) return s;
  }
  return '';
}

export async function POST(req: Request) {
  const type = req.headers.get('content-type') || '';
  if (!/^multipart\/form-data;\s*boundary=/i.test(type)) return Response.json({ ok: false, message: 'Send the photos as multipart/form-data' }, { status: 400 });
  if (Number(req.headers.get('content-length') || 0) > MAX_BODY) return Response.json({ ok: false, message: 'The photos are too large' }, { status: 413 });
  const body = await req.arrayBuffer().catch(() => null);
  if (!body || !body.byteLength) return Response.json({ ok: false, message: 'No photo received' }, { status: 400 });
  if (body.byteLength > MAX_BODY) return Response.json({ ok: false, message: 'The photos are too large' }, { status: 413 });
  const ip = (req.headers.get('cf-connecting-ip') || req.headers.get('x-real-ip') || req.headers.get('x-forwarded-for') || '').split(',')[0].trim();
  const dealer = dealerOf(req);
  const host = hostOf(req);
  try {
    const res = await backend('/public/leads/upload', host, {
      method: 'POST',
      headers: { 'Content-Type': type, ...(ip ? { 'X-Forwarded-For': ip } : {}), ...(dealer ? { 'X-Dealer-Slug': dealer } : {}) },
      body,
      signal: AbortSignal.timeout(90000),
    });
    const j = (await res.json().catch(() => ({}))) as { urls?: unknown; message?: unknown };
    if (!res.ok) return Response.json({ ok: false, message: typeof j.message === 'string' ? j.message : 'The photos could not be uploaded' }, { status: res.status });
    const urls = Array.isArray(j.urls) ? j.urls.filter((u): u is string => typeof u === 'string' && u.startsWith('/uploads/')).slice(0, 10) : [];
    return Response.json({ ok: true, urls });
  } catch (e) {
    console.error(`[leads/upload] backend unreachable for host "${host}" (dealer "${dealer}"):`, (e as Error).message);
    return Response.json({ ok: false, message: 'Please try again in a moment.' }, { status: 502 });
  }
}
