import { Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import { VehiclePhotoEnhancerService, groundLine, isExteriorShot, refineMask, subjectBox } from './photo-enhancer.service.js';
import { PRESET_MAP } from './studio-backgrounds.js';

/**
 * OUR STUDIO: our own background replacement for vehicle photos, next to Photoroom (for comparing the two).
 * It uses the packages and the segmentation model Photo Studio already has (photo-enhancer.service.ts, one queue, one
 * loaded model); Photo Studio itself is not changed. What is different here:
 *  1. CUT-OUT IN TWO LOOKS: the vehicle is found in the whole photo (or by the box the AI gave), then the model looks a
 *     second time at that part only. It gets far more pixels for mirrors, rails and tyres, and cars next to it are out.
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

type Cut = { rgba: Buffer; bw: number; bh: number; cutLeft: boolean; cutRight: boolean; cutBottom: boolean };
type Sharp = NonNullable<Awaited<ReturnType<VehiclePhotoEnhancerService['loadSharp']>>>;

const WORK_MAX = 2400;
const OUT_MIN = 1600;
const OUT_MAX = 2400;
const CACHE = 12;
const SCENES: Record<OwnStudioMode, { id: string; ground: number; maxW: number; maxH: number; reflection: number; shadow: number }> = {
  studio: { id: 'showroom', ground: 0.875, maxW: 0.88, maxH: 0.68, reflection: 0.24, shadow: 0.92 },
  plain: { id: 'cyclorama', ground: 0.865, maxW: 0.9, maxH: 0.72, reflection: 0.07, shadow: 0.66 },
};

@Injectable()
export class OwnStudioService {
  /** cut-outs, so the other background is quick */
  private readonly cache = new Map<string, Cut>();

  constructor(private readonly enhancer: VehiclePhotoEnhancerService) {}

  /** Never throws: { ok: false, reason } and the photo stays as it is. */
  async replaceBackground(photo: Buffer, mode: OwnStudioMode = 'studio', box?: VehicleBox | null): Promise<OwnStudioResult> {
    const t0 = Date.now();
    try {
      const st = await this.enhancer.status();
      if (!st.available) return { ok: false, reason: `Our Studio is not ready on this server: ${st.reason}` };
      const key = createHash('sha1').update(photo).update(JSON.stringify(box || '')).digest('hex');
      let cut = this.cache.get(key);
      if (!cut) {
        const r = await this.enhancer.exclusive(() => this.cutOut(photo, box || null));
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
    const work = await sharp(photo, { failOn: 'none' })
      .rotate()
      .resize(WORK_MAX, WORK_MAX, { fit: 'inside', withoutEnlargement: true })
      .removeAlpha()
      .toColourspace('srgb')
      .raw()
      .toBuffer({ resolveWithObject: true });
    const { width: W, height: H, channels } = work.info;
    const rgb = work.data;
    if (channels !== 3) return { ok: false, reason: 'unsupported color format' };
    if (Math.min(W, H) < 200) return { ok: false, reason: 'the photo is too small' };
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
    if (cw * ch < W * H * 0.9) {
      const part = await sharp(rgb, { raw: { width: W, height: H, channels: 3 } }).extract({ left: c.x0, top: c.y0, width: cw, height: ch }).raw().toBuffer();
      const p2 = await this.enhancer.predictMask(part, cw, ch);
      if (p2) {
        const raw2 = Buffer.alloc(W * H);
        for (let y = 0; y < ch; y++) p2.copy(raw2, (c.y0 + y) * W + c.x0, y * cw, (y + 1) * cw);
        const m2 = await refineMask(sharp, raw2, W, H);
        // the two looks must agree on the vehicle, or the second one is not used
        if (m2 && overlap(m1.alpha, m2.alpha) > 0.85) {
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
        rgba,
        bw,
        bh,
        cutLeft: box.x0 <= e && edge(bh, (y) => y * bw + 5) > 0.15,
        cutRight: box.x1 >= W - 1 - e && edge(bh, (y) => y * bw + bw - 6) > 0.15,
        cutBottom: box.y1 >= H - 1 - e && edge(bw, (x) => (bh - 6) * bw + x) > 0.3,
      },
    };
  }

  private async compose(c: Cut, mode: OwnStudioMode): Promise<{ buffer: Buffer; width: number; height: number }> {
    const sharp = (await this.enhancer.loadSharp()) as Sharp;
    const L = SCENES[mode];
    const aspect = 4 / 3;
    // a picture big enough that the vehicle keeps its own size
    const maxW = c.cutLeft && c.cutRight ? 1 : L.maxW;
    const fit = (w: number) => Math.min((w * maxW) / c.bw, ((w / aspect) * L.maxH) / c.bh);
    const OW = Math.round(Math.min(OUT_MAX, Math.max(OUT_MIN, 1 / fit(1))));
    const OH = Math.round(OW / aspect);
    const k = Math.min(fit(OW), 1.8);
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
    for (let y = Math.max(0, Math.floor(y0 / S)); y <= Math.min(h - 1, Math.ceil(g / S)); y++) {
      const t = Math.max(0, Math.min(1, (g - y * S) / (sh * 0.09)));
      under[y * w + cx] = Math.round(255 * end * (0.62 + 0.38 * t));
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
