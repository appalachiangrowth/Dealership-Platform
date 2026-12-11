/**
 * POST api/lead.php — the theme forms (vehicle request, contact, test drive, trade-in, financing, Pages & SEO contact
 * forms) post here, exactly as before. Saved for the dealer first, then e-mailed (backend /public/leads).
 * Trade-in photos: usually uploaded before (api/leads/upload, lib/lead-photos.ts) and sent here as "photos" (their
 * /uploads/… addresses). A design may also send the photos inside the inquiry itself — files in a multipart form, or
 * data:image/… text in "photos" / "images" / "attachments" …: those are stored here first (backend /public/leads/upload).
 * Anything else in those fields (file names, counts) is dropped.
 *
 * Sent to the backend with every inquiry:
 *  · the website host (hostOf: pinned NEXT_PUBLIC_TENANT, ?tenant= / pa_tenant cookie, or the domain)
 *  · the dealership id (X-Dealer-Slug + dealerSlug): the backend's fallback when the host matches no dealership
 *  · the visitor id of the activity tracker (pa_vid) + the visitor's browser, so the inquiry is linked to the
 *    visitor's website journey (Dealership Portal › Leads: intent, vehicles viewed, repeat visitor)
 */
import { backend, hostOf, tenantOf } from '@/lib/backend';
import { PHOTO_MAX_FILES, dataUrlPhoto, isPhoto, uploadPhotos } from '@/lib/lead-upload';

/** single-dealer storefront (Peerless, Happy Motors): the one dealership it is pinned to (same as lib/backend.ts) */
const FIXED_TENANT_ID = String(process.env.NEXT_PUBLIC_TENANT || process.env.TENANT || '').trim().toLowerCase();

const DEALER_ID = /^[a-z0-9][a-z0-9-]{1,39}$/;

/** the visitor id of the activity tracker (lib/activity-tracker.ts): sent with the form, or its pa_vid cookie */
function visitorIdOf(req: Request, b: Record<string, unknown>): string {
  const fromBody = String(b.visitorId ?? '').trim();
  if (/^[A-Za-z0-9_-]{8,80}$/.test(fromBody)) return fromBody;
  const m = (req.headers.get('cookie') || '').match(/(?:^|;\s*)pa_vid=([A-Za-z0-9_-]{8,80})/);
  return m ? m[1] : '';
}

/** the dealership this inquiry is for: the site's pinned dealer, the ?tenant= visit, else what the design sent */
function dealerOf(req: Request, b: Record<string, unknown>): string {
  const q = new URL(req.url).searchParams;
  for (const v of [FIXED_TENANT_ID, tenantOf(req).id, q.get('tenant'), b.tenant, b.dealerSlug, b.dealerId]) {
    const s = String(v ?? '').trim().toLowerCase();
    if (DEALER_ID.test(s)) return s;
  }
  return '';
}

export const dynamic = 'force-dynamic';

/** the fields a design may put its photos in */
const PHOTO_KEYS = ['photos', 'images', 'pictures', 'attachments', 'files', 'tradeInPhotos', 'trade_photos', 'tradePhotos', 'vehiclePhotos', 'photo', 'image'];

/** JSON, multipart or url-encoded body → fields (a repeated field / "name[]" becomes a list) + attached photo files */
async function readBody(req: Request): Promise<{ b: Record<string, unknown>; files: Blob[] }> {
  const type = req.headers.get('content-type') || '';
  if (/multipart\/form-data|application\/x-www-form-urlencoded/i.test(type)) {
    const form = await req.formData().catch(() => null);
    const b: Record<string, unknown> = {};
    const files: Blob[] = [];
    form?.forEach((v, k0) => {
      const k = k0.replace(/\[\]$/, '');
      if (typeof v !== 'string') {
        if (isPhoto(v)) files.push(v);
        return;
      }
      b[k] = k in b ? ([] as unknown[]).concat(b[k], v) : v;
    });
    return { b, files };
  }
  const text = await req.text().catch(() => '');
  try {
    const j = JSON.parse(text);
    return { b: j && typeof j === 'object' && !Array.isArray(j) ? (j as Record<string, unknown>) : {}, files: [] };
  } catch {
    return { b: {}, files: [] };
  }
}

