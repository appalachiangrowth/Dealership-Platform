import { createHash, randomBytes, randomInt } from 'crypto';
import { stat, writeFile } from 'fs/promises';
import { join, resolve, sep } from 'path';
import { loadSharp } from '../media/jpeg.js';

/**
 * Photos for one Facebook publish. Facebook recognises a re-used photo by its exact bytes AND by a perceptual
 * fingerprint (PDQ-style: what the picture looks like), so every publish uploads fresh copies that differ in both:
 *  - a small random crop (1–3 % of the width and of the height, split at random between the two sides);
 *  - a slight brightness / saturation / contrast nudge (each ±3 %);
 *  - a slightly different JPEG quality (86–92);
 * all invisible to a buyer, and every copy has a new SHA-256 hash. All photo metadata (EXIF: GPS position, camera,
 * date) is dropped — sharp writes none unless asked to.
 * Without the image converter (sharp) or for a file it cannot read, NO copy is made (PhotoPrepError): the original
 * file is never uploaded as it is, because it can carry the dealer's GPS position and is byte-identical to earlier
 * posts. The dealer's stored photos are never touched; the copies live in storage/facebook/tmp and are deleted as
 * soon as the vehicle is done.
 */

/** a photo could not be prepared safely: it is left out (or the post fails when no photo is left) — never uploaded raw */
export class PhotoPrepError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PhotoPrepError';
  }
}

/** is the image converter installed? (no converter = no Facebook photos: originals are never uploaded raw) */
export async function photoToolsReady(): Promise<boolean> {
  return !!(await loadSharp());
}

const between = (lo: number, hi: number) => lo + Math.random() * (hi - lo);

/**
 * The random, invisible variation of one copy: crop box inside a `width` × `height` picture (1–3 % of each side in
 * total, at least 1 pixel, split at random between the two edges) and the colour nudges.
 */
export function variationFor(width: number, height: number) {
  const cutW = Math.max(1, Math.round(width * between(0.01, 0.03)));
  const cutH = Math.max(1, Math.round(height * between(0.01, 0.03)));
  const left = randomInt(cutW + 1);
  const top = randomInt(cutH + 1);
  return {
    crop: { left, top, width: Math.max(1, width - cutW), height: Math.max(1, height - cutH) },
    brightness: between(0.97, 1.03),
    saturation: between(0.97, 1.03),
    contrast: between(0.97, 1.03),
    quality: randomInt(86, 93),
  };
}

/**
 * A stored photo of THIS dealership: the resolved path must be inside <root>/<tenantId>/ — compared with a trailing
 * separator, so dealership "acme" can never reach uploads/acme-motors/…; "..", encoded slashes and the like are
 * resolved first. Returns the path, or null.
 */
export function tenantUploadPath(tenantId: string, url: string, root: string): string | null {
  if (!url.startsWith('/uploads/') || !tenantId || /[\\/]/.test(tenantId) || tenantId === '.' || tenantId === '..') return null;
  let rel: string;
  try {
    rel = decodeURIComponent(url.slice('/uploads/'.length).split(/[?#]/)[0]);
  } catch {
    return null;
  }
  if (rel.includes('\0')) return null;
  const base = resolve(root, tenantId) + sep;
  const p = resolve(root, rel);
  return p.startsWith(base) ? p : null;
}

/** placeholder / "photo coming soon" pictures do not count as real photos */
const PLACEHOLDER = /placeholder|no[-_ ]?(image|photo|pic)|coming[-_ ]?soon|photo[-_ ]?coming|default[-_ ]?(car|vehicle|image)|image[-_ ]?not[-_ ]?available|stock[-_ ]?photo/i;
/** a stored photo smaller than this is an icon or a blank, not a vehicle photo */
const MIN_BYTES = 4 * 1024;

export function isPlaceholderUrl(url: string) {
  return !url || PLACEHOLDER.test(decodeURIComponent(String(url)).split(/[?#]/)[0]);
}

/** a file on disk that is a real photo (exists, not a tiny placeholder) */
export async function isRealPhotoFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).size >= MIN_BYTES;
  } catch {
    return false;
  }
}

type SharpAny = ((input: Buffer | string, o?: Record<string, unknown>) => any) & { cache?: (o: unknown) => void }; // eslint-disable-line @typescript-eslint/no-explicit-any

/** longest side of the copies Facebook receives (Facebook shows at most ~2048 px and re-compresses anyway) */
export const FB_PHOTO_MAX = 1440;

/** size of the copy: the photo upright (EXIF orientation 5–8 swaps width and height), at most FB_PHOTO_MAX on the long side */
export function copySize(width: number, height: number, orientation = 1, max = FB_PHOTO_MAX) {
  const [w, h] = orientation >= 5 ? [height, width] : [width, height];
  const scale = Math.min(1, max / Math.max(w, h));
  return { width: Math.max(2, Math.round(w * scale)), height: Math.max(2, Math.round(h * scale)) };
}

let tuned = false;
/**
 * A fresh copy of one photo in `dir` with a hash that was never uploaded before (`used` holds the hashes of this
 * publish). One libvips pass, straight from the file: turned upright, shrunk to 1440 px on the long side, cropped
 * 1–3 % at random, colours nudged ±3 %, re-encoded at a random quality (86–92), no metadata. No full-size raw pixel
 * buffer is made in Node and the plain (fast) JPEG encoder is used, so a 12 MP photo costs a few MB instead of ~40 MB.
 * Throws PhotoPrepError when the image converter is not installed or cannot read the file (never a raw upload).
 */
export async function uniquePhotoCopy(src: string, dir: string, used: Set<string>): Promise<{ path: string; hash: string }> {
  const sharp = (await loadSharp()) as unknown as SharpAny | null;
  if (!sharp) throw new PhotoPrepError('The image converter (sharp) is not installed on the server, so the photo could not be prepared safely.');
  let out: Buffer | null = null;
  const ext = '.jpg';
  {
    if (!tuned) {
      tuned = true;
      try {
        sharp.cache?.({ memory: 32, files: 0, items: 50 }); // small cache: many different photos, each used once
      } catch {
        /* older sharp */
      }
    }
    try {
      const meta = await sharp(src, { failOn: 'none' }).metadata();
      if (meta.width && meta.height) {
        const size = copySize(meta.width, meta.height, meta.orientation || 1);
        for (let attempt = 0; attempt < 3 && !out; attempt++) {
          const v = variationFor(size.width, size.height);
          const buf: Buffer = await sharp(src, { failOn: 'none', animated: false, sequentialRead: true })
            .rotate()
            .resize(size.width, size.height, { fit: 'fill' })
            .extract(v.crop)
            .flatten({ background: '#ffffff' })
            .modulate({ brightness: v.brightness, saturation: v.saturation })
            .linear(v.contrast, 128 * (1 - v.contrast))
            .jpeg({ quality: v.quality, mozjpeg: false, chromaSubsampling: '4:2:0' })
            .toBuffer();
          const hash = createHash('sha256').update(buf).digest('hex');
          if (!used.has(hash)) out = buf;
        }
      }
    } catch {
      out = null;
    }
  }
  if (!out) throw new PhotoPrepError('This photo could not be read by the image converter, so it was left out (the original file is never uploaded as it is).');
  const hash = createHash('sha256').update(out).digest('hex');
  used.add(hash);
  const path = join(dir, `${Date.now()}_${randomBytes(6).toString('hex')}${ext}`);
  await writeFile(path, out, { mode: 0o600 });
  return { path, hash };
}
