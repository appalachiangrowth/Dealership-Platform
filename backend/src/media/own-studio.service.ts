import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { readFile } from 'fs/promises';
import { join } from 'path';
import { VehiclePhotoEnhancerService, dilate, distInside, fillHoles, groundLine, isExteriorShot, pieces, refineMask, subjectBox, type Piece } from './photo-enhancer.service.js';
import { VehicleFinderService } from './vehicle-finder.service.js';
import { FineCutoutService } from './fine-cutout.service.js';
import { GpuCutoutError, GpuCutoutService, type StudioModels } from './gpu-cutout.service.js';
import { PRESET_MAP } from './studio-backgrounds.js';
import { STAGES, planStage, stageEdge, stageTop, tiltStage, type Stage, type StageId, type Stand } from './studio-stages.js';

/**
 * OUR STUDIO: our own background replacement for vehicle photos, next to Photoroom (for comparing the two).
 * It uses the packages and the queue Photo Studio already has (photo-enhancer.service.ts); Photo Studio itself is not
 * changed. What is different here:
 *  0. THE FINE CUT-OUT (fine-cutout.service.ts, a newer model) gives the edge; see fineVehicle. Without it:
 *  1. CUT-OUT IN TWO LOOKS: the vehicle is found in the whole photo (or by the box the AI gave), then the model looks a
 *     second time at that part only. It gets far more pixels for mirrors, rails and tyres. vehicle-finder.service.ts says
 *     which car it is, so the roof of a car parked behind does not stick to it (see oneVehicle).
 *  2. NOTHING IS REPAINTED: inside its edge every pixel is the dealer's photo (no exposure curve, no AI drawing). Only the
 *     ~2 px edge band takes its colour from just inside, so no old sky or asphalt shows.
 *  3. GROUND SHADOW under the whole vehicle: dark below the sills, tight at the tyres, soft around, so it stands on the
 *     floor. A bumper corner hangs above the floor, so the shadow runs below it, not beside it.
 *  4. FRAMING: the vehicle fills the picture and is not made smaller than in the photo. A side that was cut off by the
 *     photo's edge stays at the picture's edge.
 * The models run on a GPU when GPU_CUTOUT_URL is set (gpu-cutout.service.ts), else, or when that fails, on this server.
 * An OPEN DOOR photographed from outside is different: see cutDoor.
 * Backgrounds: hall and stage = a picture with a stage the vehicle stands on (studio-stages.ts); plain = white studio.
 */
export const OWN_STUDIO_MODES = ['hall', 'stage', 'plain'] as const;
export type OwnStudioMode = (typeof OWN_STUDIO_MODES)[number];
export type OwnStudioResult = { ok: true; buffer: Buffer; ext: 'jpeg'; mime: 'image/jpeg'; width: number; height: number; ms: number } | { ok: false; reason: string };
/** the vehicle's place in the photo, 0 … 1 */
export type VehicleBox = { x0: number; y0: number; x1: number; y1: number };

/** an open door: the photo (w × h) and what stays of it; the rest is ground */
type Door = { rgb: Buffer; keep: Buffer; w: number; h: number };
/** zoom = how much the photo was enlarged */
type Cut = { zoom: number; rgba: Buffer; bw: number; bh: number; cutLeft: boolean; cutRight: boolean; cutBottom: boolean };
type Sharp = NonNullable<Awaited<ReturnType<VehiclePhotoEnhancerService['loadSharp']>>>;

/** exact tenant ids of the dealerships that have Our Studio. Photoroom has its own list (photoroom.service.ts) */
export const OWN_STUDIO_TENANTS: ReadonlySet<string> = new Set(['blue-motors', 'happy-motors', 'peerless-auto-sales']);

const WORK_MAX = 2400;
const WORK_MIN = 1400;
const OUT_MIN = 1600;
/** a small photo is not blown up more than this: the picture gets smaller instead, the vehicle still fills it */
const MAX_ZOOM = 2;
const OUT_SMALL = 1024;
const OUT_MAX = 2400;
const CACHE = 12;
const TIMEOUT_MS = 120_000;
/** a vehicle that fills less than this of the photo's width gets a look of its own by the fine cut-out */
const ZOOM_BELOW = 0.62;
const STAGE_FILES = join(process.cwd(), 'assets', 'studio-stages');
/** the white studio */
const PLAIN = { id: 'cyclorama', ground: 0.865, maxW: 0.9, maxH: 0.72, reflection: 0.07, shadow: 0.66 };

@Injectable()
export class OwnStudioService {
  private readonly log = new Logger('OwnStudio');
  /** cut-outs, so the other background is quick */
  private readonly cache = new Map<string, Cut>();
  private readonly doors = new Map<string, Door>();

  constructor(
    private readonly enhancer: VehiclePhotoEnhancerService,
    private readonly finder: VehicleFinderService,
    private readonly fine: FineCutoutService,
    private readonly gpu: GpuCutoutService,
  ) {}

  /** one of the dealerships that have Our Studio */
  allowed(tenantId: string): boolean {
    return OWN_STUDIO_TENANTS.has(tenantId);
  }

  /** others = other vehicles that touch this one in the photo. Never throws: { ok: false, reason } and the photo stays as it is. */
  async replaceBackground(photo: Buffer, mode: OwnStudioMode = 'hall', box?: VehicleBox | null, openDoor = false, others: VehicleBox[] = []): Promise<OwnStudioResult> {
    const t0 = Date.now();
    try {
      const st = await this.enhancer.status();
      if (!st.available) return { ok: false, reason: `Our Studio is not ready on this server: ${st.reason}` };
      const key = createHash('sha1').update(photo).update(JSON.stringify([box || '', others])).digest('hex');
      if (openDoor) {
        let door = this.doors.get(key);
        if (!door) {
          const r = await this.withModels((m) => this.cutDoor(m, photo));
          if (!r.ok) return r;
          door = r.door;
          this.doors.set(key, door);
          while (this.doors.size > CACHE / 3) this.doors.delete(this.doors.keys().next().value as string);
        }
        const out = await this.composeDoor(door, mode);
        return { ok: true, ext: 'jpeg', mime: 'image/jpeg', ms: Date.now() - t0, ...out };
      }
      let cut = this.cache.get(key);
      if (!cut) {
        const r = await this.withModels((m) => this.cutOut(m, photo, box || null, others));
        if (!r.ok) return r;
        cut = r.cut;
        this.cache.set(key, cut);
        while (this.cache.size > CACHE) this.cache.delete(this.cache.keys().next().value as string);
      }
      const out = mode === 'plain' ? await this.compose(cut) : await this.composeStage(cut, mode);
      return { ok: true, ext: 'jpeg', mime: 'image/jpeg', ms: Date.now() - t0, ...out };
    } catch (e) {
      return { ok: false, reason: (e as Error).message || 'Our Studio could not make this picture' };
    }
  }

  /**
   * The job with the GPU's models; when they fail, from the start with this server's own. Only those go through the queue
   * (one photo at a time): a photo that waits for the GPU does not hold up the other dealerships.
   */
  private async withModels<T>(job: (m: StudioModels) => Promise<T>): Promise<T | { ok: false; reason: string }> {
    const gpu = await this.gpu.run(job);
    if (gpu) return gpu.done;
    const own: StudioModels = {
      mask: (rgb, w, h) => this.enhancer.predictMask(rgb, w, h),
      find: (rgb, w, h, box, others) => this.finder.find(rgb, w, h, box, others),
      ground: (rgb, w, h, car) => this.finder.ground(rgb, w, h, car),
      open: () => this.fine.open(),
    };
    return this.enhancer.exclusive(() => job(own), TIMEOUT_MS);
  }

  private async cutOut(models: StudioModels, photo: Buffer, hint: VehicleBox | null, others: VehicleBox[] = []): Promise<{ ok: true; cut: Cut } | { ok: false; reason: string }> {
    const sharp = (await this.enhancer.loadSharp()) as Sharp;
    const meta = await sharp(photo, { failOn: 'none' }).metadata();
    const long = Math.max(meta.width || 0, meta.height || 0);
    // a small photo is enlarged first: thin parts and the edge are found better
    const size = Math.max(WORK_MIN, Math.min(WORK_MAX, long));
    const work = await sharp(photo, { failOn: 'none' })
      .rotate()
      .resize(size, size, { fit: 'inside', kernel: 'lanczos3' })
      .removeAlpha()
      .toColourspace('srgb')
      .raw()
      .toBuffer({ resolveWithObject: true });
    const { width: W, height: H, channels } = work.info;
    const rgb = work.data;
    if (channels !== 3) return { ok: false, reason: 'unsupported color format' };
    if (Math.min(meta.width || 0, meta.height || 0) < 200) return { ok: false, reason: 'the photo is too small' };
    const none = { ok: false as const, reason: 'no whole vehicle was found in the photo' };

    // first look: where is the vehicle?
    const raw1 = await models.mask(rgb, W, H, { fine: true });
    if (!raw1) return none;
    if (hint) {
      // the AI's box only counts when the model sees a vehicle in it too
      const b = grow(hint, W, H, 0.05);
      let inside = 0;
      for (let y = b.y0; y < b.y1; y++) for (let x = b.x0; x < b.x1; x++) if (raw1[y * W + x] >= 128) inside++;
      if (inside > (b.x1 - b.x0) * (b.y1 - b.y0) * 0.3) keepBox(raw1, W, H, b);
    }
    const m1 = await refineMask(sharp, raw1, W, H);
    const b1 = m1 && subjectBox(m1.alpha, W, H);
    if (!m1 || !b1) return none;
    const why = isExteriorShot(b1, W, H);
    if (why) return { ok: false, reason: why };

    // second look, at the vehicle only
    const first = { x0: b1.x0 / W, y0: b1.y0 / H, x1: (b1.x1 + 1) / W, y1: (b1.y1 + 1) / H };
    const c = grow(first, W, H, 0.08);
    // the first look may have only a part of it (the cab of a dump truck, nothing of a ladder rack); the AI's box has all
    if (hint) {
      const g = grow(hint, W, H, 0.03);
      c.x0 = Math.min(c.x0, g.x0);
      c.y0 = Math.min(c.y0, g.y0);
      c.x1 = Math.max(c.x1, g.x1);
      c.y1 = Math.max(c.y1, g.y1);
    }
    const cw = c.x1 - c.x0;
    const ch = c.y1 - c.y0;
    let raw = raw1;
    let m = m1;
    const at = (b: Buffer | Uint8Array, to: Buffer | Uint8Array) => {
      for (let y = 0; y < ch; y++) to.set(b.subarray(y * cw, (y + 1) * cw), (c.y0 + y) * W + c.x0);
      return to;
    };
    {
      const part = await sharp(rgb, { raw: { width: W, height: H, channels: 3 } }).extract({ left: c.x0, top: c.y0, width: cw, height: ch }).raw().toBuffer();
      const near = hint ? grow(hint, W, H, 0.01) : b1;
      const box = { x0: Math.max(0, near.x0 - c.x0), y0: Math.max(0, near.y0 - c.y0), x1: Math.min(cw, near.x1 - c.x0), y1: Math.min(ch, near.y1 - c.y0) };
      const beside = nextTo(others, box, c, W, H);
      const p2 = await models.mask(part, cw, ch, { fine: cw < W * ZOOM_BELOW, box, others: beside });
      if (p2) {
        const seen = await models.find(part, cw, ch, box, beside);
        // other vehicles that stick to this one: out of all masks
        const found = seen.car && without(seen.car, seen.others, cw, ch);
        const clean = without(p2, seen.others, cw, ch);
        if (clean !== p2) p2.set(clean);
        const fine = await this.fineMask(models, sharp, rgb, W, H, c, part, found, p2, seen.others, hint && { x0: hint.x0 * W - c.x0, y0: hint.y0 * H - c.y0, x1: hint.x1 * W - c.x0, y1: hint.y1 * H - c.y0 });
        const one = fine?.mask || (found && (await oneVehicle(sharp, p2, found, cw, ch)));
        const raw2 = at(one || p2, Buffer.alloc(W * H)) as Buffer;
        const m2 = one ? outline(raw2, W, H) : await refineMask(sharp, raw2, W, H);
        // the two looks must agree on the vehicle, or the second one is not used (one that fills the AI's box needs no first look)
        if (m2 && (fine?.sure || overlap(m1.alpha, m2.alpha) > (one ? 0.6 : 0.85))) {
          raw = raw2;
          m = m2;
        }
      }
    }

    const hard = softEdge(raw, m.alpha, m.dist, W, H);
    // the model works in 1024 × 1024 steps: they are smoothed along the edge
    const smooth = await sharp(hard, { raw: { width: W, height: H, channels: 1 } }).blur(1).toColourspace('b-w').raw().toBuffer();
    const alpha = smooth.length === hard.length ? smooth : hard;
    for (let i = 0; i < alpha.length; i++) alpha[i] = m.dist[i] > 5 ? 255 : Math.max(0, Math.min(255, Math.round((alpha[i] - 40) * 1.19)));
    const box = subjectBox(alpha, W, H);
    if (!box) return none;
    const clean = await edgeColour(sharp, rgb, alpha, W, H);
    const bw = box.x1 - box.x0 + 1;
    const bh = box.y1 - box.y0 + 1;
    const rgba = Buffer.alloc(bw * bh * 4);
    for (let y = 0; y < bh; y++)
      for (let x = 0; x < bw; x++) {
        const i = (box.y0 + y) * W + box.x0 + x;
        const o = (y * bw + x) * 4;
        rgba[o] = clean[i * 3];
        rgba[o + 1] = clean[i * 3 + 1];
        rgba[o + 2] = clean[i * 3 + 2];
        rgba[o + 3] = alpha[i];
      }
    // really cut off by the photo's edge: a good part of that side touches it (not just a tyre or a bumper corner)
    const e = Math.max(4, Math.round(W * 0.008));
    const edge = (len: number, at: (n: number) => number) => {
      let t = 0;
      for (let q = 0; q < len; q++) if (rgba[at(q) * 4 + 3] >= 128) t++;
      return t / len;
    };
    return {
      ok: true,
      cut: {
        zoom: Math.max(1, size / Math.max(1, long)),
        rgba,
        bw,
        bh,
        cutLeft: box.x0 <= e && edge(bh, (y) => y * bw + 5) > 0.15,
        cutRight: box.x1 >= W - 1 - e && edge(bh, (y) => y * bw + bw - 6) > 0.15,
        cutBottom: box.y1 >= H - 1 - e && edge(bw, (x) => (bh - 6) * bw + x) > 0.3,
      },
    };
  }

