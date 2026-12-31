import { Injectable, Logger } from '@nestjs/common';
import { VehiclePhotoEnhancerService } from './photo-enhancer.service.js';
import type { FineCutout } from './fine-cutout.service.js';
import type { Found, PixelBox } from './vehicle-finder.service.js';

/**
 * THE MODELS OF OUR STUDIO ON A GPU: the same three models, running at Modal (gpu-cutout/modal_cutout.py) instead of on this
 * server's CPU. What is sent are small copies, only to look at (~1 MB per photo); what comes back are gray masks.
 * The vehicle's pixels never leave this server: own-studio.service.ts puts the masks on the photo itself.
 *
 * backend/.env:  GPU_CUTOUT_URL=https://…modal.run   GPU_CUTOUT_KEY=…   Without the URL nothing changes: this server does it.
 *                GPU_CUTOUT_TIMEOUT_MS=90000
 * When the GPU does not answer in time or fails, own-studio.service.ts makes the photo again with this server's own models.
 */
const SIDE = 1024;
/** GPU_CUTOUT_TIMEOUT_MS: for one photo in all. A sleeping GPU has to be found and started first */
const PHOTO_MS = 90_000;
/** not more: the portals wait 180 s for a photo (lib/backend-proxy.ts), and this server's own models must still fit in */
const PHOTO_MAX_MS = 120_000;
/** photos on their way to the GPU at the same time (all dealerships); the pixels of each need some 100 MB here */
const AT_ONCE = 2;
/** after this many failures in a row the GPU is left alone for a while, so photos don't wait for it each time */
const FAILS = 3;
const PAUSE_MS = 5 * 60_000;

/** Of the JPEG copies the models look at. Against lossless copies the outline moves by a fraction of a pixel, at a sixth of the
 * size. Only the ground around an open door is touchier: those photos are sent lossless. */
const QUALITY = 95;

