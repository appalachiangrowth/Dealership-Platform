import { BadRequestException, CanActivate, ConflictException, ExecutionContext, ForbiddenException, HttpException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { mkdir, readdir, rename, rm, statfs, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ffmpegMissing, frameJpeg, probe, scan } from '../ai/ai.walkaround.media.js';
import type { Moment } from '../ai/ai.walkaround.media.js';
import { loadSharp } from '../media/jpeg.js';
import type { AuthedRequest, AuthUser } from '../common/auth.types.js';

/**
 * 360° exterior viewer: a dealer's walkaround video becomes 24–36 compressed WebP frames, which the website shows as a
 * drag-to-spin view. The video is deleted as soon as it was processed; only the folder and the number of frames are
 * stored (Vehicle.spin360Path / spin360FrameCount):
 *   uploads/<tenant>/spin360/<vehicle>/<version>/01.webp … 36.webp   (a new version folder per video, so files never change)
 * One video at a time for the whole server. The frames of the previous video stay live until the new ones are ready.
 */

/** the design that has the viewer: dealers on another design can neither upload nor publish a 360° view */
export const SPIN360_THEME = 'apex-drift';
export const SPIN360_MIN_FRAMES = 24;
export const SPIN360_MAX_FRAMES = 36;
export const SPIN360_MAX_BYTES = 500 * 1024 * 1024;
/** videos wait here until their turn (private folder, not served) */
export const SPIN360_TMP = join(process.cwd(), 'storage', 'spin360-tmp');
const UPLOADS = join(process.cwd(), 'uploads');
const MIN_SEC = 10;
const MAX_SEC = 90;
/** long side of a frame, WebP quality */
const FRAME_LONG = 1280;
const FRAME_QUALITY = 72;
/** videos waiting on the whole server */
const MAX_QUEUE = 10;
const MIN_FREE_BYTES = 2 * 1024 ** 3;
/** an open website page may still show the previous frames: they are deleted a little later */
const OLD_FRAMES_MS = 15 * 60_000;
const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;
const RESTARTED = 'The server was restarted while this video was processed. Please upload it again.';

type SpinRow = { id: string; spin360Status: string; spin360FrameCount: number; spin360Path: string; spin360Error: string; spin360UpdatedAt: Date | null };
const SELECT = { id: true, spin360Status: true, spin360FrameCount: true, spin360Path: true, spin360Error: true, spin360UpdatedAt: true } as const;
/** the shared sharp loader (media/jpeg.ts) is typed for JPEG only */
type WebpImage = { webp(o: { quality: number; effort: number }): { toBuffer(): Promise<Buffer> } };
/** an error text the dealer may read (anything else is logged and answered in general words) */
class SpinError extends Error {}

export const spin360UploadName = () => `${randomUUID()}.bin`;
/** 1 → "01.webp" */
export const spin360File = (n: number) => `${String(n).padStart(2, '0')}.webp`;

/** the `spin360` object of the website's vehicle data; undefined = no view (the key is left out) */
export function spin360Feed(v: { spin360FrameCount: number; spin360Path: string }) {
  if (!v.spin360Path || v.spin360FrameCount < SPIN360_MIN_FRAMES) return undefined;
  const path = v.spin360Path.replace(/^\/+/, '');
  return { path, frameCount: v.spin360FrameCount, ext: 'webp', pad: 2, version: path.split('/').pop() || '' };
}

/** more frames for a longer video: about two per second, 24–36 */
export const frameCountFor = (sec: number) => Math.min(SPIN360_MAX_FRAMES, Math.max(SPIN360_MIN_FRAMES, Math.round(sec * 2)));

/**
 * The moments of the frames: evenly spaced over one round (the last one is not the first view again). Around each point
 * the sharpest moment within a quarter step is taken, so the spin stays even and motion blur is avoided.
 */
export function spinMoments(all: Pick<Moment, 't' | 'sharp'>[], sec: number, count: number): number[] {
  const step = sec / count;
  const last = Math.max(0, sec - 0.15);
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const at = Math.min(last, (i + 0.25) * step);
    const near = all.filter((m) => Math.abs(m.t - at) <= step / 4 && m.t <= last);
    out.push(near.length ? near.reduce((a, b) => (b.sharp > a.sharp ? b : a)).t : at);
  }
  return out;
}

