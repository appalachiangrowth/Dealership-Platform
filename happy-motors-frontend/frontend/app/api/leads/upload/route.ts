/**
 * POST /api/leads/upload — trade-in photos from the website's forms (lib/lead-photos.ts), sent before the inquiry.
 * Multipart field "photos" (up to 10 JPG / PNG / WebP of at most 8 MB). The dealership: the site's pinned dealer,
 * ?tenant= / form field "tenant" / the pa_tenant cookie (https://sites.…/?tenant=<dealer>), else the website host.
 * Passed on to the backend (POST /public/leads/upload, lib/lead-upload.ts) → { ok, urls: ["/uploads/…", …] }.
 */
import { PHOTO_MAX_FILES, dealerOf, isPhoto, uploadPhotos } from '@/lib/lead-upload';

export const dynamic = 'force-dynamic';

const MAX_BODY = 85 * 1024 * 1024;

export async function POST(req: Request) {
  const type = req.headers.get('content-type') || '';
  if (!/^multipart\/form-data;/i.test(type)) return Response.json({ ok: false, message: 'Send the photos as multipart/form-data' }, { status: 400 });
  if (Number(req.headers.get('content-length') || 0) > MAX_BODY) return Response.json({ ok: false, message: 'The photos are too large' }, { status: 413 });
  const form = await req.formData().catch(() => null);
  if (!form) return Response.json({ ok: false, message: 'No photo received' }, { status: 400 });
  const files: Blob[] = [];
  for (const [k, v] of form.entries()) if (/^(photos|photos\[\]|files|files\[\]|images|images\[\])$/i.test(k) && typeof v !== 'string') files.push(v);
  if (files.length > PHOTO_MAX_FILES) return Response.json({ ok: false, message: `Please attach at most ${PHOTO_MAX_FILES} photos` }, { status: 400 });
  if (!files.some(isPhoto)) return Response.json({ ok: false, message: 'Only JPG, PNG or WebP photos of up to 8 MB can be attached' }, { status: 400 });
  const dealer = dealerOf(req, form.get('tenant'), form.get('dealerSlug'), req.headers.get('x-dealer-slug'));
  try {
    const r = await uploadPhotos(req, dealer, files);
    if (!r.urls.length) {
      console.error(`[leads/upload] NOT stored: backend ${r.status} for dealer "${dealer}" / host "${req.headers.get('host')}":`, r.message || '');
      return Response.json({ ok: false, message: r.message || 'The photos could not be uploaded' }, { status: r.status >= 400 ? r.status : 502 });
    }
    return Response.json({ ok: true, urls: r.urls });
  } catch (e) {
    console.error(`[leads/upload] backend unreachable (dealer "${dealer}"):`, (e as Error).message);
    return Response.json({ ok: false, message: 'Please try again in a moment.' }, { status: 502 });
  }
}