  /** the vehicle's part of the photo (c, part) cut out by the fine model, corrected by the other two; null = use those alone */
  private async fineMask(models: StudioModels, sharp: Sharp, rgb: Buffer, W: number, H: number, c: { x0: number; y0: number; x1: number; y1: number }, part: Buffer, found: Uint8Array | null, raw: Buffer, others: Uint8Array | null, box: Box | null): Promise<{ mask: Buffer; sure: boolean } | null> {
    const cutter = await models.open();
    if (!cutter) return null;
    try {
      const cw = c.x1 - c.x0;
      const ch = c.y1 - c.y0;
      const whole = await cutter.mask(rgb, W, H);
      const fine = Buffer.alloc(cw * ch);
      for (let y = 0; y < ch; y++) whole.copy(fine, y * cw, (c.y0 + y) * W + c.x0, (c.y0 + y) * W + c.x1);
      const zoom = cw < W * ZOOM_BELOW ? await cutter.mask(part, cw, ch) : null;
      const own = without(fine, others, cw, ch);
      const near = zoom && without(zoom, others, cw, ch);
      // the fine cut-out shows the vehicle as large as the AI's box, and the finder only a part of it: the finder is left out
      const sure = !!box && fills(own, box, cw, ch);
      const part1 = sure && (!found || !fills(Buffer.from(found.map((v) => v * 255)), box, cw, ch));
      // (also when the two don't show the same: then the finder has something else)
      const mask =
        (part1 ? null : await fineVehicle(sharp, part, own, near, found, raw, box, cw, ch, sure)) ||
        (sure ? await fineVehicle(sharp, part, own, near && overlap(own, near) > 0.9 ? near : null, null, raw, box, cw, ch, sure) : null);
      return mask && { mask, sure };
    } catch (e) {
      if (e instanceof GpuCutoutError) throw e;
      this.log.warn(`fine cut-out not used: ${(e as Error).message}`);
      return null;
    } finally {
      await cutter.close();
    }
  }

  /**
   * An open door photographed from outside: there is no whole vehicle to put on a stage. The photo stays as it is, framing
   * too; only the ground is cut out. The edge comes from the fine cut-out, WHAT is ground from the finder.
   */
  private async cutDoor(models: StudioModels, photo: Buffer): Promise<{ ok: true; door: Door } | { ok: false; reason: string }> {
    const sharp = (await this.enhancer.loadSharp()) as Sharp;
    const { data: rgb, info } = await sharp(photo, { failOn: 'none' }).rotate().resize(OUT_MAX, OUT_MAX, { fit: 'inside', withoutEnlargement: true }).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
    const { width: w, height: h, channels } = info;
    if (channels !== 3) return { ok: false, reason: 'unsupported color format' };
    if (Math.min(w, h) < 200) return { ok: false, reason: 'the photo is too small' };
    const cutter = await models.open();
    if (!cutter) return { ok: false, reason: 'The server has not enough free memory for a door photo now. Try again later' };
    let car: Buffer;
    try {
      car = await cutter.mask(rgb, w, h);
    } finally {
      await cutter.close();
    }
    const ground = await models.ground(rgb, w, h, car);
    if (!ground) return { ok: false, reason: 'the ground around the door was not found in the photo' };
    const n = w * h;
    const r = Math.max(4, Math.round(w * 0.012));
    const near = dilate(ground, w, h, r);
    // up to r beyond the finder's ground the fine cut-out decides; small specks in the ground belong to it
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = near[i] && car[i] < 128 ? 1 : 0;
    const deep = distInside(ground, w, h);
    for (let i = 0; i < n; i++) if (deep[i] > r * 2 && car[i] < 200) out[i] = 1;
    const ps = pieces(out, w, h);
    const all = ps.list.reduce((s, p) => s + p.area, 0);
    if (all < n * 0.04) return { ok: false, reason: 'too little ground is visible around the door' };
    const large = new Set(ps.list.filter((p) => p.area > n * 0.002).map((p) => p.id));
    let floor: Uint8Array = Uint8Array.from(ps.label, (v) => (v >= 0 && large.has(v) ? 1 : 0));
    floor = fillHoles(floor, w, h, n * 0.004);
    const hard = Buffer.from(floor.map((v) => (v ? 0 : 255)));
    const smooth = await sharp(hard, { raw: { width: w, height: h, channels: 1 } }).blur(Math.max(0.8, w * 0.0009)).toColourspace('b-w').raw().toBuffer();
    // the ~1 px next to the ground still has its colour: the edge moves a little inwards
    const keep = Buffer.from(smooth.map((v) => Math.max(0, Math.min(255, Math.round((v - 110) * 1.9)))));
    return { ok: true, door: { rgb: await edgeColour(sharp, rgb, keep, w, h), keep, w, h } };
  }

