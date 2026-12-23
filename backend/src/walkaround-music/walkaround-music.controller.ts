import { Body, Controller, Delete, Get, Param, Post, Put, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { AllDealersOnly, CurrentUser, DealerScope, PlatformOnly, RequirePlatformPermission } from '../common/decorators.js';
import type { AuthUser } from '../common/auth.types.js';
import { MUSIC_DIR, MUSIC_MAX_BYTES, musicUploadName, WalkaroundMusicService } from './walkaround-music.service.js';

/** Platform Admin > Walkaround music: the track library */
@Controller('platform/walkaround-music')
@PlatformOnly()
@RequirePlatformPermission('themes_feeds_integrations')
@AllDealersOnly()
export class WalkaroundMusicController {
  constructor(private readonly music: WalkaroundMusicService) {}

  @Get()
  list() {
    return this.music.library();
  }

  /** multipart: file (MP3 / M4A / WAV, up to 50 MB), name (optional) */
  @Post()
  @UseInterceptors(FileInterceptor('file', { storage: diskStorage({ destination: MUSIC_DIR, filename: (_r, _f, cb) => cb(null, musicUploadName()) }), limits: { fileSize: MUSIC_MAX_BYTES, files: 1 } }))
  upload(@UploadedFile() file: { path: string; originalname: string } | undefined, @Body() b: { name?: string }, @CurrentUser() u: AuthUser) {
    return this.music.upload(file, String(b?.name || ''), u);
  }

  /** the sound file, for the preview */
  @Get(':id/audio')
  async audio(@Param('id') id: string): Promise<StreamableFile> {
    const a = await this.music.audio(id);
    return new StreamableFile(a.stream, { type: a.type, length: a.size, disposition: 'inline' });
  }

  @Put(':id/default')
  setDefault(@Param('id') id: string, @CurrentUser() u: AuthUser) {
    return this.music.setDefault(id, u);
  }

  @Delete(':id')
  remove(@Param('id') id: string, @CurrentUser() u: AuthUser) {
    return this.music.remove(id, u);
  }
}

/** Platform Admin > Dealership > Settings: which music this dealership's walkaround videos get */
@Controller('platform/tenants/:id/walkaround-music')
@PlatformOnly()
@RequirePlatformPermission('tenants_manage')
export class DealerWalkaroundMusicController {
  constructor(private readonly music: WalkaroundMusicService) {}

  @Get()
  @DealerScope({ from: 'param', key: 'id' })
  get(@Param('id') id: string) {
    return this.music.dealer(id);
  }

  /** { mode: default | custom | shuffle | none, trackId (custom), trackIds (shuffle) } */
  @Put()
  @DealerScope({ from: 'param', key: 'id' })
  set(@Param('id') id: string, @Body() b: { mode?: string; trackId?: string; trackIds?: unknown }, @CurrentUser() u: AuthUser) {
    const pool = Array.isArray(b?.trackIds) ? b.trackIds.filter((x): x is string => typeof x === 'string') : [];
    return this.music.setDealer(id, String(b?.mode || ''), String(b?.trackId || ''), pool, u);
  }
}
