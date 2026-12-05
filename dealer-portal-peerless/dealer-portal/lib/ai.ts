'use client';

/**
 * AI Quick Add (photos / walkaround video) + "Just tell it" command bar — browser helpers.
 * Ported from AI Quick Add v4.2 (app.html). The heavy work on videos (looking through the video, picking the
 * sharpest moments, reading the sound) happens on the dealer's own device; only small pictures go to the AI.
 */
import { api } from './api';

export const aiApi = <T = any>(path: string, body?: unknown) => api<T>(`/dealer/ai/${path}`, body === undefined ? {} : { body });

export type AiStatus = { hasKey: boolean; provider: string; model: string; video: boolean; voice: boolean };

/* ---------- VIN ---------- */
export function vinOk(v: unknown): boolean {
  const s = String(v || '').toUpperCase();
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(s)) return false;
  const m: Record<string, number> = { A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8, J: 1, K: 2, L: 3, M: 4, N: 5, P: 7, R: 9, S: 2, T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9 };
  const w = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += (/\d/.test(s[i]) ? Number(s[i]) : m[s[i]]) * w[i];
  return (sum % 11 === 10 ? 'X' : String(sum % 11)) === s[8];
}

/* ---------- photos ---------- */
export type Photo = {
  id: number;
  url: string; // object URL for the preview
  file: Blob; // the full picture that is uploaded when the vehicle is saved
  data: string; // small copy (base64 JPEG) for the AI
  angle: string | null;
  quality: number | null;
  t?: number; // video time
};

export const ANGLE_ORDER = [
  'front_three_quarter', 'front_left', 'front', 'front_right', 'side_passenger', 'right', 'rear_three_quarter', 'rear_right', 'rear', 'rear_left', 'side_driver', 'left',
  'dashboard', 'console', 'interior_front', 'front_seats', 'interior_rear', 'rear_seats', 'engine', 'trunk', 'engine_or_trunk', 'wheels', 'wheel', 'odometer',
  'detail', 'damage', 'other', 'document', 'vin_label',
];
export const ANGLE_LABEL: Record<string, string> = {
  front_left: 'Front ¾', front: 'Front', front_right: 'Front ¾ (right)', left: 'Left side', right: 'Right side', rear_left: 'Rear ¾ (left)', rear: 'Rear', rear_right: 'Rear ¾',
  wheel: 'Wheel', interior_front: 'Interior', dashboard: 'Dashboard', odometer: 'Odometer', console: 'Screen / console', front_seats: 'Front seats', rear_seats: 'Back seats',
  trunk: 'Trunk', engine: 'Engine', detail: 'Detail', damage: 'Damage', vin_label: 'VIN sticker', document: 'Paperwork', other: 'Other',
  front_three_quarter: 'Front ¾', side_driver: 'Driver side', side_passenger: 'Passenger side', rear_three_quarter: 'Rear ¾', wheels: 'Wheel',
  interior_rear: 'Back seats', engine_or_trunk: 'Engine / trunk',
};

let PHOTO_ID = 0;
export const nextPhotoId = () => ++PHOTO_ID;

/** Small copy for the AI (fast and cheap); the original stays for the listing. */
export function shrink(file: Blob, name = 'photo'): Promise<Photo> {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const sc = Math.min(1, 512 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * sc);
      c.height = Math.round(img.height * sc);
      c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
      res({ id: nextPhotoId(), url, file, data: c.toDataURL('image/jpeg', 0.8).split(',')[1], angle: null, quality: null });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      rej(new Error(`${name} is not a readable image.`));
    };
    img.src = url;
  });
}

/** Standard dealer order: exterior walk-around → interior → trunk/engine → details. Best front ¾ first (cover). */
export function arrangePhotos(list: Photo[], coverId: number | null): Photo[] {
  const rank = (p: Photo) => {
    const i = ANGLE_ORDER.indexOf(p.angle || 'other');
    return i < 0 ? ANGLE_ORDER.indexOf('other') : i;
  };
  const sorted = list.slice().sort((a, b) => rank(a) - rank(b) || (b.quality || 0) - (a.quality || 0));
  let cover = coverId != null ? sorted.find((p) => p.id === coverId) || null : null;
  if (!cover || (cover.quality || 3) < 3) {
    const bonus: Record<string, number> = { front_three_quarter: 0.6, front_left: 0.6, front_right: 0.5, front: 0.2, side_passenger: 0, side_driver: 0 };
    const sc = (p: Photo) => (p.quality || 3) + (bonus[p.angle || ''] || 0);
    const cands = sorted.filter((p) => (p.angle || '') in bonus).sort((a, b) => sc(b) - sc(a));
    cover = cands[0] || cover;
  }
  if (cover) {
    sorted.splice(sorted.indexOf(cover), 1);
    sorted.unshift(cover);
  }
  return sorted;
}