/** the models, wherever they run. fine / box / others = what will be asked of this picture later: the GPU does it in the same go */
export type StudioModels = {
  mask(rgb: Buffer, w: number, h: number, next?: { fine?: boolean; box?: PixelBox; others?: PixelBox[] }): Promise<Buffer | null>;
  find(rgb: Buffer, w: number, h: number, box: PixelBox, others?: PixelBox[]): Promise<Found>;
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

type Job = { model: 'isnet' | 'birefnet' } | { model: 'sam_vehicle'; box: number[]; others: number[][] } | { model: 'sam_ground'; car: Buffer };
/** masks as PNG, null = nothing found */
type Answer = { mask: Buffer | null; others: Buffer | null };
type Task = { job: Job; picture: Buffer };
/** ms the GPU worked, ms in requests (with it), bytes */
type Use = { gpu: number; asked: number; sent: number; received: number };
type Sharp = NonNullable<Awaited<ReturnType<VehiclePhotoEnhancerService['loadSharp']>>>;

@Injectable()
export class GpuCutoutService {
  private readonly log = new Logger('GpuCutout');
  private fails = 0;
  private pausedUntil = 0;
  private warned = false;
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly enhancer: VehiclePhotoEnhancerService) {}

  /** The job with the GPU's models. null = not set up, left alone for now, or failed: this server has to do it. */
  async run<T>(job: (m: StudioModels) => Promise<T>): Promise<{ done: T } | null> {
    if (!this.ready()) return null;
    const t0 = Date.now();
    const until = t0 + photoMs();
    if (!(await this.turn(until))) {
      this.log.warn("other photos kept the GPU busy: this server's own models make the photo");
      return null;
    }
    try {
      if (!this.ready()) return null; // it failed for the photos before this one
      const wait = Date.now() - t0;
      const use: Use = { gpu: 0, asked: 0, sent: 0, received: 0 };
      const done = await job(new GpuModels(this.url(), process.env.GPU_CUTOUT_KEY?.trim() || '', this.enhancer, until, photoMs(), use));
      this.fails = 0;
      const ms = Date.now() - t0;
      const s = (v: number) => `${(Math.max(0, v) / 1000).toFixed(1)} s`;
      const mb = (v: number) => `${(v / 1048576).toFixed(1)} MB`;
      this.log.log(`cut out on the GPU in ${s(ms)} (GPU ${s(use.gpu)}, network and waiting ${s(use.asked - use.gpu + wait)}, this server ${s(ms - use.asked - wait)}; sent ${mb(use.sent)}, received ${mb(use.received)})`);
      return { done };
    } catch (e) {
      if (!(e instanceof GpuCutoutError)) throw e;
      this.failed(e);
      return null;
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }

  private ready(): boolean {
    return !!this.url() && Date.now() >= this.pausedUntil;
  }

  /** waits for one of the AT_ONCE places; false = none in time */
  private async turn(until: number): Promise<boolean> {
    while (this.active >= AT_ONCE) {
      const left = until - Date.now();
      if (left <= 0) return false;
      await new Promise<void>((resolve) => {
        const go = () => {
          clearTimeout(t);
          resolve();
        };
        const t = setTimeout(() => {
          const i = this.waiting.indexOf(go);
          if (i >= 0) this.waiting.splice(i, 1);
          resolve();
        }, left);
        this.waiting.push(go);
      });
    }
    this.active++;
    return true;
  }

  private failed(e: GpuCutoutError) {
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
  /** what came back before it was asked for */
  private readonly fine = new Map<Buffer, Buffer>();
  private readonly found = new Map<Buffer, Found>();

  constructor(
    private readonly url: string,
    private readonly key: string,
    private readonly enhancer: VehiclePhotoEnhancerService,
    private readonly until: number,
    private readonly limitMs: number,
    private readonly use: Use,
  ) {}

  async mask(rgb: Buffer, w: number, h: number, next: { fine?: boolean; box?: PixelBox; others?: PixelBox[] } = {}): Promise<Buffer | null> {
    const tasks = [{ job: { model: 'isnet' }, picture: await this.picture(rgb, w, h, SIDE, SIDE, 'lanczos3') } as Task];
    if (next.fine) tasks.push(await this.fineTask(rgb, w, h));
    if (next.box) tasks.push(await this.findTask(rgb, w, h, next.box, next.others));
    const [first, ...rest] = await this.send(tasks);
    if (next.fine) this.fine.set(rgb, await this.fineResult(rest.shift()!.mask, w, h));
    if (next.box) this.found.set(rgb, await this.foundResult(rest.shift()!, w, h));
    return first.mask && this.back(first.mask, w, h, 'lanczos3');
  }

  async find(rgb: Buffer, w: number, h: number, box: PixelBox, others?: PixelBox[]): Promise<Found> {
    return this.found.get(rgb) ?? this.foundResult((await this.send([await this.findTask(rgb, w, h, box, others)]))[0], w, h);
  }

  async ground(rgb: Buffer, w: number, h: number, car: Buffer): Promise<Uint8Array | null> {
    const s = small(w, h);
    const [picture, mask] = await Promise.all([this.picture(rgb, w, h, s.w, s.h, undefined, true), this.gray(car, w, h, s.w, s.h)]);
    return this.onOff((await this.send([{ job: { model: 'sam_ground', car: mask }, picture }]))[0].mask, w, h);
  }

  async open(): Promise<FineCutout> {
    return {
      close: async () => undefined,
      mask: async (rgb, w, h) => this.fine.get(rgb) ?? this.fineResult((await this.send([await this.fineTask(rgb, w, h, true)]))[0].mask, w, h), // only an open door comes here
    };
  }

  /* the sizes and filters are the ones the models get on this server (photo-enhancer, fine-cutout, vehicle-finder) */

  private async fineTask(rgb: Buffer, w: number, h: number, lossless = false): Promise<Task> {
    return { job: { model: 'birefnet' }, picture: await this.picture(rgb, w, h, SIDE, SIDE, 'cubic', lossless) };
  }

  private async findTask(rgb: Buffer, w: number, h: number, box: PixelBox, others: PixelBox[] = []): Promise<Task> {
    const s = small(w, h);
    const at = (b: PixelBox) => [b.x0, b.y0, b.x1, b.y1].map((v) => v * s.k);
    return { job: { model: 'sam_vehicle', box: at(box), others: others.map(at) }, picture: await this.picture(rgb, w, h, s.w, s.h) };
  }

  private async fineResult(mask: Buffer | null, w: number, h: number): Promise<Buffer> {
    if (!mask) throw new GpuCutoutError('no fine mask came back');
    return this.back(mask, w, h, 'cubic');
  }

  private async foundResult(a: Answer, w: number, h: number): Promise<Found> {
    return { car: await this.onOff(a.mask, w, h), others: await this.onOff(a.others, w, h) };
  }

  private async onOff(mask: Buffer | null, w: number, h: number): Promise<Uint8Array | null> {
    if (!mask) return null;
    const m = await this.back(mask, w, h, 'cubic');
    const out = new Uint8Array(m.length);
    for (let i = 0; i < out.length; i++) if (m[i] >= 128) out[i] = 1;
    return out;
  }

  private async sharp(): Promise<Sharp> {
    const s = await this.enhancer.loadSharp();
    if (!s) throw new Error('the "sharp" package is not installed on the server');
    return s;
  }

  /** RGB pixels → a copy of tw × th for the models to look at */
  private async picture(rgb: Buffer, w: number, h: number, tw: number, th: number, kernel?: 'cubic' | 'lanczos3', lossless = false): Promise<Buffer> {
    const img = (await this.sharp())(rgb, { raw: { width: w, height: h, channels: 3 } }).resize(tw, th, { fit: 'fill', ...(kernel && { kernel }) });
    if (lossless) return img.webp({ lossless: true, effort: 1 }).toBuffer();
    return img.jpeg({ quality: QUALITY, chromaSubsampling: '4:4:4' }).toBuffer();
  }

  /** a mask → PNG of tw × th */
  private async gray(mask: Buffer, w: number, h: number, tw: number, th: number): Promise<Buffer> {
    return (await this.sharp())(mask, { raw: { width: w, height: h, channels: 1 } }).resize(tw, th, { fit: 'fill' }).toColourspace('b-w').png({ compressionLevel: 6 }).toBuffer();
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

  /** one answer per task. Throws GpuCutoutError */
  private async send(tasks: Task[]): Promise<Answer[]> {
    const left = this.until - Date.now();
    const late = `no answer in ${Math.round(this.limitMs / 1000)} s`;
    if (left <= 0) throw new GpuCutoutError(late);
    const form = new FormData();
    const attach = (name: string, data: Buffer) => {
      form.append(name, new Blob([new Uint8Array(data)]), name); // the worker sees by itself which kind of picture it is
      this.use.sent += data.length;
    };
    const jobs = tasks.map(({ job, picture }, i) => {
      attach(`p${i}`, picture);
      if (job.model !== 'sam_ground') return { ...job, image: `p${i}` };
      attach(`c${i}`, job.car);
      return { model: job.model, image: `p${i}`, car: `c${i}` };
    });
    form.append('jobs', JSON.stringify(jobs));
    let body: { results?: { mask?: string | null; others?: string | null }[]; ms?: number };
    const t0 = Date.now();
    try {
      const res = await fetch(this.url, { method: 'POST', body: form, headers: this.key ? { 'X-Cutout-Key': this.key } : {}, redirect: 'manual', signal: AbortSignal.timeout(left) });
      if (!res.ok) {
        const text = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160);
        // wrong key or address: trying again soon does not help
        throw new GpuCutoutError(`HTTP ${res.status} ${text}`.trim(), [401, 403, 404].includes(res.status));
      }
      const text = await res.text();
      this.use.received += text.length;
      body = JSON.parse(text) as typeof body;
    } catch (e) {
      if (e instanceof GpuCutoutError) throw e;
      const err = e as Error & { cause?: Error };
      throw new GpuCutoutError(err.name === 'TimeoutError' ? late : err.cause?.message || err.message);
    }
    this.use.asked += Date.now() - t0;
    this.use.gpu += Number(body?.ms) || 0;
    const r = body?.results;
    if (!Array.isArray(r) || r.length !== tasks.length || r.some((x) => !x || (x.mask !== null && typeof x.mask !== 'string'))) throw new GpuCutoutError('an unexpected answer came back');
    const png = (v: unknown) => (typeof v === 'string' && v ? Buffer.from(v, 'base64') : null);
    return r.map((x) => ({ mask: png(x.mask), others: png(x.others) }));
  }
}

function photoMs(): number {
  const v = Number(process.env.GPU_CUTOUT_TIMEOUT_MS?.trim() || PHOTO_MS);
  return Number.isFinite(v) && v > 0 ? Math.min(PHOTO_MAX_MS, Math.max(5000, v)) : PHOTO_MS;
}

/** the size EfficientSAM works at */
function small(w: number, h: number): { k: number; w: number; h: number } {
  const k = Math.min(1, SIDE / Math.max(w, h));
  return { k, w: Math.round(w * k), h: Math.round(h * k) };
}
