import { BadRequestException, HttpException, Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync } from 'node:fs';
import { readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { aiAllowed, aiConfig, AiError, extractJson, oaiCall } from './ai.provider.js';
import { AiService } from './ai.service.js';
import { normalize, vinOk } from './ai.vehicle.js';
import { audioWav, chooseMoments, EDGE_TURN, photoJpeg, skyEdge, snapPhotoJpeg, ffmpegMissing, FFMPEG, frameJpeg, grayStats, imageJpeg, probe, run, scan, type Edge, type Moment } from './ai.walkaround.media.js';
import { inForeground } from '../common/background-video.js';
import { Spin360Service } from '../vehicles/spin360.service.js';
import { outsideGeometry, readBox, type Geometry } from './ai.walkaround.geometry.js';
import { ORIENT_PROMPT, WALK_KINDS, WALK_RULES, WALK_SHAPE } from './ai.walkaround.prompts.js';
import { selectWalkaround, SLOT_LABEL, smoothTallies, walkScore, type EdgeTally, type Pick as WalkPick, type WalkAngle, type WalkFrame } from './ai.walkaround.select.js';

/**
 * Walkaround video → listing photos, done ONCE on the server and stored by content:
 *   upload → SHA-256 of the video (+ the dealer's shutter photos) → FFmpeg scan (sharpness of every moment) → candidate
 *   frames spread over the whole video → AI step 1: where is "down" in each frame (smoothed over time, so one misread
 *   frame can't turn a photo) → frames turned upright by FFmpeg → AI step 2: vehicle facts + what each frame shows and
 *   how good it is → score-based choice and order (ai.walkaround.select.ts) → full-size JPEGs + result.json on disk.
 * Every portal asks for the same video by the same hash and gets the same stored photos in the same order.
 *
 * Storage: AI_WALKAROUND_DIR or backend/storage/walkaround/<key>/ (kept 60 days, at most 400 videos). The key also holds
 * WALK_VERSION and the vision model, so a new version or model never reuses an old result.
 */
export const WALK_VERSION = 'w4-2026-12-09';
const ROOT = process.env.AI_WALKAROUND_DIR || join(process.cwd(), 'storage', 'walkaround');
export const WALK_TMP = join(ROOT, '_upload');
const KEY_RE = /^[a-f0-9]{64}$/;
const PHOTO_RE = /^p\d{2}\.jpg$/;
const KEEP_MS = 60 * 24 * 3600 * 1000;
const KEEP_MAX = 400;
/** frames per AI call */
const ORIENT_BATCH = 8;
const CLASSIFY_BATCH = 12;
/** a frame darker than this (mean brightness 0-255) gets the dim-light enhancement */
const DIM_LUMA = 85;
/**
 * a whole car's box is always wider than tall when the frame is upright (measured: even a tight straight front of a tall
 * truck in an upright portrait frame is 1.06 wide per 1 tall); below this the frame is still turned 90°
 */
const TALL = 0.95;

type Job = { status: 'queued' | 'running' | 'done' | 'error'; step: string; detail: string; error?: string; at: number };
export type WalkPhoto = { file: string; n: number; t: number; angle: string; label: string; slot: string; group: number; score: number; manual?: boolean };
export type WalkResult = {
  v: string;
  id: string;
  model: string;
  dur: number;
  checked: number;
  candidates: number;
  findings: any;
  closeups: any;
  photos: WalkPhoto[];
  missing: string[];
  turned: number;
};
type UpFile = { path: string; originalname?: string; size?: number };

@Injectable()
export class WalkaroundService implements OnModuleInit {
  private jobs = new Map<string, Job>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly ai: AiService,
    private readonly spin360: Spin360Service,
  ) {}

  onModuleInit() {
    mkdirSync(WALK_TMP, { recursive: true });
  }

  /** the upload: a stored result is returned at once; otherwise the job is queued (one video at a time) */
  async start(tenantId: string, files: { video?: UpFile[]; snaps?: UpFile[] }, body: { snapTimes?: string }) {
    const video = files?.video?.[0];
    const snaps = (files?.snaps || []).slice(0, 20);
    const cleanup = () => Promise.all([video, ...snaps].filter(Boolean).map((f) => unlink(f!.path).catch(() => null)));
    try {
      if (!video) throw new BadRequestException('No video received.');
      const missing = await ffmpegMissing();
      if (missing) throw new HttpException({ statusCode: 503, message: missing, code: 'NO_FFMPEG' }, 503);
      const c = aiConfig();
      if (!c.key) throw new HttpException({ statusCode: 503, message: `AI is not set up yet: add ${c.keyEnv} to the backend .env file.` }, 503);
      if (!c.oai) throw new BadRequestException('The video feature needs Gemini, OpenRouter or Qwen (AI_PROVIDER=gemini).');
      const h = createHash('sha256');
      h.update(await sha256File(video.path));
      for (const s of snaps) h.update(`|${await sha256File(s.path)}`);
      h.update(`|${WALK_VERSION}|${c.visionModel}`);
      const id = h.digest('hex');
      const dir = join(ROOT, id);
      // Apex Drift dealers: the same video also becomes the vehicle's 360° view and website video once it is saved
      await this.spin360.hold(tenantId, id, video.path, join(dir, 'frames.json'));
      const done = await this.read(id);
      if (done) {
        await cleanup();
        return { id, status: 'done', result: done };
      }
      const running = this.jobs.get(id);
      if (running && (running.status === 'queued' || running.status === 'running')) {
        await cleanup();
        return { id, status: running.status, step: running.step, detail: running.detail };
      }
      if (!aiAllowed(tenantId, c.maxPerHour)) throw new HttpException({ statusCode: 429, message: 'The hourly limit of AI requests has been reached. Try again later.' }, 429);
      await rm(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      await rename(video.path, join(dir, 'video.bin'));
      const times = parseTimes(body?.snapTimes, snaps.length);
      for (let i = 0; i < snaps.length; i++) await rename(snaps[i].path, join(dir, `snap${String(i + 1).padStart(2, '0')}.bin`));
      const job: Job = { status: 'queued', step: 'queued', detail: 'Waiting for the video before it', at: Date.now() };
      this.jobs.set(id, job);
      // a dealer waits for this: background video work stands still meanwhile
      this.queue = inForeground(() => this.queue.then(() => this.process(tenantId, id, dir, times, job))).catch(() => null);
      return { id, status: job.status, step: job.step, detail: job.detail };
    } catch (e) {
      await cleanup();
      throw e;
    }
  }

  /** a job's state, or its stored result */
  async status(id: string) {
    if (!KEY_RE.test(id)) throw new BadRequestException('Bad video id.');
    const done = await this.read(id);
    if (done) return { id, status: 'done', result: done };
    const j = this.jobs.get(id);
    if (!j) throw new NotFoundException('This video is not being processed (it may have expired). Upload it again.');
    return { id, status: j.status, step: j.step, detail: j.detail, error: j.error };
  }

  /** the path of a stored listing photo */
  photoPath(id: string, file: string) {
    if (!KEY_RE.test(id) || !PHOTO_RE.test(file)) throw new BadRequestException('Bad photo name.');
    const p = join(ROOT, id, file);
    if (!existsSync(p)) throw new NotFoundException('Photo not found.');
    return p;
  }

  private async read(id: string): Promise<WalkResult | null> {
    try {
      const r = JSON.parse(await readFile(join(ROOT, id, 'result.json'), 'utf8')) as WalkResult;
      return r && r.v === WALK_VERSION && Array.isArray(r.photos) ? r : null;
    } catch {
      return null;
    }
  }

  private async process(tenantId: string, id: string, dir: string, snapTimes: number[], job: Job) {
    const step = (s: string, d: string) => {
      job.status = 'running';
      job.step = s;
      job.detail = d;
      job.at = Date.now();
    };
    const file = join(dir, 'video.bin');
    try {
      step('frames', 'Reading the video');
      const p = await probe(file);
      if (!(p.dur >= 3)) throw new Error('The video is too short. Film at least 30 seconds around the car.');
      if (p.dur > 600) throw new Error('The video is longer than 10 minutes. Please film a shorter walkaround.');
      const moments = await scan(file, p);
      const cands = chooseMoments(moments, p.dur);
      step('frames', `Checked ${moments.length} moments of your ${Math.round(p.dur)} s video, kept ${cands.length} sharp frames`);

      // the frames to judge: the video's candidates in time order, then the dealer's shutter photos
      type Src = { n: number; t: number; m: Pick<Moment, 'sharp' | 'sig' | 'edges' | 'luma'>; snap?: string };
      const src: Src[] = cands.map((m, i) => ({ n: i + 1, t: m.t, m }));
      const snapFiles = (await readdir(dir)).filter((f) => /^snap\d{2}\.bin$/.test(f)).sort();
      for (let i = 0; i < snapFiles.length; i++) {
        const sp = join(dir, snapFiles[i]);
        try {
          src.push({ n: src.length + 1, t: snapTimes[i] ?? 0, m: await imageStats(sp), snap: sp });
        } catch {
          /* an unreadable photo is skipped */
        }
      }
      const jpg = (s: Src, turn: 0 | 90 | 180 | 270, long: number, q: number) => (s.snap ? imageJpeg(s.snap, turn, long, q) : frameJpeg(file, s.t, turn, long, q));

      // AI step 1: which way is down (frames as stored), smoothed over time for the video frames
      step('orient', 'Finding which way is up in every frame');
      const thumbs = await mapLimit(src, 4, (s) => jpg(s, 0, 512, 5));
      const votes = await this.orient(thumbs, (k, n) => step('orient', `Finding which way is up (${k} of ${n} parts)`));
      // each frame: the AI's answer + the sky test (outside frames only: the sky is the brightest edge outdoors). On
      // three real walkarounds the sky test named the true bottom of 62 of 64 outside frames, so for an outside frame
      // with a clear sky it outweighs a single AI answer (the AI once called a whole run of sideways frames upright).
      const aiPart = (v: (typeof votes)[number]) => (v.answered ? (v.sure ? 2 : 0.7) * (v.outside ? 1.5 : 1) : 0);
      const tallies: EdgeTally[] = src.map((s) => {
        const v = votes[s.n - 1];
        const t: EdgeTally = {};
        if (v.answered) t[v.edge] = aiPart(v);
        const sky = skyEdge(s.m.edges);
        const skyW = v.answered ? (v.outside ? (sky.strength >= 12 ? 3.5 : 1.5) : 0) : sky.strength >= 12 ? 1.5 : 0.5;
        if (skyW) t[sky.edge] = (t[sky.edge] || 0) + skyW;
        return t;
      });
      const vid = src.filter((s) => !s.snap);
      const smooth = smoothTallies(vid.map((s) => tallies[s.n - 1]));
      const edge = new Map<number, Edge>();
      vid.forEach((s, i) => edge.set(s.n, smooth[i]));
      src.filter((s) => s.snap).forEach((s) => edge.set(s.n, smoothTallies([tallies[s.n - 1]])[0]));

      // AI step 2 (upright frames): the vehicle facts and what every frame is worth
      step('ai', 'AI is reading the video');
      const upright = await mapLimit(src, 4, (s) => jpg(s, EDGE_TURN[edge.get(s.n)!], 768, 4));
      const audio = p.hasAudio ? await audioWav(file, 150) : null;
      const cls = await this.classify(upright, audio, (k, n) => step('ai', `AI is reading the video (${k} of ${n} parts)`));

      // the shape check: a whole car is always wider than tall. A whole-car box that is clearly taller than wide means
      // the frame is still turned 90° (the AI's first answer was wrong): those frames get a strong vote for the other
      // way (which of the two sides is the ground: the sky test on that axis), the turns are smoothed again, and every
      // frame whose turn changed is taken again and judged again.
      const dims = (turn: number) => (turn % 180 === 90 ? { W: p.h, H: p.w } : { W: p.w, H: p.h });
      let reshaped = 0;
      const overturned = new Map<number, number>();
      const flips = new Map<string, number>();
      for (const s of src) {
        const g = cls.geo.get(s.n);
        if (!g || g.closeup || g.touches.length > 1 || !g.boxW || !g.boxH) continue;
        const turn = EDGE_TURN[edge.get(s.n)!];
        const { W, H } = dims(turn);
        if ((g.boxW * W) / (g.boxH * H) >= TALL) continue;
        // the frame must be turned a quarter more: of the two edges across the current one, the darker is the ground
        const cur = edge.get(s.n)!;
        const across: Edge[] = cur === 'bottom' || cur === 'top' ? ['left', 'right'] : ['top', 'bottom'];
        const e = s.m.edges; // top, right, bottom, left as stored
        const lum: Record<Edge, number> = { top: e[0], right: e[1], bottom: e[2], left: e[3] };
        const ground = lum[across[0]] <= lum[across[1]] ? across[0] : across[1];
        tallies[s.n - 1][ground] = (tallies[s.n - 1][ground] || 0) + 6;
        reshaped++;
        const v = votes[s.n - 1];
        if (v.answered && v.edge !== ground) {
          overturned.set(v.batch, (overturned.get(v.batch) || 0) + 1);
          flips.set(v.edge, (flips.get(v.edge) || 0) + 1);
        }
      }
      // the AI wrong the same way 3+ times across the video (80 % of the overturns): it is blind on this video, so every
      // frame where it gave that same answer without the sky test agreeing drops the AI's answer
      const flipTotal = [...flips.values()].reduce((a, b) => a + b, 0);
      const [blind, blindN] = [...flips.entries()].sort((a, b) => b[1] - a[1])[0] || ['', 0];
      if (flipTotal >= 3 && blindN >= 0.8 * flipTotal) {
        let dropped = 0;
        src.forEach((s) => {
          const v = votes[s.n - 1];
          const sky = skyEdge(s.m.edges);
          if (!v.answered || v.edge !== blind || (v.outside && sky.edge === blind && sky.strength >= 12)) return;
          const t = tallies[s.n - 1];
          t[v.edge] = Math.max(0, (t[v.edge] || 0) - aiPart(v));
          if (!t[v.edge]) delete t[v.edge];
          dropped++;
        });
        console.warn(`[walkaround] the AI said "${blind}" wrongly ${blindN} times: its unconfirmed "${blind}" answers (${dropped}) dropped`);
      }
      // an AI batch the shape check overturned twice or more can't be trusted on ANY of its frames (cabin frames have no
      // shape check): its answers are dropped, those frames follow the sky test, the shape check and their neighbours
      for (const [b, k] of overturned) {
        if (k < 2) continue;
        src.forEach((s) => {
          const v = votes[s.n - 1];
          if (v.answered && v.batch === b && tallies[s.n - 1][v.edge]) {
            tallies[s.n - 1][v.edge] = Math.max(0, tallies[s.n - 1][v.edge]! - aiPart(v));
            if (!tallies[s.n - 1][v.edge]) delete tallies[s.n - 1][v.edge];
          }
        });
        console.warn(`[walkaround] orientation part ${b + 1}: ${k} answers contradicted by the car shape, its answers dropped`);
      }
      if (reshaped) {
        const again = smoothTallies(vid.map((s) => tallies[s.n - 1]));
        const changed = vid.filter((s, i) => again[i] !== edge.get(s.n));
        vid.forEach((s, i) => edge.set(s.n, again[i]));
        if (changed.length) {
          console.warn(`[walkaround] shape check: ${reshaped} car boxes taller than wide → ${changed.length} frames turned again`);
          step('ai', `Turning ${changed.length} frames the other way and reading them again`);
          const imgs = await mapLimit(changed, 4, (s) => jpg(s, EDGE_TURN[edge.get(s.n)!], 768, 4));
          const fix = await this.classify(imgs, null, () => null).catch(() => null);
          changed.forEach((s, k) => {
            const n = k + 1;
            cls.frames.delete(s.n);
            cls.geo.delete(s.n);
            if (fix?.frames.has(n)) cls.frames.set(s.n, fix.frames.get(n)!);
            if (fix?.geo.has(n)) cls.geo.set(s.n, fix.geo.get(n)!);
            if (fix?.raw.has(n)) cls.raw.set(s.n, fix.raw.get(n));
          });
        }
      }
      const turnedFinal = src.filter((s) => edge.get(s.n) !== 'bottom').length;
      // safety net: an outside photo whose whole-car box is STILL taller than wide is sideways: never published
      for (const s of src) {
        const g = cls.geo.get(s.n);
        if (!g || g.closeup || g.touches.length > 1 || !g.boxW || !g.boxH) continue;
        const { W, H } = dims(EDGE_TURN[edge.get(s.n)!]);
        if ((g.boxW * W) / (g.boxH * H) < TALL) {
          cls.frames.delete(s.n);
          console.warn(`[walkaround] frame ${s.n} left out: its car is taller than wide (still turned)`);
        }
      }

      // the choice and the order
      step('photos', 'Choosing and ordering the photos');
      const frames: WalkFrame[] = src.map((s) => ({ n: s.n, t: s.t, sharp: s.m.sharp, sig: s.m.sig, manual: !!s.snap, ai: cls.frames.get(s.n) || null }));
      const sel = selectWalkaround(frames);
      // every frame's raw AI answer, the measured geometry and its score, next to the result (for checking any frame)
      const maxSharp = Math.max(1e-9, ...frames.map((f) => f.sharp));
      const debug = src.map((s, i) => ({
        n: s.n,
        t: s.t,
        ...(s.snap ? { snap: true } : {}),
        turn: EDGE_TURN[edge.get(s.n)!],
        orient: { ai: votes[s.n - 1], sky: skyEdge(s.m.edges), tally: tallies[s.n - 1] },
        sharp_measured: Math.round(s.m.sharp * 100) / 100,
        ai_raw: cls.raw.get(s.n) ?? null,
        angle: frames[i].ai?.angle ?? null,
        framing: frames[i].ai?.framing ?? null,
        sharpness: frames[i].ai?.sharpness ?? null,
        geometry: cls.geo.get(s.n) ?? null,
        score: walkScore(frames[i], maxSharp),
        photo: sel.photos.findIndex((p) => p.n === s.n) + 1 || null,
      }));
      await writeFile(join(dir, 'frames.json'), JSON.stringify({ v: WALK_VERSION, id, frames: debug }, null, 1));
      const photos: WalkPhoto[] = [];
      for (let k = 0; k < sel.photos.length; k++) {
        const ph: WalkPick = sel.photos[k];
        const s = src[ph.n - 1];
        const name = `p${String(k + 1).padStart(2, '0')}.jpg`;
        // the final photo: upright, enhanced (upscale, denoise, levels, shadow lift, colour, sharpen), JPEG quality 92
        const turn = EDGE_TURN[edge.get(s.n)!];
        const opts = { dim: s.m.luma < DIM_LUMA, cover: k === 0 };
        const out = s.snap ? await snapPhotoJpeg(s.snap, turn, await probe(s.snap).then((q) => Math.max(q.w, q.h)).catch(() => 1920), opts) : await photoJpeg(file, s.t, turn, Math.max(p.w, p.h), opts);
        await writeFile(join(dir, name), out);
        step('photos', `Saving the photos (${k + 1} of ${sel.photos.length})`);
        photos.push({ file: name, n: ph.n, t: s.t, angle: ph.angle, label: SLOT_LABEL[ph.angle] || ph.angle, slot: ph.slot, group: ph.group, score: ph.score, ...(s.snap ? { manual: true } : {}) });
      }

      // VIN / odometer close-ups, full size and upright
      step('close', 'Reading the VIN and the mileage');
      let closeups: any = null;
      try {
        const by = (a: WalkAngle) => src.filter((s) => cls.frames.get(s.n)?.angle === a).sort((x, y) => (cls.frames.get(y.n)!.sharpness - cls.frames.get(x.n)!.sharpness) || x.n - y.n);
        const vinN = [...new Set([...cls.vinFrames, ...by('vin_label').map((s) => s.n)])].slice(0, 2);
        const odoN = [...new Set([...by('instrument_cluster').map((s) => s.n), ...cls.odoFrames])].slice(0, 2);
        const imgs: { kind: string; data: string }[] = [];
        for (const n of vinN) imgs.push({ kind: 'VIN sticker', data: (await jpg(src[n - 1], EDGE_TURN[edge.get(n)!], 1800, 2)).toString('base64') });
        for (const n of odoN) imgs.push({ kind: 'instrument cluster / odometer', data: (await jpg(src[n - 1], EDGE_TURN[edge.get(n)!], 1800, 2)).toString('base64') });
        if (imgs.length) closeups = await this.ai.readCloseups(tenantId, { images: imgs });
      } catch {
        closeups = null;
      }

      const result: WalkResult = {
        v: WALK_VERSION,
        id,
        model: aiConfig().visionModel,
        dur: p.dur,
        checked: moments.length,
        candidates: src.length,
        findings: cls.findings,
        closeups,
        photos,
        missing: sel.missing,
        turned: turnedFinal,
      };
      await writeFile(join(dir, 'result.json'), JSON.stringify(result));
      await unlink(file).catch(() => null);
      for (const f of snapFiles) await unlink(join(dir, f)).catch(() => null);
      console.log(`[walkaround] ${id.slice(0, 12)} ${photos.length} photos from ${src.length} frames (${turnedFinal} turned upright), ${Math.round(p.dur)} s video`);
      job.status = 'done';
      job.step = 'done';
      job.detail = '';
      void this.prune();
    } catch (e) {
      const msg = e instanceof AiError || e instanceof Error ? e.message : 'Something went wrong';
      console.error(`[walkaround] ${id.slice(0, 12)} failed: ${msg}`);
      job.status = 'error';
      job.error = msg;
      await rm(dir, { recursive: true, force: true }).catch(() => null);
    }
  }

  /**
   * AI step 1 on the frames as stored: their true bottom, how sure, and whether it is an outside shot. Asked 8 frames
   * at a time; frames left without an answer (a failed or incomplete reply) are asked again in a second round, so one
   * bad reply can't leave a run of frames unturned. A frame still unanswered is decided by the sky test and its
   * neighbours.
   */
  private async orient(imgs: Buffer[], progress: (k: number, n: number) => void) {
    type Vote = { edge: Edge; sure: boolean; outside: boolean; answered: boolean; batch: number };
    const out: Vote[] = imgs.map(() => ({ edge: 'bottom', sure: false, outside: false, answered: false, batch: -1 }));
    const ask = async (part: { b: Buffer; i: number }[], batch: number) => {
      const content: unknown[] = [];
      part.forEach(({ b }, k) => {
        content.push({ type: 'text', text: `Frame ${k + 1}` });
        content.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b.toString('base64')}` } });
      });
      content.push({ type: 'text', text: ORIENT_PROMPT });
      const raw = await retry(async () => extractJson((await oaiCall([{ role: 'user', content }], 400 + 60 * part.length, true, { deterministic: true, vision: true, tag: `walkaround orient (${part.length})` })).text)).catch(() => null);
      for (const x of Array.isArray(raw?.frames) ? raw.frames : []) {
        const k = Math.trunc(Number(x?.n)) - 1;
        const e = String(x?.bottom_edge || '').toLowerCase();
        if (k < 0 || k >= part.length || !['bottom', 'left', 'top', 'right'].includes(e)) continue;
        out[part[k].i] = { edge: e as Edge, sure: x?.sure === true || x?.sure === 'true', outside: x?.outside === true || x?.outside === 'true', answered: true, batch };
      }
    };
    const parts = chunk(imgs.map((b, i) => ({ b, i })), ORIENT_BATCH);
    let done = 0;
    await mapLimit(parts, 3, async (part, pi) => {
      await ask(part, pi);
      progress(++done, parts.length);
    });
    const missing = imgs.map((b, i) => ({ b, i })).filter(({ i }) => !out[i].answered);
    if (missing.length) {
      console.warn(`[walkaround] orientation: ${missing.length} frames unanswered, asking again`);
      await mapLimit(chunk(missing, 4), 3, (part, k) => ask(part, parts.length + k));
    }
    return out;
  }

  /** AI step 2 on the upright frames, in parts (sound with the first part): facts merged, one verdict per frame */
  private async classify(imgs: Buffer[], audio: Buffer | null, progress: (k: number, n: number) => void) {
    const parts = chunk(imgs.map((b, i) => ({ b, i })), CLASSIFY_BATCH);
    const prompt = `${WALK_RULES}\n\nReply with ONLY this JSON (no other text):\n${WALK_SHAPE}`;
    let done = 0;
    const results = await mapLimit(parts, 2, async (part, pi) => {
      const build = (withAudio: boolean) => {
        const content: unknown[] = [];
        part.forEach(({ b }, k) => {
          content.push({ type: 'text', text: `Frame ${k + 1}` });
          content.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b.toString('base64')}` } });
        });
        if (withAudio) {
          content.push({ type: 'text', text: 'Audio of the dealer talking while filming:' });
          content.push({ type: 'input_audio', input_audio: { data: audio!.toString('base64'), format: 'wav' } });
        }
        content.push({ type: 'text', text: prompt + (withAudio ? '' : '\n(No audio in this part: spoken_notes must be [].)') });
        return [{ role: 'user', content }];
      };
      const maxTok = Math.min(10000, 1800 + 200 * part.length);
      let withAudio = pi === 0 && !!audio;
      const raw = await retry(async () => {
        try {
          return extractJson((await oaiCall(build(withAudio), maxTok, true, { deterministic: true, vision: true, tag: `walkaround frames (${part.length})` })).text);
        } catch (e) {
          if (!withAudio) throw e;
          withAudio = false; // the model refused the sound: read the pictures only
          return extractJson((await oaiCall(build(false), maxTok, true, { deterministic: true, vision: true, tag: `walkaround frames (${part.length})` })).text);
        }
      }).catch(() => null);
      progress(++done, parts.length);
      return { part, raw, withAudio };
    });
    const frames = new Map<number, WalkFrame['ai'] & {}>();
    const rawOf = new Map<number, unknown>();
    const geo = new Map<number, Geometry>();
    const vinFrames: number[] = [];
    const odoFrames: number[] = [];
    const facts: any[] = [];
    for (const r of results) {
      if (!r.raw) continue;
      const f = normalize(r.raw);
      const vin = r.raw?.vin_in_video;
      f.vin_in_video =
        vin && typeof vin === 'object'
          ? { value: vin.value ? String(vin.value).replace(/[^A-Za-z0-9]/g, '').toUpperCase() : null, confidence: vin.confidence || 'low', evidence: String(vin.evidence ?? '') }
          : { value: null, confidence: 'low', evidence: 'not visible' };
      if (f.vin_in_video.value && !vinOk(f.vin_in_video.value)) f.vin_in_video.confidence = 'low';
      f.seen_vehicle = String(r.raw?.seen_vehicle ?? '').replace(/^null$/i, '');
      f.spoken_notes = r.withAudio ? (Array.isArray(r.raw?.spoken_notes) ? r.raw.spoken_notes : []).map(String).filter(Boolean) : [];
      facts.push(f);
      for (const x of Array.isArray(r.raw?.frames) ? r.raw.frames : []) {
        const k = Math.trunc(Number(x?.n)) - 1;
        if (k < 0 || k >= r.part.length) continue;
        const n = r.part[k].i + 1;
        rawOf.set(n, x);
        const v = frameVerdict(x);
        if (v) {
          frames.set(n, v.ai);
          if (v.geometry) geo.set(n, v.geometry);
        }
      }
      const nums = (a: unknown) => (Array.isArray(a) ? a : []).map((n) => Math.trunc(Number(n)) - 1).filter((k) => k >= 0 && k < r.part.length).map((k) => r.part[k].i + 1);
      vinFrames.push(...nums(r.raw?.vin_frames));
      odoFrames.push(...nums(r.raw?.odometer_frames));
    }
    if (!facts.length) throw new AiError('The AI could not read this video right now. Please try again in a minute.', 503);
    return { findings: mergeFacts(facts), frames, raw: rawOf, geo, vinFrames: [...new Set(vinFrames)], odoFrames: [...new Set(odoFrames)] };
  }

  /** results older than 60 days, and the oldest beyond 400 videos, are removed */
  private async prune() {
    try {
      const now = Date.now();
      const dirs = (await readdir(ROOT)).filter((d) => KEY_RE.test(d));
      const info = await Promise.all(dirs.map(async (d) => ({ d, t: (await stat(join(ROOT, d)).catch(() => null))?.mtimeMs ?? 0 })));
      info.sort((a, b) => b.t - a.t);
      for (let i = 0; i < info.length; i++) {
        if (i >= KEEP_MAX || now - info[i].t > KEEP_MS) {
          if (this.jobs.get(info[i].d)?.status === 'running') continue;
          await rm(join(ROOT, info[i].d), { recursive: true, force: true });
          this.jobs.delete(info[i].d);
        }
      }
      for (const [k, j] of this.jobs) if (j.status !== 'running' && j.status !== 'queued' && now - j.at > 3600_000) this.jobs.delete(k);
    } catch {
      /* best effort */
    }
  }
}