/* ---------- walkaround video (all on the device) ---------- */
/** a moment of the video that goes to the AI: the full picture (for the listing) and a small copy (for the AI) */
export type VidFrame = { t: number; sc: number; data: string; blob: Blob | null };
export type VidCand = { t: number; sc: number; luma: number; drop: '' | 'blurry' | 'dark' | 'bright' | 'duplicate' };
export type Vid = {
  el: HTMLVideoElement;
  url: string;
  dur: number;
  videoWidth: number;
  videoHeight: number;
  isPortrait: boolean;
  frames: VidFrame[];
  cands: VidCand[];
  stats: { sampled: number; blurry: number; exposure: number; duplicate: number };
};

/** listing photo size (longest side) and JPEG quality; the AI gets a smaller copy */
export const FULL_SIDE = 1920;
export const FULL_Q = 0.95;
const AI_SIDE = 768;
const AI_Q = 0.82;

/** Resolves once the frame at the new time is decoded and drawable (not just when `seeked` fires). */
export function seek(el: HTMLVideoElement, t: number) {
  return new Promise<void>((r) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      r();
    };
    const timer = setTimeout(() => {
      el.removeEventListener('seeked', h);
      finish();
    }, 4000);
    const h = () => {
      el.removeEventListener('seeked', h);
      const v = el as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };
      if (typeof v.requestVideoFrameCallback === 'function') {
        // fires when the new frame is presented; a paused video may never present it, so two animation frames are the fallback
        v.requestVideoFrameCallback(() => finish());
        requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(finish, 60)));
      } else requestAnimationFrame(() => requestAnimationFrame(() => finish()));
    };
    el.addEventListener('seeked', h);
    el.currentTime = t;
  });
}
export function grab(el: HTMLVideoElement, maxSide: number) {
  const sc = Math.min(1, maxSide / Math.max(el.videoWidth, el.videoHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(el.videoWidth * sc);
  c.height = Math.round(el.videoHeight * sc);
  c.getContext('2d')!.drawImage(el, 0, 0, c.width, c.height);
  return c;
}

export type RotationDeg = 0 | 90 | 180 | 270;

/**
 * Captures a video frame rotated clockwise by `rotateDeg` (0 | 90 | 180 | 270) and guaranteed to be horizontal (`width > height`).
 * - If the rotated frame is already horizontal (`uw > uh`), returns it 1:1 at full native resolution (up to `maxSide`)
 *   with high-quality smoothing and ZERO cropping, zooming, or blurred padding.
 * - Only if the rotated frame is vertical/square (`uh >= uw`) does it frame it in a 4:3 landscape canvas with a subtle blurred fill.
 */
export function grabLandscape(el: HTMLVideoElement, maxSide: number, rotateDeg: RotationDeg = 0): HTMLCanvasElement {
  const sw = el.videoWidth || 1280;
  const sh = el.videoHeight || 720;
  const swap = rotateDeg === 90 || rotateDeg === 270;
  const rawW = swap ? sh : sw;
  const rawH = swap ? sw : sh;
  const sc = Math.min(1, maxSide / Math.max(rawW, rawH));
  const uw = Math.max(1, Math.round(rawW * sc));
  const uh = Math.max(1, Math.round(rawH * sc));

  const upright = document.createElement('canvas');
  upright.width = uw;
  upright.height = uh;
  const uctx = upright.getContext('2d')!;
  uctx.imageSmoothingEnabled = true;
  uctx.imageSmoothingQuality = 'high';

  if (rotateDeg === 90) {
    uctx.translate(uw, 0);
    uctx.rotate(Math.PI / 2);
    uctx.drawImage(el, 0, 0, uh, uw);
  } else if (rotateDeg === 180) {
    uctx.translate(uw, uh);
    uctx.rotate(Math.PI);
    uctx.drawImage(el, 0, 0, uw, uh);
  } else if (rotateDeg === 270) {
    uctx.translate(0, uh);
    uctx.rotate(-Math.PI / 2);
    uctx.drawImage(el, 0, 0, uh, uw);
  } else {
    uctx.drawImage(el, 0, 0, uw, uh);
  }

  // Already horizontal (landscape): return 1:1 at full crispness
  if (uw > uh) return upright;

  // Portrait or square source: clean horizontal 4:3 center-crop (zero blurred padding)
  const cropW = uw;
  const cropH = Math.max(1, Math.round(uw * 0.75));
  const cropY = Math.max(0, Math.min(uh - cropH, Math.round((uh - cropH) * 0.58)));
  const out = document.createElement('canvas');
  out.width = cropW;
  out.height = cropH;
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(upright, 0, cropY, cropW, cropH, 0, 0, cropW, cropH);
  return out;
}

/**
 * Conservative sky-vs-ground luminance sanity check for exterior frames when AI reported rotation_needed = 0:
 * returns true only if the bottom 20% is overwhelmingly bright/uniform sky while the top 20% is dark ground/asphalt.
 */
export function detectUpsideDown(canvas: HTMLCanvasElement): boolean {
  try {
    const w = 96;
    const h = 54;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true } as CanvasRenderingContext2DSettings);
    if (!ctx) return false;
    ctx.drawImage(canvas, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    const band = Math.floor(h * 0.2);
    const stats = (yStart: number, yEnd: number) => {
      let sum = 0;
      let sum2 = 0;
      let n = 0;
      for (let y = yStart; y < yEnd; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const lum = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
          sum += lum;
          sum2 += lum * lum;
          n++;
        }
      }
      const mean = n ? sum / n : 128;
      const std = n ? Math.sqrt(Math.max(0, sum2 / n - mean * mean)) : 50;
      return { mean, std };
    };
    const top = stats(0, band);
    const bot = stats(h - band, h);
    return bot.mean > 185 && bot.std < 38 && top.mean < 115 && bot.mean - top.mean > 75;
  } catch {
    return false;
  }
}

