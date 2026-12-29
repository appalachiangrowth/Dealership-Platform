import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { MediaService } from '../media/media.service.js';
import { PhotoroomService, type PhotoroomMode } from '../media/photoroom.service.js';
import { OWN_STUDIO_MODES, OwnStudioService, type OwnStudioMode } from '../media/own-studio.service.js';
import { PhotoClassifierService } from '../media/photo-classifier.service.js';
import type { AuthUser } from '../common/auth.types.js';

export type StudioCoverResult = { ok: true; url: string; original: string; applied: boolean; note?: string } | { ok: false; reason: string; fatal?: boolean };

/** a finished picture is saved as "photoroom:<address of the photo it was made from>": the link back to the original */
const MARK = 'photoroom:';
/** the same for pictures of Our Studio (own-studio.service.ts) */
const OWN_MARK = 'ourstudio:';

/** who made a finished picture */
export type StudioEngine = 'photoroom' | 'custom';
/** the pictures made from one original photo that may be used */
type Variants = Partial<Record<StudioEngine, string>>;

/**
 * Studio background (Photoroom) on the COVER photo of a vehicle, for the dealerships in photoroom.service.ts.
 * The result is a new photo that takes the place of the original in the vehicle's list. The original file and its
 * media record are never changed or deleted.
 */
