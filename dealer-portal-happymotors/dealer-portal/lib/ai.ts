'use client';

/**
 * AI Quick Add (photos / walkaround video) + "Just tell it" command bar — browser helpers.
 * Ported from AI Quick Add v4.2 (app.html). The heavy work on videos (looking through the video, picking the
 * sharpest moments, reading the sound) happens on the dealer's own device; only small pictures go to the AI.
 */
import { api, API_URL, auth } from './api';

export const aiApi = <T = any>(path: string, body?: unknown) => api<T>(`/dealer/ai/${path}`, body === undefined ? {} : { body });

export type AiStatus = { hasKey: boolean; provider: string; model: string; visionModel?: string; video: boolean; voice: boolean };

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
  // the walkaround video's 16-slot angle names (only names photo mode never uses, so its order is unchanged)
  'front_right_three_quarter', 'front_left_three_quarter', 'left_side_profile', 'rear_left_three_quarter',
  'rear_right_three_quarter', 'right_side_profile', 'instrument_cluster', 'dashboard_wide', 'rear_seats_straight', 'rear_seats_side_angle',
  'front_three_quarter', 'front_left', 'front', 'front_right', 'side_passenger', 'right', 'rear_three_quarter', 'rear_right', 'rear', 'rear_left', 'side_driver', 'left',
  'dashboard', 'console', 'interior_front', 'front_seats', 'interior_rear', 'rear_seats', 'engine', 'trunk', 'engine_or_trunk', 'wheels', 'wheel', 'odometer',
  'detail', 'damage', 'other', 'document', 'vin_label',
];
export const ANGLE_LABEL: Record<string, string> = {
  front_left: 'Front ¾', front: 'Front', front_right: 'Front ¾ (right)', left: 'Left side', right: 'Right side', rear_left: 'Rear ¾ (left)', rear: 'Rear', rear_right: 'Rear ¾',
  wheel: 'Wheel', interior_front: 'Interior', dashboard: 'Dashboard', odometer: 'Odometer', console: 'Screen / console', front_seats: 'Front seats', rear_seats: 'Back seats',
  trunk: 'Trunk', engine: 'Engine', detail: 'Detail', damage: 'Damage', vin_label: 'VIN sticker', document: 'Paperwork', other: 'Other',
  front_three_quarter: 'Front ¾', side_driver: 'Driver side', side_passenger: 'Passenger side', rear_three_quarter: 'Rear ¾', wheels: 'Wheel',
  interior_rear: 'Back seats', engine_or_trunk: 'Engine / trunk', side: 'Side',
  front_right_three_quarter: 'Front right ¾', front_left_three_quarter: 'Front left ¾', left_side_profile: 'Left side',
  rear_left_three_quarter: 'Rear left ¾', rear_right_three_quarter: 'Rear right ¾', right_side_profile: 'Right side',
  instrument_cluster: 'Instrument cluster', dashboard_wide: 'Dashboard', rear_seats_straight: 'Rear seats', rear_seats_side_angle: 'Rear seats (side)',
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
    const bonus: Record<string, number> = { front_right_three_quarter: 0.6, front_left_three_quarter: 0.55, front_three_quarter: 0.6, front_left: 0.6, front_right: 0.5, front: 0.2, side_passenger: 0, side_driver: 0 };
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
/** soft = taken back only so the AI can still read the VIN / odometer: never a listing photo */
/**
 * soft = taken back only so the AI can still read the VIN / odometer: never a listing photo.
 * manual = index of a photo the dealer snapped with the shutter while recording (img = that photo, full size).
 */
export type VidFrame = { t: number; sc: number; data: string; blob: Blob | null; soft?: boolean; manual?: number; img?: HTMLCanvasElement };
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
/** the listing photos' copy for the AI's second look (upright? label? cut off? blurry?): more detail */
const CHECK_SIDE = 1024;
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
    }, 8000);
    const h = () => {
      el.removeEventListener('seeked', h);
      const v = el as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };
      // the new frame must be decoded (readyState ≥ 2) and presented; big phone videos (4K / HEVC) can take far longer
      // than two animation frames, which left the PREVIOUS frame on screen (a photo showing the wrong moment)
      const ready = () => (el.readyState >= 2 && !el.seeking ? finish() : setTimeout(ready, 30));
      if (typeof v.requestVideoFrameCallback === 'function') {
        v.requestVideoFrameCallback(() => ready());
        setTimeout(ready, 400); // a paused video may never present the frame: wait for the data instead
      } else requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(ready, 120)));
    };
    el.addEventListener('seeked', h);
    el.currentTime = t;
  });
}
export function grab(el: HTMLVideoElement | HTMLCanvasElement, maxSide: number) {
  const w = (el as HTMLVideoElement).videoWidth || el.width;
  const h = (el as HTMLVideoElement).videoHeight || el.height;
  const sc = Math.min(1, maxSide / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * sc);
  c.height = Math.round(h * sc);
  c.getContext('2d')!.drawImage(el, 0, 0, c.width, c.height);
  return c;
}

export type RotationDeg = 0 | 90 | 180 | 270;
/** where the true bottom of the scene (ground, floor mats, cargo floor) is in a frame as filmed */
export type BottomEdge = 'bottom' | 'left' | 'top' | 'right';
/**
 * Clockwise turn that puts the true bottom at the bottom. Canvas: +x right, +y DOWN, so rotate(+90°) is clockwise:
 * - ground on the RIGHT → +90°  (translate(h, 0); rotate(+π/2): (x, y) → (h − y, x), the right edge x = w lands on y' = w, the bottom)
 * - ground on the LEFT  → 270°  (translate(0, w); rotate(−π/2): (x, y) → (y, w − x), the left edge x = 0 lands on y' = w, the bottom)
 * - ground at the TOP   → 180°  (translate(w, h); rotate(π):     (x, y) → (w − x, h − y), the top edge y = 0 lands on y' = h)
 */
export const EDGE_TO_ROT: Record<BottomEdge, RotationDeg> = { bottom: 0, right: 90, top: 180, left: 270 };
/** the edge the true bottom is on after turning a frame clockwise by `deg` (pure, for checks and tests) */
export function edgeAfterTurn(edge: BottomEdge, deg: RotationDeg): BottomEdge {
  const ring: BottomEdge[] = ['top', 'right', 'bottom', 'left']; // clockwise
  return ring[(ring.indexOf(edge) + deg / 90) % 4];
}

/**
 * A frame was turned for `firstEdge`, and the upright check then still saw the true bottom on `seenEdge` of the turned
 * photo: the edge the true bottom is really on in the original frame (pure).
 */
