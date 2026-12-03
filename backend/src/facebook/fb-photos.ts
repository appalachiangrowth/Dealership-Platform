import { createHash, randomBytes, randomInt } from 'crypto';
import { readFile, stat, writeFile } from 'fs/promises';
import { extname, join, resolve, sep } from 'path';
import { loadSharp } from '../media/jpeg.js';

/**
 * Photos for one Facebook publish. Facebook recognises a re-used photo file by its exact bytes, so every publish
 * uploads fresh copies: the photo is re-encoded with a slightly different JPEG quality (86–92) and one random edge
 * loses 1 pixel — invisible, but every copy has a new SHA-256 hash. The dealer's stored photos are never touched;
 * the copies live in storage/facebook/tmp and are deleted as soon as the vehicle is done.
 */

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
 * publish). One libvips pass, straight from the file: turned upright, shrunk to 1440 px on the long side, one random
 * edge loses 1 pixel, re-encoded at a random quality (86–92). No full-size raw pixel buffer is made in Node and the
 * plain (fast) JPEG encoder is used, so a 12 MP photo costs a few MB instead of ~40 MB and far less CPU.
 * Falls back to the original bytes plus 16 random bytes after the end of the image (ignored by every image reader)
 * when the image converter is not installed or cannot read the file.
 */
export async function uniquePhotoCopy(src: string, dir: string, used: Set<string>): Promise<{ path: string; hash: string }> {
  const sharp = (await loadSharp()) as unknown as SharpAny | null;
  let out: Buffer | null = null;
  let ext = '.jpg';
  if (sharp) {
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
          const edge = randomInt(4); // 0 left · 1 top · 2 right · 3 bottom
          const w = size.width - (edge % 2 === 0 ? 1 : 0);
          const h = size.height - (edge % 2 === 1 ? 1 : 0);
          const buf: Buffer = await sharp(src, { failOn: 'none', animated: false, sequentialRead: true })
            .rotate()
            .resize(size.width, size.height, { fit: 'fill' })
            .extract({ left: edge === 0 ? 1 : 0, top: edge === 1 ? 1 : 0, width: w, height: h })
            .flatten({ background: '#ffffff' })
            .jpeg({ quality: randomInt(86, 93), mozjpeg: false, chromaSubsampling: '4:2:0' })
            .toBuffer();
          const hash = createHash('sha256').update(buf).digest('hex');
          if (!used.has(hash)) out = buf;
        }
      }
    } catch {
      out = null;
    }
  }
  if (!out) {
    ext = extname(src).toLowerCase() || '.jpg';
    out = Buffer.concat([await readFile(src), randomBytes(16)]);
  }
  const hash = createHash('sha256').update(out).digest('hex');
  used.add(hash);
  const path = join(dir, `${Date.now()}_${randomBytes(6).toString('hex')}${ext}`);
  await writeFile(path, out, { mode: 0o600 });
  return { path, hash };
}
