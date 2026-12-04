import { BadRequestException, Body, Controller, Get, Header, Param, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { CargurusService } from './cargurus.service.js';
import { FeedsService } from '../feeds/feeds.service.js';
import { AllDealersOnly, CurrentUser, DealerScope, Perms, PlatformOnly, TenantId, RequirePlatformPermission } from '../common/decorators.js';
import { canSeeTenant } from '../common/dealer-scope.js';
import type { AuthUser } from '../common/auth.types.js';

/** Platform Admin tools (also platform-only by the global guard's default; stated here so it can never be opened by accident) */
@Controller('api/cargurus')
@PlatformOnly()
@RequirePlatformPermission('themes_feeds_integrations')
// a dealership-limited login: only for one of its dealerships
@DealerScope({ from: 'body', key: 'tenantId', required: true })
export class ApiCargurusController {
  constructor(private readonly cg: CargurusService) {}

  @Post('test-connection')
  testConnection(
    @Body() b: { tenantId?: string; host?: string; port?: number; username?: string; password?: string; passphrase?: string; privateKey?: string; remoteDir?: string; checkWrite?: boolean },
  ) {
    return this.cg.testConnection(b?.tenantId || undefined, b);
  }

  @Post('dry-run')
  dryRun(
    @Body() b: { tenantId?: string; submissionId?: string; includeInvalid?: boolean },
  ) {
    if (!b?.tenantId) throw new BadRequestException('tenantId is required for dry-run validation');
    return this.cg.dryRun(b.tenantId, b?.submissionId, { includeInvalid: !!b?.includeInvalid });
  }
}

/** Dealership Portal › CarGurus feed (+ feed downloads) */
@Controller('dealer/feeds')
@Perms('inventory')
export class DealerFeedsController {
  constructor(private readonly cg: CargurusService, private readonly feeds: FeedsService) {}

  @Get('status')
  status(@TenantId() t: string) {
    return this.feeds.status(t);
  }

  @Get('inventory.xml')
  @Header('Content-Type', 'application/xml; charset=utf-8')
  async xml(@TenantId() t: string) {
    return (await this.feeds.xml(t)).xml;
  }

  @Get('cargurus-inventory.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="cargurus-inventory.csv"')
  async cgCsv(@TenantId() t: string) {
    return (await this.feeds.cargurusFromInventory(t)).csv;
  }

  @Get('cargurus/template.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="cargurus-template.csv"')
  template() {
    return this.cg.template();
  }

  /** Dealership Portal › CarGurus feed (read only) */
  @Get('cargurus/monitor')
  monitor(@TenantId() t: string) {
    return this.cg.monitor(t);
  }

  @Get('cargurus')
  list(@TenantId() t: string) {
    return this.cg.listForDealer(t);
  }

  @Get('cargurus/:id')
  get(@TenantId() t: string, @Param('id') id: string) {
    return this.cg.getForDealer(t, id);
  }

  /** multipart "file" (CSV / TSV / TXT) */
  @Post('cargurus/upload')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } }))
  upload(@TenantId() t: string, @UploadedFile() file: { buffer: Buffer; originalname: string } | undefined, @CurrentUser() u: AuthUser) {
    if (!file) throw new BadRequestException('Choose a CSV, TSV or TXT file');
    return this.cg.upload(t, file.buffer.toString('utf8'), file.originalname, u);
  }

  @Post('cargurus/submit-inventory')
  submitInventory(@TenantId() t: string, @CurrentUser() u: AuthUser) {
    return this.cg.submitInventory(t, u);
  }
}

/** Platform Admin › CarGurus Feeds & Ingestion Audit */
@Controller('platform/cargurus')
@PlatformOnly()
@RequirePlatformPermission('themes_feeds_integrations')
@DealerScope({ from: 'param', key: 'tenantId' })
export class PlatformCargurusController {
  constructor(private readonly cg: CargurusService) {}

  @Get()
  async list(@CurrentUser() u: AuthUser, @Query('status') status?: string) {
    // a dealership-limited login: only its dealerships' submissions
    return (await this.cg.listAll(status)).filter((s: { tenantId: string }) => canSeeTenant(u, s.tenantId));
  }

  @Post('run-all')
  @AllDealersOnly()
  runAll() {
    return this.cg.runAll();
  }

  @Get(':tenantId/logs')
  logs(@Param('tenantId') t: string) {
    return this.cg.logs(t);
  }

  @Get(':tenantId/:id')
  audit(@Param('tenantId') t: string, @Param('id') id: string) {
    return this.cg.audit_(t, id);
  }

  @Get(':tenantId/:id/master.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="cargurus-master.csv"')
  master(@Param('tenantId') t: string, @Param('id') id: string) {
    return this.cg.masterCsv(t, id);
  }

  @Post(':tenantId/:id/approve')
  approve(@Param('tenantId') t: string, @Param('id') id: string, @Body() b: { includeInvalid?: boolean; note?: string }, @CurrentUser() u: AuthUser) {
    return this.cg.approve(t, id, b, u);
  }

  @Post(':tenantId/:id/reject')
  reject(@Param('tenantId') t: string, @Param('id') id: string, @Body() b: { note?: string }, @CurrentUser() u: AuthUser) {
    return this.cg.reject(t, id, b, u);
  }

  @Post(':tenantId/resend')
  resend(@Param('tenantId') t: string, @CurrentUser() u: AuthUser) {
    return this.cg.resend(t, u);
  }

  @Post(':tenantId/test-connection')
  testConnectionPlatform(
    @Param('tenantId') t: string,
    @Body() b: { host?: string; port?: number; username?: string; password?: string; passphrase?: string; privateKey?: string; remoteDir?: string; checkWrite?: boolean },
  ) {
    return this.cg.testConnection(t, b);
  }

  @Post(':tenantId/:id/dry-run')
  dryRunPlatform(
    @Param('tenantId') t: string,
    @Param('id') id: string,
    @Body() b: { includeInvalid?: boolean },
  ) {
    return this.cg.dryRun(t, id, { includeInvalid: !!b?.includeInvalid });
  }
}