  /** new floor in the place of the ground: the top of the stage (or the white studio's floor), seen from close by */
  private async composeDoor(d: Door, mode: OwnStudioMode): Promise<{ buffer: Buffer; width: number; height: number }> {
    const sharp = (await this.enhancer.loadSharp()) as Sharp;
    const { w, h, keep } = d;
    const s = mode === 'plain' ? null : STAGES[mode];
    const floor = s
      ? await sharp(await readFile(join(STAGE_FILES, s.file))).extract({ left: s.close.x, top: s.close.y, width: s.close.w, height: s.close.h }).resize(w, h, { fit: 'fill', kernel: 'cubic' }).blur(w * 0.014).removeAlpha().toColourspace('srgb').raw().toBuffer()
      : Buffer.alloc(w * h * 3, 236);
    const colour = s ? s.shadow.colour : [20, 22, 26];
    // the vehicle's shadow on it: soft and wide, dark right below the sill and the door
    const soft = (px: number) => sharp(keep, { raw: { width: w, height: h, channels: 1 } }).blur(px).toColourspace('b-w').raw().toBuffer();
    const [wide, tight] = [await soft(w * 0.035), await soft(w * 0.008)];
    const down = Math.round(h * 0.012);
    const out = Buffer.alloc(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      const up = i - down * w < 0 ? i : i - down * w;
      const dark = 1 - (1 - 0.6 * (wide[up] / 255)) * (1 - 0.55 * (tight[up] / 255));
      const a = keep[i] / 255;
      for (let c = 0; c < 3; c++) {
        const f = floor[i * 3 + c] + (colour[c] - floor[i * 3 + c]) * dark;
        out[i * 3 + c] = Math.round(f + (d.rgb[i * 3 + c] - f) * a);
      }
    }
    const buffer = await sharp(out, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 93, mozjpeg: true, chromaSubsampling: '4:4:4' }).toBuffer();
    return { buffer, width: w, height: h };
  }

  /**
   * Seen from the side by a camera that stood high and not quite square to the vehicle, one end lies much lower in the
   * photo: on a level stage it seems to tip over. The whole vehicle is turned a few degrees back (never bent).
   */
  private async levelled(c: Cut): Promise<Cut> {
    if (c.cutLeft || c.cutRight || c.cutBottom) return c;
    const sharp = (await this.enhancer.loadSharp()) as Sharp;
    const w = 600;
    const h = Math.max(1, Math.round((c.bh / c.bw) * w));
    const small = await sharp(c.rgba, { raw: { width: c.bw, height: c.bh, channels: 4 } }).resize(w, h, { fit: 'fill' }).raw().toBuffer();
    const stand = standing(small, w, h);
    const side = c.bw / c.bh < 1.9 ? 0 : sideSlope(stand.line, c.bw / c.bh);
    const angle = Math.abs(side) >= LEVEL_FROM ? Math.sign(side) * Math.min(LEVEL_MAX, Math.abs(side) * LEVEL_PART) : cornerSlope(stand, w, h);
    if (!angle) return c;
    const picture = sharp(c.rgba, { raw: { width: c.bw, height: c.bh, channels: 4 } }) as unknown as { rotate(degrees: number, o: { background: { r: number; g: number; b: number; alpha: number } }): ReturnType<Sharp> };
    const turned = await picture
      .rotate(-angle, { background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const { width: W, height: H } = turned.info;
    let [x0, y0, x1, y1] = [W, H, -1, -1];
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++)
        if (turned.data[(y * W + x) * 4 + 3] > 8) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          y1 = y;
        }
    if (x1 <= x0 || y1 <= y0) return c;
    const [bw, bh] = [x1 - x0 + 1, y1 - y0 + 1];
    const rgba = await sharp(turned.data, { raw: { width: W, height: H, channels: 4 } }).extract({ left: x0, top: y0, width: bw, height: bh }).raw().toBuffer();
    return { ...c, rgba, bw, bh };
  }

  /** the vehicle on a stage. The background keeps its own shape (not 4:3) */
  private async composeStage(cut: Cut, id: StageId): Promise<{ buffer: Buffer; width: number; height: number }> {
    const c = await this.levelled(cut);
    const sharp = (await this.enhancer.loadSharp()) as Sharp;
    const s: Stage = STAGES[id];
    // how it stands, read from a small copy
    const tw = 600;
    const th = Math.max(1, Math.round((c.bh / c.bw) * tw));
    const small = await sharp(c.rgba, { raw: { width: c.bw, height: c.bh, channels: 4 } }).resize(tw, th, { fit: 'fill' }).raw().toBuffer();
    const { line, floor } = standing(small, tw, th);
    const p = planStage(s, { ratio: c.bw / c.bh, line, level: floor.level });

    // a side the photo cut off lies at the picture's edge: the background is cut there too
    let part = { x: 0, y: 0, w: s.W, h: s.H };
    if (c.cutBottom) {
      const h = p.top + p.h;
      const w = Math.min(s.W, Math.max((h * s.W) / s.H, p.w));
      part = { x: Math.max(0, Math.min(s.W - w, p.left + p.w / 2 - w / 2)), y: 0, w, h };
    }
    if (c.cutLeft || c.cutRight) {
      const wide = Math.min(s.W, Math.max(s.W * 0.86, p.w * 1.08));
      const x0 = c.cutLeft ? p.left : Math.max(part.x, 0, p.left + p.w - wide);
      const x1 = c.cutRight ? p.left + p.w : Math.min(part.x + part.w, p.left + wide);
      const h = Math.min(part.h, ((x1 - x0) * s.H) / s.W);
      part = { x: x0, y: c.cutBottom ? part.h - h : (p.top + p.h) * (1 - h / s.H), w: x1 - x0, h };
      if (part.y > p.top - s.H * 0.04) part = { ...part, h: part.h + part.y - Math.max(0, p.top - s.H * 0.04), y: Math.max(0, p.top - s.H * 0.04) };
    }

    // k = pixels per pixel of the background file: the vehicle keeps its own size when the picture can be that big
    const k = Math.max(1, Math.min(OUT_MAX / part.w, c.bw / c.zoom / p.w));
    const OW = Math.round(s.W * k);
    const OH = Math.round(s.H * k);
    const sw = Math.max(1, Math.round(p.w * k));
    const sh = Math.max(1, Math.round(p.h * k));
    const left = Math.round(p.left * k);
    const top = Math.round(p.top * k);
    const back = await sharp(await readFile(join(STAGE_FILES, s.file))).resize(OW, OH, { fit: 'fill', kernel: 'lanczos3' }).removeAlpha().toColourspace('srgb').raw().toBuffer();
    const scene = tiltStage(s, p, back, OW, OH, k);

    const car = await sharp(c.rgba, { raw: { width: c.bw, height: c.bh, channels: 4 } }).resize(sw, sh, { fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer();
    const g = enlarged(floor, tw, th, car, sw, sh);
    if (!c.cutBottom) {
      if (s.floor) await floorGlow(sharp, scene, car, sw, sh, left, OW, OH, (x) => (stageEdge(s, p, x / k) + s.side) * k, s.floor);
      // shadow and reflection end at the stage's edge
      const lines = await lightLines(sharp, scene, OW, OH, s);
      const onStage = (x: number) => stageTop(s, p, x / k) * k;
      await stageReflection(sharp, scene, car, g, sw, sh, left, top, OW, OH, onStage, s, lines);
      await stageShadow(sharp, scene, g, sw, sh, left, top, OW, OH, onStage, s, lines);
    }
    const all = await sharp(scene, { raw: { width: OW, height: OH, channels: 3 } })
      .composite([{ input: await sharp(car, { raw: { width: sw, height: sh, channels: 4 } }).png({ compressionLevel: 1 }).toBuffer(), left, top }])
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const x = Math.max(0, Math.min(OW - 1, Math.round(part.x * k)));
    const y = Math.max(0, Math.min(OH - 1, Math.round(part.y * k)));
    const width = Math.min(OW - x, Math.round(part.w * k));
    const height = Math.min(OH - y, Math.round(part.h * k));
    const buffer = await sharp(all.data, { raw: { width: OW, height: OH, channels: all.info.channels } })
      .extract({ left: x, top: y, width, height })
      .jpeg({ quality: 93, mozjpeg: true, chromaSubsampling: '4:4:4' })
      .toBuffer();
    return { buffer, width, height };
  }

  /** the vehicle in the white studio, 4:3 */
  private async compose(cut: Cut): Promise<{ buffer: Buffer; width: number; height: number }> {
    const c = await this.levelled(cut);
    const sharp = (await this.enhancer.loadSharp()) as Sharp;
    const L = PLAIN;
    const aspect = 4 / 3;
    // a picture big enough that the vehicle keeps its own size
    const maxW = c.cutLeft && c.cutRight ? 1 : L.maxW;
    const fit = (w: number) => Math.min((w * maxW) / c.bw, ((w / aspect) * L.maxH) / c.bh);
    const OW = Math.round(Math.min(OUT_MAX, Math.max(OUT_SMALL, Math.min(OUT_MIN, MAX_ZOOM / fit(1) / c.zoom), 1 / fit(1) / c.zoom)));
    const OH = Math.round(OW / aspect);
    const k = fit(OW);
    const sw = Math.max(1, Math.round(c.bw * k));
    const sh = Math.max(1, Math.round(c.bh * k));
    const groundY = c.cutBottom ? OH : Math.round(OH * L.ground);
    const top = groundY - sh;
    const left = c.cutLeft && !c.cutRight ? 0 : c.cutRight && !c.cutLeft ? OW - sw : Math.round((OW - sw) / 2);

    const car = await sharp(c.rgba, { raw: { width: c.bw, height: c.bh, channels: 4 } }).resize(sw, sh, { fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer();
    const flat = floorLine(car, sw, sh);
    const pw = 600;
    const ph = Math.max(1, Math.round((sh / sw) * pw));
    const small = await sharp(car, { raw: { width: sw, height: sh, channels: 4 } }).resize(pw, ph, { fit: 'fill' }).raw().toBuffer();
    const floor = enlarged(standing(small, pw, ph).floor, pw, ph, car, sw, sh);
    // straight from the front or the back the floor is level, below a bumper at the corner it is lower; else the line through the tyres
    const g = floor.level || floor.corner ? floor : { ...flat, low: floor.low };
    const layers: Record<string, unknown>[] = [];
    if (!c.cutBottom) {
      const rh = Math.min(OH - groundY, Math.round(sh * 0.4));
      if (L.reflection > 0 && rh > 2) layers.push({ input: await reflection(sharp, car, g, sw, sh, rh, L.reflection), left, top });
      layers.push({ input: await shadow(sharp, g, sw, sh, left, top, OW, OH, L.shadow), left: 0, top: 0 });
    }
    layers.push({ input: await sharp(car, { raw: { width: sw, height: sh, channels: 4 } }).png({ compressionLevel: 1 }).toBuffer(), left, top });
    const buffer = await sharp(await this.enhancer.sceneRaw(PRESET_MAP.get(L.id)!, OW, OH))
      .composite(layers)
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 93, mozjpeg: true, chromaSubsampling: '4:4:4' })
      .toBuffer();
    return { buffer, width: OW, height: OH };
  }
}

/* ---------------- cut-out ---------------- */

/** a 0 … 1 box, larger by m of its size on every side, in whole pixels (x1 / y1 are outside) */
function grow(b: VehicleBox, W: number, H: number, m: number) {
  const dx = (b.x1 - b.x0) * m;
  const dy = (b.y1 - b.y0) * m;
  return {
    x0: Math.max(0, Math.floor((b.x0 - dx) * W)),
    y0: Math.max(0, Math.floor((b.y0 - dy) * H)),
    x1: Math.min(W, Math.ceil((b.x1 + dx) * W)),
    y1: Math.min(H, Math.ceil((b.y1 + dy) * H)),
  };
}

function keepBox(m: Buffer, W: number, H: number, b: { x0: number; y0: number; x1: number; y1: number }) {
  for (let y = 0; y < H; y++) {
    if (y < b.y0 || y >= b.y1) m.fill(0, y * W, (y + 1) * W);
    else {
      m.fill(0, y * W, y * W + b.x0);
      m.fill(0, y * W + b.x1, (y + 1) * W);
    }
  }
}

/** the boxes of other vehicles that reach the vehicle's own box, in the pixels of the part c */
function nextTo(others: VehicleBox[], box: { x0: number; y0: number; x1: number; y1: number }, c: { x0: number; y0: number; x1: number; y1: number }, W: number, H: number) {
  const [w, h] = [box.x1 - box.x0, box.y1 - box.y0];
  return others
    .map((o) => ({ x0: Math.max(0, o.x0 * W - c.x0), y0: Math.max(0, o.y0 * H - c.y0), x1: Math.min(c.x1 - c.x0, o.x1 * W - c.x0), y1: Math.min(c.y1 - c.y0, o.y1 * H - c.y0) }))
    .filter((o) => {
      if (o.x1 - o.x0 < w * 0.02 || o.y1 - o.y0 < h * 0.02) return false;
      const x = Math.min(o.x1, box.x1) - Math.max(o.x0, box.x0);
      const y = Math.min(o.y1, box.y1) - Math.max(o.y0, box.y0);
      // more than a third of the vehicle's own box: then it is the vehicle itself, or no part behind it
      return x > -w * 0.02 && y > -h * 0.02 && Math.max(0, x) * Math.max(0, y) < w * h * 0.33;
    })
    .slice(0, 4);
}

/** how much of a piece's edge lies against the vehicle, 0 … 1 */
function touching(piece: Uint8Array, car: Uint8Array, W: number, H: number): number {
  let on = 0;
  let edge = 0;
  for (let y = 1; y < H - 1; y++)
    for (let x = 1, i = y * W + 1; x < W - 1; x++, i++) {
      if (!piece[i]) continue;
      const near = [i - 1, i + 1, i - W, i + W];
      if (near.some((k) => car[k])) on++;
      if (near.some((k) => !car[k] && !piece[k])) edge++;
    }
  return on / Math.max(1, on + edge);
}

/**
 * A mask (0 / 1 or 0 … 255) without the parts of other vehicles in it. Only pieces at the outline count, never anything
 * inside the vehicle or a large part of it. What stays between them and the vehicle (a thin strip) goes too.
 */
function without<T extends Uint8Array>(mask: T, others: Uint8Array | null, W: number, H: number): T {
  if (!others) return mask;
  const n = W * H;
  // no specks: the finder sometimes puts one on the vehicle itself
  const seen = pieces(others, W, H);
  const real = seen.list.map((p) => p.area > n * 0.0012);
  let top = 0;
  for (let i = 0; i < n; i++) if (mask[i] > top) top = mask[i];
  const half = top > 1 ? 128 : 1;
  const both = new Uint8Array(n);
  let area = 0;
  for (let i = 0; i < n; i++)
    if (mask[i] >= half) {
      area++;
      if (seen.label[i] >= 0 && real[seen.label[i]]) both[i] = 1;
    }
  const rest = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (mask[i] >= half && !both[i]) rest[i] = 1;
  // a thin rim around such a piece is background too, and doesn't make it a part inside the vehicle
  const rim = Math.max(3, Math.round(W * 0.008));
  const far = distInside(rest, W, H);
  const thick = dilate(Uint8Array.from(far, (v) => (v > rim ? 1 : 0)), W, H, rim + 0.5);
  for (let i = 0; i < n; i++) if (!rest[i]) thick[i] = 0;
  const ps = pieces(both, W, H);
  const gone = new Uint8Array(n);
  let any = false;
  for (const p of ps.list) {
    if (p.area < area * 0.0003 || p.area > area * 0.12) continue;
    const one = same(ps.label, p.id);
    if (touching(one, thick, W, H) > 0.85) continue;
    for (let i = 0; i < n; i++) if (one[i]) gone[i] = 1;
    any = true;
  }
  if (!any) return mask;
  const out = mask.slice() as T;
  for (let i = 0; i < n; i++) if (gone[i]) out[i] = 0;
  // what is left of them next to that: thin or small things that stick out of the vehicle and border on them
  const r = Math.max(3, Math.round(W * 0.016));
  const near = dilate(gone, W, H, r * 2);
  const left = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (mask[i] >= half && !gone[i]) left[i] = 1;
  const deep = distInside(left, W, H);
  const solid = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (deep[i] > r) solid[i] = 1;
  const body = dilate(solid, W, H, r + 0.5);
  const loose = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (near[i] && left[i] && !body[i]) loose[i] = 1;
  const bits = pieces(loose, W, H);
  for (const p of bits.list) {
    const one = same(bits.label, p.id);
    if (touching(one, body, W, H) >= 0.45 || touching(one, gone, W, H) < 0.2) continue;
    for (let i = 0; i < n; i++) if (one[i]) out[i] = 0;
  }
  return out;
}

/* 1 / 0 masks, as plain loops: they run over millions of pixels many times per photo */
function over(a: Uint8Array, least: number): Uint8Array {
  const m = new Uint8Array(a.length);
  for (let i = 0; i < m.length; i++) if (a[i] >= least) m[i] = 1;
  return m;
}
function same(label: Int32Array, id: number): Uint8Array {
  const m = new Uint8Array(label.length);
  for (let i = 0; i < m.length; i++) if (label[i] === id) m[i] = 1;
  return m;
}
function not(a: Uint8Array): Uint8Array {
  const m = new Uint8Array(a.length);
  for (let i = 0; i < m.length; i++) m[i] = 1 - a[i];
  return m;
}
/** 0 / 255 */
function full(a: Uint8Array): Buffer {
  const m = Buffer.alloc(a.length);
  for (let i = 0; i < m.length; i++) if (a[i]) m[i] = 255;
  return m;
}

/** a finished mask as refineMask returns it */
function outline(raw: Buffer, W: number, H: number): { alpha: Buffer; dist: Float32Array } {
  const m = over(raw, 128);
  return { alpha: full(m), dist: distInside(m, W, H) };
}

/** how sure ISNet must be of a mirror, 0 … 255 */
const MIRROR = 75;

/**
 * The side mirrors that raw (ISNet's mask) has and the vehicle's outline (car) has not: small, compact parts at window
 * height that stick out. Looked for at growing distances from the outline: close to it a thin strip may join a mirror to
 * other things.
 */
function mirrors(raw: Buffer, car: Uint8Array, outside: Float32Array, main: { area: number; y0: number; x0: number; x1: number; y1: number }, r: number, W: number, H: number): Uint8Array {
  const n = W * H;
  const bw = main.x1 - main.x0 + 1;
  const bh = main.y1 - main.y0 + 1;
  const mirror = new Uint8Array(n);
  for (const q of [r * 0.6, r * 1.3, r * 2.2]) {
    const part = new Uint8Array(n);
    for (let i = 0; i < n; i++) part[i] = raw[i] > MIRROR && outside[i] > q ? 1 : 0;
    const ps = pieces(part, W, H);
    const isMirror = ps.list.map((p) => {
      const w = p.x1 - p.x0 + 1;
      const h = p.y1 - p.y0 + 1;
      const cy = (p.sy / p.area - main.y0) / bh;
      return p.area > main.area * 0.0015 && p.area < main.area * 0.02 && w < bw * 0.14 && h < bh * 0.16 && p.area > w * h * 0.5 && cy > 0.08 && cy < 0.5;
    });
    for (const p of ps.list) {
      if (!isMirror[p.id]) continue;
      const back = dilate(same(ps.label, p.id), W, H, q + 1); // with the part of it between that distance and the outline
      const whole = new Uint8Array(n);
      for (let i = 0; i < n; i++) if (back[i] && raw[i] > MIRROR && !car[i]) whole[i] = 1;
      // a mirror hangs on by its arm. In the middle, and lying against the vehicle: a car behind it
      const middle = Math.abs(((p.x0 + p.x1) / 2 - main.x0) / bw - 0.5) < 0.3;
      if (middle && touching(whole, car, W, H) > 0.3) continue;
      for (let i = 0; i < n; i++) if (whole[i]) mirror[i] = 1;
    }
  }
  return mirror;
}

/**
 * Small pieces of a car parked behind that stick to the vehicle's outline (its window beside our roof): they lie flat
 * along the finder's outline and have another colour than the vehicle there. A mirror sticks out instead, and stays.
 * Only at roof and window height, above the index end: lower down the finder may leave out a tyre. Not at the very front or
 * back (x0 … x1 = the vehicle): what lies along it there in another colour is its own light.
 */
function leftovers(rgb: Buffer, out: Buffer, car: Uint8Array, inside: Float32Array, outside: Float32Array, main: { area: number; x0: number; x1: number }, r: number, end: number, W: number, H: number): Uint8Array {
  const n = W * H;
  const extra = new Uint8Array(n);
  for (let i = 0; i < Math.min(n, end); i++) extra[i] = out[i] > 110 && outside[i] > r ? 1 : 0;
  const ps = pieces(extra, W, H);
  const bad = new Uint8Array(n);
  for (const p of ps.list) {
    if (p.area < main.area * 0.0008 || Math.min(p.x0 - main.x0, main.x1 - p.x1) < (main.x1 - main.x0) * 0.04) continue;
    const m = new Uint8Array(n);
    const own = [0, 0, 0];
    let deep = 0;
    let base = 0;
    for (let i = 0; i < n; i++) {
      if (ps.label[i] !== p.id) continue;
      m[i] = 1;
      deep = Math.max(deep, outside[i] - r);
      if (outside[i] < r + 1.5) base++;
      for (let c = 0; c < 3; c++) own[c] += rgb[i * 3 + c] / p.area;
    }
    if (deep > base * 0.2) continue;
    const near = dilate(m, W, H, r * 2.5);
    const next = [0, 0, 0];
    let k = 0;
    for (let i = 0; i < n; i++) if (near[i] && car[i] && inside[i] > r * 0.6) {
      for (let c = 0; c < 3; c++) next[c] += rgb[i * 3 + c];
      k++;
    }
    if (!k || own.reduce((s, v, c) => s + Math.abs(v - next[c] / k), 0) < 25) continue;
    for (let i = 0; i < n; i++) if (m[i]) bad[i] = 1;
  }
  return bad;
}

type Box = { x0: number; y0: number; x1: number; y1: number };

/** does the largest piece of the mask reach all four sides of the box (and not far beyond)? */
function fills(mask: Buffer, box: Box, W: number, H: number): boolean {
  const main = pieces(over(mask, 128), W, H).list.sort((a, b) => b.area - a.area)[0];
  if (!main) return false;
  const [dx, dy] = [(box.x1 - box.x0) * 0.08, (box.y1 - box.y0) * 0.1];
  return Math.abs(main.x0 - box.x0) < dx && Math.abs(main.x1 - box.x1) < dx && Math.abs(main.y0 - box.y0) < dy && Math.abs(main.y1 - box.y1) < dy;
}

/** the cab of a pickup that stands above car (the finder's outline ends at the tailgate); null = there is none */
function above(fine: Buffer, raw: Buffer, car: Uint8Array, main: { area: number; x0: number; x1: number; y0: number; y1: number }, top: number, W: number, H: number): Uint8Array | null {
  const bw = main.x1 - main.x0 + 1;
  const bh = main.y1 - main.y0 + 1;
  if (main.y0 - top < bh * 0.2) return null;
  const m = new Uint8Array(W * H);
  for (let i = 0; i < main.y0 * W + bh * 0.1 * W && i < m.length; i++) if (fine[i] >= 128 && raw[i] >= 128 && !car[i]) m[i] = 1;
  const p = pieces(m, W, H);
  const cab = p.list.sort((a, b) => b.area - a.area)[0];
  if (!cab || cab.area < main.area * 0.08 || Math.abs(cab.y0 - top) > bh * 0.12) return null;
  // on the vehicle, not beside it
  if (cab.x0 < main.x0 - bw * 0.04 || cab.x1 > main.x1 + bw * 0.04 || cab.x1 - cab.x0 < bw * 0.35) return null;
  return same(p.label, cab.id);
}

/** the holes in found (0 / 1) that all models see through, as between the poles of a ladder rack: background, no window */
function gaps(found: Uint8Array, fine: Buffer, raw: Buffer, W: number, H: number): Uint8Array {
  const ps = pieces(not(found), W, H);
  const a = new Float64Array(ps.list.length);
  const b = new Float64Array(ps.list.length);
  for (let i = 0; i < found.length; i++) {
    const id = ps.label[i];
    if (id < 0) continue;
    a[id] += fine[i];
    b[id] += raw[i];
  }
  const through = ps.list.map((p) => !p.border && p.area > W * H * 0.0001 && a[p.id] < p.area * 12 && b[p.id] < p.area * 60);
  return Uint8Array.from(found, (_, i) => (ps.label[i] >= 0 && through[ps.label[i]] ? 1 : 0));
}

/**
 * The final mask from the fine cut-out(s): fine = of the whole photo, zoom = of the vehicle's part of it (small in the
 * photo), found = the finder's outline, raw = ISNet's mask. The fine cut-out gives the edge; the others only correct it:
 *  - a part the finder has and the fine cut-out left out (a piece of the roof) comes back;
 *  - a large part the finder does not have (a car beside the vehicle) goes;
 *  - side mirrors the fine cut-out left out come back from ISNet's mask.
 * box = the vehicle in the AI's box (null = there is none). The finder sometimes takes the tailgate of a pickup for
 * the whole vehicle, and then its cab stays.
 * sure = the fine cut-out is as large as the AI's box: then what ISNet has too belongs to the vehicle, whatever the finder says.
 * null = they do not show the same vehicle.
 */
async function fineVehicle(sharp: Sharp, rgb: Buffer, fine: Buffer, zoom: Buffer | null, found: Uint8Array | null, raw: Buffer, box: Box | null, W: number, H: number, sure: boolean): Promise<Buffer | null> {
  const n = W * H;
  const out = Buffer.from(fine);
  if (zoom) for (let i = 0; i < n; i++) out[i] = found?.[i] ? Math.max(fine[i], zoom[i]) : Math.min(fine[i], zoom[i]);
  const biggest = (m: Uint8Array) => {
    const p = pieces(m, W, H);
    return { label: p.label, main: p.list.sort((a, b) => b.area - a.area)[0] };
  };

  if (found) {
    const f = biggest(found);
    if (!f.main) return null;
    let car: Uint8Array = same(f.label, f.main.id);
    const through = gaps(car, out, raw, W, H);
    car = fillHoles(car, W, H, f.main.area * 0.1);
    for (let i = 0; i < n; i++) if (through[i]) car[i] = 0;
    // a cab above it that both other models have, as high as the AI's box says: the finder has only the lower part
    const cab = box ? above(out, raw, car, f.main, box.y0, W, H) : null;
    if (cab) for (let i = 0; i < n; i++) if (cab[i]) car[i] = 1;
    if (overlap(full(car), out) < 0.7) return null;
    const r = Math.max(4, Math.round((f.main.x1 - f.main.x0 + 1) * 0.008));
    const inside = distInside(car, W, H);
    const outside = distInside(not(car), W, H);
    const wrong = new Uint8Array(n);
    const mark = (test: (i: number) => boolean, least: number, real?: (p: Piece, label: Int32Array) => boolean) => {
      const m = new Uint8Array(n);
      for (let i = 0; i < n; i++) m[i] = test(i) ? 1 : 0;
      const p = pieces(m, W, H);
      const large = new Uint8Array(p.list.length);
      for (const x of p.list) if (x.area > f.main.area * least && (!real || real(x, p.label))) large[x.id] = 1;
      for (let i = 0; i < n; i++) if (p.label[i] >= 0 && large[p.label[i]]) wrong[i] = 1;
    };
    const mean = (p: Piece, label: Int32Array) => {
      let sum = 0;
      for (let i = 0; i < n; i++) if (label[i] === p.id) sum += raw[i];
      return sum / p.area;
    };
    const both = (p: Piece, label: Int32Array) => sure && mean(p, label) >= 120;
    // not near the floor: there the finder takes shadow for tyre
    const floor = (f.main.y0 + (f.main.y1 - f.main.y0) * 0.65) * W;
    mark(
      (i) => out[i] < 110 && inside[i] > r && i < floor,
      0.002,
      // a large one that the fine cut-out surely has not is background (a shop window above the bed), no piece of the roof
      (p, label) => {
        let sum = 0;
        for (let i = 0; i < n; i++) if (label[i] === p.id) sum += out[i];
        return p.area < f.main.area * 0.02 || sum > p.area * 6;
      },
    );
    mark(
      (i) => out[i] > 110 && outside[i] > r,
      0.004,
      // a ladder rack is thin poles with air between them; a car beside the vehicle is not
      (p, label) => {
        if (both(p, label)) return false;
        const one = same(label, p.id);
        const deep = distInside(one, W, H);
        let most = 0;
        for (let i = 0; i < n; i++) most = Math.max(most, deep[i]);
        const solid = most > (f.main.x1 - f.main.x0) * 0.03 || p.area > (p.x1 - p.x0 + 1) * (p.y1 - p.y0 + 1) * 0.4;
        // a small one that neither of the other two has (a car behind the hood) is not the vehicle either
        if (p.area < f.main.area * 0.02) return solid && mean(p, label) < 60;
        return solid || p.y1 > f.main.y0 + (f.main.y1 - f.main.y0) * 0.5;
      },
    );
    const windows = Math.round(f.main.y0 + (f.main.y1 - f.main.y0) * 0.35) * W;
    const more = leftovers(rgb, out, car, inside, outside, f.main, r, windows, W, H);
    const rest = pieces(more, W, H);
    const own = rest.list.map((p) => both(p, rest.label));
    for (let i = 0; i < n; i++) if (more[i] && !own[rest.label[i]]) wrong[i] = 1;
    if (wrong.includes(1)) {
      const there = dilate(wrong, W, H, r * 2.5);
      const smooth = await sharp(full(car), { raw: { width: W, height: H, channels: 1 } }).blur(Math.max(1.2, r * 0.3)).toColourspace('b-w').raw().toBuffer();
      for (let i = 0; i < n; i++) if (there[i]) out[i] = smooth[i];
    }
  }

  const b = biggest(over(out, 128));
  if (!b.main || b.main.area < n * 0.03) return null;
  const r = Math.max(3, Math.round((b.main.x1 - b.main.x0 + 1) * 0.004));
  let car: Uint8Array = same(b.label, b.main.id);
  const through = found ? gaps(car, out, Buffer.from(found.map((v, i) => Math.max(v * 255, raw[i]))), W, H) : sure ? gaps(car, out, raw, W, H) : null;
  car = fillHoles(car, W, H, b.main.area * 0.1);
  for (let i = 0; i < n; i++) if (through?.[i]) car[i] = 0;
  for (let i = 0; i < n; i++) if (car[i] && b.label[i] !== b.main.id) out[i] = 255;
  const mirror = mirrors(raw, car, distInside(not(car), W, H), b.main, r, W, H);
  // beyond the AI's box is no mirror, but the next car
  if (box) {
    const ps = pieces(mirror, W, H);
    const far = (box.x1 - box.x0) * 0.02;
    const out = ps.list.map((p) => p.x0 < box.x0 - far || p.x1 > box.x1 + far);
    for (let i = 0; i < n; i++) if (mirror[i] && out[ps.label[i]]) mirror[i] = 0;
  }
  if (mirror.includes(1)) {
    const area = dilate(mirror, W, H, r * 1.6);
    // ISNet may be only half sure of a mirror: measured against its own surest part it becomes solid, not see-through
    const ps = pieces(area, W, H);
    for (const p of ps.list) {
      const seen: number[] = [];
      for (let i = 0; i < n; i++) if (ps.label[i] === p.id && mirror[i]) seen.push(raw[i]);
      if (!seen.length) continue;
      const sure = seen.sort((a, b) => a - b)[Math.floor(seen.length * 0.8)];
      for (let i = 0; i < n; i++) if (ps.label[i] === p.id) out[i] = Math.max(out[i], Math.max(0, Math.min(255, Math.round(((raw[i] / sure - 0.3) / 0.45) * 255))));
    }
  }
  // nothing loose
  const all = biggest(over(out, 110));
  if (!all.main) return null;
  const near = dilate(same(all.label, all.main.id), W, H, 3);
  for (let i = 0; i < n; i++) if (!near[i] || (all.label[i] >= 0 && all.label[i] !== all.main.id)) out[i] = 0;
  return out;
}

/**
 * Without the fine cut-out (not downloaded, not enough memory):
 * raw = the cut-out model's mask (fine edge, but other cars stick to it); found = the finder's outline (the right car,
 * coarser edge, sometimes without its mirrors). Together, 0 … 255:
 *  - inside / outside the outline: as the outline says;
 *  - in a narrow band along it: the cut-out model's edge, except where something else sticks to the vehicle or the model
 *    left a part out: there the smoothed outline itself;
 *  - mirrors come back: small, compact parts at window height that stick out sideways. What lies along the roof or the
 *    trunk (the car behind) is a long, thin strip and stays out.
 * null = the two do not show the same thing.
 */
async function oneVehicle(sharp: Sharp, raw: Buffer, found: Uint8Array, W: number, H: number): Promise<Buffer | null> {
  const n = W * H;
  const all = pieces(found, W, H);
  const main = all.list.sort((a, b) => b.area - a.area)[0];
  if (!main || main.area < n * 0.05) return null;
  let car: Uint8Array = new Uint8Array(n);
  for (let i = 0; i < n; i++) car[i] = all.label[i] === main.id ? 1 : 0;
  car = fillHoles(car, W, H, main.area * 0.1);
  let both = 0;
  let model = 0;
  for (let i = 0; i < n; i++)
    if (raw[i] >= 128) {
      model++;
      if (car[i]) both++;
    }
  if (both < main.area * 0.8 || both < model * 0.55) return null;

  const bw = main.x1 - main.x0 + 1;
  const bh = main.y1 - main.y0 + 1;
  const r = Math.max(3, Math.round(bw * 0.004));
  const inside = distInside(car, W, H);
  const outside = distInside(car.map((v) => 1 - v), W, H);

  const mirror = mirrors(raw, car, outside, main, r, W, H);
  // everything else the model has outside the outline is not the vehicle; and what it left out inside
  const other = new Uint8Array(n);
  for (let i = 0; i < n; i++) other[i] = (raw[i] > 110 && outside[i] > r * 0.6 && !mirror[i]) || (raw[i] < 110 && inside[i] > r) ? 1 : 0;
  const mirrorArea = dilate(mirror, W, H, r * 1.6);
  const unsure = dilate(other, W, H, r * 5);

  const hard = Buffer.alloc(n);
  for (let i = 0; i < n; i++) hard[i] = car[i] * 255;
  const smooth = await sharp(hard, { raw: { width: W, height: H, channels: 1 } }).blur(Math.max(1.2, bw * 0.0022)).toColourspace('b-w').raw().toBuffer();
  const out = Buffer.alloc(n);
  for (let i = 0; i < n; i++) {
    if (inside[i] > r) out[i] = 255;
    else if (outside[i] > r) out[i] = mirrorArea[i] ? raw[i] : 0;
    else out[i] = unsure[i] && !mirrorArea[i] ? smooth[i] : raw[i];
  }
  // nothing loose
  const solid = pieces(Uint8Array.from(out, (v) => (v >= 110 ? 1 : 0)), W, H);
  const keep = solid.list.sort((a, b) => b.area - a.area)[0];
  if (!keep) return null;
  const near = dilate(Uint8Array.from(solid.label, (v) => (v === keep.id ? 1 : 0)), W, H, 3);
  for (let i = 0; i < n; i++) if (!near[i] || (solid.label[i] >= 0 && solid.label[i] !== keep.id)) out[i] = 0;
  return out;
}

/** intersection over union */
function overlap(a: Buffer, b: Buffer): number {
  let both = 0;
  let any = 0;
  for (let i = 0; i < a.length; i++) {
    const p = a[i] >= 128;
    const q = b[i] >= 128;
    if (p && q) both++;
    if (p || q) any++;
  }
  return any ? both / any : 0;
}

/**
 * The cleaned mask says WHICH parts belong to the vehicle; at the edge the model's own soft values are used, so thin
 * parts and curves are not cut in steps. dist = distance to the edge inside the cleaned mask.
 */
function softEdge(raw: Buffer, cleaned: Buffer, dist: Float32Array, W: number, H: number): Buffer {
  const out = Buffer.alloc(W * H);
  for (let i = 0; i < out.length; i++) {
    if (dist[i] <= 0) continue;
    if (dist[i] > 5) {
      out[i] = 255;
      continue;
    }
    const v = Math.max(0, Math.min(1, (raw[i] - 118) / 100));
    const soft = v * v * (3 - 2 * v) * 255;
    // from the edge inwards the cleaned mask takes over (glass the model was not sure of stays solid)
    const t = Math.max(0, Math.min(1, (dist[i] - 2.5) / 2.5));
    out[i] = Math.round(Math.max(soft * (1 - t) + 255 * t, cleaned[i] * t));
  }
  return out;
}

/** half-transparent pixels (and 1 px inside them) take the colour of the solid vehicle next to them; nothing else changes */
async function edgeColour(sharp: Sharp, rgb: Buffer, alpha: Buffer, W: number, H: number): Promise<Buffer> {
  const n = W * H;
  const solid = Buffer.alloc(n);
  for (let y = 1; y < H - 1; y++)
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      if (alpha[i] === 255 && alpha[i - 1] === 255 && alpha[i + 1] === 255 && alpha[i - W] === 255 && alpha[i + W] === 255) solid[i] = 255;
    }
  const inner = Buffer.alloc(n * 3);
  for (let i = 0; i < n; i++) if (solid[i]) rgb.copy(inner, i * 3, i * 3, i * 3 + 3);
  const bc = await sharp(inner, { raw: { width: W, height: H, channels: 3 } }).blur(1.6).raw().toBuffer();
  const bw = await sharp(solid, { raw: { width: W, height: H, channels: 1 } }).blur(1.6).toColourspace('b-w').raw().toBuffer();
  const out = Buffer.from(rgb);
  if (bc.length !== n * 3 || bw.length !== n) return out;
  for (let i = 0; i < n; i++) {
    if (!alpha[i] || solid[i] || bw[i] < 5) continue;
    const f = 255 / bw[i];
    const mix = 1 - alpha[i] / 255 + 0.35; // the more transparent, the more old background is in the pixel
    for (let c = 0; c < 3; c++) {
      const j = i * 3 + c;
      out[j] = Math.round(rgb[j] + (Math.min(255, bc[j] * f) - rgb[j]) * Math.min(1, mix));
    }
  }
  return out;
}

