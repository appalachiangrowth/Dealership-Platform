/**
 * Fast vehicle photo uploads (shared by Add Vehicle and Edit Vehicle).
 *
 *  · optimizePhoto: big phone photos (4–8 MB) are resized in the browser to at most 1920 px on the long side and
 *    saved as JPEG at 0.85 quality (≈ 250–450 KB, no visible loss) before they are sent. Photos under 400 KB are
 *    sent as they are. Formats this browser cannot read (HEIC on most browsers) are sent as they are too: the
 *    server converts them (it stores every vehicle photo as .jpeg anyway).
 *  · runPool: runs uploads 4 at a time — much faster than one by one, without flooding the connection.
 */

export const PHOTO_MAX_SIDE = 1920;
export const PHOTO_QUALITY = 0.85;
export const PHOTO_SKIP_UNDER = 400 * 1024;
/** photos uploaded at the same time */
export const UPLOAD_CONCURRENCY = 4;

/** A smaller copy of a photo for upload (or the photo itself when it is already small / cannot be read here). */
export async function optimizePhoto(input: Blob, name = 'photo.jpg'): Promise<File> {
  const file = input instanceof File ? input : new File([input], name, { type: input.type || 'image/jpeg' });
  if (file.type === 'image/gif') return file; // may be animated: the server decides
  if (file.size < PHOTO_SKIP_UNDER && /^image\/(jpeg|png|webp)$/.test(file.type)) return file;
  let bmp: ImageBitmap;
  try {
    // "from-image": phone photos are turned upright (EXIF orientation) before they are drawn
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return file; // not readable in this browser (e.g. HEIC): the server converts it
  }
  try {
    const k = Math.min(1, PHOTO_MAX_SIDE / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * k));
    const h = Math.max(1, Math.round(bmp.height * k));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    if (!g) return file;
    g.fillStyle = '#fff'; // transparent parts (PNG / WebP) on white, like the server does
    g.fillRect(0, 0, w, h);
    g.imageSmoothingQuality = 'high';
    g.drawImage(bmp, 0, 0, w, h);
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', PHOTO_QUALITY));
    c.width = c.height = 0; // free the canvas memory right away
    if (!blob || blob.size >= file.size) return file; // never send a bigger file
    return new File([blob], `${file.name.replace(/\.[a-z0-9]+$/i, '') || 'photo'}.jpg`, { type: 'image/jpeg' });
  } catch {
    return file;
  } finally {
    bmp.close();
  }
}

/**
 * Runs `task` for every item, at most `limit` at the same time, in order of the list. A task that throws does not
 * stop the others (handle errors inside the task when they matter).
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