export function combineEdge(firstEdge: BottomEdge, seenEdge: BottomEdge): BottomEdge {
  const total = ((EDGE_TO_ROT[firstEdge] + EDGE_TO_ROT[seenEdge]) % 360) as RotationDeg;
  return (Object.keys(EDGE_TO_ROT) as BottomEdge[]).find((e) => EDGE_TO_ROT[e] === total)!;
}

/**
 * The frame the video shows now, turned so its true bottom (`bottomEdge`) is at the bottom, always horizontal:
 * - upright and landscape: exported 1:1 at up to `maxSide` px (high-quality smoothing, no crop)
 * - upright but portrait (h > w): a clean horizontal 4:3 centre crop of the full width (no blurred or black bars)
 */
export function grabLandscape(el: HTMLVideoElement | HTMLCanvasElement, maxSide: number, bottomEdge: BottomEdge = 'bottom'): HTMLCanvasElement {
  const sw = (el as HTMLVideoElement).videoWidth || el.width || 1280;
  const sh = (el as HTMLVideoElement).videoHeight || el.height || 720;
  const sideways = bottomEdge === 'left' || bottomEdge === 'right';
  const sc = Math.min(1, maxSide / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * sc)); // source size, scaled
  const h = Math.max(1, Math.round(sh * sc));
  const upright = document.createElement('canvas');
  upright.width = sideways ? h : w;
  upright.height = sideways ? w : h;
  const u = upright.getContext('2d')!;
  u.imageSmoothingEnabled = true;
  u.imageSmoothingQuality = 'high';
  if (bottomEdge === 'left') {
    u.translate(0, w);
    u.rotate(-Math.PI / 2);
  } else if (bottomEdge === 'right') {
    u.translate(h, 0);
    u.rotate(Math.PI / 2);
  } else if (bottomEdge === 'top') {
    u.translate(w, h);
    u.rotate(Math.PI);
  }
  u.drawImage(el, 0, 0, w, h);
  if (upright.width >= upright.height) return upright;
  const cropW = upright.width;
  const cropH = Math.max(1, Math.round(cropW * 0.75));
  const cropY = Math.round((upright.height - cropH) / 2);
  const out = document.createElement('canvas');
  out.width = cropW;
  out.height = cropH;
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(upright, 0, cropY, cropW, cropH, 0, 0, cropW, cropH);
  return out;
}

/** A listing photo from the frame the video shows now: upright, full size (JPEG 0.95) plus a small copy for the AI. */
export async function uprightPhoto(el: HTMLVideoElement | HTMLCanvasElement, bottomEdge: BottomEdge) {
  const c = grabLandscape(el, FULL_SIDE, bottomEdge);
  const blob = await new Promise<Blob>((r, j) => c.toBlob((b) => (b ? r(b) : j(new Error('Could not save the photo.'))), 'image/jpeg', FULL_Q));
  const sc = Math.min(1, CHECK_SIDE / Math.max(c.width, c.height));
  const small = document.createElement('canvas');
  small.width = Math.max(1, Math.round(c.width * sc));
  small.height = Math.max(1, Math.round(c.height * sc));
  const sctx = small.getContext('2d')!;
  sctx.imageSmoothingQuality = 'high';
  sctx.drawImage(c, 0, 0, small.width, small.height);
  return { blob, data: small.toDataURL('image/jpeg', AI_Q).split(',')[1], width: c.width, height: c.height };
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
export const BLUR_RATIO = 0.45;
/** minimum absolute Laplacian sharpness floor to reject motion-blurred pans */
export const MIN_SHARPNESS = 0.15;
/** signature difference below which two moments show the same view */
export const DUP_DIFF = 5;
/** a capture this close to the frame the AI analysed shows the same moment (same picture, other size / compression) */
export const SAME_FRAME_DIFF = 8;

/** the comparison signature of any picture (video frame, canvas or image) */
export function sigOf(src: HTMLVideoElement | HTMLCanvasElement | HTMLImageElement): Float32Array {
  const w0 = (src as HTMLVideoElement).videoWidth || (src as HTMLImageElement).naturalWidth || src.width;
  const h0 = (src as HTMLVideoElement).videoHeight || (src as HTMLImageElement).naturalHeight || src.height;
  const sc = Math.min(1, 320 / Math.max(1, w0, h0));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w0 * sc));
  c.height = Math.max(1, Math.round(h0 * sc));
  const ctx = c.getContext('2d', { willReadFrequently: true } as CanvasRenderingContext2DSettings)!;
  ctx.drawImage(src, 0, 0, c.width, c.height);
  const d = ctx.getImageData(0, 0, c.width, c.height).data;
  const g = new Float32Array(c.width * c.height);
  for (let i = 0; i < g.length; i++) g[i] = d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114;
  return frameStats(g, c.width, c.height).sig;
}
/** the signature of a frame sample the AI saw (base64 JPEG) */
export function sigOfData(data: string): Promise<Float32Array | null> {
  return new Promise((r) => {
    const im = new Image();
    im.onload = () => {
      try {
        r(sigOf(im));
      } catch {
        r(null);
      }
    };
    im.onerror = () => r(null);
    im.src = `data:image/jpeg;base64,${data}`;
  });
}
/**
 * Moves the video to `t` and checks the picture really is the frame the AI analysed (`sample`), so a photo can never show
 * the previous moment (a wheel photo labelled "Instrument cluster", a seat as the cover). A miss is re-seeked with
 * growing waits; false = the frame could not be shown (the caller drops it and the next best frame takes its place).
 */