/* ---------------- floor ---------------- */

/** level = seen straight from the front or the back (headOn); corner = from the corner, and it is clear on which side the bumper hangs (nearTyre) */
type Floor = { low: Int32Array; ground: Float32Array; first: number; last: number; level?: boolean; corner?: boolean };

/**
 * The floor below every column: the line through the tyres' contact points. At both ends the outline rises to a bumper
 * corner that hangs above the floor: the line only follows it part of the way.
 */
function floorLine(car: Buffer, sw: number, sh: number): Floor {
  const { low, ground } = groundLine(car, sw, sh);
  let first = 0;
  while (first < sw - 1 && low[first] < 0) first++;
  let last = sw - 1;
  while (last > first && low[last] < 0) last--;
  const g = Float32Array.from(ground);
  const near = sh * 0.012;
  const touches = (x: number) => low[x] >= 0 && ground[x] - low[x] < near;
  // the outer tyres: first / last place where the outline stays on the line for a tyre's width
  const run = Math.max(3, Math.round(sw * 0.02));
  const tyre = (from: number, step: number) => {
    for (let x = from, r = 0; x >= first && x <= last; x += step) {
      r = touches(x) && Math.abs(ground[x] - ground[Math.max(first, Math.min(last, x - step * run))]) < run * 0.45 ? r + 1 : 0;
      if (r >= run) return x - step * Math.floor(run / 2);
    }
    return from;
  };
  const l = tyre(first, 1);
  const r = tyre(last, -1);
  for (let x = first; x < l; x++) g[x] = ground[l] - (ground[l] - ground[x]) * 0.45;
  for (let x = r + 1; x <= last; x++) g[x] = ground[r] - (ground[r] - ground[x]) * 0.45;
  return { low, ground: g, first, last };
}

