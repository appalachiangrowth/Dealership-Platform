import { Injectable, Logger } from '@nestjs/common';
import { VehiclePhotoEnhancerService } from './photo-enhancer.service.js';
import type { FineCutout } from './fine-cutout.service.js';
import type { PixelBox } from './vehicle-finder.service.js';

/**
 * THE MODELS OF OUR STUDIO ON A GPU: the same three models, running at Modal (gpu-cutout/modal_cutout.py) instead of on this
 * server's CPU. Only the masks come from there; everything else stays in own-studio.service.ts.
 *
 * backend/.env:  GPU_CUTOUT_URL=https://…modal.run   GPU_CUTOUT_KEY=…   Without the URL nothing changes: this server does it.
 * When the GPU does not answer in time or fails, own-studio.service.ts makes the photo again with this server's own models.
 */
const SIDE = 1024;
/** for one photo in all. A sleeping GPU has to start first; the own models still fit in Our Studio's time limit after it */
const PHOTO_MS = 28_000;
/** after this many failures in a row the GPU is left alone for a while, so photos don't wait for it each time */
const FAILS = 3;
const PAUSE_MS = 5 * 60_000;

/** the models, wherever they run. fine / box = what will be asked of this picture later: the GPU does it in the same go */
export type StudioModels = {
  mask(rgb: Buffer, w: number, h: number, next?: { fine?: boolean; box?: PixelBox }): Promise<Buffer | null>;
  find(rgb: Buffer, w: number, h: number, box: PixelBox): Promise<Uint8Array | null>;
  ground(rgb: Buffer, w: number, h: number, car: Buffer): Promise<Uint8Array | null>;
  open(): Promise<FineCutout | null>;
};

/** the GPU could not do it (not: "there is no vehicle in the photo") */
export class GpuCutoutError extends Error {
  constructor(
    message: string,
    readonly pause = false,
  ) {
    super(message);
  }
}

type Job = { model: 'isnet' | 'birefnet' } | { model: 'sam_vehicle'; box: number[] } | { model: 'sam_ground'; car: Buffer };
type Task = { job: Job; png: Buffer };
type Sharp = NonNullable<Awaited<ReturnType<VehiclePhotoEnhancerService['loadSharp']>>>;

@Injectable()
export class GpuCutoutService {
  private readonly log = new Logger('GpuCutout');
  private fails = 0;
  private pausedUntil = 0;
  private warned = false;

  constructor(private readonly enhancer: VehiclePhotoEnhancerService) {}

  /** the GPU's models for one photo; null = not set up, or left alone for now */
  start(): StudioModels | null {
    const url = this.url();
    if (!url || Date.now() < this.pausedUntil) return null;
    return new GpuModels(url, process.env.GPU_CUTOUT_KEY?.trim() || '', this.enhancer);
  }

  worked(ms: number) {
    this.fails = 0;
    this.log.log(`cut out on the GPU in ${(ms / 1000).toFixed(1)} s`);
  }

  failed(e: GpuCutoutError) {
    this.fails++;
    const pause = e.pause || this.fails >= FAILS;
    if (pause) {
      this.pausedUntil = Date.now() + PAUSE_MS;
      this.fails = 0;
    }
    this.log.warn(`GPU cut-out failed (${e.message}): this server's own models make the photo${pause ? `, and the next ones for ${PAUSE_MS / 60_000} minutes` : ''}`);
  }

  private url(): string {
    const v = process.env.GPU_CUTOUT_URL?.trim();
    if (!v) return '';
    try {
      const u = new URL(v);
      if (u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname))) return u.href;
    } catch {
      /* below */
    }
    if (!this.warned) this.log.warn('GPU_CUTOUT_URL is not a valid https address: the GPU is not used');
    this.warned = true;
    return '';
  }
}

class GpuModels implements StudioModels {
  private readonly until = Date.now() + PHOTO_MS;
  /** what came back before it was asked for */
  private readonly fine = new Map<Buffer, Buffer>();
  private readonly found = new Map<Buffer, Uint8Array | null>();

  constructor(
    private readonly url: string,
    private readonly key: string,
    private readonly enhancer: VehiclePhotoEnhancerService,
  ) {}

  async mask(rgb: Buffer, w: number, h: number, next: { fine?: boolean; box?: PixelBox } = {}): Promise<Buffer | null> {
    const tasks = [{ job: { model: 'isnet' }, png: await this.picture(rgb, w, h, SIDE, SIDE, 'lanczos3') } as Task];
    if (next.fine) tasks.push(await this.fineTask(rgb, w, h));
    if (next.box) tasks.push(await this.findTask(rgb, w, h, next.box));
    const [first, ...rest] = await this.send(tasks);
    if (next.fine) this.fine.set(rgb, await this.fineResult(rest.shift()!, w, h));
    if (next.box) this.found.set(rgb, await this.onOff(rest.shift()!, w, h));
    return first && this.back(first, w, h, 'lanczos3');
  }

  async find(rgb: Buffer, w: number, h: number, box: PixelBox): Promise<Uint8Array | null> {
    if (this.found.has(rgb)) return this.found.get(rgb)!;
    return this.onOff((await this.send([await this.findTask(rgb, w, h, box)]))[0], w, h);
  }