export async function seekVerified(el: HTMLVideoElement, t: number, sample?: Float32Array | null): Promise<boolean> {
  for (let i = 0; i < 4; i++) {
    // a retry nudges the time by a millisecond, so the browser really seeks again
    await seek(el, i === 0 ? t : Math.max(0, t + (i % 2 ? 0.001 : -0.001)));
    if (i) await new Promise((r) => setTimeout(r, 250 * i));
    if (!sample) return true;
    if (sigDiff(sigOf(el), sample) < SAME_FRAME_DIFF) return true;
  }
  return false;
}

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
): { keep: number[]; drop: VidCand['drop'][]; soft: number[] } {
  const drop: VidCand['drop'][] = list.map((x) => (x.luma < 30 || x.dark > 0.8 ? 'dark' : x.luma > 225 || x.bright > 0.5 ? 'bright' : ''));
  const lit = list.map((_, i) => i).filter((i) => !drop[i]);
  const scores = lit.map((i) => list[i].sn).sort((a, b) => a - b);
  const pct = (q: number) => (scores.length ? scores[Math.min(scores.length - 1, Math.floor(scores.length * q))] : 0);
  const sharpLevel = pct(0.75);
  // blurry = clearly softer than the sharpest moment right around it (motion blur while walking or panning past the car),
  // or below 0.68 × the sharpness of the video's sharp frames (its 75th percentile). A plain percentile cut would throw out
  // the lower 45 % of every video, sharp or not. (Sharpness is divided by contrast, so calm interiors compare fairly.)
  lit.forEach((i) => {
    let near = 0;
    for (let j = Math.max(0, i - 2); j <= Math.min(list.length - 1, i + 2); j++) if (!drop[j] || drop[j] === 'blurry') near = Math.max(near, list[j].sn);
    if (list[i].sn < near * BLUR_RATIO || list[i].sn < Math.max(MIN_SHARPNESS, sharpLevel * BLUR_RATIO)) drop[i] = 'blurry';
  });
  // the sharpest of each group of near-identical views wins
  const bySharp = lit.filter((i) => !drop[i]).sort((a, b) => list[b].sn - list[a].sn || a - b);
  const kept: number[] = [];
  for (const i of bySharp) {
    if (kept.some((j) => sigDiff(list[i].sig, list[j].sig) < DUP_DIFF)) drop[i] = 'duplicate';
    else kept.push(i);
  }
  // too few left: take back the sharpest blurry ones for the VIN / odometer reading only (never the badly lit ones)
  const soft: number[] = [];
  if (kept.length < min) {
    const back = lit.filter((i) => drop[i] === 'blurry').sort((a, b) => list[b].sn - list[a].sn || a - b);
    for (const i of back) {
      if (kept.length >= min) break;
      drop[i] = '';
      kept.push(i);
      soft.push(i);
    }
  }
  let keep = kept.slice().sort((a, b) => list[a].t - list[b].t || a - b);
  if (keep.length > want) {
    // one per slice of the video first (covers every side of the car), then the sharpest of the rest
    const t0 = list[0]?.t ?? 0;
    const span = Math.max(1e-6, (list[list.length - 1]?.t ?? 1) - t0);
    const pick = new Set<number>();
    for (let b = 0; b < want; b++) {
      const inB = keep.filter((i) => Math.min(want - 1, Math.floor(((list[i].t - t0) / span) * want)) === b);
      if (inB.length) pick.add(inB.reduce((x, y) => (list[y].sn > list[x].sn ? y : x)));
    }
    for (const i of keep.slice().sort((a, b) => list[b].sn - list[a].sn || a - b)) {
      if (pick.size >= want) break;
      pick.add(i);
    }
    keep.filter((i) => !pick.has(i)).forEach((i) => (drop[i] = 'duplicate'));
    keep = keep.filter((i) => pick.has(i));
  }
  return { keep, drop, soft: soft.filter((i) => keep.includes(i)) };
}

/**
 * Look through the video (40–60 timestamps, densely sampling the second half where interior/dashboard/odometer are filmed),
 * drop blurry, badly lit and repeated moments, and keep 24–30 well-spaced frames at 768px for the AI.
 * Each kept frame is fine-tuned to the sharpest moment and captured at full size (up to 1920 px, JPEG 0.92).
 */
/** Opens a video file in a hidden <video> element (ready to seek and draw). */
export async function openVideo(file: Blob): Promise<{ el: HTMLVideoElement; url: string; dur: number }> {
  const url = URL.createObjectURL(file);
  const el = document.createElement('video');
  el.muted = true;
  el.playsInline = true;
  el.preload = 'auto';
  el.src = url;
  await new Promise<void>((res, rej) => {
    el.onloadeddata = () => res();
    el.onerror = () => rej(new Error("This video format can't be opened in this browser. Try MP4, or use Chrome."));
  }).catch((e) => {
    URL.revokeObjectURL(url);
    throw e;
  });
  const dur = el.duration;
  if (!Number.isFinite(dur) || dur < 3) {
    URL.revokeObjectURL(url);
    throw new Error('The video is too short. Film at least 30 seconds around the car.');
  }
  return { el, url, dur };
}

