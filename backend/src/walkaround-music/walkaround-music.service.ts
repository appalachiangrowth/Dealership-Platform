import { BadRequestException, ConflictException, HttpException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { randomInt, randomUUID } from 'node:crypto';
import { createReadStream, mkdirSync } from 'node:fs';
import { readdir, rename, stat, unlink } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { FFPROBE, ffmpegMissing, run } from '../ai/ai.walkaround.media.js';
import type { AuthUser } from '../common/auth.types.js';
import type { Prisma } from '../generated/prisma/client.js';

/**
 * Background music of walkaround videos. The library is managed in Platform Admin; when a video is encoded
 * (vehicles/spin360.service.ts) forDealer() answers with the sound file of that dealership:
 *   none → no music · custom → its own track · default (or its track is gone) → the global default track
 *   shuffle → the dealership's chosen tracks take turns: each one once in random order, then a new round, never the same twice in a row
 * Bundled tracks are in backend/assets (in git), uploaded ones in backend/storage (stays on the server).
 */
const MODES = ['default', 'custom', 'shuffle', 'none'];
const MIN_POOL = 2;
const BUNDLED = 'assets/walkaround-music';
const UPLOADED = 'storage/walkaround-music';
export const MUSIC_DIR = join(process.cwd(), UPLOADED);
export const MUSIC_MAX_BYTES = 50 * 1024 * 1024;
const MAX_TRACKS = 60;
const MIN_SEC = 5;
const MAX_SEC = 20 * 60;
const TYPES: Record<string, string> = { '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav' };

function shuffled<T>(list: T[]): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export const musicUploadName = () => `${randomUUID()}.upload`;

@Injectable()
export class WalkaroundMusicService implements OnModuleInit {
  private readonly log = new Logger('WalkaroundMusic');

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async onModuleInit() {
    mkdirSync(MUSIC_DIR, { recursive: true });
    // uploads that were cut off
    for (const f of await readdir(MUSIC_DIR).catch(() => [] as string[])) if (f.endsWith('.upload')) await unlink(join(MUSIC_DIR, f)).catch(() => undefined);
  }

  /** the file of a track; only the two music folders are ever read, whatever the database says */
  private fileOf(filePath: string): string | null {
    const name = basename(filePath);
    if (!/^[\w-]+\.(mp3|m4a|wav)$/.test(name)) return null;
    for (const dir of [BUNDLED, UPLOADED]) if (filePath === `${dir}/${name}`) return join(process.cwd(), dir, name);
    return null;
  }

  private async existing(filePath?: string): Promise<string | null> {
    const file = filePath ? this.fileOf(filePath) : null;
    return file && (await stat(file).catch(() => null))?.isFile() ? file : null;
  }

  /** the sound file for a dealership's walkaround video; null = no music. Never throws: a video never fails over its music */
  async forDealer(tenantId: string): Promise<string | null> {
    try {
      const t = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { walkaroundMusicMode: true, walkaroundMusicTrack: { select: { filePath: true } } } });
      if (!t || t.walkaroundMusicMode === 'none') return null;
      const own =
        t.walkaroundMusicMode === 'custom' ? await this.existing(t.walkaroundMusicTrack?.filePath) : t.walkaroundMusicMode === 'shuffle' ? await this.nextOfPool(tenantId) : null;
      if (own) return own;
      const d = await this.prisma.walkaroundMusicTrack.findFirst({ where: { isDefault: true }, select: { filePath: true } });
      const file = await this.existing(d?.filePath);
      if (!file) this.log.warn(d ? `the default track is missing on this server: ${d.filePath}` : 'no default track is set');
      return file;
    } catch (e) {
      this.log.warn(`no music: ${(e as Error).message}`);
      return null;
    }
  }

  /** mode "shuffle": the next track's file, and the turn is written down. null = none of the tracks is usable (→ the default) */
  private async nextOfPool(tenantId: string): Promise<string | null> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        // two videos at the same time wait for each other here, so they never take the same turn
        await tx.$queryRaw`SELECT "id" FROM "Tenant" WHERE "id" = ${tenantId} FOR UPDATE`;
        const t = await tx.tenant.findUnique({ where: { id: tenantId }, select: { walkaroundMusicPool: true, walkaroundMusicQueue: true, walkaroundMusicLastId: true } });
        const files = new Map<string, string>();
        for (const r of await tx.walkaroundMusicTrack.findMany({ where: { id: { in: t?.walkaroundMusicPool ?? [] } }, select: { id: true, filePath: true } })) {
          const file = await this.existing(r.filePath);
          if (file) files.set(r.id, file);
        }
        if (!t || !files.size) return null;
        const last = t.walkaroundMusicLastId;
        let queue = t.walkaroundMusicQueue.filter((id) => files.has(id));
        let id = queue.find((x) => x !== last);
        if (!id) {
          queue = shuffled([...files.keys()]); // a new round
          id = queue.find((x) => x !== last) ?? queue[0];
        }
        await tx.tenant.update({ where: { id: tenantId }, data: { walkaroundMusicQueue: queue.filter((x) => x !== id), walkaroundMusicLastId: id } });
        return files.get(id)!;
      });
    } catch (e) {
      this.log.warn(`shuffle: ${(e as Error).message}`);
      return null;
    }
  }

  /** dealerships whose shuffle uses each track */
  private async shufflers() {
    return this.prisma.tenant.findMany({ where: { walkaroundMusicMode: 'shuffle' }, select: { id: true, name: true, walkaroundMusicPool: true }, orderBy: { name: 'asc' } });
  }

  /* ---------- library ---------- */

  async library() {
    const [rows, byMode, shuffle] = await Promise.all([
      this.prisma.walkaroundMusicTrack.findMany({ orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }], include: { tenants: { where: { walkaroundMusicMode: 'custom' }, select: { id: true, name: true }, orderBy: { name: 'asc' } } } }),
      this.prisma.tenant.groupBy({ by: ['walkaroundMusicMode'], _count: true }),
      this.shufflers(),
    ]);
    const tracks = await Promise.all(
      rows.map(async (r) => ({ id: r.id, name: r.name, seconds: r.seconds, isDefault: r.isDefault, createdAt: r.createdAt, missing: !(await this.existing(r.filePath)), dealers: [...r.tenants, ...shuffle.filter((d) => d.walkaroundMusicPool.includes(r.id)).map((d) => ({ id: d.id, name: d.name }))] })),
    );
    return { tracks, maxMb: MUSIC_MAX_BYTES / 1024 / 1024, dealers: Object.fromEntries(MODES.map((m) => [m, byMode.find((x) => x.walkaroundMusicMode === m)?._count ?? 0])) };
  }

  async upload(file: { path: string; originalname: string } | undefined, name: string, user: AuthUser) {
    if (!file) throw new BadRequestException('Choose a sound file (MP3, M4A or WAV).');
    try {
      const missing = await ffmpegMissing();
      if (missing) throw new HttpException(missing, 503);
      if ((await this.prisma.walkaroundMusicTrack.count()) >= MAX_TRACKS) throw new BadRequestException(`The library is full (${MAX_TRACKS} tracks). Delete a track you no longer use.`);
      const { ext, seconds } = await this.check(file.path);
      const id = randomUUID();
      const filePath = `${UPLOADED}/${id}${ext}`;
      // multer reads file names as Latin-1
      const original = Buffer.from(file.originalname || '', 'latin1').toString('utf8');
      const title = (name.trim() || basename(original, extname(original)).replace(/[_\s]+/g, ' ')).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 100) || 'Untitled track';
      await rename(file.path, join(process.cwd(), filePath));
      try {
        const isDefault = !(await this.prisma.walkaroundMusicTrack.count({ where: { isDefault: true } }));
        await this.prisma.walkaroundMusicTrack.create({ data: { id, name: title, filePath, seconds, isDefault } });
      } catch (e) {
        await unlink(join(process.cwd(), filePath)).catch(() => undefined);
        throw e;
      }
      await this.audit.record('walkaround_music.upload', { actor: user.login, detail: { id, name: title } });
      return this.library();
    } finally {
      await unlink(file.path).catch(() => undefined); // moved away when it was accepted
    }
  }

  /** what the file really is, not what its name says */
  private async check(file: string): Promise<{ ext: string; seconds: number }> {
    const out = await run(FFPROBE(), ['-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist', 'mp3,mov,wav', '-show_entries', 'format=format_name,duration:stream=codec_type,codec_name', '-of', 'json', file], { timeoutMs: 30_000 }).catch(() => null);
    const j = JSON.parse(out?.toString() || '{}') as { format?: { format_name?: string; duration?: string }; streams?: { codec_type?: string }[] };
    const format = j.format?.format_name || '';
    const ext = format === 'mp3' ? '.mp3' : format === 'wav' ? '.wav' : /\bm4a\b/.test(format) ? '.m4a' : '';
    if (!ext || !j.streams?.some((s) => s.codec_type === 'audio')) throw new BadRequestException('This file could not be read as music. Please upload an MP3, M4A or WAV file.');
    const sec = Number(j.format?.duration) || 0;
    if (sec < MIN_SEC || sec > MAX_SEC) throw new BadRequestException(`The track must be between ${MIN_SEC} seconds and ${MAX_SEC / 60} minutes long.`);
    return { ext, seconds: Math.round(sec) };
  }

  private async track(id: string) {
    const t = await this.prisma.walkaroundMusicTrack.findUnique({ where: { id }, include: { tenants: { where: { walkaroundMusicMode: 'custom' }, select: { name: true } } } });
    if (!t) throw new NotFoundException('Track not found');
    return t;
  }

  async audio(id: string) {
    const file = await this.existing((await this.track(id)).filePath);
    if (!file) throw new NotFoundException('The sound file of this track is missing on the server.');
    return { stream: createReadStream(file), size: (await stat(file)).size, type: TYPES[extname(file)] };
  }

  async setDefault(id: string, user: AuthUser) {
    const t = await this.track(id);
    if (!(await this.existing(t.filePath))) throw new ConflictException('The sound file of this track is missing on the server.');
    await this.prisma.$transaction([
      this.prisma.walkaroundMusicTrack.updateMany({ where: { isDefault: true, id: { not: id } }, data: { isDefault: false } }),
      this.prisma.walkaroundMusicTrack.update({ where: { id }, data: { isDefault: true } }),
    ]);
    await this.audit.record('walkaround_music.default', { actor: user.login, detail: { id, name: t.name } });
    return this.library();
  }

  async remove(id: string, user: AuthUser) {
    const t = await this.track(id);
    if (t.isDefault) throw new ConflictException('This is the global default. Set another track as the default first.');
    const users = [...t.tenants, ...(await this.shufflers()).filter((d) => d.walkaroundMusicPool.includes(id))];
    if (users.length) throw new ConflictException(`Used by ${users.map((x) => x.name).slice(0, 5).join(', ')}. Change their music first.`);
    await this.prisma.walkaroundMusicTrack.delete({ where: { id } });
    // a bundled track belongs to the code: only its entry goes
    const file = t.filePath.startsWith(`${UPLOADED}/`) ? this.fileOf(t.filePath) : null;
    if (file) await unlink(file).catch(() => undefined);
    await this.audit.record('walkaround_music.delete', { actor: user.login, detail: { id, name: t.name } });
    return this.library();
  }

  /* ---------- one dealership ---------- */

  async dealer(tenantId: string) {
    const [t, tracks] = await Promise.all([
      this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { walkaroundMusicMode: true, walkaroundMusicTrackId: true, walkaroundMusicPool: true, walkaroundMusicLastId: true } }),
      this.prisma.walkaroundMusicTrack.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true, seconds: true, isDefault: true } }),
    ]);
    if (!t) throw new NotFoundException('Dealership not found');
    // a track that is gone plays as the default
    const custom = t.walkaroundMusicMode === 'custom' && !!t.walkaroundMusicTrackId;
    const mode = custom ? 'custom' : ['none', 'shuffle'].includes(t.walkaroundMusicMode) ? t.walkaroundMusicMode : 'default';
    const has = new Set(tracks.map((x) => x.id));
    // trackIds: the shuffle selection, kept while another mode is on · lastId: the shuffle's latest track
    return { mode, trackId: custom ? t.walkaroundMusicTrackId : '', trackIds: t.walkaroundMusicPool.filter((x) => has.has(x)), lastId: mode === 'shuffle' && has.has(t.walkaroundMusicLastId) ? t.walkaroundMusicLastId : '', tracks };
  }

  async setDealer(tenantId: string, mode: string, trackId: string, trackIds: string[], user: AuthUser) {
    if (!MODES.includes(mode)) throw new BadRequestException('Unknown music setting');
    const now = await this.dealer(tenantId);
    const pool = [...new Set(trackIds)];
    if (mode === 'shuffle') {
      if (pool.length < MIN_POOL) throw new BadRequestException(`Choose at least ${MIN_POOL} tracks to shuffle.`);
      if (pool.some((x) => !now.tracks.some((k) => k.id === x))) throw new BadRequestException('One of the tracks is no longer in the library. Reload the page and choose again.');
    }
    const track = mode === 'custom' ? await this.track(trackId) : null;
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Tenant" WHERE "id" = ${tenantId} FOR UPDATE`;
      const data: Prisma.TenantUncheckedUpdateInput = { walkaroundMusicMode: mode, walkaroundMusicTrackId: track?.id ?? null };
      if (mode === 'shuffle') {
        // the present round goes on: added tracks join it, removed ones leave it
        const t = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { walkaroundMusicPool: true, walkaroundMusicQueue: true } });
        data.walkaroundMusicPool = pool;
        data.walkaroundMusicQueue = shuffled(pool.filter((x) => t.walkaroundMusicQueue.includes(x) || !t.walkaroundMusicPool.includes(x)));
      }
      await tx.tenant.update({ where: { id: tenantId }, data });
    });
    await this.audit.record('tenant.walkaround_music', { tenantId, actor: user.login, detail: { mode, ...(track ? { track: track.name } : {}), ...(mode === 'shuffle' ? { tracks: pool.length } : {}) } });
    return this.dealer(tenantId);
  }
}