/** drawn at 1/3 size (soft anyway), black with alpha */
async function shadow(sharp: Sharp, f: Floor, sw: number, sh: number, left: number, top: number, OW: number, OH: number, strength: number): Promise<Buffer> {
  const S = 3;
  const w = Math.ceil(OW / S);
  const h = Math.ceil(OH / S);
  const under = Buffer.alloc(w * h); // the floor below the vehicle
  const touch = Buffer.alloc(w * h); // where the tyres stand
  const lip = Buffer.alloc(w * h); // close below a bumper or sill
  const inset = sw * 0.03;
  for (let cx = 0; cx < w; cx++) {
    const x = Math.round(cx * S - left);
    if (x < f.first || x > f.last) continue;
    const xi = f.low[x] >= 0 ? x : f.first;
    const end = Math.min(1, (x - f.first) / inset, (f.last - x) / inset);
    const g = top + f.ground[x];
    // from well inside the vehicle (covered by it) down to the floor line: darkest deep under the sill
    const y0 = top + Math.min(f.low[xi], f.ground[x]) - sh * 0.05;
    // far from the floor line (the far side of a 3/4 view) more light gets in
    const open = Math.exp(-Math.max(0, (f.ground[x] - f.low[xi]) / sh - 0.06) / 0.3);
    for (let y = Math.max(0, Math.floor(y0 / S)); y <= Math.min(h - 1, Math.ceil(g / S)); y++) {
      const t = Math.max(0, Math.min(1, (g - y * S) / (sh * 0.09)));
      under[y * w + cx] = Math.round(255 * end * open * (0.62 + 0.38 * t));
    }
    const gap = f.ground[x] - f.low[xi];
    lipBelow(lip, w, h, cx, S, top + Math.min(f.low[xi], f.ground[x]), sh, end * open);
    const c = Math.exp(-gap / (sh * 0.012));
    if (c > 0.05) for (let y = Math.max(0, Math.floor((g - sh * 0.03) / S)); y <= Math.min(h - 1, Math.ceil((g + sh * 0.004) / S)); y++) touch[y * w + cx] = Math.round(255 * c);
  }
  const blur = (b: Buffer, s: number) => sharp(b, { raw: { width: w, height: h, channels: 1 } }).blur(Math.max(0.5, s / S)).toColourspace('b-w').raw().toBuffer();
  const [a, b, wide, l] = [await blur(under, sh * 0.012), await blur(touch, sh * 0.006), await blur(under, sh * 0.055), await blur(lip, sh * 0.009)];
  const rgba = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const v = 1 - (1 - 0.72 * (a[i] / 255)) * (1 - 0.85 * (b[i] / 255)) * (1 - 0.42 * (wide[i] / 255)) * (1 - 0.4 * (l[i] / 255));
    rgba[i * 4 + 3] = Math.round(255 * strength * v);
  }
  return sharp(rgba, { raw: { width: w, height: h, channels: 4 } }).resize(OW, OH, { fit: 'fill', kernel: 'cubic' }).png({ compressionLevel: 1 }).toBuffer();
}

