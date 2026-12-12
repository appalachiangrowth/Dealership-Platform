/**
 * POST /api/leads/upload — trade-in photos from the website's forms (lib/lead-photos.ts), sent before the inquiry.
 * Multipart field "photos": up to 20 photos, 10 MB each, 25 MB together. The website sends optimized JPEGs (the whole
 * batch under 10 MB); raw JPG / PNG / WebP / HEIC / HEIF / AVIF are accepted too (the backend converts them to JPEG). The dealership: the site's pinned dealer,
 * ?tenant= / form field "tenant" / the pa_tenant cookie (https://sites.…/?tenant=<dealer>), else the website host.
 * Passed on to the backend (POST /public/leads/upload, lib/lead-upload.ts) → { ok, urls: ["/uploads/…", …] }.
 */
import { PHOTO_MAX_BYTES, PHOTO_MAX_FILES, PHOTO_MAX_TOTAL, dealerOf, isPhoto, isPhotoFile, uploadPhotos } from '@/lib/lead-upload';

export const dynamic = 'force-dynamic';

/** the photos (25 MB) + multipart overhead; nginx client_max_body_size must allow at least this (30m) */
const MAX_BODY = PHOTO_MAX_TOTAL + 2 * 1024 * 1024;
const MB = (n: number) => Math.round(n / 1048576);

export async function POST(req: Request) {
  const type = req.headers.get('content-type') || '';
  if (!/^multipart\/form-data;/i.test(type)) return Response.json({ ok: false, message: 'Send the photos as multipart/form-data' }, { status: 400 });
  if (Number(req.headers.get('content-length') || 0) > MAX_BODY) return Response.json({ ok: false, message: `The photos are too large together (${MB(PHOTO_MAX_TOTAL)} MB at most).` }, { status: 413 });
  const form = await req.formData().catch(() => null);
  if (!form) return Response.json({ ok: false, message: 'No photo received' }, { status: 400 });
  const files: Blob[] = [];
  for (const [k, v] of form.entries()) if (/^(photos|photos\[\]|files|files\[\]|images|images\[\])$/i.test(k) && typeof v !== 'string') files.push(v);
  if (!files.length) return Response.json({ ok: false, message: 'No photo received' }, { status: 400 });
  if (files.length > PHOTO_MAX_FILES) return Response.json({ ok: false, message: `Please attach at most ${PHOTO_MAX_FILES} photos.` }, { status: 400 });
  // every file must be stored - never a part of them (the inquiry then says "Photos: N uploaded" truthfully)
  if (!files.every(isPhotoFile)) return Response.json({ ok: false, message: 'Only photos (JPG, PNG, WebP or iPhone HEIC) can be attached.' }, { status: 415 });
  if (!files.every(isPhoto)) return Response.json({ ok: false, message: `Each photo can be at most ${MB(PHOTO_MAX_BYTES)} MB.` }, { status: 413 });
  if (files.reduce((n, f) => n + f.size, 0) > PHOTO_MAX_TOTAL) return Response.json({ ok: false, message: `The photos are too large together (${MB(PHOTO_MAX_TOTAL)} MB at most).` }, { status: 413 });
  const dealer = dealerOf(req, form.get('tenant'), form.get('dealerSlug'), req.headers.get('x-dealer-slug'));
  try {
    const r = await uploadPhotos(req, dealer, files);
    if (r.urls.length !== files.length) {
      console.error(`[leads/upload] NOT stored (${r.urls.length}/${files.length}): backend ${r.status} for dealer "${dealer}" / host "${req.headers.get('host')}":`, r.message || '');
      return Response.json({ ok: false, message: r.message || 'The photos could not be uploaded' }, { status: r.status >= 400 ? r.status : 502 });
    }
    return Response.json({ ok: true, urls: r.urls }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error(`[leads/upload] backend unreachable (dealer "${dealer}"):`, (e as Error).message);
    return Response.json({ ok: false, message: 'Please try again in a moment.' }, { status: 502 });
  }
}
