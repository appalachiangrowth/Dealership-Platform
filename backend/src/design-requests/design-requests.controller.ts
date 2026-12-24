import { Body, Controller, Get, Param, Patch, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { DESIGN_UPLOAD_MAX_BYTES, DesignRequestsService } from './design-requests.service.js';
import { DesignThreadsService } from './design-threads.service.js';
import { CurrentUser, Perms, PlatformOnly, TenantId, RequirePlatformPermission, DealerScope } from '../common/decorators.js';
import { scopeOf } from '../common/dealer-scope.js';
import type { AuthUser } from '../common/auth.types.js';

/** Dealer Portal › Design & colours › "Request extra page or section" (permission "design"). */
@Controller('dealer/design-requests')
@Perms('design')
export class DealerDesignRequestsController {
  constructor(
    private readonly requests: DesignRequestsService,
    private readonly threads: DesignThreadsService,
  ) {}

  /** this dealership's requests (status + team reply), support contact, contact details to pre-fill */
  @Get()
  list(@TenantId() t: string, @CurrentUser() u: AuthUser) {
    return this.requests.listForDealer(t, u);
  }

  /**
   * one image (logo, banner, reference screenshot …) or the recorded voice note, multipart field "file", sent while the
   * dealer fills in "Add Pages" / "Build Your Own Theme" → { url, kind: 'image' | 'audio' }; the request then carries the url
   */
  @Post('upload')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: DESIGN_UPLOAD_MAX_BYTES, files: 1, fields: 5 } }))
  upload(@TenantId() t: string, @UploadedFile() file: { buffer: Buffer; originalname?: string; mimetype?: string; size: number } | undefined, @CurrentUser() u: AuthUser) {
    return this.requests.uploadFile(t, file, u);
  }

  /** simple form: { requestCategory, form: 'simple', colorText, description, images[], voiceNoteUrl } (older shapes still work) */
  @Post()
  create(@TenantId() t: string, @Body() b: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.requests.create(t, b, u);
  }

  /** { ADD_PAGE, CUSTOM_THEME } — unread team replies (sidebar badges) */
  @Get('unread')
  unread(@TenantId() t: string) {
    return this.threads.unreadForDealer(t);
  }

  /** the conversation: { status, messages[], quotes[], pay } */
  @Get(':id/thread')
  thread(@TenantId() t: string, @Param('id') id: string) {
    return this.threads.thread(id, t);
  }

  /** { text?, images?[], voiceNoteUrl? } — files from POST upload */
  @Post(':id/messages')
  send(@TenantId() t: string, @Param('id') id: string, @Body() b: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.threads.send(id, t, b || {}, u);
  }

  /** { until } — createdAt of the newest message on screen */
  @Post(':id/read')
  read(@TenantId() t: string, @Param('id') id: string, @Body() b: { until?: unknown }, @CurrentUser() u: AuthUser) {
    return this.threads.read(id, t, b?.until, u);
  }

  /** { reference } — "I sent the payment" */
  @Post(':id/quotes/:quoteId/reported')
  reported(@TenantId() t: string, @Param('id') id: string, @Param('quoteId') quoteId: string, @Body() b: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.threads.reportPayment(id, t, quoteId, b || {}, u);
  }
}

/** Platform Admin › Design requests (platform owners only). */
@Controller('platform/design-requests')
@PlatformOnly()
@RequirePlatformPermission('themes_feeds_integrations')
export class PlatformDesignRequestsController {
  constructor(
    private readonly requests: DesignRequestsService,
    private readonly threads: DesignThreadsService,
  ) {}

  /** ?status=&category=&unread=1&requestType=&dealerId=&q=&page=&pageSize= — plus counts per status and the NEW count */
  @Get()
  @DealerScope({ from: 'query', key: 'dealerId' })
  list(@Query() q: { status?: string; category?: string; unread?: string; requestType?: string; dealerId?: string; q?: string; page?: string; pageSize?: string }, @CurrentUser() u: AuthUser) {
    return this.requests.listForPlatform(q, scopeOf(u));
  }

  /** { new, unread } — sidebar badge */
  @Get('count')
  count(@CurrentUser() u: AuthUser) {
    return this.requests.newCount(scopeOf(u));
  }

  /** { status? } */
  @Patch(':id')
  @DealerScope({ from: 'param', key: 'id', entity: 'designRequest' })
  update(@Param('id') id: string, @Body() b: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.requests.update(id, b, u);
  }

  @Get(':id/thread')
  @DealerScope({ from: 'param', key: 'id', entity: 'designRequest' })
  thread(@Param('id') id: string) {
    return this.threads.thread(id, null);
  }

  /** a picture or voice note for the team's reply (stored with the dealership's files) */
  @Post(':id/upload')
  @DealerScope({ from: 'param', key: 'id', entity: 'designRequest' })
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: DESIGN_UPLOAD_MAX_BYTES, files: 1, fields: 5 } }))
  async upload(@Param('id') id: string, @UploadedFile() file: { buffer: Buffer; originalname?: string; mimetype?: string; size: number } | undefined, @CurrentUser() u: AuthUser) {
    return this.requests.uploadFile(await this.threads.tenantOf(id), file, u);
  }

  @Post(':id/messages')
  @DealerScope({ from: 'param', key: 'id', entity: 'designRequest' })
  send(@Param('id') id: string, @Body() b: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.threads.send(id, null, b || {}, u);
  }

  @Post(':id/read')
  @DealerScope({ from: 'param', key: 'id', entity: 'designRequest' })
  read(@Param('id') id: string, @Body() b: { until?: unknown }, @CurrentUser() u: AuthUser) {
    return this.threads.read(id, null, b?.until, u);
  }

  /** pitch a payment: { amount, currency, billing, planLabel, notes, send } — send: false keeps it as a draft */
  @Post(':id/quotes')
  @DealerScope({ from: 'param', key: 'id', entity: 'designRequest' })
  createQuote(@Param('id') id: string, @Body() b: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.threads.saveQuote(id, null, b || {}, u);
  }

  @Patch(':id/quotes/:quoteId')
  @DealerScope({ from: 'param', key: 'id', entity: 'designRequest' })
  changeQuote(@Param('id') id: string, @Param('quoteId') quoteId: string, @Body() b: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.threads.saveQuote(id, quoteId, b || {}, u);
  }

  /** withdraw a sent payment, or delete a draft */
  @Post(':id/quotes/:quoteId/cancel')
  @DealerScope({ from: 'param', key: 'id', entity: 'designRequest' })
  cancelQuote(@Param('id') id: string, @Param('quoteId') quoteId: string, @CurrentUser() u: AuthUser) {
    return this.threads.cancelQuote(id, quoteId, u);
  }

  /** confirming money needs "Billing & Plans", like the theme payments */
  @RequirePlatformPermission('billing_manage')
  @Post(':id/quotes/:quoteId/paid')
  @DealerScope({ from: 'param', key: 'id', entity: 'designRequest' })
  markPaid(@Param('id') id: string, @Param('quoteId') quoteId: string, @CurrentUser() u: AuthUser) {
    return this.threads.markPaid(id, quoteId, u);
  }
}
