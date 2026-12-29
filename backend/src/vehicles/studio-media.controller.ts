import { Body, Controller, Post } from '@nestjs/common';
import { StudioCoverService } from './studio-cover.service.js';
import { CurrentUser, Perms, TenantId } from '../common/decorators.js';
import type { AuthUser } from '../common/auth.types.js';

/** Photoroom studio background for the photos of the vehicle form (saved or not). 403 for other dealerships. */
@Controller('dealer/media')
@Perms('inventory')
export class StudioMediaController {
  constructor(private readonly studio: StudioCoverService) {}

  /** POST /dealer/media/studio-background { image: "/uploads/…" , mode?: studio | plain } */
  @Post('studio-background')
  studioBackground(@TenantId() t: string, @Body() body: { image?: unknown; mode?: unknown }, @CurrentUser() u: AuthUser) {
    return this.studio.photo(t, body, u);
  }

  /** POST /dealer/media/custom-studio-background { image, mode?: hall | stage | plain }: the same with Our Studio instead of Photoroom */
  @Post('custom-studio-background')
  customStudioBackground(@TenantId() t: string, @Body() body: { image?: unknown; mode?: unknown }, @CurrentUser() u: AuthUser) {
    return this.studio.custom(t, body, u);
  }

  /** POST /dealer/media/classify-photos { photos: [{ key, image | data }] } → { photos: [{ key, type, view }], error } */
  @Post('classify-photos')
  classify(@TenantId() t: string, @Body() body: { photos?: unknown }) {
    return this.studio.classify(t, body?.photos);
  }

  /** POST /dealer/media/studio-background/originals { images } → { originals, engines, variants } */
  @Post('studio-background/originals')
  originals(@TenantId() t: string, @Body() body: { images?: unknown }) {
    return this.studio.originals(t, body?.images);
  }
}