/**
 * One frame's AI answer → its verdict. Outside shots: angle, framing, cropping and close-ups come from the three boxes
 * (outsideGeometry), not from the AI's words. Every other kind keeps the AI's kind and framing score.
 */
export function frameVerdict(x: any): { ai: NonNullable<WalkFrame['ai']>; geometry: Geometry | null } | null {
  const kind = String(x?.kind || '').toLowerCase();
  if (!(WALK_KINDS as readonly string[]).includes(kind)) return null;
  const num = (v: unknown, d: number) => {
    const n = Math.round(Number(v));
    return v != null && v !== '' && Number.isFinite(n) ? Math.max(1, Math.min(10, n)) : d;
  };
  const sharpness = num(x?.sharpness, 5);
  if (kind === 'exterior') {
    const g = outsideGeometry(readBox(x?.car_box), readBox(x?.front_box), readBox(x?.rear_box), String(x?.view || '').toLowerCase());
    return { ai: { angle: g.angle, framing: g.framing, sharpness, room: g.room }, geometry: g };
  }
  const framing = num(x?.framing, 5);
  // a cabin "view" the AI itself scores 3 or less (one seat cushion, the door sill, a blur) is a close-up, never a slot
  const cabin = ['dashboard', 'front_seats', 'rear_seats', 'rear_seats_side'].includes(kind);
  return { ai: { angle: (cabin && framing <= 3 ? 'interior_detail' : kind) as WalkAngle, framing, sharpness }, geometry: null };
}