/** Rotates any Blob or image URL clockwise by `deg` (default 90°) at high quality for manual tile rotation. */
export async function rotateImageSource(src: Blob | string, deg: RotationDeg = 90): Promise<{ blob: Blob; url: string; data: string }> {
  const tempUrl = typeof src === 'string' ? src : URL.createObjectURL(src);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => {
      const i = new Image();
      if (typeof src === 'string') i.crossOrigin = 'anonymous';
      i.onload = () => res(i);
      i.onerror = () => rej(new Error('Could not load image to rotate.'));
      i.src = tempUrl;
    });
    const sw = img.naturalWidth || img.width;
    const sh = img.naturalHeight || img.height;
    const swap = deg === 90 || deg === 270;
    const w = swap ? sh : sw;
    const h = swap ? sw : sh;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if (deg === 90) {
      ctx.translate(w, 0);
      ctx.rotate(Math.PI / 2);
      ctx.drawImage(img, 0, 0, h, w);
    } else if (deg === 180) {
      ctx.translate(w, h);
      ctx.rotate(Math.PI);
      ctx.drawImage(img, 0, 0, w, h);
    } else if (deg === 270) {
      ctx.translate(0, h);
      ctx.rotate(-Math.PI / 2);
      ctx.drawImage(img, 0, 0, h, w);
    } else {
      ctx.drawImage(img, 0, 0, w, h);
    }
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/jpeg', FULL_Q));
    const url = URL.createObjectURL(blob);
    const sc = Math.min(1, AI_SIDE / Math.max(w, h));
    const small = document.createElement('canvas');
    small.width = Math.max(1, Math.round(w * sc));
    small.height = Math.max(1, Math.round(h * sc));
    small.getContext('2d')!.drawImage(c, 0, 0, small.width, small.height);
    const data = small.toDataURL('image/jpeg', AI_Q).split(',')[1];
    return { blob, url, data };
  } finally {
    if (typeof src !== 'string') URL.revokeObjectURL(tempUrl);
  }
}

/** size of the small signature used to spot near-identical moments */
const SIG_W = 24;
const SIG_H = 14;
export type FrameStats = { sc: number; sn: number; luma: number; dark: number; bright: number; sig: Float32Array };

