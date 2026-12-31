import { Injectable, Logger } from '@nestjs/common';
import { existsSync } from 'fs';
import { join } from 'path';
import { VehiclePhotoEnhancerService, distInside, pieces } from './photo-enhancer.service.js';

/**
 * WHICH car is it? The cut-out model (ISNet) finds "the foreground", so a car parked right behind the vehicle sticks to
 * its roof. EfficientSAM (Apache-2.0, 41 MB, `npm run photo-model`) outlines the ONE object inside a box instead. Runs on
 * onnxruntime like the cut-out model, about 700 MB of memory, only loaded while a photo is made. Used by Our Studio.
 */
const ENCODER = join(process.cwd(), 'models', 'efficient_sam_vitt_encoder.onnx');
const DECODER = join(process.cwd(), 'models', 'efficient_sam_vitt_decoder.onnx');
const SIDE = 1024;

type Tensor = { data: ArrayLike<number>; dims: readonly number[] };
type Session = { inputNames: readonly string[]; outputNames: readonly string[]; run(f: Record<string, unknown>): Promise<Record<string, Tensor>>; release?(): Promise<void> };
type Ort = { Tensor: new (type: string, data: Float32Array | BigInt64Array, dims: number[]) => unknown; InferenceSession: { create(path: string, o?: Record<string, unknown>): Promise<Session> } };
export type PixelBox = { x0: number; y0: number; x1: number; y1: number };
/** 1 / 0 per pixel; null = not found or not sure. others = the parts of other vehicles in the boxes that were given */
export type Found = { car: Uint8Array | null; others: Uint8Array | null };

@Injectable()
export class VehicleFinderService {
  private readonly log = new Logger('VehicleFinder');
  private warned = false;

  constructor(private readonly enhancer: VehiclePhotoEnhancerService) {}

  available(): boolean {
    return existsSync(ENCODER) && existsSync(DECODER);
  }

  /**
   * The ground (parking lot) in a photo of an open door, 1 / 0 per pixel (W × H); null = not found. car = the fine
   * cut-out (0 … 255): it has the door's edges, but it also leaves out dark parts of the cabin. So the points to ask for
   * are outside it, and an answer only counts when it looks like the ground at the bottom of the photo. Never throws.
   */
  async ground(rgb: Buffer, W: number, H: number, car: Buffer): Promise<Uint8Array | null> {
    const [ground] = await this.run(rgb, W, H, async ({ ask, px, w, h, sharp }) => {
      const n = w * h;
      const small = await sharp(car, { raw: { width: W, height: H, channels: 1 } }).resize(w, h, { fit: 'fill' }).toColourspace('b-w').raw().toBuffer();
      const edge = Math.round(w * 0.015);
      const free = Uint8Array.from(small, (v, i) => (v < 40 && i % w >= edge && i % w < w - edge && i >= edge * w && i < n - edge * w ? 1 : 0));
      const away = distInside(free, w, h);
      const spots: Point[] = [];
      while (spots.length < 12) {
        let best = -1;
        let most = w * 0.02;
        for (let i = 0; i < n; i++) if (away[i] > most && !spots.some((p) => Math.hypot(p.x - (i % w), p.y - Math.floor(i / w)) < w * 0.12)) [best, most] = [i, away[i]];
        if (best < 0) break;
        spots.push({ x: best % w, y: Math.floor(best / w), label: 1 });
      }
      const found: { a: Answer; colour: number[]; y: number }[] = [];
      for (const p of spots) {
        const a = (await ask([p])).filter((q) => {
          let on = 0;
          for (let i = 0; i < n; i++) if (q.soft[i] >= 0.5 && small[i] >= 128) on++;
          return q.score >= 0.68 && q.area > n * 0.01 && on < q.area * 0.03;
        });
        if (!a.length) continue;
        const best = top(a);
        const colour = [0, 0, 0];
        for (let i = 0; i < n; i++) if (best.soft[i] >= 0.5) for (let c = 0; c < 3; c++) colour[c] += px[i * 3 + c] / best.area;
        found.push({ a: best, colour, y: p.y });
      }
      const main = found.filter((f) => f.y > h * 0.6).sort((a, b) => b.a.score - a.a.score)[0];
      if (!main) return [null];
      const same = found.filter((f) => f.colour.reduce((s, v, c) => s + Math.abs(v - main.colour[c]), 0) < 75);
      const soft = Buffer.alloc(n);
      for (const f of same) for (let i = 0; i < n; i++) soft[i] = Math.max(soft[i], Math.round(255 * f.a.soft[i]));
      return [soft];
    });
    return ground ?? null;
  }

  /** the vehicle in the box, and what is in the boxes of other vehicles right behind or beside it (W × H). Never throws. */
  async find(rgb: Buffer, W: number, H: number, box: PixelBox, others: PixelBox[] = []): Promise<Found> {
    const [car, more] = await this.run(rgb, W, H, async ({ ask, w, h, k }) => [await this.vehicle(ask, w, h, k, box), await this.others(ask, w, h, k, others)]);
    return { car: car ?? null, others: more ?? null };
  }

