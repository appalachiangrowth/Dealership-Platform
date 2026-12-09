/**
 * Live guidance for the in-app walkaround recorder (runs in the browser, nothing is sent anywhere):
 * - distance: the car's box from an on-device object detector (MediaPipe EfficientDet-Lite0, loaded from the CDN the
 *   first time the camera opens) → "too close" / "too far" warnings; nothing at all is drawn when the distance is fine;
 * - progress: a two-round ring — round 1 = the 360° walk around the outside (from the phone's compass heading), round 2
 *   = the interior & details (time spent filming without the whole car in view).
 */

export type CarBox = { x0: number; y0: number; x1: number; y1: number };
export type Distance = 'ok' | 'close' | 'far' | 'none';

/** too close: the car fills more than this share of the frame width, or comes nearer than EDGE_MIN to an edge */
export const CLOSE_W = 0.94;
export const EDGE_MIN = 0.03;
/** too far: the car is narrower than this share of the frame width */
export const FAR_W = 0.35;

/** the distance verdict for one detection (box in shares of the frame); null box = no car in view (interior etc.) */
export function distanceOf(box: CarBox | null): Distance {
  if (!box) return 'none';
  const w = box.x1 - box.x0;
  const margin = Math.min(box.x0, box.y0, 1 - box.x1, 1 - box.y1);
  if (w > CLOSE_W || margin < EDGE_MIN) return 'close';
  if (w < FAR_W) return 'far';
  return 'ok';
}

/**
 * Steadies the warnings: a warning shows only after its verdict held for SHOW_MS, and goes after the distance has been
 * fine (or the car out of view) for HIDE_MS. So a passing frame never flashes red.
 */
export const SHOW_MS = 400;
export const HIDE_MS = 700;
export class DistanceGate {
  private shown: 'close' | 'far' | null = null;
  private cand: Distance = 'none';
  private since = 0;
  /** forget everything (interior mode): no warning, and a new one needs its full SHOW_MS again */
  clear() {
    this.shown = null;
    this.cand = 'none';
    this.since = 0;
  }
  push(d: Distance, now: number): 'close' | 'far' | null {
    if (d !== this.cand) {
      this.cand = d;
      this.since = now;
    }
    const held = now - this.since;
    if ((d === 'close' || d === 'far') && d !== this.shown && held >= SHOW_MS) this.shown = d;
    else if ((d === 'ok' || d === 'none') && this.shown && held >= HIDE_MS) this.shown = null;
    return this.shown;
  }
}

/**
 * The two-round progress (0..1 of the ring):
 * round 1 (0 → 0.5): the compass heading turned through 360° while filming outside (unwrapped; compass jitter under 4° is ignored,
 *   ignored); without a compass, 60 s of filming with the car in view;
 * round 2 (0.5 → 1): after round 1, filming without the whole car in view (cabin, engine bay, bed, details) — 30 s
 *   fills it; without a detector, 40 s of filming after round 1.
 */
export const ROUND1_FALLBACK_S = 60;
export const ROUND2_S = 30;
export const ROUND2_FALLBACK_S = 40;
export class WalkProgress {
  private lastHeading: number | null = null;
  private turned = 0;
  private outsideS = 0;
  private insideS = 0;
  private afterR1S = 0;
  hasCompass = false;
  hasDetector = false;
  /** a compass reading (degrees, 0-360) */
  heading(alpha: number | null | undefined) {
    if (alpha == null || !Number.isFinite(alpha)) return;
    this.hasCompass = true;
    if (this.lastHeading != null) {
      let d = alpha - this.lastHeading;
      if (d > 180) d -= 360;
      if (d < -180) d += 360;
      if (Math.abs(d) >= 4) {
        this.turned += Math.abs(d);
        this.lastHeading = alpha;
      }
    } else this.lastHeading = alpha;
  }
  /** dt seconds of recording; carInView = the detector sees a car (null = no detector) */
  tick(dt: number, carInView: boolean | null) {
    if (carInView !== null) this.hasDetector = true;
    const r1Done = this.round1() >= 1;
    if (!r1Done && carInView !== false) this.outsideS += dt;
    if (r1Done) {
      this.afterR1S += dt;
      if (carInView === false) this.insideS += dt;
    }
  }
  /** round 1 completion, 0..1 */
  round1() {
    return this.hasCompass ? Math.min(1, this.turned / 360) : Math.min(1, this.outsideS / ROUND1_FALLBACK_S);
  }
  /** round 2 completion, 0..1 */
  round2() {
    if (this.round1() < 1) return 0;
    return this.hasDetector ? Math.min(1, this.insideS / ROUND2_S) : Math.min(1, this.afterR1S / ROUND2_FALLBACK_S);
  }
  /** the ring: 0..0.5 round 1, 0.5..1 round 2 */
  ring() {
    return this.round1() / 2 + this.round2() / 2;
  }
  label() {
    return this.round1() < 1 ? 'Exterior 360° • Round 1 (50%)' : 'Interior & Details • Round 2 (100%)';
  }
}

/* ---------- the on-device car detector ---------- */
const MP_VERSION = '0.10.14';
const MP_BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}`;
const MP_MODEL = 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite';
type Detector = { detectForVideo: (v: HTMLVideoElement, ts: number) => { detections: { boundingBox?: { originX: number; originY: number; width: number; height: number }; categories?: { categoryName?: string; score?: number }[] }[] }; close: () => void };
let loading: Promise<Detector | null> | null = null;

/** loads MediaPipe's object detector once per page (GPU, falling back to CPU); null when it can't load (offline …) */
export function loadCarDetector(): Promise<Detector | null> {
  if (loading) return loading;
  loading = (async () => {
    try {
      const url = `${MP_BASE}/vision_bundle.mjs`;
      const mp: any = await import(/* webpackIgnore: true */ url);
      const fileset = await mp.FilesetResolver.forVisionTasks(`${MP_BASE}/wasm`);
      const make = (delegate: 'GPU' | 'CPU') =>
        mp.ObjectDetector.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: MP_MODEL, delegate },
          runningMode: 'VIDEO',
          scoreThreshold: 0.35,
          maxResults: 5,
          categoryAllowlist: ['car', 'truck', 'bus'],
        });
      try {
        return (await make('GPU')) as Detector;
      } catch {
        return (await make('CPU')) as Detector;
      }
    } catch (e) {
      console.warn('[walkaround] car detector not available:', (e as Error)?.message);
      return null;
    }
  })();
  return loading;
}

/** the biggest car / truck / bus in the current video frame, as shares of the frame; null = none */
export function detectCar(det: Detector, video: HTMLVideoElement, now: number): CarBox | null {
  const w = video.videoWidth;
  const h = video.videoHeight;
  if (!w || !h) return null;
  const r = det.detectForVideo(video, now);
  let best: CarBox | null = null;
  let area = 0;
  for (const d of r?.detections || []) {
    const b = d.boundingBox;
    if (!b) continue;
    const a = b.width * b.height;
    if (a > area) {
      area = a;
      best = { x0: Math.max(0, b.originX / w), y0: Math.max(0, b.originY / h), x1: Math.min(1, (b.originX + b.width) / w), y1: Math.min(1, (b.originY + b.height) / h) };
    }
  }
  return best;
}