/**
 * Pure maths on a grey picture (w × h, 0-255):
 * - sc: Laplacian variance of the centre (where the car is), the higher the sharper; motion blur and focus misses score low
 * - sn: the same divided by the centre's contrast, so a calm, low-contrast scene (an interior) isn't mistaken for a blurry one
 * - luma / dark / bright: mean brightness and the share of near-black and blown-out pixels
 * - sig: a tiny brightness-normalised copy to compare moments with each other
 */
export function frameStats(g: Float32Array, w: number, h: number): FrameStats {
  const x0 = Math.floor(w * 0.15);
  const x1 = Math.ceil(w * 0.85);
  const y0 = Math.floor(h * 0.12);
  const y1 = Math.ceil(h * 0.88);
  let s = 0;
  let s2 = 0;
  let p = 0;
  let p2 = 0;
  let k = 0;
  for (let y = Math.max(1, y0); y < Math.min(h - 1, y1); y++)
    for (let x = Math.max(1, x0); x < Math.min(w - 1, x1); x++) {
      const i = y * w + x;
      const l = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w];
      s += l;
      s2 += l * l;
      p += g[i];
      p2 += g[i] * g[i];
      k++;
    }
  let sum = 0;
  let dark = 0;
  let bright = 0;
  for (let i = 0; i < w * h; i++) {
    sum += g[i];
    if (g[i] < 25) dark++;
    else if (g[i] > 245) bright++;
  }
  const sig = new Float32Array(SIG_W * SIG_H);
  for (let sy = 0; sy < SIG_H; sy++)
    for (let sx = 0; sx < SIG_W; sx++) {
      const ax = Math.floor((sx * w) / SIG_W);
      const bx = Math.max(ax + 1, Math.floor(((sx + 1) * w) / SIG_W));
      const ay = Math.floor((sy * h) / SIG_H);
      const by = Math.max(ay + 1, Math.floor(((sy + 1) * h) / SIG_H));
      let t = 0;
      let c = 0;
      for (let y = ay; y < by && y < h; y++)
        for (let x = ax; x < bx && x < w; x++) {
          t += g[y * w + x];
          c++;
        }
      sig[sy * SIG_W + sx] = c ? t / c : 0;
    }
  let m = 0;
  for (let i = 0; i < sig.length; i++) m += sig[i];
  m /= sig.length;
  for (let i = 0; i < sig.length; i++) sig[i] -= m;
  const n = w * h || 1;
  const sc = k ? s2 / k - (s / k) * (s / k) : 0;
  const contrast = k ? p2 / k - (p / k) * (p / k) : 0;
  return { sc, sn: sc / (contrast + 25), luma: sum / n, dark: dark / n, bright: bright / n, sig };
}
/** average difference of two signatures (0 = the same picture; under DUP_DIFF = the same view) */
export function sigDiff(a: Float32Array, b: Float32Array) {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]);
  return d / a.length;
}
/** Stats of the picture the video is showing now, from a 320 px grey copy. */
export function measure(el: HTMLVideoElement): FrameStats {
  const c = grab(el, 320);
  const w = c.width;
  const h = c.height;
  const d = c.getContext('2d', { willReadFrequently: true } as CanvasRenderingContext2DSettings)!.getImageData(0, 0, w, h).data;
  const g = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114;
  return frameStats(g, w, h);
}
/** How sharp is the current video picture? */
export function sharpness(el: HTMLVideoElement) {
  return measure(el).sn;
}

/** a moment this much softer than its sharpest neighbour is motion blur */
export const BLUR_RATIO = 0.62;
/** minimum absolute Laplacian sharpness floor to reject motion-blurred pans */
export const MIN_SHARPNESS = 0.15;
/** signature difference below which two moments show the same view */
export const DUP_DIFF = 5;

/**
 * Which moments go to the AI (pure, so it can be tested):
 * 1. drop too dark / blown-out moments, 2. drop blurry ones (much softer than the sharp moments of the same video),
 * 3. collapse near-identical views into the sharpest one, 4. keep up to `want`, spread over the whole walkaround.
 * Never returns fewer than `min` moments while there are any with usable exposure (the AI still needs the VIN and odometer).
 */