/** the vehicle mirrored at the floor line, fading out downwards and at both ends; sw × (sh + rh) */
async function reflection(sharp: Sharp, car: Buffer, f: Floor, sw: number, sh: number, rh: number, strength: number): Promise<Buffer> {
  const H2 = sh + rh;
  const out = Buffer.alloc(sw * H2 * 4);
  const inset = sw * 0.06;
  for (let x = f.first; x <= f.last; x++) {
    const end = Math.max(0, Math.min(1, (x - f.first) / inset, (f.last - x) / inset));
    const g = f.ground[x];
    for (let d = 0; d < rh; d++) {
      const sy = Math.round(g - d);
      const ty = Math.round(g + d + 1);
      if (sy < 0 || ty >= H2) break;
      const si = (sy * sw + x) * 4;
      if (sy >= sh || !car[si + 3]) continue;
      const ti = (ty * sw + x) * 4;
      car.copy(out, ti, si, si + 3);
      out[ti + 3] = Math.round(car[si + 3] * strength * end * (1 - d / rh) ** 2);
    }
  }
  return sharp(out, { raw: { width: sw, height: H2, channels: 4 } }).blur(Math.max(1, sh * 0.007)).png({ compressionLevel: 1 }).toBuffer();
}

/* ---------------- on a stage: drawn straight into the background (rgb, OW × OH) ---------------- */

/**
 * Where the vehicle's outline comes down to the floor (its tyres, and a bumper that hangs lower): line, 0 … 1 of its
 * size, and the floor below every column between and beside them. A bumper hangs in the air: the floor below it is lower
 * (HANG), and what is seen between the two is the dark floor under the vehicle.
 */
function standing(car: Buffer, sw: number, sh: number): { floor: Floor; line: Stand['line'] } {
  const base = floorLine(car, sw, sh);
  const { first, last } = base;
  const low = withoutStraps(base.low, first, last, sw, sh);
  const least = sh * 0.012;
  // how far the outline rises on this side before it goes lower than here; the end of the vehicle counts as far
  const drop = (x: number, step: number) => {
    for (let q = x + step; ; q += step) {
      if (q <= first || q >= last || low[q] < 0) return true;
      if (low[q] > low[x]) return false;
      if (low[x] - low[q] > least) return true;
    }
  };
  // a tyre: black where it stands
  const black = (x: number) => {
    let sum = 0;
    let n = 0;
    for (let y = Math.max(0, low[x] - Math.round(sh * 0.035)); y < low[x] - sh * 0.008; y++) {
      const i = (y * sw + x) * 4;
      sum += car[i] * 0.3 + car[i + 1] * 0.59 + car[i + 2] * 0.11;
      n++;
    }
    return n > 0 && sum / n < 90;
  };
  const lowest = low.reduce((a, b) => Math.max(a, b), 0);
  // black, and as narrow as a tyre; a bumper is wide
  const tyre = (x: number) => {
    const around = Math.round(sw * 0.012);
    if (![x, x - around, x + around].some((q) => q >= first && q <= last && low[q] >= 0 && black(q))) return false;
    let a = x;
    let b = x;
    while (a > first && Math.abs(low[a - 1] - low[x]) <= sh * 0.02) a--;
    while (b < last && Math.abs(low[b + 1] - low[x]) <= sh * 0.02) b++;
    return b - a < sw * (low[x] > lowest - sh * 0.03 ? 0.13 : 0.2); // the lowest edge is often a dark bumper
  };
  let at: { x: number; y: number; hangs?: boolean }[] = [];
  const higher: { x: number; y: number }[] = [];
  for (let x = first + 2; x <= last - 2; x++) {
    if (low[x] < 0 || !drop(x, -1) || !drop(x, 1)) continue;
    const list = base.ground[x] - low[x] < sh * 0.05 ? at : higher;
    const before = list[list.length - 1];
    if (!before || x - before.x >= sw * 0.02) list.push({ x, y: low[x] + 1 });
  }
  // the other tyres of a vehicle seen from its corner stand higher. Seen from the side (long), what rises steeply is a bumper
  const long = sw / sh > 2.3;
  const nearest = (x: number) => at.reduce((p, q) => (Math.abs(q.x - x) < Math.abs(p.x - x) ? q : p));
  const sure = at.length;
  for (const q of higher) {
    if (!sure || !black(q.x)) continue;
    const p = at.slice(0, sure).reduce((a, b) => (Math.abs(b.x - q.x) < Math.abs(a.x - q.x) ? b : a));
    if ((p.y - q.y) / Math.abs(p.x - q.x) < (long ? 0.28 : 1.4)) at.push(q);
  }
  // seen from high up, the outline runs from the far tyre straight down to the near one: there the tyre is a bend in it
  if (sure && !long)
    for (const step of [1, -1]) {
      const from = step > 0 ? first : last;
      const p = nearest(from);
      const wide = Math.abs(p.x - from);
      if (wide < sw * 0.15) continue;
      // a little above the end of the outline: it may begin with that tyre itself
      const y0 = Math.max(0, low[from]) - sh * 0.1;
      let best = { x: 0, y: 0, d: sh * 0.03 };
      // the line it is a bend against ends at the near tyre, or before it (the sill, high above that tyre's foot)
      for (const part of [1, 0.85, 0.7, 0.55, 0.4]) {
        const far = Math.round(wide * part);
        const yf = part === 1 ? p.y : low[from + step * far];
        for (let q = Math.round(sw * 0.01); q < far * 0.7; q++) {
          const x = from + step * q;
          const d = low[x] - (y0 + ((yf - y0) * q) / far);
          if (d > best.d) best = { x, y: low[x] + 1, d };
        }
      }
      const around = Math.round(sw * 0.012);
      if (best.y && (black(best.x) || black(best.x - around) || black(best.x + around))) at.push(best);
    }
  const front = headOn(car, low, at.filter((q) => tyre(q.x)).map((q) => q.x), first, last, sw, sh);
  if (front) return front;
  const near = long ? null : nearTyre(low, first, last, sw, sh);
  if (near) {
    // what stands beside that tyre's foot belongs to it; all beyond it is the bumper, and hangs
    at = at.filter((q) => Math.abs(q.x - near.x) > sw * 0.09);
    at.push({ x: near.x, y: near.y });
  }
  at = at.sort((p, q) => p.x - q.x).map((q) => ((near ? q.x === near.x || ((near.x - q.x) * near.bumper > 0 && tyre(q.x)) : tyre(q.x)) ? q : { x: q.x, y: q.y + sh * HANG, hangs: true }));
  // seen from the corner: beyond the bumper, away from the tyres, is no tyre but the bumper's other corner. It hangs too
  if (!long)
    for (const end of [at, [...at].reverse()]) {
      const next = end.findIndex((q) => q.hangs);
      if (next === 1 && end.slice(2).some((q) => !q.hangs)) Object.assign(end[0], { y: end[0].y + sh * HANG, hangs: true });
    }
  // tyres of the far side stand above the line between their neighbours
  at = at
    .reduce<{ x: number; y: number; hangs?: boolean }[]>((h, q) => {
      while (h.length > 1) {
        const [a, b] = [h[h.length - 2], h[h.length - 1]];
        if (b.y >= a.y + ((q.y - a.y) * (b.x - a.x)) / (q.x - a.x)) break;
        h.pop();
      }
      return [...h, q];
    }, []);
  if (!at.length) return { floor: base, line: [{ x: 0.5, y: 1 }] };
  const ground = Float32Array.from(base.ground);
  const l = at[0];
  const r = at[at.length - 1];
  for (let x = first, i = 0; x <= last; x++) {
    while (i < at.length - 2 && x > at[i + 1].x) i++;
    if (x < l.x) ground[x] = l.y - (l.y - Math.max(0, low[x])) * 0.45;
    else if (x > r.x) ground[x] = r.y - (r.y - Math.max(0, low[x])) * 0.45;
    else {
      const a = at[i];
      const b = at[Math.min(at.length - 1, i + 1)];
      ground[x] = b.x > a.x ? a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x) : a.y;
    }
    ground[x] = Math.max(ground[x], low[x] < 0 ? 0 : low[x]);
  }
  return { floor: { low, ground, first, last, corner: !!near }, line: at.map((q) => ({ x: q.x / sw, y: q.y / sh, hangs: q.hangs })) };
}