@Injectable()
export class Spin360Service implements OnModuleInit {
  private readonly log = new Logger('Spin360');
  private queue: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  /** vehicle id → frames done of the running video */
  private readonly progress = new Map<string, { done: number; total: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async onModuleInit() {
    mkdirSync(SPIN360_TMP, { recursive: true });
    // videos of a run that was cut off are of no use any more
    for (const f of await readdir(SPIN360_TMP).catch(() => [] as string[])) await unlink(join(SPIN360_TMP, f)).catch(() => undefined);
    await this.prisma.vehicle
      .updateMany({ where: { spin360Status: { in: ['queued', 'processing'] } }, data: { spin360Status: 'failed', spin360Error: RESTARTED } })
      .catch((e: Error) => this.log.warn(`unfinished videos were not marked: ${e.message}`));
  }

  /** does this dealership use the design with the viewer? */
  async allowed(tenantId: string): Promise<boolean> {
    const t = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { themeId: true } });
    return t?.themeId === SPIN360_THEME;
  }

  private async assertAllowed(tenantId: string) {
    if (!(await this.allowed(tenantId))) throw new ForbiddenException('The 360° view is available with the Apex Drift design only.');
  }

  private async row(tenantId: string, id: string): Promise<SpinRow> {
    const v = (await this.prisma.vehicle.findFirst({ where: { id, tenantId }, select: SELECT })) as SpinRow | null;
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

  private view(v: SpinRow) {
    return {
      status: v.spin360Status,
      frameCount: v.spin360FrameCount,
      /** folder of the live frames: <path>/01.webp … ('' = none) */
      path: v.spin360Path,
      error: v.spin360Status === 'failed' ? v.spin360Error : '',
      updatedAt: v.spin360UpdatedAt,
      progress: v.spin360Status === 'processing' ? (this.progress.get(v.id) ?? null) : null,
    };
  }

  /** everything that can refuse an upload, checked by Spin360UploadGuard BEFORE the video is received */
  async beforeUpload(tenantId: string, id: string, bytes: number) {
    await this.assertAllowed(tenantId);
    const v = await this.row(tenantId, id);
    if (v.spin360Status === 'queued' || v.spin360Status === 'processing') throw new ConflictException('A 360° video of this vehicle is already being processed.');
    if (bytes > SPIN360_MAX_BYTES + 1024 * 1024) throw new HttpException(`The video is too big (at most ${SPIN360_MAX_BYTES / 1024 / 1024} MB).`, 413);
    if (this.waiting >= MAX_QUEUE) throw new HttpException('Several 360° videos are being processed right now. Please try again in a few minutes.', 503);
    const missing = await this.notReady();
    if (missing) throw new HttpException({ statusCode: 503, message: missing, code: 'NO_FFMPEG' }, 503);
    const disk = await statfs(SPIN360_TMP).catch(() => null);
    if (disk && disk.bavail * disk.bsize < MIN_FREE_BYTES + bytes) throw new HttpException('The server is low on disk space. Please contact support.', 507);
  }

  /** POST dealer/vehicles/:id/spin360 — the video is on disk: queue it (the answer does not wait for the frames) */
  async start(tenantId: string, id: string, file: { path: string; size: number } | undefined, user: AuthUser) {
    if (!file) throw new BadRequestException('No video received.');
    try {
      await this.assertAllowed(tenantId);
      await this.row(tenantId, id);
      const claimed = await this.prisma.vehicle.updateMany({
        where: { id, tenantId, spin360Status: { notIn: ['queued', 'processing'] } },
        data: { spin360Status: 'queued', spin360Error: '', spin360UpdatedAt: new Date() },
      });
      if (!claimed.count) throw new ConflictException('A 360° video of this vehicle is already being processed.');
    } catch (e) {
      await unlink(file.path).catch(() => undefined);
      throw e;
    }
    this.waiting++;
    this.queue = this.queue
      .then(() => this.process(tenantId, id, file.path))
      .catch((e: Error) => this.log.error(`vehicle ${id}: ${e.message}`))
      .finally(() => {
        this.waiting--;
      });
    await this.audit.record('vehicle.spin360.upload', { tenantId, actor: user.login, detail: { id, mb: Math.round(file.size / 1024 / 1024) } });
    return this.view(await this.row(tenantId, id));
  }

  /** DELETE dealer/vehicles/:id/spin360 — takes the view off the website (also stops a video that is being processed) */
  async remove(tenantId: string, id: string, user: AuthUser) {
    await this.assertAllowed(tenantId);
    await this.row(tenantId, id);
    await this.prisma.vehicle.updateMany({ where: { id, tenantId }, data: { spin360Status: 'none', spin360FrameCount: 0, spin360Path: '', spin360Error: '', spin360UpdatedAt: new Date() } });
    await this.deleteFrames(tenantId, [id]);
    await this.audit.record('vehicle.spin360.delete', { tenantId, actor: user.login, detail: { id } });
    return this.view(await this.row(tenantId, id));
  }

  /** all frames of these vehicles (vehicle deleted, view removed); ids must be this dealership's own */
  async deleteFrames(tenantId: string, ids: string[]) {
    if (!SAFE_ID.test(tenantId)) return;
    for (const id of ids) if (SAFE_ID.test(id)) await rm(join(UPLOADS, tenantId, 'spin360', id), { recursive: true, force: true }).catch(() => undefined);
  }

  /** still wanted? (the vehicle or its video was removed meanwhile) */
  private async wanted(tenantId: string, id: string) {
    return !!(await this.prisma.vehicle.findFirst({ where: { id, tenantId, spin360Status: 'processing' }, select: { id: true } }));
  }

  private async process(tenantId: string, id: string, video: string) {
    let dir = '';
    try {
      const mine = await this.prisma.vehicle.updateMany({ where: { id, tenantId, spin360Status: 'queued' }, data: { spin360Status: 'processing' } });
      if (!mine.count) return;
      if (!SAFE_ID.test(tenantId) || !SAFE_ID.test(id)) throw new Error('unexpected id');
      const sharp = await loadSharp();
      if (!sharp) throw new SpinError('The image converter is not installed on the server.');

      const p = await probe(video).catch(() => {
        throw new SpinError('This file could not be read as a video. Please upload an MP4 or MOV from your phone.');
      });
      if (!p.dur || p.dur < MIN_SEC) throw new SpinError(`The video is too short (${Math.round(p.dur)} s). Walk one full circle in 20–40 seconds.`);
      if (p.dur > MAX_SEC) throw new SpinError(`The video is too long (${Math.round(p.dur)} s). Walk one full circle in 20–40 seconds.`);
      if (Math.max(p.w, p.h) < 640) throw new SpinError('The video is too small. Please record in HD (720p or better).');

      const total = frameCountFor(p.dur);
      this.progress.set(id, { done: 0, total });
      const times = spinMoments(await scan(video, p), p.dur, total);

      const version = `v${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
      const home = join(UPLOADS, tenantId, 'spin360', id);
      dir = join(home, `.${version}`); // not reachable from outside until it is complete
      await mkdir(dir, { recursive: true });
      for (let i = 0; i < total; i++) {
        if (i % 6 === 0 && !(await this.wanted(tenantId, id))) return;
        const jpg = await frameJpeg(video, times[i], 0, FRAME_LONG);
        if (!jpg.length) throw new Error(`no picture at ${times[i]} s`);
        await writeFile(join(dir, spin360File(i + 1)), await (sharp(jpg) as unknown as WebpImage).webp({ quality: FRAME_QUALITY, effort: 4 }).toBuffer());
        this.progress.set(id, { done: i + 1, total });
      }
      const live = join(home, version);
      await rename(dir, live);
      dir = live;
      const done = await this.prisma.vehicle.updateMany({
        where: { id, tenantId, spin360Status: 'processing' },
        data: { spin360Status: 'ready', spin360FrameCount: total, spin360Path: `/uploads/${tenantId}/spin360/${id}/${version}`, spin360Error: '', spin360UpdatedAt: new Date() },
      });
      if (!done.count) return; // removed at the last moment: the finally below deletes the frames
      dir = '';
      await this.dropOld(home, version);
    } catch (e) {
      const text = e instanceof SpinError ? e.message : 'The video could not be processed. Please try again with another recording.';
      if (!(e instanceof SpinError)) this.log.error(`vehicle ${id}: ${(e as Error).message}`);
      await this.prisma.vehicle.updateMany({ where: { id, tenantId, spin360Status: 'processing' }, data: { spin360Status: 'failed', spin360Error: text, spin360UpdatedAt: new Date() } }).catch(() => undefined);
    } finally {
      this.progress.delete(id);
      await unlink(video).catch(() => undefined); // the raw video is never kept
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** older versions: the one that was live until now goes in 15 minutes (open pages), left-overs from before at once */
  private async dropOld(home: string, version: string) {
    const old = (await readdir(home).catch(() => [] as string[])).filter((d) => d !== version).sort();
    const previous = old.filter((d) => !d.startsWith('.')).pop();
    for (const d of old) if (d !== previous) await rm(join(home, d), { recursive: true, force: true }).catch(() => undefined);
    if (previous) setTimeout(() => void rm(join(home, previous), { recursive: true, force: true }).catch(() => undefined), OLD_FRAMES_MS).unref();
  }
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