export function chooseCandidates(
  list: (FrameStats & { t: number })[],
  want: number,
  min = 6,
): { keep: number[]; drop: VidCand['drop'][] } {
  const drop: VidCand['drop'][] = list.map((x) => (x.luma < 30 || x.dark > 0.8 ? 'dark' : x.luma > 225 || x.bright > 0.5 ? 'bright' : ''));
  const lit = list.map((_, i) => i).filter((i) => !drop[i]);
  const scores = lit.map((i) => list[i].sn).sort((a, b) => a - b);
  const p75 = scores.length ? scores[Math.min(scores.length - 1, Math.floor(scores.length * 0.75))] : 0;
  // blurry = much softer than the moments right around it (motion blur while walking or turning), or nearly no detail at all.
  // Comparing with the neighbours keeps calm, low-detail scenes such as the interior.
  lit.forEach((i) => {
    let near = 0;
    for (let j = Math.max(0, i - 2); j <= Math.min(list.length - 1, i + 2); j++) if (!drop[j] || drop[j] === 'blurry') near = Math.max(near, list[j].sn);
    if (list[i].sn < near * BLUR_RATIO || list[i].sn < Math.max(MIN_SHARPNESS, p75 * 0.22)) drop[i] = 'blurry';
  });
  // the sharpest of each group of near-identical views wins
  const bySharp = lit.filter((i) => !drop[i]).sort((a, b) => list[b].sn - list[a].sn);
  const kept: number[] = [];
  for (const i of bySharp) {
    if (kept.some((j) => sigDiff(list[i].sig, list[j].sig) < DUP_DIFF)) drop[i] = 'duplicate';
    else kept.push(i);
  }
  // too few left: take back the sharpest blurry ones (never the badly lit ones)
  if (kept.length < min) {
    const back = lit.filter((i) => drop[i] === 'blurry').sort((a, b) => list[b].sn - list[a].sn);
    for (const i of back) {
      if (kept.length >= min) break;
      drop[i] = '';
      kept.push(i);
    }
  }
  let keep = kept.slice().sort((a, b) => list[a].t - list[b].t);
  if (keep.length > want) {
    // one per slice of the video first (covers every side of the car), then the sharpest of the rest
    const t0 = list[0]?.t ?? 0;
    const span = Math.max(1e-6, (list[list.length - 1]?.t ?? 1) - t0);
    const pick = new Set<number>();
    for (let b = 0; b < want; b++) {
      const inB = keep.filter((i) => Math.min(want - 1, Math.floor(((list[i].t - t0) / span) * want)) === b);
      if (inB.length) pick.add(inB.reduce((x, y) => (list[y].sn > list[x].sn ? y : x)));
    }
    for (const i of keep.slice().sort((a, b) => list[b].sn - list[a].sn)) {
      if (pick.size >= want) break;
      pick.add(i);
    }
    keep.filter((i) => !pick.has(i)).forEach((i) => (drop[i] = 'duplicate'));
    keep = keep.filter((i) => pick.has(i));
  }
  return { keep, drop };
}

/**
 * Look through the video (40–60 timestamps, densely sampling the second half where interior/dashboard/odometer are filmed),
 * drop blurry, badly lit and repeated moments, and keep 24–30 well-spaced frames at 768px for the AI.
 * Each kept frame is fine-tuned to the sharpest moment and captured at full size (up to 1920 px, JPEG 0.92).
 */
export async function extractFrames(file: Blob, onProgress: (pct: number) => void): Promise<Vid> {
  const url = URL.createObjectURL(file);
  const el = document.createElement('video');
  el.muted = true;
  el.playsInline = true;
  el.preload = 'auto';
  el.src = url;
  await new Promise<void>((res, rej) => {
    el.onloadeddata = () => res();
    el.onerror = () => rej(new Error("This video format can't be opened in this browser. Try MP4, or use Chrome."));
  });
  const dur = el.duration;
  if (!Number.isFinite(dur) || dur < 3) throw new Error('The video is too short. Film at least 30 seconds around the car.');
  const nc = Math.max(45, Math.min(64, Math.round(dur * 1.3))); // 45–64 deterministic candidate timestamps
  const want = Math.min(nc, Math.max(26, Math.min(32, Math.round(dur / 1.8)))); // up to 32 frames sent to AI
  const startT = dur > 2 ? 0.5 : 0.2;
  const endT = Math.max(startT + 0.5, dur - (dur > 2 ? 0.5 : 0.2));
  const times: number[] = [];
  for (let i = 0; i < nc; i++) {
    times.push(startT + ((endT - startT) * i) / Math.max(1, nc - 1));
  }
  const seen: (FrameStats & { t: number })[] = [];
  for (let i = 0; i < times.length; i++) {
    const t = Math.min(dur - 0.15, times[i]);
    await seek(el, t);
    seen.push({ t, ...measure(el) });
    if (i % 3 === 0) onProgress(Math.round((i / times.length) * 70));
  }
  const { keep, drop } = chooseCandidates(seen, want);
  const frames: VidFrame[] = [];
  for (let k = 0; k < keep.length; k++) {
    const best = await sharpestAt({ el, dur }, seen[keep[k]].t, [-0.35, -0.17, 0, 0.17, 0.35], seen[keep[k]].sn);
    frames.push({ t: best.t, sc: best.sc, blob: null, data: grab(el, AI_SIDE).toDataURL('image/jpeg', AI_Q).split(',')[1] });
    onProgress(70 + Math.round(((k + 1) / keep.length) * 30));
  }
  const count = (d: VidCand['drop']) => drop.filter((x) => x === d).length;
  return {
    el,
    url,
    dur,
    videoWidth: el.videoWidth || 0,
    videoHeight: el.videoHeight || 0,
    isPortrait: (el.videoHeight || 0) > (el.videoWidth || 0),
    frames,
    cands: seen.map((x, i) => ({ t: x.t, sc: x.sn, luma: x.luma, drop: drop[i] })),
    stats: { sampled: nc, blurry: count('blurry'), exposure: count('dark') + count('bright'), duplicate: count('duplicate') },
  };
}

