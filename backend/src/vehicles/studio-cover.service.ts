import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { MediaService } from '../media/media.service.js';
import { PhotoroomService, type PhotoroomMode } from '../media/photoroom.service.js';
import type { AuthUser } from '../common/auth.types.js';

export type StudioCoverResult = { ok: true; url: string; original: string; applied: boolean; note?: string } | { ok: false; reason: string };

/** a finished picture is saved as "photoroom:<address of the photo it was made from>": the link back to the original */
const MARK = 'photoroom:';

/**
 * Studio background (Photoroom) on the COVER photo of a vehicle, for the dealerships in photoroom.service.ts.
 * The result is a new photo that takes the place of the original in the vehicle's list. The original file and its
 * media record are never changed or deleted.
 */
@Injectable()
export class StudioCoverService {
  private readonly log = new Logger('StudioCover');
  /** vehicles being worked on: one photo is never paid for twice at the same time */
  private readonly busy = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly media: MediaService,
    private readonly photoroom: PhotoroomService,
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
    if (b.mode !== undefined && b.mode !== 'studio' && b.mode !== 'plain') throw new BadRequestException('mode must be "studio" or "plain"');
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
      const file = await this.media.readSource(tenantId, original);
      const r = await this.photoroom.replaceBackground(tenantId, file, b.mode as PhotoroomMode | undefined);
      if (!r.ok) return r;
      const saved = await this.media.store(tenantId, r.buffer, r, MARK + original, user);
      const applied = !this.photoroom.sandbox() && (await this.swap(tenantId, v.id, photo, saved.url));
      await this.audit.record('vehicle.studio-background', { tenantId, actor: user.login, detail: { id: v.id, original, url: saved.url, applied } });
      if (applied) return { ok: true, url: saved.url, original, applied };
      return { ok: true, url: saved.url, original, applied, note: this.photoroom.sandbox() ? 'Test key: the picture has a watermark, so the vehicle keeps its photo' : 'The vehicle was changed meanwhile, so it keeps its photo' };
    } finally {
      this.busy.delete(v.id);
    }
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
    const made = await this.prisma.mediaFile.findMany({ where: { tenantId, url: { in: list.map((x) => x.clean) }, originalName: { startsWith: MARK } }, select: { url: true, originalName: true } });
    const from = new Map(made.map((m) => [m.url, m.originalName.slice(MARK.length)]));
    return list.map((x) => ({ ...x, original: from.get(x.clean) || x.clean }));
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

type Photo = { shown: string; clean: string; original: string };

/** the photo with this address; else the one it became (branded copy, finished picture) */
const pick = (list: Photo[], url: string, original = url): Photo | undefined => list.find((p) => p.shown === url) || list.find((p) => p.clean === url) || list.find((p) => p.original === original);
