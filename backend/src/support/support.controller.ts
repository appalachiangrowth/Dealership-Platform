import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { SupportService } from './support.service.js';
import { CurrentUser, Perms, PlatformOnly, TenantId, RequirePlatformPermission } from '../common/decorators.js';
import type { AuthUser } from '../common/auth.types.js';

/** Dealer Portal › Contact Us (/dealer/support): every login of the dealership may write to the platform team. */
@Controller('dealer/support/messages')
@Perms()
export class DealerSupportController {
  constructor(private readonly support: SupportService) {}

  /** this dealership's recent messages */
  @Get()
  list(@TenantId() t: string) {
    return this.support.listForDealer(t);
  }

  /** { subject, body, topic? } */
  @Post()
  create(@TenantId() t: string, @Body() b: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.support.create(t, b, u);
  }
}

/** Platform Admin › Support messages (platform owners only). */
@Controller('platform/support-messages')
@PlatformOnly()
@RequirePlatformPermission('support_messages')
export class PlatformSupportController {
  constructor(private readonly support: SupportService) {}

  /** ?status=unread|open|resolved|all&dealerId=&q=&page=&pageSize= — plus counts per status */
  @Get()
  list(@Query() q: { status?: string; dealerId?: string; q?: string; page?: string; pageSize?: string }) {
    return this.support.listForPlatform(q);
  }

  /** { unread, byDealer } — sidebar badge and the dealership list */
  @Get('count')
  count() {
    return this.support.unreadCounts();
  }

  /** ?dealerId= (optional) */
  @Post('read-all')
  @HttpCode(200)
  readAll(@Query('dealerId') dealerId: string | undefined, @CurrentUser() u: AuthUser) {
    return this.support.markAllRead(dealerId, u);
  }

  /** { isRead?, resolved? } */
  @Patch(':id')
  update(@Param('id') id: string, @Body() b: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.support.update(id, b, u);
  }
}
