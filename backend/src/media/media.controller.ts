import { Body, Controller, Delete, Get, Param, Post, Query, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { MediaService } from './media.service.js';
import { VehiclePhotoEnhancerService } from './photo-enhancer.service.js';
import { CurrentUser, Perms, TenantId } from '../common/decorators.js';
import type { AuthUser } from '../common/auth.types.js';

/** Photos for vehicles, blog posts, logo and website images. */
@Controller('dealer/media')
@Perms('inventory', 'blog', 'business', 'content', 'design')
export class MediaController {
  constructor(
    private readonly media: MediaService,
    private readonly enhancer: VehiclePhotoEnhancerService,
  ) {}

  /** GET /dealer/media/enhancer — is "Auto White Studio Background" installed on this server? */
  @Get('enhancer')
  async enhancerStatus() {
    const st = await this.enhancer.status();
    return { available: st.available, reason: st.reason || '' };
  }

  /**
   * POST /dealer/media (multipart, field "files", up to 30 photos). ?folder=site for logo/website images,
   * ?folder=favicon for the website's browser-tab icon (.ico / .svg allowed too, ≤ 1 MB).
   * Vehicle photos (no folder) are always stored as .jpeg, whatever format was uploaded.
   * ?enhance=1 for vehicle photos: Photo Studio background (each file says enhanced true / false);
   * &background=<scene id | transparent | custom> (default: white cyclorama studio), &customBackground=<own photo url>.
   */
  @Post()
  @UseInterceptors(FilesInterceptor('files', 30, { storage: memoryStorage(), limits: { fileSize: 50 * 1024 * 1024 } }))
  async upload(
    @TenantId() t: string,
    @UploadedFiles() files: { buffer: Buffer; originalname: string; size: number }[],
    @CurrentUser() u: AuthUser,
    @Query('folder') folder?: string,
    @Query('enhance') enhance?: string,
    @Query('background') background?: string,
    @Query('customBackground') customBackground?: string,
  ) {
    const on = /^(1|true|yes|on)$/i.test(enhance || '') && folder !== 'site' && folder !== 'favicon';
    const custom = on && background === 'custom' && customBackground ? await this.media.readSource(t, customBackground).catch(() => null) : null;
    const opts = { enhance: on, background: background && !(background === 'custom' && !custom) ? background : undefined, custom };
    // several photos in one request: 3 at a time (1 with Photo Studio, which is heavy), answered in upload order
    const list = files || [];
    const done: ({ ok: Awaited<ReturnType<MediaService['save']>> } | { error: string })[] = new Array(list.length);
    let next = 0;
    const worker = async () => {
      while (next < list.length) {
        const i = next++;
        try {
          done[i] = { ok: await this.media.save(t, list[i], u, folder, opts) };
        } catch (e) {
          done[i] = { error: (e as Error).message };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(on ? 1 : 3, list.length) }, worker));
    const out = [];
    const errors = [];
    for (let i = 0; i < list.length; i++) {
      const d = done[i];
      if ('ok' in d) out.push(d.ok);
      else errors.push({ file: list[i].originalname, error: d.error });
    }
    return { files: out, errors };
  }

  /** POST /dealer/media/from-url { url, enhance? } — a pasted photo link becomes one of the dealer's own .jpeg photos */
  @Post('from-url')
  fromUrl(@TenantId() t: string, @Body() body: { url?: string; enhance?: boolean; background?: string }, @CurrentUser() u: AuthUser) {
    return this.media.saveFromUrl(t, String(body?.url || ''), u, { enhance: body?.enhance === true, background: body?.background && body.background !== 'custom' ? String(body.background) : undefined });
  }

  @Get()
  list(@TenantId() t: string) {
    return this.media.list(t);
  }

  @Delete(':id')
  remove(@TenantId() t: string, @Param('id') id: string, @CurrentUser() u: AuthUser) {
    return this.media.remove(t, id, u);
  }
}
