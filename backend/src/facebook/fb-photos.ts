import { createHash, randomBytes, randomInt } from 'crypto';
import { readFileSync, statSync, writeFileSync } from 'fs';
import { extname, join } from 'path';
import { loadSharp } from '../media/jpeg.js';

/**
 * Photos for one Facebook publish. Facebook recognises a re-used photo file by its exact bytes, so every publish
 * uploads fresh copies: the photo is re-encoded with a slightly different JPEG quality (86–93) and one random edge
 * loses 1 pixel — invisible, but every copy has a new SHA-256 hash. The dealer's stored photos are never touched;
 * the copies live in storage/facebook/tmp and are deleted as soon as the vehicle is done.
 */

/** placeholder / "photo coming soon" pictures do not count as real photos */
const PLACEHOLDER = /placeholder|no[-_ ]?(image|photo|pic)|coming[-_ ]?soon|photo[-_ ]?coming|default[-_ ]?(car|vehicle|image)|image[-_ ]?not[-_ ]?available|stock[-_ ]?photo/i;
/** a stored photo smaller than this is an icon or a blank, not a vehicle photo */
const MIN_BYTES = 4 * 1024;

export function isPlaceholderUrl(url: string) {
  return !url || PLACEHOLDER.test(decodeURIComponent(String(url)).split(/[?#]/)[0]);
}

/** a file on disk that is a real photo (exists, not a tiny placeholder) */
export function isRealPhotoFile(path: string) {
  try {
    return statSync(path).size >= MIN_BYTES;
  } catch {
    return false;
  }
}

type SharpAny = (input: Buffer, o?: Record<string, unknown>) => any; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * A fresh copy of one photo in `dir` with a hash that was never uploaded before (`used` holds the hashes of this
 * publish). Falls back to the original bytes plus 16 random bytes after the end of the image (ignored by every
 * image reader) when the image converter is not installed or cannot read the file.
 */
export async function uniquePhotoCopy(src: string, dir: string, used: Set<string>): Promise<{ path: string; hash: string }> {
  const input = readFileSync(src);
  const sharp = (await loadSharp()) as unknown as SharpAny | null;
  let out: Buffer | null = null;
  let ext = '.jpg';
  if (sharp) {
    for (let attempt = 0; attempt < 3 && !out; attempt++) {
      try {
        // upright pixels first (phone photos), then trim 1 px from one random edge and re-encode
        const { data, info } = await sharp(input, { failOn: 'none', animated: false }).rotate().removeAlpha().raw().toBuffer({ resolveWithObject: true });
        const edge = randomInt(4); // 0 left · 1 top · 2 right · 3 bottom
        const w = info.width - (edge % 2 === 0 && info.width > 2 ? 1 : 0);
        const h = info.height - (edge % 2 === 1 && info.height > 2 ? 1 : 0);
        const buf: Buffer = await sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } })
          .extract({ left: edge === 0 ? info.width - w : 0, top: edge === 1 ? info.height - h : 0, width: w, height: h })
          .jpeg({ quality: randomInt(86, 94), mozjpeg: true })
          .toBuffer();
        const hash = createHash('sha256').update(buf).digest('hex');
        if (!used.has(hash)) out = buf;
      } catch {
        break;
      }
    }
  }
  if (!out) {
    ext = extname(src).toLowerCase() || '.jpg';
    out = Buffer.concat([input, randomBytes(16)]);
  }
  const hash = createHash('sha256').update(out).digest('hex');
  used.add(hash);
  const path = join(dir, `${Date.now()}_${randomBytes(6).toString('hex')}${ext}`);
  writeFileSync(path, out);
  return { path, hash };
}