/** the facts of several parts as one: the most confident value per field, lists joined without repeats */
export function mergeFacts(list: any[]) {
  const rank: Record<string, number> = { high: 3, medium: 2, low: 1 };
  const best = (key: string, test?: (v: any) => boolean) => {
    let b: any = null;
    for (const f of list) {
      const v = f[key];
      if (v && v.value != null && v.value !== '' && (!test || test(v)) && (!b || (rank[v.confidence] || 0) > (rank[b.confidence] || 0))) b = v;
    }
    return b;
  };
  const union = (key: string, nameKey: string) => {
    const seen = new Set<string>();
    const out: any[] = [];
    for (const f of list)
      for (const x of f[key] || []) {
        const id = String(x?.[nameKey] || '').toLowerCase();
        if (id && !seen.has(id)) {
          seen.add(id);
          out.push(x);
        }
      }
    return out;
  };
  const first = list[0];
  const f: any = { ...first };
  f.vin_in_video = best('vin_in_video', (v) => vinOk(v.value)) || best('vin_in_video') || { value: null, confidence: 'low', evidence: 'not visible' };
  for (const k of ['exterior_color', 'interior_color', 'interior_material', 'transmission', 'odometer_miles']) f[k] = best(k) || first[k] || { value: null, confidence: 'low', evidence: '' };
  f.seen_vehicle = (list.find((x) => x.seen_vehicle) || first).seen_vehicle || '';
  f.features = union('features', 'name');
  f.safety_features = union('safety_features', 'name');
  f.visible_condition_notes = union('visible_condition_notes', 'note');
  f.spoken_notes = [...new Set(list.flatMap((x) => x.spoken_notes || []))];
  delete f.frames;
  return f;
}

