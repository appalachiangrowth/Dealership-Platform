import { existsSync } from 'fs';
import { join } from 'path';
import { UPLOAD_ROOT } from '../media/media.service.js';

/* used by the requests and by their message threads */

/** "Add Pages" (blue), "Build Your Own Theme" (green) and "SEO Services" (amber) */
export const REQUEST_CATEGORIES = ['ADD_PAGE', 'CUSTOM_THEME', 'SEO'] as const;
/** SEO Services › What do you need help with? The portals show the same names (components/SeoRequests.tsx). */
export const SEO_SERVICES = ['Google Business Profile and Maps', 'Website and vehicle page SEO', 'Blog articles', 'Technical SEO check', 'Keyword and competitor research', 'Local listings', 'Not sure, please advise me'] as const;
export type RequestCategory = (typeof REQUEST_CATEGORIES)[number];

/** pictures in one request or one message */
export const DESIGN_MAX_IMAGES = 10;

/** only this dealership's own uploads that exist on disk */
export function ownUploads(tenantId: string, v: unknown, exts: string, max: number): string[] {
  const re = new RegExp(`^/uploads/${tenantId.replace(/[^a-z0-9-]/g, '')}/design-requests/\\d{4}/\\d{2}/[a-f0-9]{16}\\.(${exts})$`);
  const out: string[] = [];
  for (const x of Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : []) {
    const u = String(x ?? '').trim().split(/[?#]/)[0];
    if (re.test(u) && !out.includes(u) && existsSync(join(UPLOAD_ROOT, u.slice('/uploads/'.length)))) out.push(u);
    if (out.length >= max) break;
  }
  return out;
}

/** the track of a request; requests sent before the two tracks: an extra page → ADD_PAGE, anything else → CUSTOM_THEME */
export const categoryOf = (r: { requestCategory?: RequestCategory | null; requestType: string }): RequestCategory =>
  r.requestCategory || (r.requestType === 'EXTRA_PAGE' ? 'ADD_PAGE' : 'CUSTOM_THEME');