export async function extractFrames(file: Blob, onProgress: (pct: number) => void, opened?: { el: HTMLVideoElement; url: string; dur: number }): Promise<Vid> {
  const { el, url, dur } = opened || (await openVideo(file));
  const nc = Math.max(45, Math.min(64, Math.round(dur * 1.3))); // 45–64 deterministic candidate timestamps
  const want = Math.min(nc, Math.max(30, Math.min(40, Math.round(dur / 1.5)))); // 30–40 frames sent to AI (enough for an 18–20 photo gallery)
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
  const { keep, drop, soft } = chooseCandidates(seen, want);
  const frames: VidFrame[] = [];
  for (let k = 0; k < keep.length; k++) {
    const best = await sharpestAt({ el, dur }, seen[keep[k]].t, [-0.35, -0.17, 0, 0.17, 0.35], seen[keep[k]].sn);
    frames.push({ t: best.t, sc: best.sc, blob: null, soft: soft.includes(keep[k]), data: grab(el, AI_SIDE).toDataURL('image/jpeg', AI_Q).split(',')[1] });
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
export async function bigFrame(vid: Pick<Vid, 'el' | 'dur'>, t: number, side: number, q: number, quick = false) {
  if (quick) await seek(vid.el, t);
  else await sharpestAt(vid, t, [-0.25, 0, 0.25]);
  const c = grab(vid.el, side);
  const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/jpeg', q));
  return { blob, data: c.toDataURL('image/jpeg', q).split(',')[1] };
}

/* ---------- in-app recorder: orientation and shutter photos ---------- */
export type OrientationSignals = {
  /** window.matchMedia('(orientation: landscape)').matches */
  mqLandscape?: boolean;
  /** screen.orientation.type, e.g. "landscape-primary" */
  screenType?: string;
  innerWidth?: number;
  innerHeight?: number;
  /** the camera track's picture size (fallback when the page can't tell) */
  trackWidth?: number;
  trackHeight?: number;
};
/**
 * Is the phone held upright (portrait)? Landscape as soon as ANY live signal says so: the viewport media query, the
 * screen orientation, or a wider-than-tall window (mobile browsers update these at different moments while turning, and
 * one of them is always first). Only when the page itself gives no answer is the camera picture's shape used.
 */
export function isPortraitView(sig: OrientationSignals): boolean {
  if (sig.mqLandscape === true) return false;
  if (sig.screenType && sig.screenType.startsWith('landscape')) return false;
  if (sig.innerWidth && sig.innerHeight) return sig.innerHeight > sig.innerWidth;
  if (sig.mqLandscape === false) return true;
  if (sig.screenType && sig.screenType.startsWith('portrait')) return true;
  if (sig.trackWidth && sig.trackHeight) return sig.trackHeight > sig.trackWidth;
  return false;
}
/** the live signals of this browser (and the camera track, if any) */
export function readOrientation(track?: MediaStreamTrack | null): OrientationSignals {
  if (typeof window === 'undefined') return {};
  const st = track?.getSettings?.();
  return {
    mqLandscape: typeof window.matchMedia === 'function' ? window.matchMedia('(orientation: landscape)').matches : undefined,
    screenType: (window.screen?.orientation as { type?: string } | undefined)?.type,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    trackWidth: st?.width,
    trackHeight: st?.height,
  };
}

/** a photo the dealer snapped while recording: the picture and when, in the video, it was taken */
export type Snap = { blob: Blob; t: number };

/**
 * A shutter photo as a frame of the video: full-size picture (for the listing), a small copy for the AI and the same
 * sharpness measure as the video frames, so the AI classifies it and the picker ranks it together with the video frames.
 */
export async function snapToFrame(snap: Snap, index: number): Promise<VidFrame> {
  const bmp = await createImageBitmap(snap.blob);
  const sc0 = Math.min(1, FULL_SIDE / Math.max(bmp.width, bmp.height));
  const img = document.createElement('canvas');
  img.width = Math.max(1, Math.round(bmp.width * sc0));
  img.height = Math.max(1, Math.round(bmp.height * sc0));
  const ictx = img.getContext('2d')!;
  ictx.imageSmoothingQuality = 'high';
  ictx.drawImage(bmp, 0, 0, img.width, img.height);
  bmp.close?.();
  const small = grab(img, 320);
  const d = small.getContext('2d', { willReadFrequently: true } as CanvasRenderingContext2DSettings)!.getImageData(0, 0, small.width, small.height).data;
  const g = new Float32Array(small.width * small.height);
  for (let i = 0; i < g.length; i++) g[i] = d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114;
  const st = frameStats(g, small.width, small.height);
  return { t: snap.t, sc: st.sn, blob: null, manual: index, img, data: grab(img, AI_SIDE).toDataURL('image/jpeg', AI_Q).split(',')[1] };
}

/* ---------- walkaround video: same video → same photos ---------- */
/**
 * Version of the portal side of the video photo pipeline (sampling, filters, slots, rotation). Part of the cache key:
 * change it whenever any of these change, so an old cached result is never reused.
 */
export const VIDEO_PIPELINE_VERSION = 'p15-2026-12-09';

const SLICE = 256 * 1024;
/**
 * Content fingerprint of a video (SHA-256, hex), instant even for a 500 MB file: size, duration, picture size and
 * 256 KB of the file at 0 %, 25 %, 50 %, 75 % and the very end. Null where the browser has no WebCrypto (plain http).
 */
export async function videoFingerprint(file: Blob, el: HTMLVideoElement): Promise<string | null> {
  const subtle = typeof crypto !== 'undefined' ? crypto.subtle : undefined;
  if (!subtle) return null;
  const size = file.size;
  const head = new TextEncoder().encode(`${size}|${el.duration.toFixed(3)}|${el.videoWidth}x${el.videoHeight}|`);
  const parts: BlobPart[] = [head];
  for (const f of [0, 0.25, 0.5, 0.75, 1]) {
    const start = Math.max(0, Math.min(size - SLICE, Math.floor(size * f)));
    parts.push(await file.slice(start, Math.min(size, start + SLICE)).arrayBuffer());
  }
  const all = await new Blob(parts).arrayBuffer();
  const h = await subtle.digest('SHA-256', all);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The video's fingerprint combined with the shutter photos (same video + same photos = same result). */
export async function withSnapsFingerprint(videoFp: string, snaps: Snap[]): Promise<string> {
  if (!snaps.length) return videoFp;
  const parts: BlobPart[] = [new TextEncoder().encode(`${videoFp}|${snaps.length}|`)];
  for (const s of snaps) {
    const h = await crypto.subtle.digest('SHA-256', await s.blob.arrayBuffer());
    parts.push(new TextEncoder().encode(`${s.t.toFixed(3)}:`), h);
  }
  const h = await crypto.subtle.digest('SHA-256', await new Blob(parts).arrayBuffer());
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** everything needed to rebuild a video's result exactly, without new AI calls */
export type VideoCacheRecord = {
  v: string; // VIDEO_PIPELINE_VERSION
  dur: number;
  isPortrait: boolean;
  checked: number; // moments looked at
  stats: Vid['stats'];
  frames: { t: number; sc: number; soft?: boolean; manual?: number }[]; // the frames the AI saw (frame n = frames[n - 1]); manual = snapshot index
  findings: any; // the AI's reading of the video (merged parts, spoken notes …)
  closeups: any; // VIN / odometer close-up reading
  photos: { n: number; t: number; edge: BottomEdge; angle: string; quality: number; manual?: number }[]; // in gallery order
  missing: string[];
};
export async function videoCacheGet(fingerprint: string): Promise<VideoCacheRecord | null> {
  try {
    const r = await aiApi<{ result: VideoCacheRecord | null }>('video-cache/get', { fingerprint, version: VIDEO_PIPELINE_VERSION });
    const x = r?.result;
    return x && x.v === VIDEO_PIPELINE_VERSION && Array.isArray(x.photos) && Array.isArray(x.frames) && x.findings ? x : null;
  } catch {
    return null;
  }
}
export async function videoCachePut(fingerprint: string, rec: VideoCacheRecord) {
  try {
    await aiApi('video-cache/put', { fingerprint, version: VIDEO_PIPELINE_VERSION, result: rec });
  } catch {
    /* only speed and repeatability are lost */
  }
}

/* ---------- walkaround video: the listing photos ---------- */
/**
 * The 16 fixed photo slots, in the exact dealership reference order (LEFT / RIGHT = the car's own sides:
 * left = driver, right = passenger). Slot 1 = the front right ¾ hero cover.
 */
export const GALLERY_SLOTS = [
  'front_right_three_quarter', // 1  front right ¾ (cover)
  'front_left_three_quarter', //  2  front left ¾
  'front', //                      3  front, straight
  'left_side_profile', //          4  left side profile
  'rear_left_three_quarter', //    5  rear left ¾
  'rear', //                       6  rear, straight
  'rear_right_three_quarter', //   7  rear right ¾
  'right_side_profile', //         8  right side profile
  'instrument_cluster', //         9  gauge cluster
  'dashboard_wide', //            10  dashboard / infotainment
  'front_seats', //               11  front seats
  'rear_seats_straight', //       12  rear seats, straight
  'rear_seats_side_angle', //     13  rear seats, from the side
  'trunk', //                     14  trunk / truck bed
  'engine', //                    15  engine bay
  'wheels', //                    16  wheel / tyre
] as const;
/** the gallery groups, in order: extras go right after the core slots of their own group */
export const GALLERY_GROUPS: string[][] = [
  ['front_right_three_quarter', 'front_left_three_quarter', 'front', 'front_three_quarter'],
  ['left_side_profile', 'rear_left_three_quarter', 'rear', 'rear_right_three_quarter', 'right_side_profile', 'rear_three_quarter'],
  ['instrument_cluster', 'dashboard_wide', 'front_seats', 'rear_seats_straight', 'rear_seats_side_angle', 'interior_rear'],
  ['trunk', 'engine', 'wheels'],
];
const groupOfAngle = (a: string) => Math.max(0, GALLERY_GROUPS.findIndex((g) => g.includes(a)));
/** what kind of thing a slot angle must show, and what the second look's `view` says the photo shows */
const ANGLE_KIND = (a: string) =>
  EXTERIOR_ANGLES.includes(a) ? 'outside' : a === 'wheels' ? 'wheel' : a === 'trunk' ? 'cargo' : a === 'engine' ? 'engine' : 'cabin';
const VIEW_KIND: Record<string, string> = {
  front_corner: 'outside', front: 'outside', side: 'outside', rear_corner: 'outside', rear: 'outside',
  wheel: 'wheel', gauges: 'cabin', dashboard: 'cabin', seats: 'cabin', cargo: 'cargo', engine: 'engine',
};
/**
 * Strict label lock: true when the photo plainly shows another KIND of thing than its slot needs (a tyre in the gauge
 * slot, a truck bed in the seats slot, a seat in an outside slot). Cabin slots accept any cabin view (a seats shot shows
 * the dash too); "other" / no answer is not a mismatch.
 */
export function slotKindMismatch(angle: string, view?: string | null): boolean {
  const vk = view ? VIEW_KIND[view] : undefined;
  return !!vk && vk !== ANGLE_KIND(angle);
}
/** generic answers (side not told): they fill a matching slot only when no frame of that exact angle exists */
const SLOT_FALLBACK: Record<string, string> = {
  front_right_three_quarter: 'front_three_quarter',
  front_left_three_quarter: 'front_three_quarter',
  rear_left_three_quarter: 'rear_three_quarter',
  rear_right_three_quarter: 'rear_three_quarter',
  rear_seats_straight: 'interior_rear',
  rear_seats_side_angle: 'interior_rear',
};
/** the two slots of a pair (a generic frame used for one must be another moment than the frame of the other) */
const SLOT_PAIR: Record<string, string> = {
  front_right_three_quarter: 'front_left_three_quarter',
  front_left_three_quarter: 'front_right_three_quarter',
  rear_left_three_quarter: 'rear_right_three_quarter',
  rear_right_three_quarter: 'rear_left_three_quarter',
  rear_seats_straight: 'rear_seats_side_angle',
  rear_seats_side_angle: 'rear_seats_straight',
};
/** every angle that can be a listing photo */
export const GALLERY_ORDER: string[] = [...GALLERY_SLOTS, 'front_three_quarter', 'rear_three_quarter', 'interior_rear'];
/** whole-car angles (must show the whole car to be a clean photo) */
export const EXTERIOR_ANGLES: string[] = [...GALLERY_SLOTS.slice(0, 8), 'front_three_quarter', 'rear_three_quarter'];
/** front corners: the cover candidates */
export const FRONT_CORNERS = ['front_right_three_quarter', 'front_left_three_quarter', 'front_three_quarter'];
const CORNERS = [...FRONT_CORNERS, 'rear_left_three_quarter', 'rear_right_three_quarter', 'rear_three_quarter'];
/** older answers (before the 16-slot order) → the 16-slot angles; a corner with a known side becomes left / right */
const OLD_ANGLE: Record<string, string> = {
  side_driver: 'left_side_profile', side_passenger: 'right_side_profile', dashboard: 'dashboard_wide', odometer: 'instrument_cluster',
  interior_front: 'front_seats', console: 'dashboard_wide', wheel: 'wheels', engine_or_trunk: 'trunk',
};
/**
 * The outside angle as the second look sees the finished, upright photo (higher resolution than the first pass, and
 * never sideways): straight front / front corner / side / rear corner / straight rear, plus where the nose points.
 * Left / right follow the reference grid (front right ¾ = nose to the right, left side profile = car faces left …).
 * Only outside photos are re-slotted; a cabin, wheel, trunk or engine photo keeps its angle.
 */
export function verifiedAngle(original: string, view?: string | null, facing?: string | null): string {
  if (!EXTERIOR_ANGLES.includes(original) || !view || view === 'other') return original;
  const f = facing || 'none';
  switch (view) {
    case 'front':
      return 'front';
    case 'rear':
      return 'rear';
    case 'front_corner':
      return f === 'right' ? 'front_right_three_quarter' : f === 'left' ? 'front_left_three_quarter' : f === 'toward' ? 'front' : FRONT_CORNERS.includes(original) ? original : 'front_three_quarter';
    case 'rear_corner':
      return f === 'right' ? 'rear_right_three_quarter' : f === 'left' ? 'rear_left_three_quarter' : f === 'away' ? 'rear' : original.startsWith('rear_') && original.endsWith('three_quarter') ? original : 'rear_three_quarter';
    case 'side':
      return f === 'right' ? 'right_side_profile' : f === 'left' ? 'left_side_profile' : original.endsWith('_side_profile') ? original : original;
    default:
      return original;
  }
}

export function canonicalAngle(angle: string, side?: string): string {
  const a = OLD_ANGLE[angle] || angle;
  if (a === 'front_three_quarter') return side === 'passenger' ? 'front_right_three_quarter' : side === 'driver' ? 'front_left_three_quarter' : a;
  if (a === 'rear_three_quarter') return side === 'passenger' ? 'rear_right_three_quarter' : side === 'driver' ? 'rear_left_three_quarter' : a;
  return a;
}
/** at least this many photos whenever the video has that many usable moments (filled up after the fixed slots) */
export const GALLERY_MIN = 18;
export const GALLERY_MAX = 20;
/** a fill-up photo (or a generic frame in a paired slot) must be at least this far (s) from the other photos */
export const MIN_GAP_S = 1.2;
/** an extra photo must be this far (s) from every other photo */
export const EXTRA_GAP_S = 2.5;
/** at most this many photos of one inside / detail angle (wheel, seats, dash…) in the whole gallery */
export const EXTRA_PER_ANGLE = 2;
/** second fill pass (still under GALLERY_MIN after the strict pass): shorter gap, one more photo per angle */
export const EXTRA_GAP_RELAXED_S = 1.0;
export const EXTRA_PER_ANGLE_RELAXED = 3;
/** two photos whose signatures differ less than this look almost the same: never both in the gallery, in ANY slots */
export const NEAR_DUP_DIFF = 10;
/** and never two photos closer than this in the video (s), whatever their angles */
export const MIN_ANY_GAP_S = 0.8;
/** a generic answer → the slot family it counts against (interior_rear counts as rear seats) */
const SLOT_FALLBACK_REV: Record<string, string> = {
  interior_rear: 'rear_seats_straight',
  rear_seats_side_angle: 'rear_seats_straight',
};

/**
 * ONE bottom edge for the whole video (and one for the shutter photos): a phone doesn't turn upside down in the middle
 * of a walkaround, so a single frame the AI misread (a hood shot from above looks "upside down") never flips its photo.
 * A turn other than 'bottom' needs a clear majority (more than half the votes and at least 3); otherwise 'bottom'.
 */
export function consensusEdge(edges: BottomEdge[]): BottomEdge {
  const n = new Map<BottomEdge, number>();
  for (const e of edges) n.set(e, (n.get(e) || 0) + 1);
  let best: BottomEdge = 'bottom';
  let most = 0;
  for (const e of ['left', 'right', 'top'] as BottomEdge[]) if ((n.get(e) || 0) > most) { best = e; most = n.get(e)!; }
  return most >= 3 && most * 2 > edges.length ? best : 'bottom';
}
export type VideoFrameVerdict = {
  n: number;
  angle: string;
  quality: number;
  usable?: boolean;
  reject?: string;
  is_full_view?: boolean;
  full_vehicle?: boolean;
  /** where the true bottom is in this frame as filmed (each frame judged on its own) */
  bottom_edge?: BottomEdge;
  /** clockwise turn the backend worked out from bottom_edge */
  rotate_deg?: RotationDeg;
  /** 0-100: how close to a full-car front ¾ dealership cover photo */
  cover_score?: number;
  /** front / rear ¾ corner: which side of the car is visible */
  side?: 'driver' | 'passenger' | 'unknown' | 'none';
  /** VIN sticker / label / decal / gauge close-up: read for data only, never a listing photo */
  is_vin_or_gauge?: boolean;
  /** the AI's quality before a reject capped it */
  ai_quality?: number;
  /** a photo the dealer snapped while recording: wins its angle when it is clean */
  manual?: boolean;
  /** replies from older backends */
  current_orientation?: string;
};

/** older replies: "tilted_left" meant the ground is on the LEFT edge (so it needs 270°, not 90°) */
const OLD_EDGE: Record<string, BottomEdge> = { upright: 'bottom', upside_down: 'top', tilted_left: 'left', tilted_right: 'right' };
/** Where the true bottom of THIS frame is (never taken from other frames of the video). */
export function frameBottomEdge(v: Pick<VideoFrameVerdict, 'bottom_edge' | 'rotate_deg' | 'current_orientation'>): BottomEdge {
  if (v.bottom_edge === 'bottom' || v.bottom_edge === 'left' || v.bottom_edge === 'top' || v.bottom_edge === 'right') return v.bottom_edge;
  if (v.current_orientation && OLD_EDGE[v.current_orientation]) return OLD_EDGE[v.current_orientation];
  const r = v.rotate_deg;
  return r === 90 ? 'right' : r === 180 ? 'top' : r === 270 ? 'left' : 'bottom';
}

/** labels and paperwork are read for data only: never a listing photo, never a fill-up (a gauge cluster IS a photo) */
const NON_GALLERY_ANGLES = new Set(['vin_label', 'document', 'other']);

/**
 * How publishable a frame is (lower = better), so the best available frame fills each slot instead of leaving it empty:
 * 0 clean (quality 4+, whole car for outside views) · 1 clean but softer (quality 3) or whole car not confirmed ·
 * 2 / 3 fallbacks: for outside views a soft, dark or tilted shot of the whole car (2) beats a cut-off / zoomed-in one (3);
 * inside the car it is the other way round (severe blur never gets this far, the sharpness filter drops it) ·
 * 4 never a photo: VIN stickers, labels, decals, gauge / odometer close-ups, paperwork, no car.
 */
export function frameTier(v: VideoFrameVerdict): number {
  if (v.is_vin_or_gauge || NON_GALLERY_ANGLES.has(v.angle) || v.reject === 'not_vehicle') return 4;
  const reject = v.reject || 'none';
  if (reject === 'none') {
    const isFull = v.is_full_view !== undefined ? v.is_full_view : v.full_vehicle;
    const exterior = EXTERIOR_ANGLES.includes(v.angle);
    if ((v.quality ?? 0) >= 4 && (!exterior || isFull === true)) return 0;
    if ((v.quality ?? 0) >= 3) return 1;
    // quality 2 = the "blurry?" badge: only when the slot has nothing sharper (soft whole car outside beats a cut-off one)
    if ((v.quality ?? 0) >= 2) return exterior ? 2 : 3;
    return 3;
  }
  const framing = reject === 'cut_off' || reject === 'too_close';
  // outside photos: a slightly soft / dark shot of the WHOLE car beats a close-up of a bumper or a half car, so a
  // framing problem ranks below the others there (inside the car a tight shot is still a useful photo)
  if (EXTERIOR_ANGLES.includes(v.angle)) return framing ? 3 : 2;
  return framing ? 2 : 3;
}

/** a photo picked from the video: the frame's verdict and the slot it fills ('extra' = filled up to the minimum) */
export type GalleryPick = VideoFrameVerdict & { slot: (typeof GALLERY_SLOTS)[number] | 'extra' };

/**
 * The listing photos of a video (pure and deterministic: the same verdicts always give the same photos in the same order).
 * 1. Every frame that can be a photo is ranked (frameTier: clean first, tight-lot framing fallbacks after); only VIN /
 *    label close-ups, paperwork and "no car" frames are excluded.
 * 2. The 16 fixed slots in GALLERY_SLOTS order (the reference grid), each with the best-ranked frame of its exact angle:
 *    front right ¾ (cover) · front left ¾ · front · left side · rear left ¾ · rear · rear right ¾ · right side · wheel ·
 *    gauge cluster · dashboard · trunk · front seats · rear seats straight · rear seats from the side · engine bay.
 *    Slots 1 + 2 (front corners): #1 = the best front ¾ (front right first when it is as clean), #2 = the cleanest
 *    remaining front ¾, the opposite corner first among equally clean ones. Other slots: the exact angle and its generic answers
 *    are ranked together (cleanest first). A slot the video has no frame for is left out; the others keep their order.
 *    A clean photo the dealer snapped wins its own slot only.
 * 3. Fewer than 18 photos: filled up to 18 with the next best ranked frames, each at least 1.2 s from every photo
 *    already picked; these extras go after slot 16, best first. Max 20.
 * Every tie is broken by frame number (ascending).
 */
export function pickVideoGallery(
  verdicts: VideoFrameVerdict[],
  sharp: (n: number) => number,
  frameTime: (n: number) => number = (n) => n,
  excludeFrames?: Set<number>,
  /** the picture signature of a frame (what the AI saw): near-identical frames never fill two slots */
  sigOf?: (n: number) => Float32Array | null | undefined,
) {
  // only true non-photos are excluded; everything else is ranked (see frameTier). Older answers get the 16-slot names.
  // Outside angles: a cut-off / too-close frame (tier 3: bumper, bed end, roof or a wheel cut by the edge) is never a
  // photo; a slot with no uncropped frame is left out rather than showing a cropped car.
  const pool = verdicts
    .map((v) => ({ ...v, angle: canonicalAngle(v.angle, v.side) }))
    .filter((v) => !excludeFrames?.has(v.n) && GALLERY_ORDER.includes(v.angle) && frameTier(v) < 4 && !(EXTERIOR_ANGLES.includes(v.angle) && frameTier(v) >= 3))
    .sort((a, b) => a.n - b.n);
  /** every photo picked so far (slots and extras): each new one must look different and be another moment */
  const chosen: VideoFrameVerdict[] = [];
  const distinct = (v: VideoFrameVerdict) =>
    chosen.every((p) => {
      if (Math.abs(frameTime(v.n) - frameTime(p.n)) < MIN_ANY_GAP_S) return false;
      const a = sigOf?.(v.n);
      const b = sigOf?.(p.n);
      return !a || !b || sigDiff(a, b) >= NEAR_DUP_DIFF;
    });
  const maxSharp = Math.max(1e-6, ...pool.map((v) => sharp(v.n)));
  // whole numbers only, so the ranking can't wobble on rounding; a clean dealer snap first, then the tier, then the
  // cover score (corners), then the AI's quality, then the measured sharpness
  const score = (v: VideoFrameVerdict) => {
    const sn = Math.round((sharp(v.n) / maxSharp) * 100);
    const q = Math.max(v.quality ?? 0, v.ai_quality ?? 0);
    const priority = isManualClean(v) ? 4_000_000 : 0;
    return priority + (3 - frameTier(v)) * 1_000_000 + (CORNERS.includes(v.angle) ? Math.round(v.cover_score ?? 0) * 1000 : 0) + q * 200 + sn;
  };
  const rank = (a: VideoFrameVerdict, b: VideoFrameVerdict) => score(b) - score(a) || a.n - b.n;
  const byAngle = new Map<string, VideoFrameVerdict[]>();
  for (const v of pool) byAngle.set(v.angle, [...(byAngle.get(v.angle) || []), v]);
  for (const l of byAngle.values()) l.sort(rank);

  const used = new Set<number>();
  const farFrom = (v: VideoFrameVerdict, from: VideoFrameVerdict[], gap: number) => from.every((p) => Math.abs(frameTime(v.n) - frameTime(p.n)) >= gap);
  const far = (v: VideoFrameVerdict, from: VideoFrameVerdict[]) => farFrom(v, from, MIN_GAP_S);
  const filled = new Map<string, VideoFrameVerdict>();
  const take = (slot: string, v: VideoFrameVerdict | null | undefined) => {
    if (!v) return;
    filled.set(slot, v);
    used.add(v.n);
    chosen.push(v);
  };
  // the candidates of a slot: its exact angle AND the generic answers for it, ranked together (the tier decides, so a
  // clean generic shot beats a blurry exact one; on a tie the exact angle wins)
  const candidates = (slot: string, partner?: VideoFrameVerdict) => {
    const exact = (byAngle.get(slot) || []).filter((x) => !used.has(x.n));
    const g = SLOT_FALLBACK[slot];
    const generic = g ? (byAngle.get(g) || []).filter((x) => !used.has(x.n) && (!partner || far(x, [partner]))) : [];
    const sc = (x: VideoFrameVerdict) => score(x) + (x.angle === slot ? 500 : 0);
    return [...exact, ...generic].sort((a, b) => sc(b) - sc(a) || a.n - b.n);
  };

  // slots 1 + 2: the two front corners. #1 = the cover: the best front ¾ of all (the front RIGHT one wins whenever it is
  // as clean as the front left one). #2 = the opposite corner if a clean shot of it exists, otherwise the next best
  // front ¾ (another moment). So a blurry corner never becomes the cover over a clean one.
  const fronts = pool.filter((x) => FRONT_CORNERS.includes(x.angle));
  const heroScore = (x: VideoFrameVerdict) => score(x) + (x.angle === 'front_right_three_quarter' ? 150_000 : x.angle === 'front_left_three_quarter' ? 50_000 : 0);
  const hero = fronts.slice().sort((a, b) => heroScore(b) - heroScore(a) || a.n - b.n)[0];
  if (hero) {
    take('front_right_three_quarter', hero);
    const other = hero.angle === 'front_right_three_quarter' ? 'front_left_three_quarter' : hero.angle === 'front_left_three_quarter' ? 'front_right_three_quarter' : null;
    // #2: the cleanest remaining front ¾; within the same quality level the opposite corner comes first (so a
    // full-car shot of the same side still beats a close-up of the other side)
    const opp = (x: VideoFrameVerdict) => (other ? x.angle === other : x.angle !== hero.angle) ? 0 : 1;
    const rest = fronts
      .filter((x) => !used.has(x.n) && far(x, [hero]) && distinct(x))
      .sort((a, b) => Math.min(frameTier(a), 2) - Math.min(frameTier(b), 2) || frameTier(a) - frameTier(b) || opp(a) - opp(b) || rank(a, b));
    const second = rest[0];
    take('front_left_three_quarter', second);
  }
  // slots 3 → 16 in order; a missing angle just leaves its slot out (the others keep their order)
  for (const slot of GALLERY_SLOTS.slice(2)) {
    take(slot, candidates(slot, filled.get(SLOT_PAIR[slot])).find(distinct));
  }
  const picked: GalleryPick[] = GALLERY_SLOTS.filter((s) => filled.has(s)).map((s) => ({ ...filled.get(s)!, slot: s }));

  // slots 1–16 stay exactly in the reference order above, whatever their confidence (the front right ¾, if the video
  // has one, is always #1: nothing is re-sorted ahead of it). Only the extra photos that fill up to the minimum come
  // after slot 16, best first, so weaker or tight-lot shots end up at the very end.
  // Extras (up to GALLERY_MIN): only sharp, clean frames (tier 0-1), at most EXTRA_PER_ANGLE photos of one angle in the
  // whole gallery (never the same corner three times), each at least EXTRA_GAP_S from every other photo. They are
  // placed right after the core slots of their own group (front · side & rear · interior · cargo & mechanical).
  const extras: GalleryPick[] = [];
  if (picked.length < GALLERY_MIN) {
    const family = (a: string) => SLOT_FALLBACK_REV[a] || a;
    const count = new Map<string, number>();
    for (const p of picked) count.set(family(p.angle), (count.get(family(p.angle)) || 0) + 1);
    // pass 1 (strict): sharp (tier 0-1), ≥ EXTRA_GAP_S apart, max EXTRA_PER_ANGLE per angle.
    // pass 2 (only if still short): ≥ EXTRA_GAP_RELAXED_S apart, max EXTRA_PER_ANGLE_RELAXED per angle, and a slightly
    // soft whole-car / cabin frame may be used after every sharp one. Both passes keep the near-duplicate check and never
    // take a cropped outside frame (not in the pool).
    const fill = (maxTier: number, gap: number, cap: number) => {
      const rest = pool.filter((v) => !used.has(v.n) && frameTier(v) <= maxTier).sort(rank);
      for (const v of rest) {
        if (picked.length + extras.length >= GALLERY_MIN) break;
        if ((count.get(family(v.angle)) || 0) >= cap) continue;
        if (!farFrom(v, [...picked, ...extras], gap) || !distinct(v)) continue;
        extras.push({ ...v, slot: 'extra' });
        count.set(family(v.angle), (count.get(family(v.angle)) || 0) + 1);
        used.add(v.n);
        chosen.push(v);
      }
    };
    fill(1, EXTRA_GAP_S, EXTRA_PER_ANGLE);
    if (picked.length + extras.length < GALLERY_MIN) fill(2, EXTRA_GAP_RELAXED_S, EXTRA_PER_ANGLE_RELAXED);
  }
  extras.sort((a, b) => score(b) - score(a) || a.n - b.n);
  // cover first, then each group: its core slots in slot order, then its extras (best first)
  const [cover, ...core] = picked;
  const grouped: GalleryPick[] = cover ? [cover] : [];
  GALLERY_GROUPS.forEach((_, gi) => {
    grouped.push(...core.filter((p) => groupOfAngle(p.slot) === gi));
    grouped.push(...extras.filter((p) => groupOfAngle(p.angle) === gi));
  });
  return {
    picked: grouped.slice(0, GALLERY_MAX),
    // outside angles the video had no photo of (the filming tip)
    missing: GALLERY_SLOTS.slice(0, 8).filter((sl) => !filled.has(sl)),
  };
}

/** a dealer's own shutter photo that is clean enough to win its angle (not a label, not cut off / blurry / dark) */
export function isManualClean(v: VideoFrameVerdict) {
  return !!v.manual && frameTier(v) <= 1;
}
/** clean and confident: kept in the dealership order at the front of the gallery */
export function isHighConfidence(v: VideoFrameVerdict) {
  return frameTier(v) === 0 || isManualClean(v);
}

/** The sound of a video / voice note as 16 kHz mono WAV (base64). { silent } when nobody talks. */
/** above this the sound is skipped: decoding reads the whole file into memory, which can crash a phone browser */
export const MAX_AUDIO_FILE_BYTES = 200 * 1024 * 1024;
export async function extractAudio(file: Blob, maxSec: number): Promise<{ data?: string; silent?: boolean } | null> {
  if (file.size > MAX_AUDIO_FILE_BYTES) return null; // "Couldn't read the sound (type your notes instead)"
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

/* ---------- walkaround video on the server (FFmpeg + AI once per video, stored by its SHA-256) ---------- */
export type WalkPhoto = { file: string; n: number; t: number; angle: string; label: string; slot: string; group: number; score: number; manual?: boolean };
export type WalkResult = { v: string; id: string; dur: number; checked: number; candidates: number; findings: any; closeups: any; photos: WalkPhoto[]; missing: string[]; turned: number };
export type WalkStatus = { id: string; status: 'queued' | 'running' | 'done' | 'error'; step?: string; detail?: string; error?: string; result?: WalkResult };
/** server angle names → the portal's photo angles (tile labels) */
export const WALK_ANGLE: Record<string, string> = {
  left_side: 'left_side_profile', right_side: 'right_side_profile', rear_seats_side: 'rear_seats_side_angle', interior_detail: 'interior_front', exterior_detail: 'detail',
};
/** the outside angles the server reports as not filmed (filming tip) */
export const WALK_MISSING_LABEL: Record<string, string> = {
  front_right_three_quarter: 'front right ¾', front_left_three_quarter: 'front left ¾', front: 'front', left_side: 'left side',
  rear_left_three_quarter: 'rear left ¾', rear: 'rear', rear_right_three_quarter: 'rear right ¾', right_side: 'right side',
};
function authHeaders(): Record<string, string> {
  const h: Record<string, string> = {};
  const t = auth.token();
  if (t) h.Authorization = `Bearer ${t}`;
  const tenant = auth.supportTenant();
  if (tenant) h['X-Tenant-Id'] = tenant;
  return h;
}
export type WalkError = { status: number; message: string; code?: string };
/**
 * Uploads the walkaround (and the dealer's shutter photos) with progress. Resolves with the job state (status "done"
 * with the stored result when this exact video was processed before, on any portal); rejects with a WalkError.
 */
export function walkaroundUpload(file: Blob, snaps: Snap[], onProgress: (pct: number) => void): Promise<WalkStatus> {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    fd.append('video', file, (file as File).name || 'walkaround.mp4');
    snaps.forEach((s, i) => fd.append('snaps', s.blob, `snap${i + 1}.jpg`));
    fd.append('snapTimes', JSON.stringify(snaps.map((s) => s.t)));
    const x = new XMLHttpRequest();
    x.open('POST', `${API_URL}/dealer/ai/walkaround`);
    for (const [k, v] of Object.entries(authHeaders())) x.setRequestHeader(k, v);
    x.timeout = 30 * 60 * 1000;
    x.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    x.onload = () => {
      let d: any = null;
      try {
        d = JSON.parse(x.responseText);
      } catch {
        /* not JSON */
      }
      if (x.status >= 200 && x.status < 300 && d) resolve(d as WalkStatus);
      else reject({ status: x.status, message: (d && (Array.isArray(d.message) ? d.message.join(', ') : d.message)) || x.statusText || 'The video upload failed.', code: d?.code } as WalkError);
    };
    x.onerror = () => reject({ status: 0, message: 'The video upload failed (network). Please try again.' } as WalkError);
    x.ontimeout = () => reject({ status: 0, message: 'The video upload took too long. Please try again on a faster connection.' } as WalkError);
    x.send(fd);
  });
}
/** the job's state (and its result once done) */
export const walkaroundStatus = (id: string) => api<WalkStatus>(`/dealer/ai/walkaround/${id}`);
/** one stored listing photo of a processed walkaround */
export async function walkaroundPhoto(id: string, file: string): Promise<Blob> {
  for (let tryN = 0; ; tryN++) {
    try {
      const r = await fetch(`${API_URL}/dealer/ai/walkaround/${id}/photo/${file}`, { headers: authHeaders(), cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.blob();
    } catch (e) {
      if (tryN >= 2) throw new Error(`A photo could not be loaded (${(e as Error).message}).`);
      await new Promise((res) => setTimeout(res, 1000));
    }
  }
}
