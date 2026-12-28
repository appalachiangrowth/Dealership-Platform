import { Body, Controller, Post } from '@nestjs/common';
import { StudioCoverService } from './studio-cover.service.js';
import { CurrentUser, Perms, TenantId } from '../common/decorators.js';
import type { AuthUser } from '../common/auth.types.js';

/** Photoroom studio background for an uploaded photo that is not on a saved vehicle yet. 403 for other dealerships. */
@Controller('dealer/media')
@Perms('inventory')
export class StudioMediaController {
  constructor(private readonly studio: StudioCoverService) {}

  /** POST /dealer/media/studio-background { image: "/uploads/…" , mode?: studio | plain } */
  @Post('studio-background')
  studioBackground(@TenantId() t: string, @Body() body: { image?: unknown; mode?: unknown }, @CurrentUser() u: AuthUser) {
    return this.studio.photo(t, body, u);
  }
}