  /** loads the model for one photo; job gives soft masks of w × h (the size the model works at). [] = did not work */
  private async run(rgb: Buffer, W: number, H: number, job: (m: { ask: Ask; px: Buffer; w: number; h: number; k: number; sharp: Sharp }) => Promise<(Buffer | null)[]>): Promise<(Uint8Array | null)[]> {
    if (!this.available()) {
      if (!this.warned) this.log.warn('the EfficientSAM model is not downloaded (run: npm run photo-model): cars parked behind may stick to the vehicle');
      this.warned = true;
      return [];
    }
    const open: Session[] = [];
    try {
      const name = 'onnxruntime-node'; // in a variable: TypeScript does not need the package to compile
      const m = (await import(name)) as Ort & { default?: Ort };
      const ort = m.InferenceSession ? m : m.default!;
      const load = async (path: string) => {
        const s = await ort.InferenceSession.create(path, { executionProviders: ['cpu'], intraOpNumThreads: this.enhancer.threads, interOpNumThreads: 1, enableCpuMemArena: false, enableMemPattern: false });
        open.push(s);
        return s;
      };
      const sharp = (await this.enhancer.loadSharp())!;
      const k = Math.min(1, SIDE / Math.max(W, H));
      const w = Math.round(W * k);
      const h = Math.round(H * k);
      const px = await sharp(rgb, { raw: { width: W, height: H, channels: 3 } }).resize(w, h, { fit: 'fill' }).raw().toBuffer();
      const chw = new Float32Array(3 * w * h);
      for (let i = 0, n = w * h; i < n; i++) for (let c = 0; c < 3; c++) chw[c * n + i] = px[i * 3 + c] / 255;

      const enc = await load(ENCODER);
      const embedding = (await enc.run({ [enc.inputNames[0]]: new ort.Tensor('float32', chw, [1, 3, h, w]) }))[enc.outputNames[0]];
      await open.pop()!.release?.();
      const dec = await load(DECODER);
      const n = w * h;
      // a prompt = points with a label: 1 = on the object, 2 / 3 = the corners of a box. Three answers come back.
      const ask = async (prompt: Point[]): Promise<Answer[]> => {
        const out = await dec.run({
          image_embeddings: embedding,
          batched_point_coords: new ort.Tensor('float32', Float32Array.from(prompt.flatMap((p) => [p.x, p.y])), [1, 1, prompt.length, 2]),
          batched_point_labels: new ort.Tensor('float32', Float32Array.from(prompt.map((p) => p.label)), [1, 1, prompt.length]),
          orig_im_size: new ort.Tensor('int64', BigInt64Array.from([BigInt(h), BigInt(w)]), [2]),
        });
        const logits = out[dec.outputNames[0]].data;
        return Array.from(out[dec.outputNames[1]].data, (score, q) => {
          // soft around the edge, so it is smooth at the photo's own size
          const soft = new Float32Array(n);
          let area = 0;
          for (let i = 0; i < n; i++) {
            soft[i] = 1 / (1 + Math.exp(-Math.max(-12, Math.min(12, logits[q * n + i]))));
            if (soft[i] >= 0.5) area++;
          }
          return { soft, score, area };
        });
      };
      const out: (Uint8Array | null)[] = [];
      for (const soft of await job({ ask, px, w, h, k, sharp })) {
        const big = soft && (await sharp(soft, { raw: { width: w, height: h, channels: 1 } }).resize(W, H, { fit: 'fill', kernel: 'cubic' }).toColourspace('b-w').raw().toBuffer());
        out.push(big && big.length === W * H ? Uint8Array.from(big, (v) => (v >= 128 ? 1 : 0)) : null);
      }
      return out;
    } catch (e) {
      this.log.warn(`not used: ${(e as Error).message}`);
      return [];
    } finally {
      for (const s of open) await s.release?.().catch(() => undefined);
    }
  }

  /**
   * Other vehicles, each asked for by its box. The box often reaches a little into the vehicle for sale, and then the
   * answer may take a piece of that along; so it is asked for with a lower edge further up too, and the answer that fits its
   * box best counts.
   */
  private async others(ask: Ask, w: number, h: number, k: number, boxes: PixelBox[]): Promise<Buffer | null> {
    let all: Buffer | null = null;
    for (const b of boxes) {
      let best: Answer | null = null;
      let most = 0;
      for (const cut of [0, 0.15, 0.35]) {
        const [x0, y0, x1] = [b.x0 * k, b.y0 * k, b.x1 * k];
        const y1 = y0 + (b.y1 - b.y0) * k * (1 - cut);
        const frame = { x0, y0, x1, y1 };
        for (const a of await ask([...corners(frame), { x: (x0 + x1) / 2, y: y0 + (y1 - y0) * 0.45, label: 1 }])) {
          const fit = a.score >= 0.7 ? fits(a.soft, frame, w, h) : 0;
          if (fit >= 0.5 && fit * a.score > most) [best, most] = [a, fit * a.score];
        }
      }
      if (!best) continue;
      all ??= Buffer.alloc(w * h);
      for (let i = 0; i < all.length; i++) all[i] = Math.max(all[i], Math.round(255 * best.soft[i]));
    }
    return all;
  }

