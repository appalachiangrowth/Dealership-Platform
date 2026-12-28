import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { VehiclesService } from './vehicles.service.js';
import type { VehicleQuery } from './vehicles.service.js';
import { SPIN360_MAX_BYTES, SPIN360_TMP, Spin360Service, Spin360UploadGuard, spin360UploadName } from './spin360.service.js';
import { CurrentUser, Perms, TenantId } from '../common/decorators.js';
import type { AuthUser } from '../common/auth.types.js';

@Controller('dealer/vehicles')
@Perms('inventory')
export class VehiclesController {
  constructor(
    private readonly vehicles: VehiclesService,
    private readonly spin360: Spin360Service,
  ) {}

  @Get()
  list(@TenantId() t: string, @Query() q: VehicleQuery) {
    return this.vehicles.list(t, q);
  }

  @Get('field-rules')
  rules(@TenantId() t: string) {
    return this.vehicles.rules(t);
  }

  @Put('field-rules')
  saveRules(@TenantId() t: string, @Body() body: { rules?: Record<string, string>; skipDraft?: boolean }) {
    return this.vehicles.saveRules(t, body);
  }

  @Post('bulk')
  bulk(@TenantId() t: string, @Body() body: { ids?: string[]; action?: string }, @CurrentUser() u: AuthUser) {
    return this.vehicles.bulk(t, body, u);
  }

  @Post('import')
  import(@TenantId() t: string, @Body() body: { rows?: Record<string, unknown>[]; mode?: 'publish' | 'draft'; enhancePhotos?: boolean }, @CurrentUser() u: AuthUser) {
    return this.vehicles.import(t, body, u);
  }

  /** Defaults for a new vehicle from Business details (Default processing fee) — before ':id' */
  @Get('defaults')
  defaults(@TenantId() t: string) {
    return this.vehicles.defaults(t);
  }

  /** Auto White Studio Background progress for imported photo links (before ':id') */
  @Get('photo-jobs')
  photoJob(@TenantId() t: string) {
    return this.vehicles.photoJob(t);
  }

  /** duplicate VIN check for the Add / Edit vehicle forms: ?vin=<vin>&id=<vehicle being edited> → none | active | sold */
  @Get('vin-check')
  vinCheck(@TenantId() t: string, @Query('vin') vin = '', @Query('id') id = '') {
    return this.vehicles.vinCheck(t, vin, id || undefined);
  }

  /** duplicate stock number check for the Add / Edit vehicle forms: ?stock=<stock>&id=<vehicle being edited> → none | active */
  @Get('stock-check')
  stockCheck(@TenantId() t: string, @Query('stock') stock = '', @Query('id') id = '') {
    return this.vehicles.stockCheck(t, stock, id || undefined);
  }

  /** 360° view: does this dealership's design have it, and can this server make it? (before ':id') */
  @Get('spin360')
  spin360Config(@TenantId() t: string) {
    return this.spin360.config(t);
  }

  /** a walkaround video for a vehicle that is not saved yet (Add Manually) → { walkaroundId }, sent with the save */
  @Post('spin360/video')
  @UseGuards(Spin360UploadGuard)
  @UseInterceptors(FileInterceptor('video', { storage: diskStorage({ destination: SPIN360_TMP, filename: (_r, _f, cb) => cb(null, spin360UploadName()) }), limits: { fileSize: SPIN360_MAX_BYTES, files: 1 } }))
  spin360Hold(@TenantId() t: string, @UploadedFile() file: { path: string; size: number } | undefined) {
    return this.spin360.holdUpload(t, file);
  }

  /** 360° view and website video of one vehicle: status, progress and addresses */
  @Get(':id/spin360')
  spin360Status(@TenantId() t: string, @Param('id') id: string) {
    return this.spin360.status(t, id);
  }

  /** a walkaround video (multipart, field "video", ≤ 500 MB) → 360° frames + website video, in the background; Apex Drift dealers only */
  @Post(':id/spin360')
  @UseGuards(Spin360UploadGuard)
  @UseInterceptors(FileInterceptor('video', { storage: diskStorage({ destination: SPIN360_TMP, filename: (_r, _f, cb) => cb(null, spin360UploadName()) }), limits: { fileSize: SPIN360_MAX_BYTES, files: 1 } }))
  spin360Upload(@TenantId() t: string, @Param('id') id: string, @UploadedFile() file: { path: string; size: number } | undefined, @CurrentUser() u: AuthUser) {
    return this.spin360.start(t, id, file, u);
  }

  /** takes only the website video away (the 360° view stays) */
  @Delete(':id/walk-video')
  walkVideoRemove(@TenantId() t: string, @Param('id') id: string, @CurrentUser() u: AuthUser) {
    return this.spin360.removeVideo(t, id, u);
  }

  /** takes only the 360° view away (the website video stays) */
  @Delete(':id/spin360')
  spin360Remove(@TenantId() t: string, @Param('id') id: string, @CurrentUser() u: AuthUser) {
    return this.spin360.remove(t, id, u);
  }

  /** Photoroom studio background: { image?: a photo of this vehicle (default: the cover), mode?: studio | plain } */
  @Post(':id/studio-background')
  studioBackground(@TenantId() t: string, @Param('id') id: string, @Body() body: { image?: unknown; mode?: unknown }, @CurrentUser() u: AuthUser) {
    return this.vehicles.studioBackground(t, id, body, u);
  }

  @Get(':id')
  get(@TenantId() t: string, @Param('id') id: string) {
    return this.vehicles.get(t, id);
  }

  @Post()
  create(@TenantId() t: string, @Body() body: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.vehicles.create(t, body, u);
  }

  @Patch(':id')
  update(@TenantId() t: string, @Param('id') id: string, @Body() body: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.vehicles.update(t, id, body, u);
  }

  @Delete(':id')
  remove(@TenantId() t: string, @Param('id') id: string, @CurrentUser() u: AuthUser) {
    return this.vehicles.remove(t, id, u);
  }
}
