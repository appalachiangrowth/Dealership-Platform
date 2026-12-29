import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { VehiclePhotoEnhancerService, dilate, distInside, fillHoles, groundLine, isExteriorShot, pieces, refineMask, subjectBox } from './photo-enhancer.service.js';
import { VehicleFinderService } from './vehicle-finder.service.js';
import { FineCutoutService } from './fine-cutout.service.js';
import { PRESET_MAP } from './studio-backgrounds.js';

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
 */
export type OwnStudioMode = 'studio' | 'plain';
export type OwnStudioResult = { ok: true; buffer: Buffer; ext: 'jpeg'; mime: 'image/jpeg'; width: number; height: number; ms: number } | { ok: false; reason: string };
/** the vehicle's place in the photo, 0 … 1 */
export type VehicleBox = { x0: number; y0: number; x1: number; y1: number };

/** zoom = how much the photo was enlarged */
type Cut = { zoom: number; rgba: Buffer; bw: number; bh: number; cutLeft: boolean; cutRight: boolean; cutBottom: boolean };
type Sharp = NonNullable<Awaited<ReturnType<VehiclePhotoEnhancerService['loadSharp']>>>;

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
const SCENES: Record<OwnStudioMode, { id: string; ground: number; maxW: number; maxH: number; reflection: number; shadow: number }> = {
  studio: { id: 'showroom', ground: 0.875, maxW: 0.88, maxH: 0.68, reflection: 0.24, shadow: 0.92 },
  plain: { id: 'cyclorama', ground: 0.865, maxW: 0.9, maxH: 0.72, reflection: 0.07, shadow: 0.66 },
};

@Injectable()
export class OwnStudioService {
  private readonly log = new Logger('OwnStudio');
  /** cut-outs, so the other background is quick */
  private readonly cache = new Map<string, Cut>();

  constructor(
    private readonly enhancer: VehiclePhotoEnhancerService,
    private readonly finder: VehicleFinderService,
    private readonly fine: FineCutoutService,
  ) {}

  /** Never throws: { ok: false, reason } and the photo stays as it is. */
  async replaceBackground(photo: Buffer, mode: OwnStudioMode = 'studio', box?: VehicleBox | null): Promise<OwnStudioResult> {
    const t0 = Date.now();
    try {
      const st = await this.enhancer.status();
      if (!st.available) return { ok: false, reason: `Our Studio is not ready on this server: ${st.reason}` };
      const key = createHash('sha1').update(photo).update(JSON.stringify(box || '')).digest('hex');
      let cut = this.cache.get(key);
      if (!cut) {
        const r = await this.enhancer.exclusive(() => this.cutOut(photo, box || null), TIMEOUT_MS);
        if (!r.ok) return r;
        cut = r.cut;
        this.cache.set(key, cut);
        while (this.cache.size > CACHE) this.cache.delete(this.cache.keys().next().value as string);
      }
      const out = await this.compose(cut, mode);
      return { ok: true, ext: 'jpeg', mime: 'image/jpeg', ms: Date.now() - t0, ...out };
    } catch (e) {
      return { ok: false, reason: (e as Error).message || 'Our Studio could not make this picture' };
    }
  }