  private async vehicle(ask: Ask, w: number, h: number, k: number, box: PixelBox): Promise<Buffer | null> {
    const n = w * h;
    let frame = corners({ x0: box.x0 * k, y0: box.y0 * k, x1: box.x1 * k, y1: box.y1 * k });
    let first = await ask(frame);
    if (top(first).score < 0.8) return null;
    // the box may have been too large (it held a piece of another car): once more with the box of the vehicle's body
    const tight = bodyBox(top(first).soft, w, h);
    if (tight) {
      const again = await ask(corners(tight));
      if (top(again).score >= 0.8) {
        frame = corners(tight);
        first = again;
      }
    }
    // A car parked beside the vehicle can be inside its box as a whole, and then one of the answers takes it along. So
    // ask in three ways, the last two with points that all first answers have on the vehicle, and let them vote.
    const good = first.filter((a) => a.score >= 0.8);
    const points = inner(good, w, h);
    const all = points.length ? [...good, ...(await ask([...frame, ...points])), ...(await ask(points))].filter((a) => a.score >= 0.8) : good;
    const middle = all.map((a) => a.area).sort((a, b) => a - b)[Math.floor(all.length / 2)];
    const votes = all.filter((a) => a.area > middle * 0.6 && a.area < middle * 1.6); // not a single part, not the whole street
    const soft = Buffer.alloc(n);
    for (let i = 0; i < n; i++) {
      let sum = 0;
      for (const v of votes) sum += v.soft[i];
      soft[i] = Math.round((255 * sum) / votes.length);
    }
    return soft;
  }
}

type Point = { x: number; y: number; label: 1 | 2 | 3 };
type Ask = (prompt: Point[]) => Promise<Answer[]>;
type Sharp = NonNullable<Awaited<ReturnType<VehiclePhotoEnhancerService['loadSharp']>>>;
type Answer = { soft: Float32Array; score: number; area: number };

const corners = (b: PixelBox): Point[] => [{ x: b.x0, y: b.y0, label: 2 }, { x: b.x1, y: b.y1, label: 3 }];
const top = (a: Answer[]) => a.reduce((x, y) => (y.score > x.score ? y : x));

/** how well the box around an answer and the box it was asked with cover each other, 0 … 1 */
function fits(soft: Float32Array, b: PixelBox, w: number, h: number): number {
  let [x0, y0, x1, y1] = [w, h, -1, -1];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (soft[y * w + x] >= 0.5) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        y1 = y;
      }
  if (x1 < 0) return 0;
  const both = Math.max(0, Math.min(b.x1, x1) - Math.max(b.x0, x0)) * Math.max(0, Math.min(b.y1, y1) - Math.max(b.y0, y0));
  return both / ((b.x1 - b.x0) * (b.y1 - b.y0) + (x1 - x0) * (y1 - y0) - both);
}

/** the box around the largest part, without what is thinner than ~2.5 % of the width */
function bodyBox(soft: Float32Array, w: number, h: number): PixelBox | null {
  const r = Math.max(3, w * 0.012);
  const d = distInside(Uint8Array.from(soft, (v) => (v >= 0.5 ? 1 : 0)), w, h);
  const main = pieces(Uint8Array.from(d, (v) => (v > r ? 1 : 0)), w, h).list.sort((a, b) => b.area - a.area)[0];
  return main ? { x0: Math.max(0, main.x0 - r), y0: Math.max(0, main.y0 - r), x1: Math.min(w, main.x1 + 1 + r), y1: Math.min(h, main.y1 + 1 + r) } : null;
}

/** up to three points deep inside the largest area that every answer has, far from each other */
function inner(answers: Answer[], w: number, h: number): Point[] {
  const n = w * h;
  const common = new Uint8Array(n);
  for (let i = 0; i < n; i++) common[i] = answers.every((a) => a.soft[i] >= 0.5) ? 1 : 0;
  const { label, list } = pieces(common, w, h);
  const main = list.sort((a, b) => b.area - a.area)[0];
  if (!main) return [];
  const d = distInside(common, w, h);
  const width = main.x1 - main.x0 + 1;
  const out: Point[] = [];
  while (out.length < 3) {
    let best = -1;
    let most = width * 0.03;
    for (let i = 0; i < n; i++) {
      if (label[i] !== main.id || d[i] <= most) continue;
      const x = i % w;
      const y = Math.floor(i / w);
      if (out.some((p) => Math.hypot(p.x - x, p.y - y) < width * 0.22)) continue;
      most = d[i];
      best = i;
    }
    if (best < 0) break;
    out.push({ x: best % w, y: Math.floor(best / w), label: 1 });
  }
  return out;
}