@Injectable()
export class StudioCoverService {
  private readonly log = new Logger('StudioCover');
  /** vehicles (and photos that are not on one yet) being worked on: one photo is never paid for twice at the same time */
  private readonly busy = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly media: MediaService,
    private readonly photoroom: PhotoroomService,
    private readonly own: OwnStudioService,
    private readonly classifier: PhotoClassifierService,
  ) {}

  /**
   * After a vehicle was saved with a new cover photo: runs in the background, the save never waits for it or fails
   * because of it. Once per photo: putting the original back as cover is respected. Web links and test keys are left alone.
   */
  auto(tenantId: string, vehicle: { id: string; images: string[]; status: string }, previousCover: string, user: AuthUser, onDone: () => Promise<unknown>): void {
    const cover = vehicle.images[0] || '';
    if (!this.photoroom.enabled(tenantId) || this.photoroom.sandbox()) return;
    if (vehicle.status === 'SOLD' || cover === previousCover || !cover.startsWith(`/uploads/${tenantId}/`)) return;
    void (async () => {
      const [photo] = await this.trace(tenantId, [cover]);
      // the cover is a finished picture itself, or one was already made from this photo
      if (photo.original !== photo.clean) return;
      if (await this.prisma.mediaFile.findFirst({ where: { tenantId, originalName: MARK + photo.original }, select: { id: true } })) return;
      const r = await this.apply(tenantId, vehicle.id, { image: cover }, user);
      if (r.ok && r.applied) await onDone();
    })().catch((e: Error) => this.log.warn(`vehicle ${vehicle.id}: cover kept as it is: ${e.message}`));
  }

  /** "Apply Studio Background" by hand: the cover, or another photo of the vehicle ({ image }) */
  async apply(tenantId: string, vehicleId: string, b: { image?: unknown; mode?: unknown }, user: AuthUser): Promise<StudioCoverResult> {
    if (!this.photoroom.enabled(tenantId)) return { ok: false, reason: 'The studio background is not switched on for this dealership' };
    checkMode(b.mode);
    const v = await this.prisma.vehicle.findFirst({ where: { id: vehicleId, tenantId }, select: { id: true, images: true } });
    if (!v) throw new NotFoundException('Vehicle not found');
    const source = b.image === undefined ? v.images[0] : String(b.image);
    if (!source) throw new BadRequestException('This vehicle has no photo yet');
    const photo = pick(await this.trace(tenantId, v.images), source);
    if (!photo) throw new BadRequestException('That photo is not on this vehicle. Save the vehicle first.');
    if (this.busy.has(v.id)) return { ok: false, reason: 'This vehicle is being worked on. Try again in a moment.' };
    this.busy.add(v.id);
    try {
      // always made from the dealer's own photo: never from a finished picture, or from the copy with branding bands
      const { original } = photo;
      const saved = await this.make(tenantId, original, b.mode as PhotoroomMode | undefined, user);
      if (!saved.ok) return saved;
      const applied = !this.photoroom.sandbox() && (await this.swap(tenantId, v.id, photo, saved.url));
      await this.audit.record('vehicle.studio-background', { tenantId, actor: user.login, detail: { id: v.id, original, url: saved.url, applied } });
      if (applied) return { ok: true, url: saved.url, original, applied };
      return { ok: true, url: saved.url, original, applied, note: this.photoroom.sandbox() ? 'Test key: the picture has a watermark, so the vehicle keeps its photo' : 'The vehicle was changed meanwhile, so it keeps its photo' };
    } finally {
      this.busy.delete(v.id);
    }
  }

  /**
   * Any photo in the form of a vehicle (cover, interior, details), saved or not: nothing is swapped here, the page puts
   * the new address in its form. applied = the picture may be used (false with a test key: preview only).
   */
  async photo(tenantId: string, b: { image?: unknown; mode?: unknown }, user: AuthUser): Promise<StudioCoverResult> {
    if (!this.photoroom.allowed(tenantId)) throw new ForbiddenException('The studio background is not available for this dealership');
    checkMode(b?.mode);
    const image = address(tenantId, b?.image);
    // imported vehicles have photos that are web links
    if (!image.startsWith(`/uploads/${tenantId}/`) && !/^https?:\/\//i.test(image)) throw new BadRequestException('Upload the photo first');
    if (!this.photoroom.enabled(tenantId)) return { ok: false, reason: 'The studio background is not switched on for this dealership', fatal: true };
    const [{ original }] = await this.trace(tenantId, [image]);
    // the link back to the original has to fit in the media record
    if ((MARK + original).length > 200) return { ok: false, reason: 'The web link of this photo is too long. Upload the photo itself' };
    const key = `${tenantId}|${original}`;
    if (this.busy.has(key)) return { ok: false, reason: 'This photo is being worked on. Try again in a moment' };
    this.busy.add(key);
    try {
      const saved = await this.make(tenantId, original, b.mode as PhotoroomMode | undefined, user);
      if (!saved.ok) return saved;
      const applied = !this.photoroom.sandbox();
      await this.audit.record('media.studio-background', { tenantId, actor: user.login, detail: { original, url: saved.url, applied } });
      return { ok: true, url: saved.url, original, applied, ...(applied ? {} : { note: 'Test key: the picture has a watermark, so the vehicle keeps its photo' }) };
    } finally {
      this.busy.delete(key);
    }
  }

  /**
   * Which of these photos are finished pictures already: originals = { finished: original }, engines = who made it, and
   * variants = the newest usable picture of each engine per original photo (to switch between them).
   */
  async originals(tenantId: string, images: unknown): Promise<{ originals: Record<string, string>; engines: Record<string, StudioEngine>; variants: Record<string, Variants> }> {
    if (!this.photoroom.allowed(tenantId)) throw new ForbiddenException('The studio background is not available for this dealership');
    if (!Array.isArray(images)) throw new BadRequestException('images must be a list');
    const list = images.slice(0, 200).filter((u): u is string => typeof u === 'string' && !!u);
    const photos = await this.trace(tenantId, list.map((u) => address(tenantId, u)));
    const finished = photos.map((p, i) => ({ ...p, given: list[i] })).filter((p) => p.engine);
    return {
      originals: Object.fromEntries(finished.map((p) => [p.given, p.original])),
      engines: Object.fromEntries(finished.map((p) => [p.given, p.engine!])),
      variants: await this.variants(tenantId, [...new Set(photos.map((p) => p.original))]),
    };
  }

  private async variants(tenantId: string, originals: string[]): Promise<Record<string, Variants>> {
    const names = originals.flatMap((o) => [MARK + o, OWN_MARK + o]);
    const made = await this.prisma.mediaFile.findMany({ where: { tenantId, originalName: { in: names } }, orderBy: { createdAt: 'desc' }, select: { url: true, originalName: true } });
    if (!made.length) return {};
    // a picture of a Photoroom test key has a watermark: only those that were allowed on a vehicle count
    const log = await this.prisma.auditLog.findMany({
      where: { tenantId, action: { in: ['media.studio-background', 'vehicle.studio-background'] } },
      orderBy: { createdAt: 'desc' },
      take: 5000,
      select: { detail: true },
    });
    const usable = new Set(log.map((l) => l.detail as { url?: string; applied?: boolean } | null).filter((d) => d?.applied === true).map((d) => d!.url));
    const out: Record<string, Variants> = {};
    for (const m of made) {
      const engine: StudioEngine = m.originalName.startsWith(OWN_MARK) ? 'custom' : 'photoroom';
      if (engine === 'photoroom' && !usable.has(m.url)) continue;
      const v = (out[m.originalName.slice(MARK.length)] ??= {});
      v[engine] ??= m.url;
    }
    return out;
  }

  /**
   * OUR STUDIO for one photo of the form: like photo(), but made on this server (own-studio.service.ts), not by
   * Photoroom. Nothing is swapped here; there is no test mode, so the picture may always be used.
   */
  async custom(tenantId: string, b: { image?: unknown; mode?: unknown }, user: AuthUser): Promise<StudioCoverResult> {
    if (!this.photoroom.allowed(tenantId)) throw new ForbiddenException('The studio background is not available for this dealership');
    const mode = ownMode(b?.mode);
    const image = address(tenantId, b?.image);
    if (!image.startsWith(`/uploads/${tenantId}/`) && !/^https?:\/\//i.test(image)) throw new BadRequestException('Upload the photo first');
    const [{ original }] = await this.trace(tenantId, [image]);
    if ((OWN_MARK + original).length > 200) return { ok: false, reason: 'The web link of this photo is too long. Upload the photo itself' };
    const key = `own|${tenantId}|${original}`;
    if (this.busy.has(key)) return { ok: false, reason: 'This photo is being worked on. Try again in a moment' };
    this.busy.add(key);
    try {
      const file = await this.media.readSource(tenantId, original);
      // where the vehicle is (already known from the exterior check); without an answer the model finds it alone
      const kind = (await this.classifier.classify(tenantId, [file])).kinds[0];
      if (kind?.type === 'non_exterior') return { ok: false, reason: 'This is not an exterior photo' };
      const r = await this.own.replaceBackground(file, mode, kind?.box, kind?.view === 'open_door');
      if (!r.ok) return r;
      const { url } = await this.media.store(tenantId, r.buffer, r, OWN_MARK + original, user);
      await this.audit.record('media.custom-studio-background', { tenantId, actor: user.login, detail: { original, url, mode, ms: r.ms } });
      return { ok: true, url, original, applied: true };
    } finally {
      this.busy.delete(key);
    }
  }

  /**
   * Exterior or not, for the photos of the vehicle form: { key, image } for an uploaded photo, { key, data } (a small
   * base64 JPEG) for one that is only in the browser. A finished picture is judged by its original.
   */
  async classify(tenantId: string, photos: unknown): Promise<{ photos: { key: string; type: 'exterior' | 'non_exterior'; view: string }[]; error: string }> {
    if (!this.photoroom.allowed(tenantId)) throw new ForbiddenException('The photo check is not available for this dealership');
    if (!Array.isArray(photos)) throw new BadRequestException('photos must be a list');
    const list = (photos as ({ key?: unknown; image?: unknown; data?: unknown } | null)[]).slice(0, 16).map((p) => ({ key: String(p?.key ?? ''), image: address(tenantId, p?.image), data: typeof p?.data === 'string' ? p.data : '' }));
    const from = await this.trace(tenantId, list.map((p) => p.image));
    const files = await Promise.all(
      list.map(async (p, i) => {
        if (p.data) return p.data.length <= 4_000_000 ? Buffer.from(p.data.replace(/^data:[^,]*,/, ''), 'base64') : null;
        return this.media.readSource(tenantId, from[i].original).catch(() => null);
      }),
    );
    const { kinds, error } = await this.classifier.classify(tenantId, files);
    return { photos: list.flatMap((p, i) => (kinds[i] ? [{ key: p.key, type: kinds[i]!.type, view: kinds[i]!.view }] : [])), error };
  }

  /** Photoroom's picture of one of the dealer's photos, saved as a new photo that remembers its original */
  private async make(tenantId: string, original: string, mode: PhotoroomMode | undefined, user: AuthUser): Promise<{ ok: true; url: string } | { ok: false; reason: string; fatal?: boolean }> {
    const file = await this.media.readSource(tenantId, original);
    const r = await this.photoroom.replaceBackground(tenantId, file, mode);
    if (!r.ok) return r;
    const { url } = await this.media.store(tenantId, r.buffer, r, MARK + original, user);
    return { ok: true, url };
  }

  /**
   * Where the photos of a vehicle come from. shown = as it is in the list; clean = without the branding bands (Photo
   * branding puts a copy with bands in the place of the cover after every save); original = the dealer's own photo.
   */
  private async trace(tenantId: string, images: string[]): Promise<Photo[]> {
    const s = await this.prisma.tenantSettings.findUnique({ where: { tenantId }, select: { brandMap: true } });
    const bands = (s?.brandMap && typeof s.brandMap === 'object' ? s.brandMap : {}) as Record<string, { orig?: string; src?: string } | undefined>;
    const list = images.map((shown) => {
      // src = the photo the bands were put on; orig = a stored copy of it (needed when src is a web link)
      const { src, orig } = bands[shown] || {};
      return { shown, clean: (src?.startsWith('/uploads/') ? src : orig || src) || shown };
    });
    const made = await this.prisma.mediaFile.findMany({ where: { tenantId, url: { in: list.map((x) => x.clean) }, OR: [{ originalName: { startsWith: MARK } }, { originalName: { startsWith: OWN_MARK } }] }, select: { url: true, originalName: true } });
    const from = new Map(made.map((m) => [m.url, m.originalName]));
    return list.map((x) => {
      const name = from.get(x.clean); // both marks have the same length
      return { ...x, original: name?.slice(MARK.length) || x.clean, engine: !name ? null : name.startsWith(OWN_MARK) ? 'custom' : 'photoroom' };
    });
  }

  /** on the vehicle as it is NOW (edited, or given its branding bands, meanwhile), same place in the photo order */
  private async swap(tenantId: string, id: string, photo: Photo, to: string): Promise<boolean> {
    for (let i = 0; i < 3; i++) {
      const v = await this.prisma.vehicle.findFirst({ where: { id, tenantId }, select: { images: true } });
      const now = v && pick(await this.trace(tenantId, v.images), photo.shown, photo.original);
      if (!now) return false;
      const { count } = await this.prisma.vehicle.updateMany({ where: { id, tenantId, images: { equals: v.images } }, data: { images: v.images.map((x) => (x === now.shown ? to : x)) } });
      if (count) return true;
    }
    return false;
  }
}

/** "https://…/uploads/<dealership>/x.jpeg?w=600" → "/uploads/<dealership>/x.jpeg"; everything else as it is */
const address = (tenantId: string, image: unknown): string => {
  const s = String(image || '').trim();
  const at = s.indexOf(`/uploads/${tenantId}/`);
  return at < 0 ? s : s.slice(at).split(/[?#]/)[0];
};

const checkMode = (mode: unknown) => {
  if (mode !== undefined && mode !== 'studio' && mode !== 'plain') throw new BadRequestException('mode must be "studio" or "plain"');
};

/** the background of Our Studio; "studio" = a portal page that was opened before the stages came */
const ownMode = (mode: unknown): OwnStudioMode => {
  if (mode === undefined || mode === 'studio') return 'hall';
  const m = OWN_STUDIO_MODES.find((x) => x === mode);
  if (!m) throw new BadRequestException(`mode must be one of: ${OWN_STUDIO_MODES.join(', ')}`);
  return m;
};

type Photo = { shown: string; clean: string; original: string; engine: StudioEngine | null };

/** the photo with this address; else the one it became (branded copy, finished picture) */
const pick = (list: Photo[], url: string, original = url): Photo | undefined => list.find((p) => p.shown === url) || list.find((p) => p.clean === url) || list.find((p) => p.original === original);
