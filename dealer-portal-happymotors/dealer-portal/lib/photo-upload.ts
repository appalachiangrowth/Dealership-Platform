/**
 * Fast vehicle photo uploads (shared by Add Vehicle and Edit Vehicle).
 *
 *  · optimizePhoto: big phone photos (4–8 MB) are resized in the browser to at most 1440 px on the long side and
 *    saved as JPEG at 0.80 quality (≈ 150–350 KB, no visible loss on a listing) before they are sent. JPEG / WebP
 *    photos under 300 KB are sent as they are. The resize is done while the photo is decoded
 *    (createImageBitmap with resizeWidth / resizeHeight — off the main thread, hardware-accelerated where the
 *    browser supports it); other browsers fall back to an <img> + canvas. Formats this browser cannot read
 *    (HEIC on most browsers) are sent as they are: the server converts them (it stores every vehicle photo as .jpeg).
 *    The server stores a small clean JPEG like ours as it is, without converting it again (backend jpeg.ts readyJpeg).
 *  · runPool: a pipelined pool — each worker resizes a photo and uploads it right away, then takes the next one,
 *    so photo 7 is being resized while photos 1–6 are on their way. 6 at a time (3 with Photo Studio, which makes
 *    the server do much more work per photo).
 */

export const PHOTO_MAX_SIDE = 1440;
export const PHOTO_QUALITY = 0.8;
/** JPEG / WebP photos smaller than this are uploaded as they are */
export const PHOTO_SKIP_UNDER = 300 * 1024;
/** photos resized + uploaded at the same time */
export const UPLOAD_CONCURRENCY = 6;
/** …with a Photo Studio background (heavy work on the server for each photo) */
export const STUDIO_CONCURRENCY = 3;
/** full-size decodes at the same time (the <img> fallback holds a whole 12 MP photo in memory: keeps phones safe) */
const DECODE_LIMIT = 3;

let decoding = 0;
const waiting: (() => void)[] = [];
async function decodeSlot<T>(job: () => Promise<T>): Promise<T> {
  if (decoding >= DECODE_LIMIT) await new Promise<void>((r) => waiting.push(r));
  decoding++;
  try {
    return await job();
  } finally {
    decoding--;
    waiting.shift()?.();
  }
}

/** The photo as an <img> (its natural size already follows the EXIF orientation of phone photos). */
function loadImage(file: Blob): Promise<{ img: HTMLImageElement; done: () => void } | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    const done = () => {
      img.onload = img.onerror = null;
      img.removeAttribute('src');
      URL.revokeObjectURL(url);
    };
    img.decoding = 'async';
    img.onload = () => resolve({ img, done });
    img.onerror = () => {
      done();
      resolve(null);
    };
    img.src = url;
  });
}

/** Draws the picture at w × h on white (transparent PNG / WebP parts become white, like on the server) → JPEG. */
async function encode(src: CanvasImageSource, w: number, h: number): Promise<Blob | null> {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  try {
    const g = c.getContext('2d');
    if (!g) return null;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, w, h);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(src, 0, 0, w, h);
    return await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', PHOTO_QUALITY));
  } finally {
    c.width = c.height = 0; // free the canvas memory right away
  }
}

/** A smaller copy of a photo for upload (or the photo itself when it is already small / cannot be read here). */
export async function optimizePhoto(input: Blob, name = 'photo.jpg'): Promise<File> {
  const file = input instanceof File ? input : new File([input], name, { type: input.type || 'image/jpeg' });
  if (file.type === 'image/gif') return file; // may be animated: the server decides
  if (file.size < PHOTO_SKIP_UNDER && /^image\/(jpeg|webp)$/.test(file.type)) return file;
  const blob = await decodeSlot(async (): Promise<Blob | null> => {
    const loaded = await loadImage(file);
    if (!loaded) return null; // not readable in this browser (e.g. HEIC): the server converts it
    const { img, done } = loaded;
    try {
      const k = Math.min(1, PHOTO_MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * k));
      const h = Math.max(1, Math.round(img.naturalHeight * k));
      // 1. decode + resize in one step (no full-size copy of the photo in memory)
      if (typeof createImageBitmap === 'function') {
        let bmp: ImageBitmap | null = null;
        try {
          bmp = await createImageBitmap(file, { imageOrientation: 'from-image', resizeWidth: w, resizeHeight: h, resizeQuality: 'medium' });
          // a browser that ignores the resize options (or resizes before turning the photo upright) is caught here:
          // the bitmap is then only drawn at the right size, never stretched
          const ok = Math.abs(bmp.width - w) <= 1 && Math.abs(bmp.height - h) <= 1;
          const sameShape = Math.abs(bmp.width / bmp.height - w / h) < 0.02;
          if (ok || sameShape) return await encode(bmp, w, h);
        } catch {
          /* resize options not supported: <img> + canvas below */
        } finally {
          bmp?.close();
        }
      }
      // 2. fallback: the <img> drawn on a canvas at the new size
      return await encode(img, w, h);
    } finally {
      done();
    }
  }).catch(() => null);
  if (!blob || blob.size >= file.size) return file; // never send a bigger file (the server still makes it ≤ 4000 px .jpeg)
  return new File([blob], `${file.name.replace(/\.[a-z0-9]+$/i, '') || 'photo'}.jpg`, { type: 'image/jpeg' });
}

/**
 * Runs `task` for every item, at most `limit` at the same time, in order of the list: as soon as a worker is free it
 * takes the next item (a pipeline — resizing the next photo overlaps the uploads of the others). A task that throws
 * does not stop the others (handle errors inside the task when they matter).
 */
export async function runPool<T>(items: T[], limit: number, task: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        await task(items[i], i);
      } catch {
        /* reported by the task */
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
}
