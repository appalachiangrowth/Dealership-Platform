import { Body, Controller, Get, Header, Param, Post, StreamableFile, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { createReadStream } from 'node:fs';
import { AiService } from './ai.service.js';
import { newUploadName, WALK_TMP, WalkaroundService } from './ai.walkaround.service.js';
import { CurrentUser, Perms, TenantId } from '../common/decorators.js';
import type { AuthUser } from '../common/auth.types.js';

/** AI Quick Add (add a vehicle from photos or a walkaround video) and the "Just tell it" command bar. */
@Controller('dealer/ai')
@Perms('inventory')
export class AiController {
  constructor(
    private readonly ai: AiService,
    private readonly walk: WalkaroundService,
  ) {}

  /**
   * Walkaround video → listing photos on the server (FFmpeg + AI, stored by the video's SHA-256): multipart `video`
   * (+ up to 20 `snaps` shutter photos and `snapTimes` JSON). Returns { id, status } — or the stored result at once
   * when this exact video was done before (on any portal).
   */
  @Post('walkaround')
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'video', maxCount: 1 },
        { name: 'snaps', maxCount: 20 },
      ],
      { storage: diskStorage({ destination: WALK_TMP, filename: (_r, _f, cb) => cb(null, newUploadName()) }), limits: { fileSize: 700 * 1024 * 1024 } },
    ),
  )
  walkaroundStart(@TenantId() t: string, @UploadedFiles() files: { video?: { path: string }[]; snaps?: { path: string }[] }, @Body() b: { snapTimes?: string }) {
    return this.ai.run(() => this.walk.start(t, files || {}, b || {}));
  }

  /** { status: queued | running | done | error, step, detail, result? } */
  @Get('walkaround/:id')
  walkaroundStatus(@Param('id') id: string) {
    return this.ai.run(() => this.walk.status(id));
  }

  /** one stored listing photo (JPEG) */
  @Get('walkaround/:id/photo/:file')
  @Header('Content-Type', 'image/jpeg')
  @Header('Cache-Control', 'private, max-age=86400')
  walkaroundPhoto(@Param('id') id: string, @Param('file') file: string) {
    return new StreamableFile(createReadStream(this.walk.photoPath(id, file)));
  }

  @Get('status')
  status() {
    return this.ai.status();
  }

  @Post('decode-vin')
  decodeVin(@Body() b: { vin?: string }) {
    return this.ai.run(() => this.ai.decodeVin(b?.vin));
  }

  @Post('analyze')
  analyze(@TenantId() t: string, @Body() b: Record<string, unknown>) {
    return this.ai.run(() => this.ai.analyze(t, b || {}));
  }

  @Post('analyze-video')
  analyzeVideo(@TenantId() t: string, @Body() b: Record<string, unknown>) {
    return this.ai.run(() => this.ai.analyzeVideo(t, b || {}));
  }

  @Post('read-closeups')
  readCloseups(@TenantId() t: string, @Body() b: Record<string, unknown>) {
    return this.ai.run(() => this.ai.readCloseups(t, b || {}));
  }

  /** are the photos picked from a video upright now? (second look before they are saved) */
  @Post('check-upright')
  checkUpright(@TenantId() t: string, @Body() b: Record<string, unknown>) {
    return this.ai.run(() => this.ai.checkUpright(t, b || {}));
  }

  /** walkaround video cache: { fingerprint, version } → { result } (null = not seen before) */
  @Post('video-cache/get')
  videoCacheGet(@TenantId() t: string, @Body() b: Record<string, unknown>) {
    return this.ai.run(() => this.ai.videoCacheGet(t, b || {}));
  }

  /** { fingerprint, version, result }: the next upload of the same video gives exactly these photos */
  @Post('video-cache/put')
  videoCachePut(@TenantId() t: string, @Body() b: Record<string, unknown>) {
    return this.ai.run(() => this.ai.videoCachePut(t, b || {}));
  }

  @Post('write-description')
  writeDescription(@TenantId() t: string, @Body() b: Record<string, unknown>) {
    return this.ai.run(() => this.ai.writeDescription(t, b || {}));
  }

  @Post('transcribe')
  transcribe(@TenantId() t: string, @Body() b: Record<string, unknown>) {
    return this.ai.run(() => this.ai.transcribe(t, b || {}));
  }

  /**
   * "Just tell it": understands the request and does it — vehicles, inquiries, Business details, feeds, Facebook.
   * Open to anyone with one of these permissions; every action checks its own permission (ai.actions.ts) and is
   * scoped to the dealership of the request. Simple changes run straight away (with Undo); deleting or changing many
   * things at once returns a plan to confirm.
   */
  @Post('command')
  @Perms('inventory', 'leads', 'business', 'settings')
  command(@TenantId() t: string, @Body() b: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.ai.run(() => this.ai.command(t, b || {}, u));
  }

  /** { planId } from command (or { actions } from older portals) */
  @Post('command/apply')
  @Perms('inventory', 'leads', 'business', 'settings')
  apply(@TenantId() t: string, @Body() b: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.ai.run(() => this.ai.apply(t, b || {}, u));
  }

  @Post('command/undo')
  @Perms('inventory', 'leads', 'business', 'settings')
  undo(@TenantId() t: string, @CurrentUser() u: AuthUser) {
    return this.ai.run(() => this.ai.undo(t, u));
  }
}