/**
 * Seen from the corner: the tyre next to the camera, and on which side of it the bumper is (-1 left, 1 right). That tyre
 * isn't always the lowest point (a low bumper comes out lower), and a black bumper looks like a tyre. But only the tyre has
 * the open gap below the sill right beside it: a steep step in the outline, which then runs on flatter to the far tyre. The
 * end of a bumper bends away more and more. null = not from the corner
 */
function nearTyre(low: Int32Array, first: number, last: number, sw: number, sh: number): { x: number; y: number; bumper: -1 | 1 } | null {
  const ratio = (last - first) / sh;
  if (ratio > 2.3) return null;
  const wide = last - first;
  const step = Math.round(wide * 0.08);
  const lowest = low.reduce((a, b) => Math.max(a, b), 0);
  const at = (x: number) => Math.max(0, low[Math.max(first, Math.min(last, Math.round(x)))]);
  const best = { '-1': { x: 0, d: 0 }, '1': { x: 0, d: 0 } };
  for (let x = Math.round(first + wide * 0.14); x < first + wide * 0.86; x++) {
    if (low[x] < lowest - sh * 0.2) continue;
    for (const s of [-1, 1] as const) {
      const d = low[x] - at(x + s * step) - 0.7 * Math.max(0, low[x] - at(x - s * step)) - 0.7 * Math.max(0, at(x + s * step) - at(x + s * 2 * step));
      if (d > best[s].d) best[s] = { x, d };
    }
  }
  const sill = best[1].d > best[-1].d ? 1 : -1;
  const [most, other] = [best[sill], best[sill === 1 ? -1 : 1]];
  // both sides alike: from the side, or straight on
  if (most.d < sh * 0.1 || other.d > most.d * (ratio > 1.7 ? 0.75 : 0.87)) return null;
  let foot = most.x;
  for (let q = 0; q <= wide * 0.09; q++) if (at(most.x - sill * q) > at(foot) + 1) foot = most.x - sill * q;
  return { x: foot, y: low[foot] + 1, bumper: sill === 1 ? -1 : 1 };
}

/** the floor read from a small copy (w × h), for the vehicle at its full size: the shadow lies where the vehicle was placed */
function enlarged(f: Floor, w: number, h: number, car: Buffer, sw: number, sh: number): Floor {
  const { low: outline } = groundLine(car, sw, sh);
  let first = 0;
  while (first < sw - 1 && outline[first] < 0) first++;
  let last = sw - 1;
  while (last > first && outline[last] < 0) last--;
  const low = withoutStraps(outline, first, last, sw, sh);
  const ground = new Float32Array(sw);
  for (let x = 0; x < sw; x++) {
    const at = Math.max(f.first, Math.min(f.last, ((x + 0.5) * w) / sw - 0.5));
    const i = Math.min(w - 2, Math.floor(at));
    ground[x] = Math.max(low[x], ((f.ground[i] + (f.ground[i + 1] - f.ground[i]) * (at - i)) * sh) / h);
  }
  if (f.level) return { low, ground, first: Math.max(first, Math.round((f.first * sw) / w)), last: Math.min(last, Math.round((f.last * sw) / w)), level: true };
  return { low, ground, first, last, corner: f.corner };
}

/** a bumper's height above the floor below it, as a part of the vehicle's height in the picture: seen from the corner / straight on */
const HANG = 0.115;
const HANG_FRONT = 0.085;
/** straight on, with a tow hitch below the bumper (a pickup: higher) */
const HANG_HITCH = 0.13;

/** levelled(): from this slope of the wheels on (degrees), this part of it, at most so far */
const LEVEL_FROM = 2;
const LEVEL_PART = 0.6;
const LEVEL_MAX = 5;
/** and from the corner (cornerSlope) */
const CORNER_MAX = 5;

/** how far the line through both wheels slopes in the photo, in degrees (> 0: the right end is lower); 0 when it isn't a side view */
function sideSlope(line: Stand['line'], ratio: number): number {
  const feet = line.filter((p) => !p.hangs);
  if (feet.length < 2) return 0;
  const low = feet.reduce((a, b) => (b.y > a.y ? b : a));
  const other = feet.reduce((a, b) => (Math.abs(b.x - low.x) > Math.abs(a.x - low.x) ? b : a));
  const side = Math.sign(other.x - low.x);
  // a tyre well on the other side of the lowest one: seen from the corner
  if (Math.abs(other.x - low.x) < 0.5 || feet.some((p) => (low.x - p.x) * side > 0.25)) return 0;
  return (-side * Math.atan((low.y - other.y) / ratio / Math.abs(other.x - low.x)) * 180) / Math.PI;
}

/**
 * Seen from the corner by a camera held high and close, the bumper comes out lower in the photo than the tyre next to it: on
 * the stage the vehicle seems to lean over to that side, with its bumper on the floor. Degrees to turn it back (+ = the
 * right end is too low), 0 = no need to
 */
function cornerSlope(s: { floor: Floor; line: Stand['line'] }, sw: number, sh: number): number {
  if (!s.floor.corner) return 0;
  const feet = s.line.filter((p) => !p.hangs);
  const ends = s.line.filter((p) => p.hangs);
  if (!feet.length || !ends.length) return 0;
  const near = feet.reduce((a, b) => (b.y > a.y ? b : a));
  const low = ends.map((p) => ({ x: p.x, y: p.y - HANG })).reduce((a, b) => (b.y > a.y ? b : a));
  const wide = Math.abs(low.x - near.x) * sw;
  const over = (low.y - near.y + 0.02) * sh;
  if (wide < sw * 0.1 || over <= 0) return 0;
  const angle = Math.min(CORNER_MAX, ((Math.atan(over / wide) * 180) / Math.PI) * 0.8);
  return angle < 1 ? 0 : Math.sign(low.x - near.x) * angle;
}

/** the outline without thin things that hang down (a tow strap, a cable): they are no tyre and don't lower the floor */
function withoutStraps(low: Int32Array, first: number, last: number, sw: number, sh: number): Int32Array {
  const r = Math.max(1, Math.round(sw * 0.013));
  const least = Int32Array.from(low);
  for (let x = first; x <= last; x++) for (let q = Math.max(first, x - r); q <= Math.min(last, x + r); q++) least[x] = Math.min(least[x], low[q]);
  const out = Int32Array.from(low);
  for (let x = first + r; x <= last - r; x++) {
    let open = -1;
    for (let q = Math.max(first, x - r); q <= Math.min(last, x + r); q++) open = Math.max(open, least[q]);
    if (open >= 0 && low[x] - open > sh * 0.012) out[x] = open;
  }
  return out;
}

/** how much the left and the right half of the vehicle's outline are alike, 0 … 1 */
function evenSides(car: Buffer, first: number, last: number, sw: number, sh: number): number {
  let both = 0;
  let any = 0;
  for (let y = 0; y < sh; y++)
    for (let x = first; x <= last; x++) {
      const p = car[(y * sw + x) * 4 + 3] >= 128;
      const q = car[(y * sw + first + last - x) * 4 + 3] >= 128;
      if (p && q) both++;
      if (p || q) any++;
    }
  return both / Math.max(1, any);
}

/**
 * Seen straight from the front or the back: both corners of the bumper are about as low as its middle, and no tyre stands
 * between them. The tyres are behind the corners, so the floor is level from one side to the other, just below the bumper.
 */
function headOn(car: Buffer, low: Int32Array, tyres: number[], first: number, last: number, sw: number, sh: number): { floor: Floor; line: Stand['line'] } | null {
  // a wide one (a pickup) must look the same on both sides
  if (sw / sh > 1.5 && (sw / sh > 2.3 || evenSides(car, first, last, sw, sh) < 0.94)) return null;
  // the body without its mirrors
  let a = first;
  while (a < last && low[a] < sh * 0.6) a++;
  let b = last;
  while (b > a && low[b] < sh * 0.6) b--;
  let wide = b - a;
  // what is left out must be a mirror, not the side of a vehicle seen from its corner
  if (a - first > sw * 0.13 || last - b > sw * 0.13 || Math.abs(a - first - (last - b)) > sw * 0.07) return null;
  let deep = 0;
  for (let x = a; x <= b; x++) deep = Math.max(deep, low[x]);
  // a tow hitch hangs below the bumper: it isn't the bumper's edge, but stays above the floor
  const hitch = deep;
  const edge = [...low.subarray(Math.round(a + wide * 0.1), Math.round(b - wide * 0.1))].sort((p, q) => p - q);
  const bumper = edge[Math.floor(edge.length * 0.7)];
  const hangs = hitch - bumper > sh * 0.03;
  if (hangs) deep = bumper;
  const even = evenSides(car, first, last, sw, sh) >= 0.94;
  const corner = (u: number) => deep - low[Math.round(a + wide * u)];
  if (corner(0.08) > sh * 0.17 || corner(0.92) > sh * 0.17) {
    // below the wide bed of a dump truck only the narrower part with the wheels counts
    if (!even) return null;
    while (a < b && low[a] < deep - sh * 0.1) a++;
    while (b > a && low[b] < deep - sh * 0.1) b--;
    wide = b - a;
    if (wide < sw * 0.45) return null;
  }
  // (a dark hitch looks like one)
  if (!even && tyres.some((x) => x > a + wide * 0.25 && x < b - wide * 0.25)) return null;
  const ground = new Float32Array(low.length);
  const y = hangs ? Math.max(deep + 1 + sh * HANG_HITCH, hitch + sh * 0.04) : Math.min(deep + 1 + sh * HANG_FRONT, sh * 1.1);
  for (let x = first; x <= last; x++) {
    const u = Math.min(1, Math.abs((2 * (x - a)) / wide - 1));
    ground[x] = Math.max(low[x], y - sh * (0.015 * u ** 2 + 0.05 * u ** 10));
  }
  const at = (x: number, hangs: boolean) => ({ x: x / sw, y: ground[Math.round(x)] / sh, hangs });
  return { floor: { low, ground, first: a, last: b, level: true }, line: [at(a + wide * 0.1, false), at((a + b) / 2, true), at(b - wide * 0.1, false)] };
}

