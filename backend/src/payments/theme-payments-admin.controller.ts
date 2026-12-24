import { Body, Controller, Get, Header, Param, Post, StreamableFile } from '@nestjs/common';
import { CurrentUser, DealerScope, PlatformOnly, RequirePlatformPermission } from '../common/decorators.js';
import type { AuthUser } from '../common/auth.types.js';
import { ZelleService } from './zelle.service.js';

/** Platform Admin › Themes & releases › Payments: payments for paid themes, and the check of Zelle transfers */
@Controller('platform/theme-payments')
@PlatformOnly()
@RequirePlatformPermission('billing_manage')
export class ThemePaymentsAdminController {
  constructor(private readonly zelle: ZelleService) {}

  // both lists show only the dealerships this login may see
  @Get()
  list(@CurrentUser() u: AuthUser) {
    return this.zelle.list(u);
  }

  @Get('count')
  count(@CurrentUser() u: AuthUser) {
    return this.zelle.count(u);
  }

  @DealerScope({ from: 'param', key: 'id', entity: 'themePurchase' })
  @Get(':id/proof')
  @Header('Cache-Control', 'private, no-store')
  async proof(@Param('id') id: string): Promise<StreamableFile> {
    const f = await this.zelle.proof(id);
    return new StreamableFile(f.stream, { type: 'image/jpeg', length: f.size, disposition: 'inline' });
  }

  @DealerScope({ from: 'param', key: 'id', entity: 'themePurchase' })
  @Post(':id/approve')
  approve(@Param('id') id: string, @Body() b: { note?: unknown }, @CurrentUser() u: AuthUser) {
    return this.zelle.review(id, 'approve', b?.note, u);
  }

  @DealerScope({ from: 'param', key: 'id', entity: 'themePurchase' })
  @Post(':id/reject')
  reject(@Param('id') id: string, @Body() b: { note?: unknown }, @CurrentUser() u: AuthUser) {
    return this.zelle.review(id, 'reject', b?.note, u);
  }
}