  private async cutOut(photo: Buffer, hint: VehicleBox | null): Promise<{ ok: true; cut: Cut } | { ok: false; reason: string }> {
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
    const raw1 = await this.enhancer.predictMask(rgb, W, H);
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
    const c = grow({ x0: b1.x0 / W, y0: b1.y0 / H, x1: (b1.x1 + 1) / W, y1: (b1.y1 + 1) / H }, W, H, 0.08);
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
      const p2 = await this.enhancer.predictMask(part, cw, ch);
      if (p2) {
        const near = hint ? grow(hint, W, H, 0.01) : b1;
        const found = await this.finder.find(part, cw, ch, { x0: Math.max(0, near.x0 - c.x0), y0: Math.max(0, near.y0 - c.y0), x1: Math.min(cw, near.x1 - c.x0), y1: Math.min(ch, near.y1 - c.y0) });
        const one = (await this.fineMask(sharp, rgb, W, H, c, part, found, p2)) || (found && (await oneVehicle(sharp, p2, found, cw, ch)));
        const raw2 = at(one || p2, Buffer.alloc(W * H)) as Buffer;
        const m2 = one ? outline(raw2, W, H) : await refineMask(sharp, raw2, W, H);
        // the two looks must agree on the vehicle, or the second one is not used
        if (m2 && overlap(m1.alpha, m2.alpha) > (one ? 0.6 : 0.85)) {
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
  private async fineMask(sharp: Sharp, rgb: Buffer, W: number, H: number, c: { x0: number; y0: number; x1: number; y1: number }, part: Buffer, found: Uint8Array | null, raw: Buffer): Promise<Buffer | null> {
    const cutter = await this.fine.open();
    if (!cutter) return null;
    try {
      const cw = c.x1 - c.x0;
      const ch = c.y1 - c.y0;
      const whole = await cutter.mask(rgb, W, H);
      const fine = Buffer.alloc(cw * ch);
      for (let y = 0; y < ch; y++) whole.copy(fine, y * cw, (c.y0 + y) * W + c.x0, (c.y0 + y) * W + c.x1);
      const zoom = cw < W * ZOOM_BELOW ? await cutter.mask(part, cw, ch) : null;
      return await fineVehicle(sharp, fine, zoom, found, raw, cw, ch);
    } catch (e) {
      this.log.warn(`fine cut-out not used: ${(e as Error).message}`);
      return null;
    } finally {
      await cutter.close();
    }
  }

  private async compose(c: Cut, mode: OwnStudioMode): Promise<{ buffer: Buffer; width: number; height: number }> {
    const sharp = (await this.enhancer.loadSharp()) as Sharp;
    const L = SCENES[mode];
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
    const g = floorLine(car, sw, sh);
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

/** a finished mask as refineMask returns it */
function outline(raw: Buffer, W: number, H: number): { alpha: Buffer; dist: Float32Array } {
  const m = Uint8Array.from(raw, (v) => (v >= 128 ? 1 : 0));
  return { alpha: Buffer.from(m.map((v) => v * 255)), dist: distInside(m, W, H) };
}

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
    for (let i = 0; i < n; i++) part[i] = raw[i] > 110 && outside[i] > q ? 1 : 0;
    const ps = pieces(part, W, H);
    const isMirror = ps.list.map((p) => {
      const w = p.x1 - p.x0 + 1;
      const h = p.y1 - p.y0 + 1;
      const cy = (p.sy / p.area - main.y0) / bh;
      return p.area > main.area * 0.0015 && p.area < main.area * 0.02 && w < bw * 0.14 && h < bh * 0.16 && p.area > w * h * 0.5 && cy > 0.08 && cy < 0.5;
    });
    const m = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (ps.label[i] >= 0 && isMirror[ps.label[i]]) m[i] = 1;
    if (!isMirror.some(Boolean)) continue;
    const back = dilate(m, W, H, q + 1); // the part of it between that distance and the outline
    for (let i = 0; i < n; i++) if (back[i] && raw[i] > 110 && !car[i]) mirror[i] = 1;
  }
  return mirror;
}

/**
 * The final mask from the fine cut-out(s): fine = of the whole photo, zoom = of the vehicle's part of it (small in the
 * photo), found = the finder's outline, raw = ISNet's mask. The fine cut-out gives the edge; the others only correct it:
 *  - a part the finder has and the fine cut-out left out (a piece of the roof) comes back;
 *  - a large part the finder does not have (a car beside the vehicle) goes;
 *  - side mirrors the fine cut-out left out come back from ISNet's mask.
 * null = they do not show the same vehicle.
 */
async function fineVehicle(sharp: Sharp, fine: Buffer, zoom: Buffer | null, found: Uint8Array | null, raw: Buffer, W: number, H: number): Promise<Buffer | null> {
  const n = W * H;
  const out = Buffer.from(fine);
  if (zoom) for (let i = 0; i < n; i++) out[i] = found?.[i] ? Math.max(fine[i], zoom[i]) : Math.min(fine[i], zoom[i]);
  const biggest = (m: Uint8Array) => {
    const p = pieces(m, W, H);
    return { label: p.label, main: p.list.sort((a, b) => b.area - a.area)[0] };
  };
  const solid = () => Uint8Array.from(out, (v) => (v >= 128 ? 1 : 0));

  if (found) {
    const f = biggest(found);
    if (!f.main) return null;
    let car: Uint8Array = Uint8Array.from(f.label, (v) => (v === f.main.id ? 1 : 0));
    car = fillHoles(car, W, H, f.main.area * 0.1);
    if (overlap(Buffer.from(car.map((v) => v * 255)), out) < 0.7) return null;
    const r = Math.max(4, Math.round((f.main.x1 - f.main.x0 + 1) * 0.008));
    const inside = distInside(car, W, H);
    const outside = distInside(car.map((v) => 1 - v), W, H);
    const wrong = new Uint8Array(n);
    const mark = (test: (i: number) => boolean, least: number) => {
      const m = new Uint8Array(n);
      for (let i = 0; i < n; i++) m[i] = test(i) ? 1 : 0;
      const p = pieces(m, W, H);
      for (let i = 0; i < n; i++) if (p.label[i] >= 0 && p.list.find((x) => x.id === p.label[i])!.area > f.main.area * least) wrong[i] = 1;
    };
    // not near the floor: there the finder takes shadow for tyre
    const floor = (f.main.y0 + (f.main.y1 - f.main.y0) * 0.65) * W;
    mark((i) => out[i] < 110 && inside[i] > r && i < floor, 0.002);
    mark((i) => out[i] > 110 && outside[i] > r, 0.02);
    if (wrong.some(Boolean)) {
      const there = dilate(wrong, W, H, r * 2.5);
      const smooth = await sharp(Buffer.from(car.map((v) => v * 255)), { raw: { width: W, height: H, channels: 1 } }).blur(Math.max(1.2, r * 0.3)).toColourspace('b-w').raw().toBuffer();
      for (let i = 0; i < n; i++) if (there[i]) out[i] = smooth[i];
    }
  }

  const b = biggest(solid());
  if (!b.main || b.main.area < n * 0.03) return null;
  const r = Math.max(3, Math.round((b.main.x1 - b.main.x0 + 1) * 0.004));
  let car: Uint8Array = Uint8Array.from(b.label, (v) => (v === b.main.id ? 1 : 0));
  car = fillHoles(car, W, H, b.main.area * 0.1);
  for (let i = 0; i < n; i++) if (car[i] && b.label[i] !== b.main.id) out[i] = 255;
  const mirror = mirrors(raw, car, distInside(car.map((v) => 1 - v), W, H), b.main, r, W, H);
  if (mirror.some(Boolean)) {
    const area = dilate(mirror, W, H, r * 1.6);
    for (let i = 0; i < n; i++) if (area[i]) out[i] = Math.max(out[i], raw[i]);
  }
  // nothing loose
  const all = biggest(Uint8Array.from(out, (v) => (v >= 110 ? 1 : 0)));
  if (!all.main) return null;
  const near = dilate(Uint8Array.from(all.label, (v) => (v === all.main.id ? 1 : 0)), W, H, 3);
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

type Floor = { low: Int32Array; ground: Float32Array; first: number; last: number };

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
    const c = Math.exp(-gap / (sh * 0.012));
    if (c > 0.05) for (let y = Math.max(0, Math.floor((g - sh * 0.03) / S)); y <= Math.min(h - 1, Math.ceil((g + sh * 0.004) / S)); y++) touch[y * w + cx] = Math.round(255 * c);
  }
  const blur = (b: Buffer, s: number) => sharp(b, { raw: { width: w, height: h, channels: 1 } }).blur(Math.max(0.5, s / S)).toColourspace('b-w').raw().toBuffer();
  const [a, b, wide] = [await blur(under, sh * 0.012), await blur(touch, sh * 0.006), await blur(under, sh * 0.055)];
  const rgba = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const v = 1 - (1 - 0.72 * (a[i] / 255)) * (1 - 0.85 * (b[i] / 255)) * (1 - 0.42 * (wide[i] / 255));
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