/** Look a little before and after a moment and stay on the sharpest frame (no motion blur). */
export async function sharpestAt(vid: Pick<Vid, 'el' | 'dur'>, t: number, span: number[], known?: number) {
  let best: { t: number; sc: number } | null = null;
  for (const dt of span) {
    const tt = Math.max(0.05, Math.min(vid.dur - 0.1, t + dt));
    await seek(vid.el, tt);
    const sc = dt === 0 && known !== undefined ? known : sharpness(vid.el);
    if (!best || sc > best.sc) best = { t: tt, sc };
  }
  await seek(vid.el, best!.t);
  return best!;
}
export async function bigFrame(
  vid: Pick<Vid, 'el' | 'dur'>,
  t: number,
  side: number,
  q: number,
  quick = false,
  rotateDeg: RotationDeg = 0,
  checkGravity = false,
) {
  if (quick) await seek(vid.el, t);
  else await sharpestAt(vid, t, [-0.25, 0, 0.25]);
  let c = grabLandscape(vid.el, side, rotateDeg);
  if (checkGravity && rotateDeg === 0 && detectUpsideDown(c)) {
    c = grabLandscape(vid.el, side, 180);
  }
  const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/jpeg', q));
  return { blob, data: c.toDataURL('image/jpeg', q).split(',')[1] };
}

/* ---------- walkaround video: the listing photos ---------- */
/** listing angles, in deterministic dealership order: hero front ¾ → exterior walk-around → dashboard → interior → engine → trunk → wheels */
export const GALLERY_ORDER = [
  'front_three_quarter',
  'front',
  'side_passenger',
  'rear_three_quarter',
  'rear',
  'side_driver',
  'dashboard',
  'interior_front',
  'interior_rear',
  'engine',
  'trunk',
  'wheels',
];
export const EXTERIOR_ANGLES = GALLERY_ORDER.slice(0, 6);
const MULTI_ANGLE_ALLOW = new Set([
  'side_passenger',
  'rear_three_quarter',
  'side_driver',
  'dashboard',
  'interior_front',
  'engine',
  'trunk',
]);
export type VideoOrientation = 'upright' | 'upside_down' | 'tilted_left' | 'tilted_right';
export type VideoFrameVerdict = {
  n: number;
  angle: string;
  quality: number;
  usable?: boolean;
  reject?: string;
  is_full_view?: boolean;
  full_vehicle?: boolean;
  current_orientation?: VideoOrientation;
  rotation_needed?: RotationDeg;
};

const ORI_ROT: Record<VideoOrientation, RotationDeg> = {
  upright: 0,
  upside_down: 180,
  tilted_left: 90,
  tilted_right: 270,
};

/** Resolves a frame's clockwise rotation from current_orientation or rotation_needed. */
export function frameRotation(v: Pick<VideoFrameVerdict, 'current_orientation' | 'rotation_needed'>): RotationDeg {
  if (v.current_orientation && v.current_orientation in ORI_ROT) return ORI_ROT[v.current_orientation];
  const r = v.rotation_needed;
  return r === 90 || r === 180 || r === 270 ? r : 0;
}