const mix = (rgb: Buffer, i: number, r: number, g: number, b: number, a: number) => {
  rgb[i] += (r - rgb[i]) * a;
  rgb[i + 1] += (g - rgb[i + 1]) * a;
  rgb[i + 2] += (b - rgb[i + 2]) * a;
};

/** the stage's own light lines, 0 … 1: much brighter than the floor around them. They shine through shadow and reflection */
async function lightLines(sharp: Sharp, rgb: Buffer, W: number, H: number, s: Stage): Promise<Float32Array | null> {
  if (!s.lights) return null;
  const green = Buffer.alloc(W * H);
  for (let i = 0; i < green.length; i++) green[i] = rgb[i * 3 + 1];
  const around = await sharp(green, { raw: { width: W, height: H, channels: 1 } }).blur(W * 0.018).toColourspace('b-w').raw().toBuffer();
  return Float32Array.from(green, (v, i) => {
    const t = Math.max(0, Math.min(1, (v - around[i] - 14) / 30));
    return v > 200 ? 0.92 * t * t * (3 - 2 * t) : 0;
  });
}

/** how much light comes in under the vehicle at the floor line */
const UNDER_LIGHT = 0.4;

/** one column of the soft dark line below the vehicle's lower edge (y), at 1/S size */
function lipBelow(lip: Buffer, w: number, h: number, cx: number, S: number, y: number, sh: number, strength: number) {
  for (let q = Math.max(0, Math.floor((y - sh * 0.02) / S)); q <= Math.min(h - 1, Math.ceil((y + sh * 0.05) / S)); q++)
    lip[q * w + cx] = Math.round(255 * strength * Math.exp(-Math.max(0, q * S - y) / (sh * 0.024)));
}

/** the floor under the vehicle is dark, with light coming in from the front; darkest where the tyres stand */
async function stageShadow(sharp: Sharp, rgb: Buffer, f: Floor, sw: number, sh: number, left: number, top: number, OW: number, OH: number, edge: (x: number) => number, stage: Stage, lines: Float32Array | null): Promise<void> {
  const look = stage.shadow;
  const S = 2;
  const fade = sh * 0.02;
  const w = Math.ceil(OW / S);
  const h = Math.ceil(OH / S);
  const under = Buffer.alloc(w * h);
  const touch = Buffer.alloc(w * h);
  const lip = Buffer.alloc(w * h); // close below a bumper or sill: its lower edge stays clear
  const tyres = Buffer.alloc(w * h);
  const body = Buffer.alloc(w * h);
  const inset = sw * 0.035;
  for (let cx = 0; cx < w; cx++) {
    const x = Math.round(cx * S - left);
    if (x < f.first || x > f.last || f.low[x] < 0) continue;
    const end = Math.min(1, (x - f.first) / inset, (f.last - x) / inset);
    const ground = f.ground[x];
    const low = Math.min(f.low[x], ground);
    const gap = Math.max(1, ground - low);
    for (let y = Math.max(0, Math.floor((top + low - sh * 0.06) / S)); y <= Math.min(h - 1, Math.ceil((top + ground) / S)); y++) {
      const t = Math.max(0, Math.min(1, ((y * S - top - low) / gap - 0.6) / 0.45));
      under[y * w + cx] = Math.round(255 * end * (1 - (f.level ? UNDER_LIGHT * 0.5 : UNDER_LIGHT) * t * t * (3 - 2 * t) * Math.min(1, gap / (sh * 0.05))));
    }
    // straight on, the tyres stand behind the corners of the bumper: dark down to the floor there, with a clear edge
    if (f.level) {
      const u = Math.abs((2 * (x - f.first)) / (f.last - f.first) - 1);
      const off = Math.abs(u - 0.76) / 0.125;
      if (off < 1) {
        const foot = ground + sh * 0.004 - sh * 0.022 * (1 - Math.sqrt(1 - off ** 6));
        for (let y = Math.floor((top + low - sh * 0.02) / S); y <= Math.min(h - 1, Math.ceil((top + foot) / S)); y++) tyres[y * w + cx] = 255;
      }
      // between them the vehicle's underside: nearly black behind the bumper, and the floor comes out of it
      if (u < 0.88) for (let y = Math.floor((top + low - sh * 0.02) / S); y <= Math.min(h - 1, Math.ceil((top + low + gap * 0.5) / S)); y++) body[y * w + cx] = 255;
    }
    lipBelow(lip, w, h, cx, S, top + low, sh, end * Math.min(1, gap / (sh * 0.02)));
    const c = Math.exp(-(ground - f.low[x]) / (sh * 0.012));
    if (c > 0.05) for (let y = Math.max(0, Math.floor((top + ground - sh * 0.03) / S)); y <= Math.min(h - 1, Math.ceil((top + ground + sh * 0.006) / S)); y++) touch[y * w + cx] = Math.round(255 * c);
  }
  const soft = (b: Buffer, s: number) => sharp(b, { raw: { width: w, height: h, channels: 1 } }).blur(Math.max(0.5, s / S)).toColourspace('b-w').raw().toBuffer();
  const [a, b, wide, l, o, d] = [await soft(under, sh * 0.014), await soft(touch, sh * 0.007), await soft(under, sh * 0.06), await soft(lip, sh * 0.009), await soft(tyres, sh * 0.005), await soft(body, sh * 0.022)];
  const small = Buffer.alloc(w * h);
  const black = Buffer.alloc(w * h);
  for (let i = 0; i < w * h; i++) {
    small[i] = Math.round(255 * look.strength * (1 - (1 - 0.86 * (a[i] / 255)) * (1 - 0.9 * (b[i] / 255)) * (1 - 0.4 * (wide[i] / 255)) * (1 - 0.7 * (l[i] / 255))));
    black[i] = Math.round(255 * (1 - (1 - 0.93 * (o[i] / 255)) * (1 - 0.8 * (d[i] / 255))));
  }
  const large = (m: Buffer) => sharp(m, { raw: { width: w, height: h, channels: 1 } }).resize(OW, OH, { fit: 'fill', kernel: 'cubic' }).toColourspace('b-w').raw().toBuffer() as Promise<Buffer>;
  const all = await large(small);
  const dark = f.level ? await large(black) : null;
  for (let x = 0; x < OW; x++) {
    const e = edge(x);
    for (let y = 0; y < Math.min(OH, e); y++) {
      const v = all[y * OW + x];
      if (v) mix(rgb, (y * OW + x) * 3, look.colour[0], look.colour[1], look.colour[2], (v / 255) * Math.min(1, (e - y) / fade) * (1 - (lines?.[y * OW + x] || 0)));
      if (dark?.[y * OW + x]) mix(rgb, (y * OW + x) * 3, 15, 16, 19, (dark[y * OW + x] / 255) * Math.min(1, (e - y) / fade));
    }
  }
}

/** the vehicle mirrored at the floor line, fading out downwards and at both ends */
async function stageReflection(sharp: Sharp, rgb: Buffer, car: Buffer, f: Floor, sw: number, sh: number, left: number, top: number, OW: number, OH: number, edge: (x: number) => number, stage: Stage, lines: Float32Array | null): Promise<void> {
  const strength = stage.reflection;
  // straight on, a tow hitch or a strap below the bumper gives no reflection of its own
  const lowest = f.level ? [...f.low.subarray(f.first, f.last + 1)].sort((p, q) => p - q)[Math.floor((f.last - f.first) * 0.7)] : sh;
  const rh = Math.round(sh * 0.42);
  const H2 = sh + rh;
  const col = Buffer.alloc(sw * H2 * 4);
  const inset = sw * 0.05;
  for (let x = f.first; x <= f.last; x++) {
    const end = Math.max(0, Math.min(1, (x - f.first) / inset, (f.last - x) / inset));
    const g = Math.round(f.ground[x]);
    // a bumper high above the floor is reflected weakly, in its own shadow
    const weak = f.corner && f.low[x] >= 0 ? 1 - 0.75 * Math.min(1, Math.max(0, (g - f.low[x]) / sh - 0.03) / 0.05) : 1;
    for (let d = 0; d < rh; d++) {
      const sy = g - d;
      const ty = g + d + 1;
      if (sy < 0 || ty >= H2) break;
      const si = (sy * sw + x) * 4;
      if (sy >= sh || sy > lowest || !car[si + 3]) continue;
      car.copy(col, (ty * sw + x) * 4, si, si + 3);
      col[(ty * sw + x) * 4 + 3] = Math.round(car[si + 3] * strength * weak * end * (1 - d / rh) ** 1.5);
    }
  }
  const m = await sharp(col, { raw: { width: sw, height: H2, channels: 4 } }).blur(Math.max(0.6, sh * 0.004)).raw().toBuffer();
  for (let x = 0; x < sw; x++) {
    const X = left + x;
    if (X < 0 || X >= OW) continue;
    const e = edge(X);
    for (let y = 0; y < H2; y++) {
      const Y = top + y;
      if (Y < 0 || Y >= OH || Y >= e) continue;
      const i = (y * sw + x) * 4;
      if (m[i + 3]) mix(rgb, (Y * OW + X) * 3, m[i], m[i + 1], m[i + 2], (m[i + 3] / 255) * Math.min(1, (e - Y) / (sh * 0.02)) * (1 - (lines?.[Y * OW + X] || 0)));
    }
  }
}

/** the vehicle's colours, soft and faint, in the shiny floor from line(x) down */
async function floorGlow(sharp: Sharp, rgb: Buffer, car: Buffer, sw: number, sh: number, left: number, OW: number, OH: number, line: (x: number) => number, strength: number): Promise<void> {
  const col = Buffer.alloc(OW * OH * 4);
  for (let x = 0; x < sw; x++) {
    const X = left + x;
    if (X < 0 || X >= OW) continue;
    const from = Math.ceil(line(X));
    for (let y = from; y < OH; y++) {
      const sy = Math.round(sh * 0.9 - (y - from));
      if (sy < 0) break;
      const i = (sy * sw + x) * 4;
      if (car[i + 3] < 128) continue;
      const o = (y * OW + X) * 4;
      car.copy(col, o, i, i + 3);
      col[o + 3] = Math.round(255 * strength * Math.max(0, 1 - (y - from) / (sh * 0.75)) * Math.min(1, (y - from) / (sh * 0.03)));
    }
  }
  const m = await sharp(col, { raw: { width: OW, height: OH, channels: 4 } }).blur(Math.max(0.6, sh * 0.035)).raw().toBuffer();
  for (let i = 0; i < OW * OH; i++) if (m[i * 4 + 3]) mix(rgb, i * 3, m[i * 4], m[i * 4 + 1], m[i * 4 + 2], m[i * 4 + 3] / 255);
}
