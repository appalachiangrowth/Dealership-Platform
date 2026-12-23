import { BadRequestException, CanActivate, ConflictException, ExecutionContext, ForbiddenException, HttpException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { copyFile, link, mkdir, readdir, readFile, rename, rm, stat, statfs, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ffmpegMissing, probe, type Probe } from '../ai/ai.walkaround.media.js';
import { stopBackgroundVideo } from '../common/background-video.js';
import { loadSharp } from '../media/jpeg.js';
import { WalkaroundMusicService } from '../walkaround-music/walkaround-music.service.js';
import type { AuthedRequest, AuthUser } from '../common/auth.types.js';
import { frameCountFor, framePng, isHdr, lookOf, outsideRound, planSeconds, scanMoments, SPIN360_MIN_FRAMES, spinMoments, webVideo, type Look, type SpinPlan, type Turn, type WalkSeen } from './spin360.media.js';

/**
 * One walkaround video of a vehicle → two separate things on the website (Apex Drift design only):
 *   360° view       24–36 WebP frames   uploads/<tenant>/spin360/<vehicle>/<version>/01.webp …
 *   website video   H.264 MP4 + poster  uploads/<tenant>/walkvideo/<vehicle>/<version>/video.mp4, poster.webp
 * (a new version folder per video, so files never change). Each has its own state on the vehicle: one can fail or be
 * removed without the other. What was live stays live until the new one is ready.
 *
 * Where videos come from: the vehicle editor (start), Add Manually (holdUpload → attach with the save) and AI Quick Add
 * (hold: the video the AI reads anyway → attach with the save, never uploaded twice).
 *
 * One video at a time for the whole server, FFmpeg at low priority with 2 threads (common/background-video.ts). The
 * original upload is deleted when both are done. A restart continues with the videos that were waiting.
 */

/** the design that has the viewer: dealers on another design can neither upload nor publish these */
export const SPIN360_THEME = 'apex-drift';
export const SPIN360_MAX_BYTES = 500 * 1024 * 1024;
/** private folders, not served: videos being received · waiting for the vehicle to be saved · waiting for their turn */
const PRIVATE = join(process.cwd(), 'storage');
export const SPIN360_TMP = join(PRIVATE, 'spin360-tmp');
const HOLD = join(PRIVATE, 'spin360-hold');
const JOBS = join(PRIVATE, 'spin360-jobs');
const UPLOADS = join(process.cwd(), 'uploads');
const MIN_SEC = 10;
const MAX_SEC = 90;
const FRAME_QUALITY = 82;
const POSTER_LONG = 1280;
/** videos waiting on the whole server before direct uploads are refused */
const MAX_QUEUE = 10;
const MIN_FREE_BYTES = 2 * 1024 ** 3;
/** a video whose vehicle was never saved */
const HOLD_MS = 48 * 3600_000;
const HOLD_PER_DEALER = 6;
/** an open website page may still show the previous files: they are deleted a little later */
const OLD_FILES_MS = 15 * 60_000;
const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;
const BUSY = ['queued', 'processing'];
const LOST = 'The server was restarted while this video was processed. Please upload it again.';
const NO_ROUND = 'This walkaround does not show one full circle around the outside of the car, so no 360° view was made. Upload a video for the 3D view.';

const SELECT = {
  id: true, spin360Status: true, spin360FrameCount: true, spin360Path: true, spin360Error: true, spin360UpdatedAt: true,
  walkVideoStatus: true, walkVideoPath: true, walkVideoPoster: true, walkVideoSeconds: true, walkVideoError: true,
} as const;
type Row = {
  id: string; spin360Status: string; spin360FrameCount: number; spin360Path: string; spin360Error: string; spin360UpdatedAt: Date | null;
  walkVideoStatus: string; walkVideoPath: string; walkVideoPoster: string; walkVideoSeconds: number; walkVideoError: string;
};
/** a waiting video: storage/spin360-jobs/<name>.bin + <name>.json. `frames` = the AI walkaround's checked frames */
type Job = { tenantId: string; vehicleId: string; at: number; tries: number; ai: boolean; frames?: string };

/** the shared sharp loader (media/jpeg.ts) is typed for JPEG only */
type WebpImage = {
  sharpen(o: { sigma: number; m1: number; m2: number }): WebpImage;
  resize(w: number, h: number, o: { fit: 'inside'; withoutEnlargement: boolean }): WebpImage;
  webp(o: { quality: number; effort: number; smartSubsample: boolean }): { toBuffer(): Promise<Buffer> };
};
/** an error text the dealer may read (anything else is logged and answered in general words) */
class SpinError extends Error {}

export const spin360UploadName = () => `${randomUUID()}.bin`;
/** 1 → "01.webp" */
export const spin360File = (n: number) => `${String(n).padStart(2, '0')}.webp`;
const newVersion = () => `v${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
const rel = (p: string) => p.replace(/^\/+/, '');

/** the `spin360` object of the website's vehicle data; undefined = no view (the key is left out) */
export function spin360Feed(v: { spin360FrameCount: number; spin360Path: string }) {
  if (!v.spin360Path || v.spin360FrameCount < SPIN360_MIN_FRAMES) return undefined;
  const path = rel(v.spin360Path);
  return { path, frameCount: v.spin360FrameCount, ext: 'webp', pad: 2, version: path.split('/').pop() || '' };
}

/** the `walkVideo` object of the website's vehicle data; undefined = no video (the key is left out) */
export function walkVideoFeed(v: { walkVideoPath: string; walkVideoPoster: string; walkVideoSeconds: number }) {
  if (!v.walkVideoPath) return undefined;
  return { url: rel(v.walkVideoPath), poster: rel(v.walkVideoPoster), type: 'video/mp4', duration: v.walkVideoSeconds };
}

@Injectable()
export class Spin360Service implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Spin360');
  private queue: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  private stopping = false;
  /** vehicle id → frames done of the running video */
  private readonly progress = new Map<string, { done: number; total: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly music: WalkaroundMusicService,
  ) {}

  /* ---------- start and stop of the server ---------- */

  async onModuleInit() {
    for (const d of [SPIN360_TMP, HOLD, JOBS]) mkdirSync(d, { recursive: true });
    // half-received uploads are of no use any more
    for (const f of await readdir(SPIN360_TMP).catch(() => [] as string[])) await unlink(join(SPIN360_TMP, f)).catch(() => undefined);
    setInterval(() => void this.pruneHold(), 3600_000).unref();
    void this.pruneHold();
    await this.resume().catch((e: Error) => this.log.warn(`waiting videos were not continued: ${e.message}`));
  }

  onModuleDestroy() {
    this.stopping = true;
    stopBackgroundVideo();
  }

  /** the videos that were waiting or running when the server stopped, oldest first */
  private async resume() {
    const jobs: { name: string; job: Job }[] = [];
    for (const f of (await readdir(JOBS)).filter((x) => x.endsWith('.json'))) {
      const job = JSON.parse(await readFile(join(JOBS, f), 'utf8').catch(() => 'null')) as Job | null;
      const name = f.slice(0, -5);
      // a video that was running at two stops is given up (it may be the reason)
      if (job && job.tries < 2 && (await stat(join(JOBS, `${name}.bin`)).catch(() => null))) jobs.push({ name, job });
      else await this.dropJob(name);
    }
    const known = new Set(jobs.map((j) => `${j.name}.bin`));
    for (const f of await readdir(JOBS)) if (f.endsWith('.bin') && !known.has(f)) await unlink(join(JOBS, f)).catch(() => undefined);
    const ids = jobs.map((j) => j.job.vehicleId);
    await this.prisma.vehicle.updateMany({ where: { spin360Status: { in: BUSY }, id: { notIn: ids } }, data: { spin360Status: 'failed', spin360Error: LOST } });
    await this.prisma.vehicle.updateMany({ where: { walkVideoStatus: { in: BUSY }, id: { notIn: ids } }, data: { walkVideoStatus: 'failed', walkVideoError: LOST } });
    await this.prisma.vehicle.updateMany({ where: { spin360Status: 'processing' }, data: { spin360Status: 'queued' } });
    await this.prisma.vehicle.updateMany({ where: { walkVideoStatus: 'processing' }, data: { walkVideoStatus: 'queued' } });
    for (const j of jobs.sort((a, b) => a.job.at - b.job.at)) this.enqueue(j.name, j.job);
  }

  private async dropJob(name: string) {
    for (const ext of ['bin', 'json']) await unlink(join(JOBS, `${name}.${ext}`)).catch(() => undefined);
  }

  /* ---------- who may use it ---------- */

  /** does this dealership use the design with the viewer? */
  async allowed(tenantId: string): Promise<boolean> {
    const t = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { themeId: true } });
    return t?.themeId === SPIN360_THEME;
  }

  private async assertAllowed(tenantId: string) {
    if (!(await this.allowed(tenantId))) throw new ForbiddenException('The 360° view and the website video are available with the Apex Drift design only.');
  }

  private async row(tenantId: string, id: string): Promise<Row> {
    const v = (await this.prisma.vehicle.findFirst({ where: { id, tenantId }, select: SELECT })) as Row | null;
    if (!v) throw new NotFoundException('Vehicle not found');
    return v;
  }

  /** GET dealer/vehicles/spin360 — should the portal show the uploader? */
  async config(tenantId: string) {
    const enabled = await this.allowed(tenantId);
    const reason = enabled ? await this.notReady() : '';
    return { enabled, available: enabled && !reason, reason, maxMb: SPIN360_MAX_BYTES / 1024 / 1024, minSeconds: MIN_SEC, maxSeconds: MAX_SEC };
  }

  private async notReady(): Promise<string> {
    return (await ffmpegMissing()) || ((await loadSharp()) ? '' : 'The image converter is not installed on the server (npm install in backend/).');
  }

  /** GET dealer/vehicles/:id/spin360 */
  async status(tenantId: string, id: string) {
    await this.assertAllowed(tenantId);
    return this.view(await this.row(tenantId, id));
  }

  private view(v: Row) {
    return {
      status: v.spin360Status,
      frameCount: v.spin360FrameCount,
      /** folder of the live frames: <path>/01.webp … ('' = none) */
      path: v.spin360Path,
      error: v.spin360Status === 'failed' ? v.spin360Error : '',
      updatedAt: v.spin360UpdatedAt,
      progress: v.spin360Status === 'processing' ? (this.progress.get(v.id) ?? null) : null,
      video: { status: v.walkVideoStatus, path: v.walkVideoPath, poster: v.walkVideoPoster, seconds: v.walkVideoSeconds, error: v.walkVideoStatus === 'failed' ? v.walkVideoError : '' },
    };
  }

  /** everything that can refuse an upload, checked by Spin360UploadGuard BEFORE the video is received ('' = no vehicle yet) */
  async beforeUpload(tenantId: string, id: string, bytes: number) {
    await this.assertAllowed(tenantId);
    if (id) {
      const v = await this.row(tenantId, id);
      if (BUSY.includes(v.spin360Status) || BUSY.includes(v.walkVideoStatus)) throw new ConflictException('A video of this vehicle is already being processed.');
    }
    if (bytes > SPIN360_MAX_BYTES + 1024 * 1024) throw new HttpException(`The video is too big (at most ${SPIN360_MAX_BYTES / 1024 / 1024} MB).`, 413);
    if (this.waiting >= MAX_QUEUE) throw new HttpException('Several videos are being processed right now. Please try again in a few minutes.', 503);
    const missing = await this.notReady();
    if (missing) throw new HttpException({ statusCode: 503, message: missing, code: 'NO_FFMPEG' }, 503);
    if (!(await this.roomFor(bytes))) throw new HttpException('The server is low on disk space. Please contact support.', 507);
  }

  private async roomFor(bytes: number) {
    const disk = await statfs(PRIVATE).catch(() => null);
    return !disk || disk.bavail * disk.bsize >= MIN_FREE_BYTES + bytes;
  }

  /* ---------- where videos come from ---------- */

  /** POST dealer/vehicles/:id/spin360 — the video is on disk: queue it (the answer does not wait) */
  async start(tenantId: string, id: string, file: { path: string; size: number } | undefined, user: AuthUser) {
    if (!file) throw new BadRequestException('No video received.');
    try {
      await this.assertAllowed(tenantId);
      await this.row(tenantId, id);
      if (!(await this.take(tenantId, id, file.path, { ai: false }))) throw new ConflictException('A video of this vehicle is already being processed.');
    } finally {
      await unlink(file.path).catch(() => undefined); // moved away when it was taken
    }
    await this.audit.record('vehicle.spin360.upload', { tenantId, actor: user.login, detail: { id, mb: Math.round(file.size / 1024 / 1024) } });
    return this.view(await this.row(tenantId, id));
  }

  /** POST dealer/vehicles/spin360/video — Add Manually: the vehicle is not saved yet, its save sends the walkaroundId */
  async holdUpload(tenantId: string, file: { path: string } | undefined) {
    if (!file) throw new BadRequestException('No video received.');
    try {
      const p = await probe(file.path).catch(() => null);
      if (!p) throw new BadRequestException('This file could not be read as a video. Please upload an MP4 or MOV from your phone.');
      const bad = badLength(p.dur);
      if (bad) throw new BadRequestException(bad);
      const walkaroundId = randomUUID();
      if (!(await this.hold(tenantId, walkaroundId, file.path))) throw new HttpException('The video could not be saved. Please try again.', 500);
      return { walkaroundId, seconds: Math.round(p.dur) };
    } finally {
      await unlink(file.path).catch(() => undefined);
    }
  }

  /**
   * Keeps a video until its vehicle is saved (attach). Used by AI Quick Add for the walkaround it reads: a second name for
   * the same file, no copy. Never fails the caller; false = not kept (another design, disk full …).
   */
  async hold(tenantId: string, key: string, file: string, frames?: string): Promise<boolean> {
    try {
      if (!SAFE_ID.test(tenantId) || !SAFE_ID.test(key) || !(await this.allowed(tenantId)) || !(await this.roomFor(0))) return false;
      const dir = join(HOLD, tenantId);
      await mkdir(dir, { recursive: true });
      const bin = join(dir, `${key}.bin`);
      await unlink(bin).catch(() => undefined);
      await link(file, bin).catch(() => copyFile(file, bin));
      await writeFile(join(dir, `${key}.json`), JSON.stringify({ at: Date.now(), ai: !!frames, frames }));
      await this.pruneHold(tenantId);
      return true;
    } catch (e) {
      this.log.warn(`video not kept for the 360° view: ${(e as Error).message}`);
      return false;
    }
  }

  /** a vehicle was saved with a walkaroundId: its video goes to work. Never fails the save. */
  async attach(tenantId: string, vehicleId: string, key: unknown, user: AuthUser): Promise<boolean> {
    try {
      if (typeof key !== 'string' || !SAFE_ID.test(key) || !SAFE_ID.test(tenantId) || !(await this.allowed(tenantId))) return false;
      const base = join(HOLD, tenantId, key);
      const info = JSON.parse(await readFile(`${base}.json`, 'utf8').catch(() => 'null')) as { ai?: boolean; frames?: string } | null;
      if (!info || !(await this.take(tenantId, vehicleId, `${base}.bin`, { ai: !!info.ai, frames: info.frames }))) return false;
      await unlink(`${base}.json`).catch(() => undefined);
      await this.audit.record('vehicle.spin360.upload', { tenantId, actor: user.login, detail: { id: vehicleId, from: info.ai ? 'AI walkaround' : 'new vehicle' } });
      return true;
    } catch (e) {
      this.log.warn(`vehicle ${vehicleId}: the walkaround video was not taken over: ${(e as Error).message}`);
      return false;
    }
  }

  /** videos of vehicles that were never saved: 48 hours, and the newest 6 per dealership */
  private async pruneHold(only?: string) {
    for (const t of only ? [only] : await readdir(HOLD).catch(() => [] as string[])) {
      const dir = join(HOLD, t);
      const list: { f: string; at: number }[] = [];
      for (const f of (await readdir(dir).catch(() => [] as string[])).filter((x) => x.endsWith('.bin'))) {
        const info = JSON.parse(await readFile(join(dir, f.replace(/\.bin$/, '.json')), 'utf8').catch(() => 'null')) as { at?: number } | null;
        // no note yet: it is being saved at this moment
        list.push({ f, at: info?.at ?? (await stat(join(dir, f)).catch(() => null))?.ctimeMs ?? 0 });
      }
      list.sort((a, b) => b.at - a.at);
      for (const [i, x] of list.entries())
        if (i >= HOLD_PER_DEALER || Date.now() - x.at > HOLD_MS) for (const f of [x.f, x.f.replace(/\.bin$/, '.json')]) await unlink(join(dir, f)).catch(() => undefined);
    }
  }

  /** moves a video into the queue of a vehicle; false = this vehicle already has one in work */
  private async take(tenantId: string, vehicleId: string, file: string, o: { ai: boolean; frames?: string }): Promise<boolean> {
    await stat(file);
    const claimed = await this.prisma.vehicle.updateMany({
      where: { id: vehicleId, tenantId, spin360Status: { notIn: BUSY }, walkVideoStatus: { notIn: BUSY } },
      data: { spin360Status: 'queued', spin360Error: '', spin360UpdatedAt: new Date(), walkVideoStatus: 'queued', walkVideoError: '' },
    });
    if (!claimed.count) return false;
    const name = randomUUID();
    const job: Job = { tenantId, vehicleId, at: Date.now(), tries: 0, ...o };
    try {
      await rename(file, join(JOBS, `${name}.bin`));
      await writeFile(join(JOBS, `${name}.json`), JSON.stringify(job));
    } catch (e) {
      await this.dropJob(name);
      const text = 'The video could not be saved. Please try again.';
      await this.setSpin(job, BUSY, { spin360Status: 'failed', spin360Error: text });
      await this.setVideo(job, BUSY, { walkVideoStatus: 'failed', walkVideoError: text });
      throw e;
    }
    this.enqueue(name, job);
    return true;
  }

  /* ---------- removing ---------- */

  /** DELETE dealer/vehicles/:id/spin360 — takes the 360° view off the website (the video stays) */
  async remove(tenantId: string, id: string, user: AuthUser) {
    await this.assertAllowed(tenantId);
    await this.row(tenantId, id);
    await this.prisma.vehicle.updateMany({ where: { id, tenantId }, data: { spin360Status: 'none', spin360FrameCount: 0, spin360Path: '', spin360Error: '', spin360UpdatedAt: new Date() } });
    await this.deleteFiles(tenantId, [id], ['spin360']);
    await this.audit.record('vehicle.spin360.delete', { tenantId, actor: user.login, detail: { id } });
    return this.view(await this.row(tenantId, id));
  }

  /** DELETE dealer/vehicles/:id/walk-video — takes the video off the website (the 360° view stays) */
  async removeVideo(tenantId: string, id: string, user: AuthUser) {
    await this.assertAllowed(tenantId);
    await this.row(tenantId, id);
    await this.prisma.vehicle.updateMany({ where: { id, tenantId }, data: { walkVideoStatus: 'none', walkVideoPath: '', walkVideoPoster: '', walkVideoSeconds: 0, walkVideoError: '' } });
    await this.deleteFiles(tenantId, [id], ['walkvideo']);
    await this.audit.record('vehicle.walkvideo.delete', { tenantId, actor: user.login, detail: { id } });
    return this.view(await this.row(tenantId, id));
  }

  /** 360° frames and website video of these vehicles (vehicle deleted, or one of them removed); ids must be this dealership's own */
  async deleteFiles(tenantId: string, ids: string[], kinds: ('spin360' | 'walkvideo')[] = ['spin360', 'walkvideo']) {
    if (!SAFE_ID.test(tenantId)) return;
    for (const id of ids) if (SAFE_ID.test(id)) for (const k of kinds) await rm(join(UPLOADS, tenantId, k, id), { recursive: true, force: true }).catch(() => undefined);
  }

  /** a dealership was deleted: all its 360° frames and website videos, and videos that wait for a save */
  async deleteDealer(tenantId: string) {
    if (!SAFE_ID.test(tenantId)) return;
    for (const dir of [join(UPLOADS, tenantId, 'spin360'), join(UPLOADS, tenantId, 'walkvideo'), join(HOLD, tenantId)]) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }

  /* ---------- the work, one video at a time ---------- */

  private enqueue(name: string, job: Job) {
    this.waiting++;
    this.queue = this.queue
      .then(() => this.process(name, job))
      .catch((e: Error) => this.log.error(`vehicle ${job.vehicleId}: ${e.message}`))
      .finally(() => {
        this.waiting--;
      });
  }

  /** changes the state only while it is still what this job left (the dealer may have removed it meanwhile) */
  private async setSpin(j: Job, from: string[], data: Record<string, unknown>) {
    return (await this.prisma.vehicle.updateMany({ where: { id: j.vehicleId, tenantId: j.tenantId, spin360Status: { in: from } }, data: { ...data, spin360UpdatedAt: new Date() } })).count > 0;
  }
  private async setVideo(j: Job, from: string[], data: Record<string, unknown>) {
    return (await this.prisma.vehicle.updateMany({ where: { id: j.vehicleId, tenantId: j.tenantId, walkVideoStatus: { in: from } }, data })).count > 0;
  }
  private textOf(j: Job, e: unknown) {
    if (e instanceof SpinError) return e.message;
    if (!this.stopping) this.log.error(`vehicle ${j.vehicleId}: ${(e as Error).message}`);
    return 'The video could not be processed. Please try again with another recording.';
  }

  private async process(name: string, job: Job) {
    if (this.stopping) return;
    const file = join(JOBS, `${name}.bin`);
    try {
      if (!SAFE_ID.test(job.tenantId) || !SAFE_ID.test(job.vehicleId)) throw new Error('unexpected id');
      await writeFile(join(JOBS, `${name}.json`), JSON.stringify({ ...job, tries: job.tries + 1 }));
      const spin = await this.setSpin(job, ['queued'], { spin360Status: 'processing' });
      let src: Awaited<ReturnType<Spin360Service['read']>>;
      try {
        src = await this.read(job, file);
      } catch (e) {
        if (this.stopping) return;
        const text = this.textOf(job, e);
        await this.setSpin(job, ['processing'], { spin360Status: 'failed', spin360Error: text });
        await this.setVideo(job, ['queued'], { walkVideoStatus: 'failed', walkVideoError: text });
        return;
      }
      if (spin) await this.makeSpin(job, file, src).catch((e) => (this.stopping ? undefined : this.setSpin(job, ['processing'], { spin360Status: 'failed', spin360Error: this.textOf(job, e) })));
      this.progress.delete(job.vehicleId);
      if (this.stopping) return;
      if (await this.setVideo(job, ['queued'], { walkVideoStatus: 'processing' }))
        await this.makeVideo(job, file, src).catch((e) => (this.stopping ? undefined : this.setVideo(job, ['processing'], { walkVideoStatus: 'failed', walkVideoError: this.textOf(job, e) })));
    } finally {
      this.progress.delete(job.vehicleId);
      if (!this.stopping) await this.dropJob(name); // the original upload is never kept (a stopping server continues with it later)
    }
  }

  /** opens the video: length, which part goes around the outside, sharpness and light */
  private async read(job: Job, file: string) {
    const p = await probe(file).catch(() => {
      throw new SpinError('This file could not be read as a video. Please upload an MP4 or MOV from your phone.');
    });
    const bad = job.ai ? '' : badLength(p.dur);
    if (bad) throw new SpinError(bad);
    if (Math.max(p.w, p.h) < 640) throw new SpinError('The video is too small. Please record in HD (720p or better).');
    let plan: SpinPlan | null = { ranges: [[0, p.dur]], turn: 0 };
    let turn: Turn = 0;
    if (job.ai) {
      // the AI already looked at this video: only the round around the outside becomes the 360° view, never the cabin
      const seen = JSON.parse(await readFile(job.frames || '', 'utf8').catch(() => 'null')) as { frames?: WalkSeen[] } | null;
      const r = outsideRound(Array.isArray(seen?.frames) ? seen.frames : [], p.dur);
      turn = r.turn;
      plan = r.whole && planSeconds(r.plan) >= MIN_SEC ? r.plan : null;
    }
    const moments = await scanMoments(file, p);
    let look = lookOf(await isHdr(file), moments);
    // an FFmpeg without the colour converter: the picture as it is, rather than nothing
    if (look.hdr && !(await framePng(file, p.dur / 2, 0, look).catch(() => null))) look = { ...look, hdr: false };
    return { p, plan, turn, moments, look };
  }

  private async webp(png: Buffer, long?: number) {
    const sharp = await loadSharp();
    if (!sharp) throw new SpinError('The image converter is not installed on the server.');
    let img = sharp(png) as unknown as WebpImage;
    if (long) img = img.resize(long, long, { fit: 'inside', withoutEnlargement: true });
    return img.sharpen({ sigma: 0.8, m1: 0.5, m2: 1.5 }).webp({ quality: FRAME_QUALITY, effort: 4, smartSubsample: true }).toBuffer();
  }

  private async makeSpin(job: Job, file: string, s: { p: Probe; plan: SpinPlan | null; moments: { t: number; sharp: number }[]; look: Look }) {
    if (!s.plan) throw new SpinError(NO_ROUND);
    const { tenantId, vehicleId } = job;
    const total = frameCountFor(planSeconds(s.plan));
    this.progress.set(vehicleId, { done: 0, total });
    const times = spinMoments(s.moments, s.plan, s.p.dur, total);
    const version = newVersion();
    const home = join(UPLOADS, tenantId, 'spin360', vehicleId);
    let dir = join(home, `.${version}`); // not reachable from outside until it is complete
    try {
      await mkdir(dir, { recursive: true });
      for (let i = 0; i < total; i++) {
        if (i % 6 === 0 && !(await this.prisma.vehicle.findFirst({ where: { id: vehicleId, tenantId, spin360Status: 'processing' }, select: { id: true } }))) return;
        const png = await framePng(file, times[i], s.plan.turn, s.look);
        if (!png.length) throw new Error(`no picture at ${times[i]} s`);
        await writeFile(join(dir, spin360File(i + 1)), await this.webp(png));
        this.progress.set(vehicleId, { done: i + 1, total });
      }
      const live = join(home, version);
      await rename(dir, live);
      dir = live;
      const path = `/uploads/${tenantId}/spin360/${vehicleId}/${version}`;
      if (!(await this.setSpin(job, ['processing'], { spin360Status: 'ready', spin360FrameCount: total, spin360Path: path, spin360Error: '' }))) return;
      dir = '';
      await this.dropOld(home, version);
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined); // failed, or removed meanwhile
    }
  }

  private async makeVideo(job: Job, file: string, s: { p: Probe; plan: SpinPlan | null; turn: Turn; look: Look }) {
    const { tenantId, vehicleId } = job;
    const version = newVersion();
    const home = join(UPLOADS, tenantId, 'walkvideo', vehicleId);
    let dir = join(home, `.${version}`);
    try {
      await mkdir(dir, { recursive: true });
      // the dealership's background music, as it is set now (Platform Admin > Walkaround music)
      const music = await this.music.forDealer(tenantId);
      const out = join(dir, 'video.mp4');
      await webVideo(file, out, s.p, s.turn, s.look, music).catch((e: Error) => {
        if (!music || this.stopping) throw e;
        this.log.warn(`vehicle ${vehicleId}: made without music: ${e.message}`);
        return webVideo(file, out, s.p, s.turn, s.look);
      });
      const made = await probe(join(dir, 'video.mp4'));
      if (!(made.dur > 1)) throw new Error('the website video came out empty');
      const at = Math.min(s.p.dur - 0.2, (s.plan?.ranges[0]?.[0] ?? 0) + 0.5);
      await writeFile(join(dir, 'poster.webp'), await this.webp(await framePng(file, at, s.turn, s.look), POSTER_LONG));
      const live = join(home, version);
      await rename(dir, live);
      dir = live;
      const path = `/uploads/${tenantId}/walkvideo/${vehicleId}/${version}`;
      if (!(await this.setVideo(job, ['processing'], { walkVideoStatus: 'ready', walkVideoPath: `${path}/video.mp4`, walkVideoPoster: `${path}/poster.webp`, walkVideoSeconds: Math.round(made.dur), walkVideoError: '' }))) return;
      dir = '';
      await this.dropOld(home, version);
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** older versions: the one that was live until now goes in 15 minutes (open pages), left-overs from before at once */
  private async dropOld(home: string, version: string) {
    const old = (await readdir(home).catch(() => [] as string[])).filter((d) => d !== version).sort();
    const previous = old.filter((d) => !d.startsWith('.')).pop();
    for (const d of old) if (d !== previous) await rm(join(home, d), { recursive: true, force: true }).catch(() => undefined);
    if (previous) setTimeout(() => void rm(join(home, previous), { recursive: true, force: true }).catch(() => undefined), OLD_FILES_MS).unref();
  }
}

/** why a video made for the 360° view cannot be used ('' = fine) */
function badLength(sec: number) {
  if (!sec || sec < MIN_SEC) return `The video is too short (${Math.round(sec || 0)} s). Walk one full circle in 20–40 seconds.`;
  if (sec > MAX_SEC) return `The video is too long (${Math.round(sec)} s). Walk one full circle in 20–40 seconds.`;
  return '';
}

/** refuses an upload before its video is received (wrong design, busy, too big, FFmpeg missing …) */
@Injectable()
export class Spin360UploadGuard implements CanActivate {
  constructor(private readonly spin: Spin360Service) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest & { params: { id?: string } }>();
    await this.spin.beforeUpload(req.tenantId!, String(req.params.id || ''), Number(req.headers['content-length']) || 0);
    return true;
  }
}