/* ---------- helpers ---------- */
function chunk<T>(a: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n));
  return out;
}
/** runs `fn` over `items` with at most `limit` at once; results in input order */
async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}
/** up to 3 tries; the AI's per-minute limit is waited out */
async function retry<T>(fn: () => Promise<T>): Promise<T> {
  let last: unknown;
  for (let i = 0; i < 3; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      const m = (e as Error).message || '';
      if (/hourly limit|not set up|api key/i.test(m)) break;
      await new Promise((r) => setTimeout(r, /limit|429|quota|busy|overload/i.test(m) ? 12_000 : 1500));
    }
  }
  throw last;
}
function sha256File(p: string): Promise<string> {
  return new Promise((res, rej) => {
    const h = createHash('sha256');
    createReadStream(p)
      .on('data', (b) => h.update(b))
      .on('end', () => res(h.digest('hex')))
      .on('error', rej);
  });
}
function parseTimes(v: unknown, n: number): number[] {
  try {
    const a = JSON.parse(String(v ?? '[]'));
    return Array.from({ length: n }, (_, i) => (Number.isFinite(Number(a?.[i])) ? Number(a[i]) : 0));
  } catch {
    return new Array(n).fill(0);
  }
}
/** sharpness and signature of a picture file (a shutter photo), measured like the video frames */
async function imageStats(file: string) {
  const w = 192;
  const h = 108;
  const raw = await run(FFMPEG(), ['-v', 'error', '-i', file, '-frames:v', '1', '-vf', `scale=${w}:${h}:flags=area,format=gray`, '-f', 'rawvideo', '-'], { timeoutMs: 30_000 });
  if (raw.length < w * h) throw new Error('unreadable photo');
  return grayStats(new Uint8Array(raw.subarray(0, w * h)), w, h);
}
export const newUploadName = () => `${randomUUID()}.bin`;
