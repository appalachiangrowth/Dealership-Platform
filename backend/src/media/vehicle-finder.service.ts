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

@Injectable()
export class VehicleFinderService {
  private readonly log = new Logger('VehicleFinder');
  private warned = false;

  constructor(private readonly enhancer: VehiclePhotoEnhancerService) {}

  available(): boolean {
    return existsSync(ENCODER) && existsSync(DECODER);
  }

  /** the object in the box, 1 / 0 per pixel (W × H); null = not available or not sure. Never throws. */
  async find(rgb: Buffer, W: number, H: number, box: PixelBox): Promise<Uint8Array | null> {
    if (!this.available()) {
      if (!this.warned) this.log.warn('the EfficientSAM model is not downloaded (run: npm run photo-model): cars parked behind may stick to the vehicle');
      this.warned = true;
      return null;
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
      const outline = async (b: PixelBox): Promise<Buffer | null> => {
        const out = await dec.run({
          image_embeddings: embedding,
          batched_point_coords: new ort.Tensor('float32', Float32Array.from([b.x0, b.y0, b.x1, b.y1]), [1, 1, 2, 2]),
          batched_point_labels: new ort.Tensor('float32', Float32Array.from([2, 3]), [1, 1, 2]), // 2 / 3 = the corners of a box
          orig_im_size: new ort.Tensor('int64', BigInt64Array.from([BigInt(h), BigInt(w)]), [2]),
        });
        const score = out[dec.outputNames[1]].data;
        let best = 0;
        for (let i = 1; i < score.length; i++) if (score[i] > score[best]) best = i;
        if (score[best] < 0.8) return null;
        const logits = out[dec.outputNames[0]].data;
        // soft around the edge, so it is smooth at the photo's own size
        const soft = Buffer.alloc(n);
        for (let i = 0; i < n; i++) soft[i] = Math.round(255 / (1 + Math.exp(-Math.max(-12, Math.min(12, logits[best * n + i])))));
        return soft;
      };
      let soft = await outline({ x0: box.x0 * k, y0: box.y0 * k, x1: box.x1 * k, y1: box.y1 * k });
      if (!soft) return null;
      // the box may have been too large (it held a piece of another car): once more with the box of the vehicle's body
      const tight = bodyBox(Uint8Array.from(soft, (v) => (v >= 128 ? 1 : 0)), w, h);
      if (tight) soft = (await outline(tight)) || soft;
      const big = await sharp(soft, { raw: { width: w, height: h, channels: 1 } }).resize(W, H, { fit: 'fill', kernel: 'cubic' }).toColourspace('b-w').raw().toBuffer();
      return big.length === W * H ? Uint8Array.from(big, (v) => (v >= 128 ? 1 : 0)) : null;
    } catch (e) {
      this.log.warn(`not used: ${(e as Error).message}`);
      return null;
    } finally {
      for (const s of open) await s.release?.().catch(() => undefined);
    }
  }
}

/** the box around the largest part, without what is thinner than ~2.5 % of the width */
function bodyBox(m: Uint8Array, w: number, h: number): PixelBox | null {
  const r = Math.max(3, w * 0.012);
  const d = distInside(m, w, h);
  const main = pieces(Uint8Array.from(d, (v) => (v > r ? 1 : 0)), w, h).list.sort((a, b) => b.area - a.area)[0];
  return main ? { x0: Math.max(0, main.x0 - r), y0: Math.max(0, main.y0 - r), x1: Math.min(w, main.x1 + 1 + r), y1: Math.min(h, main.y1 + 1 + r) } : null;
}