const strings = (v: unknown): string[] => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(strings) : []);

/** the inquiry's photos as /uploads/… addresses: already uploaded ones + files / data:image text stored now */
async function photosOf(req: Request, b: Record<string, unknown>, files: Blob[], dealer: string): Promise<string[]> {
  const given = PHOTO_KEYS.flatMap((k) => strings(b[k]));
  const uploaded = given.map((u) => u.trim()).filter((u) => u.includes('/uploads/') && u.length < 300);
  const fromData = given.filter((s) => /^data:image\//i.test(s.trim())).map((s, i) => dataUrlPhoto(s, i)).filter((f): f is File => !!f);
  const toStore = [...files, ...fromData].slice(0, Math.max(0, PHOTO_MAX_FILES - uploaded.length));
  let stored: string[] = [];
  if (toStore.length) {
    try {
      const r = await uploadPhotos(req, dealer, toStore);
      stored = r.urls;
      if (!stored.length) console.error(`[lead.php] trade-in photos NOT stored: backend ${r.status} (dealer "${dealer}")`, r.message || '');
    } catch (e) {
      console.error('[lead.php] trade-in photos NOT stored:', (e as Error).message);
    }
  }
  return [...uploaded, ...stored].slice(0, PHOTO_MAX_FILES);
}

export async function POST(req: Request) {
  const { b, files } = await readBody(req);
  if (b._honey) return Response.json({ ok: true }); // bots fill the hidden field: pretend success
  const fwd = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim();
  const dealer = dealerOf(req, b);
  const host = hostOf(req);
  const photos = await photosOf(req, b, files, dealer);
  let res: Response;
  try {
    res = await backend('/public/leads', host, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(fwd ? { 'X-Forwarded-For': fwd } : {}),
        'X-Visitor-User-Agent': (req.headers.get('user-agent') || '').slice(0, 400),
        ...(dealer ? { 'X-Dealer-Slug': dealer } : {}),
      },
      body: JSON.stringify({
        name: b.name ?? '',
        email: b.email ?? '',
        phone: b.phone ?? '',
        topic: b.topic ?? 'Website inquiry',
        // the design's own photo line ("Photos: 5 attached") → what really arrived
        message: photos.length ? String(b.message ?? '').replace(/^[ \t]*(photos?|pictures?|images?)[ \t]*:[^\n]*$/im, `Photos: ${photos.length} uploaded`) : b.message ?? '',
        // the page the form was sent from (the backend builds the e-mail's "View listing" link on that website);
        // designs that leave it out: the browser's Referer
        page: String(b.page ?? '').trim() || req.headers.get('referer') || '',
        vehicleId: b.vehicleId ?? '',
        dealerSlug: dealer,
        // links the inquiry to the visitor's website journey (Dealership Portal › Leads)
        visitorId: visitorIdOf(req, b),
        // trade-in photos uploaded first (api/leads/upload, lib/lead-photos.ts): "/uploads/<dealer>/trade-in/…"
        photos,
      }),
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    console.error(`[lead.php] backend unreachable for host "${host}" (dealer "${dealer}"):`, (e as Error).message);
    return Response.json({ ok: false, error: 'error', message: 'Please try again in a moment.' }, { status: 502 });
  }
  const j = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    if (res.status !== 400 && res.status !== 429) console.error(`[lead.php] inquiry NOT saved: backend ${res.status} for host "${host}" (dealer "${dealer}")`, j.message || '');
    const error = res.status === 429 ? 'too_many_requests' : res.status === 400 ? 'missing_fields' : 'error';
    return Response.json({ ok: false, error, message: j.message }, { status: res.status });
  }
  return Response.json({ ok: true, emailed: !!j.emailed });
}