/**
 * Video-level orientation consensus lock: if >= 50% of exterior frames in the walk-around video share
 * an inverted/sideways orientation (e.g., phone held upside-down in landscape), returns that rotation
 * so ALL frames (including tight interior/dashboard/engine shots) are corrected consistently.
 */
export function resolveVideoConsensusRotation(verdicts: VideoFrameVerdict[]): RotationDeg {
  const ext = verdicts.filter((v) => EXTERIOR_ANGLES.includes(v.angle));
  if (!ext.length) return 0;
  const counts: Record<RotationDeg, number> = { 0: 0, 90: 0, 180: 0, 270: 0 };
  for (const v of ext) counts[frameRotation(v)]++;
  const half = ext.length / 2;
  if (counts[180] >= half) return 180;
  if (counts[90] >= half) return 90;
  if (counts[270] >= half) return 270;
  return 0;
}

/**
 * Selects a deterministic dealership-grade gallery (up to 15 photos) in standardized order:
 * front_three_quarter (full-car hero cover) → exterior → dashboard → interior_front → interior_rear → engine → trunk → wheels.
 * Hard-rejects partial exterior crops (is_full_view === false) and VIN/odometer/document frames.
 */
const NON_GALLERY_ANGLES = new Set(['vin_label', 'odometer', 'document', 'other']);

export function pickVideoGallery(
  verdicts: VideoFrameVerdict[],
  sharp: (n: number) => number,
  frameTime?: (n: number) => number,
  excludeFrames?: Set<number>,
) {
  const maxSharp = Math.max(1e-6, ...verdicts.map((v) => sharp(v.n)));
  const byAngle = new Map<string, VideoFrameVerdict[]>();
  for (const v of verdicts) {
    if (excludeFrames?.has(v.n) || NON_GALLERY_ANGLES.has(v.angle)) continue;
    if (!v.usable || !GALLERY_ORDER.includes(v.angle)) continue;
    const isFull = v.is_full_view !== undefined ? v.is_full_view : v.full_vehicle;
    if (EXTERIOR_ANGLES.includes(v.angle) && isFull === false) continue;
    const list = byAngle.get(v.angle) || [];
    list.push(v);
    byAngle.set(v.angle, list);
  }
  const score = (v: VideoFrameVerdict) => {
    const sn = sharp(v.n) / maxSharp;
    const isFull = v.is_full_view !== undefined ? v.is_full_view : v.full_vehicle;
    if (v.angle === 'front_three_quarter') {
      return (isFull !== false ? 50 : 0) + sn * 30 + (v.quality / 5) * 20;
    }
    return v.quality * 100 + sn * 25 + (isFull ? 10 : 0);
  };
  for (const list of byAngle.values()) {
    list.sort((a, b) => score(b) - score(a) || a.n - b.n);
  }
  const picked: VideoFrameVerdict[] = [];
  const primaryOnly: VideoFrameVerdict[] = [];
  const secondaryPool: { angleIdx: number; frame: VideoFrameVerdict }[] = [];

  GALLERY_ORDER.forEach((angle, angleIdx) => {
    const list = byAngle.get(angle);
    if (!list?.length) return;
    const first = list[0];
    primaryOnly.push(first);
    if (MULTI_ANGLE_ALLOW.has(angle) && list.length > 1) {
      const t1 = frameTime ? frameTime(first.n) : first.n;
      const second = list.find((cand) => {
        if (cand.quality < 3) return false;
        const t2 = frameTime ? frameTime(cand.n) : cand.n;
        return frameTime ? Math.abs(t2 - t1) >= 2.5 : Math.abs(cand.n - first.n) >= 3;
      });
      if (second) secondaryPool.push({ angleIdx, frame: second });
    }
  });

  const maxTotal = 15;
  const extrasByAngle = new Map<string, VideoFrameVerdict>();
  for (const item of secondaryPool) {
    if (primaryOnly.length + extrasByAngle.size >= maxTotal) break;
    extrasByAngle.set(item.frame.angle, item.frame);
  }

  for (const p of primaryOnly) {
    picked.push(p);
    const extra = extrasByAngle.get(p.angle);
    if (extra) picked.push(extra);
  }

  return { picked, missing: EXTERIOR_ANGLES.filter((a) => !byAngle.has(a)) };
}