  async ground(rgb: Buffer, w: number, h: number, car: Buffer): Promise<Uint8Array | null> {
    const s = small(w, h);
    const png = await this.picture(rgb, w, h, s.w, s.h);
    return this.onOff((await this.send([{ job: { model: 'sam_ground', car: await this.picture(car, w, h, s.w, s.h) }, png }]))[0], w, h);
  }

  async open(): Promise<FineCutout> {
    return {
      close: async () => undefined,
      mask: async (rgb, w, h) => this.fine.get(rgb) ?? this.fineResult((await this.send([await this.fineTask(rgb, w, h)]))[0], w, h),
    };
  }

  /* the sizes and filters are the ones the models get on this server (photo-enhancer, fine-cutout, vehicle-finder) */

  private async fineTask(rgb: Buffer, w: number, h: number): Promise<Task> {
    return { job: { model: 'birefnet' }, png: await this.picture(rgb, w, h, SIDE, SIDE, 'cubic') };
  }

  private async findTask(rgb: Buffer, w: number, h: number, b: PixelBox): Promise<Task> {
    const s = small(w, h);
    return { job: { model: 'sam_vehicle', box: [b.x0, b.y0, b.x1, b.y1].map((v) => v * s.k) }, png: await this.picture(rgb, w, h, s.w, s.h) };
  }

  private async fineResult(mask: Buffer | null, w: number, h: number): Promise<Buffer> {
    if (!mask) throw new GpuCutoutError('no fine mask came back');
    return this.back(mask, w, h, 'cubic');
  }

  private async onOff(mask: Buffer | null, w: number, h: number): Promise<Uint8Array | null> {
    return mask && Uint8Array.from(await this.back(mask, w, h, 'cubic'), (v) => (v >= 128 ? 1 : 0));
  }

  private async sharp(): Promise<Sharp> {
    const s = await this.enhancer.loadSharp();
    if (!s) throw new Error('the "sharp" package is not installed on the server');
    return s;
  }

  /** raw pixels (3 or 1 channels) → PNG of tw × th */
  private async picture(raw: Buffer, w: number, h: number, tw: number, th: number, kernel?: 'cubic' | 'lanczos3'): Promise<Buffer> {
    const channels = raw.length === w * h ? 1 : 3;
    const img = (await this.sharp())(raw, { raw: { width: w, height: h, channels } }).resize(tw, th, { fit: 'fill', ...(kernel && { kernel }) });
    return (channels === 1 ? img.toColourspace('b-w') : img).png({ compressionLevel: 2 }).toBuffer();
  }

  /** a mask from the GPU → w × h bytes */
  private async back(png: Buffer, w: number, h: number, kernel: 'cubic' | 'lanczos3'): Promise<Buffer> {
    let m: Buffer;
    try {
      m = await (await this.sharp())(png).resize(w, h, { fit: 'fill', kernel }).toColourspace('b-w').raw().toBuffer();
    } catch (e) {
      throw new GpuCutoutError(`a broken mask came back: ${(e as Error).message}`);
    }
    if (m.length !== w * h) throw new GpuCutoutError('a mask of another size came back');
    return m;
  }

  /** one PNG mask per task, null = nothing found. Throws GpuCutoutError */
  private async send(tasks: Task[]): Promise<(Buffer | null)[]> {
    const left = this.until - Date.now();
    if (left <= 0) throw new GpuCutoutError(`no answer in ${PHOTO_MS / 1000} s`);
    const form = new FormData();
    const attach = (name: string, png: Buffer) => form.append(name, new Blob([new Uint8Array(png)], { type: 'image/png' }), `${name}.png`);
    const jobs = tasks.map(({ job, png }, i) => {
      attach(`p${i}`, png);
      if (job.model !== 'sam_ground') return { ...job, image: `p${i}` };
      attach(`c${i}`, job.car);
      return { model: job.model, image: `p${i}`, car: `c${i}` };
    });
    form.append('jobs', JSON.stringify(jobs));
    let body: { results?: { mask?: string | null }[] };
    try {
      const res = await fetch(this.url, { method: 'POST', body: form, headers: this.key ? { 'X-Cutout-Key': this.key } : {}, redirect: 'manual', signal: AbortSignal.timeout(left) });
      if (!res.ok) {
        const text = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160);
        // wrong key or address: trying again soon does not help
        throw new GpuCutoutError(`HTTP ${res.status} ${text}`.trim(), [401, 403, 404].includes(res.status));
      }
      body = (await res.json()) as typeof body;
    } catch (e) {
      if (e instanceof GpuCutoutError) throw e;
      const err = e as Error & { cause?: Error };
      throw new GpuCutoutError(err.name === 'TimeoutError' ? `no answer in ${PHOTO_MS / 1000} s` : err.cause?.message || err.message);
    }
    const r = body?.results;
    if (!Array.isArray(r) || r.length !== tasks.length || r.some((x) => !x || (x.mask !== null && typeof x.mask !== 'string'))) throw new GpuCutoutError('an unexpected answer came back');
    return r.map((x) => (x.mask ? Buffer.from(x.mask, 'base64') : null));
  }
}

/** the size EfficientSAM works at */
function small(w: number, h: number): { k: number; w: number; h: number } {
  const k = Math.min(1, SIDE / Math.max(w, h));
  return { k, w: Math.round(w * k), h: Math.round(h * k) };
}
