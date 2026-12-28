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
      const seen = await this.prisma.mediaFile.findFirst({
        where: { tenantId, OR: [{ originalName: MARK + cover }, { url: cover, originalName: { startsWith: MARK } }] },
        select: { id: true },
      });
      if (seen) return; // already made from this photo, or the cover is a finished picture itself
      const r = await this.apply(tenantId, vehicle.id, {}, user);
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
    if (!v.images.includes(source)) throw new BadRequestException('That photo is not on this vehicle');
    if (this.busy.has(v.id)) return { ok: false, reason: 'This vehicle is being worked on. Try again in a moment.' };
    this.busy.add(v.id);
    try {
      // a finished picture is made again from its original, never from itself
      const done = await this.prisma.mediaFile.findFirst({ where: { tenantId, url: source, originalName: { startsWith: MARK } }, select: { originalName: true } });
      const original = done ? done.originalName.slice(MARK.length) : source;
      const photo = await this.media.readSource(tenantId, original);
      const r = await this.photoroom.replaceBackground(tenantId, photo, b.mode as PhotoroomMode | undefined);
      if (!r.ok) return r;
      const saved = await this.media.store(tenantId, r.buffer, r, MARK + original, user);
      const applied = !this.photoroom.sandbox() && (await this.swap(tenantId, v.id, source, saved.url));
      await this.audit.record('vehicle.studio-background', { tenantId, actor: user.login, detail: { id: v.id, original, url: saved.url, applied } });
      if (applied) return { ok: true, url: saved.url, original, applied };
      return { ok: true, url: saved.url, original, applied, note: this.photoroom.sandbox() ? 'Test key: the picture has a watermark, so the vehicle keeps its photo' : 'The vehicle was changed meanwhile, so it keeps its photo' };
    } finally {
      this.busy.delete(v.id);
    }
  }

  /** on the vehicle as it is NOW (the dealer may have edited it meanwhile), same place in the photo order */
  private async swap(tenantId: string, id: string, from: string, to: string): Promise<boolean> {
    for (let i = 0; i < 3; i++) {
      const v = await this.prisma.vehicle.findFirst({ where: { id, tenantId }, select: { images: true } });
      if (!v?.images.includes(from)) return false;
      const { count } = await this.prisma.vehicle.updateMany({ where: { id, tenantId, images: { equals: v.images } }, data: { images: v.images.map((x) => (x === from ? to : x)) } });
      if (count) return true;
    }
    return false;
  }
}