/** The sound of a video / voice note as 16 kHz mono WAV (base64). { silent } when nobody talks. */
export async function extractAudio(file: Blob, maxSec: number): Promise<{ data?: string; silent?: boolean } | null> {
  const AC: typeof AudioContext | undefined = (window as any).AudioContext || (window as any).webkitAudioContext;
  if (!AC || !(window as any).OfflineAudioContext) return null;
  const ctx = new AC();
  try {
    const buf = await ctx.decodeAudioData(await file.arrayBuffer());
    const dur = Math.min(buf.duration, maxSec);
    const rate = 16000;
    const off = new OfflineAudioContext(1, Math.ceil(dur * rate), rate);
    const src = off.createBufferSource();
    src.buffer = buf;
    src.connect(off.destination);
    src.start(0);
    const out = (await off.startRendering()).getChannelData(0);
    let sum = 0;
    for (let i = 0; i < out.length; i += 50) sum += out[i] * out[i];
    if (Math.sqrt(sum / (out.length / 50)) < 0.003) return { silent: true };
    const bytes = new Uint8Array(44 + out.length * 2);
    const dv = new DataView(bytes.buffer);
    const w = (o: number, s: string) => {
      for (let i = 0; i < s.length; i++) bytes[o + i] = s.charCodeAt(i);
    };
    w(0, 'RIFF');
    dv.setUint32(4, 36 + out.length * 2, true);
    w(8, 'WAVE');
    w(12, 'fmt ');
    dv.setUint32(16, 16, true);
    dv.setUint16(20, 1, true);
    dv.setUint16(22, 1, true);
    dv.setUint32(24, rate, true);
    dv.setUint32(28, rate * 2, true);
    dv.setUint16(32, 2, true);
    dv.setUint16(34, 16, true);
    w(36, 'data');
    dv.setUint32(40, out.length * 2, true);
    for (let i = 0; i < out.length; i++) {
      const v = Math.max(-1, Math.min(1, out[i]));
      dv.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
    }
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
    return { data: btoa(bin) };
  } catch {
    return null;
  } finally {
    void ctx.close?.();
  }
}

/** The video parts' answers → one set of findings. */
export function mergeVideo(list: { r: any; off: number }[]) {
  const rank: Record<string, number> = { high: 3, medium: 2, low: 1 };
  const best = (key: string, test?: (v: any) => boolean) => {
    let b: any = null;
    list.forEach(({ r }) => {
      const v = r.findings[key];
      if (v && v.value != null && v.value !== '' && (!test || test(v)) && (!b || (rank[v.confidence] || 0) > (rank[b.confidence] || 0))) b = v;
    });
    return b;
  };
  const union = (key: string, nameKey: string) => {
    const seen: Record<string, 1> = {};
    const out: any[] = [];
    list.forEach(({ r }) =>
      (r.findings[key] || []).forEach((x: any) => {
        const id = String(x[nameKey] || '').toLowerCase();
        if (id && !seen[id]) {
          seen[id] = 1;
          out.push(x);
        }
      }),
    );
    return out;
  };
  const first = list[0].r.findings;
  const f: any = { ...first };
  f.vin_in_video = best('vin_in_video', (v) => vinOk(v.value)) || best('vin_in_video') || { value: null, confidence: 'low', evidence: 'not visible' };
  ['exterior_color', 'interior_color', 'interior_material', 'transmission', 'odometer_miles'].forEach((k) => {
    f[k] = best(k) || first[k] || { value: null, confidence: 'low', evidence: '' };
  });
  f.seen_vehicle = (list.find((x) => x.r.findings.seen_vehicle) || list[0]).r.findings.seen_vehicle || '';
  f.features = union('features', 'name');
  f.safety_features = union('safety_features', 'name');
  f.visible_condition_notes = union('visible_condition_notes', 'note');
  f.spoken_notes = [...new Set(([] as string[]).concat(...list.map((x) => x.r.findings.spoken_notes || [])))];
  f.frames = ([] as any[]).concat(...list.map(({ r, off }) => (r.findings.frames || []).map((x: any) => ({ ...x, n: x.n + off }))));
  f.vin_frames = ([] as number[]).concat(...list.map(({ r, off }) => (r.findings.vin_frames || []).map((n: number) => n + off)));
  f.odometer_frames = ([] as number[]).concat(...list.map(({ r, off }) => (r.findings.odometer_frames || []).map((n: number) => n + off)));
  return f;
}
