import { Body, Controller, Delete, ForbiddenException, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { PlatformService } from './platform.service.js';
import { PlatformSettingsService } from '../platform-settings/platform-settings.service.js';
import { AuditService } from '../audit/audit.service.js';
import { AllDealersOnly, CurrentUser, DealerScope, PlatformOnly, RequirePlatformPermission } from '../common/decorators.js';
import { scopeOf } from '../common/dealer-scope.js';
import { hasPlatform } from '../common/auth.guard.js';
import { SETTINGS_GROUP_PERMISSION } from '../common/platform-permissions.js';
import type { AuthUser } from '../common/auth.types.js';
import { FacebookService } from '../facebook/facebook.service.js';

/**
 * Platform Admin (platform owners only). Dealer-level actions use the /dealer/* endpoints with X-Tenant-Id.
 * Teams & Permissions: each endpoint names the modules a restricted team member needs (none = Super Admin only);
 * @DealerScope / @AllDealersOnly keep a member limited to some dealerships inside them, and the lists only show those.
 */
const BY_ID = { from: 'param', key: 'id' } as const;
const TENANT_QUERY = { from: 'query', key: 'tenantId' } as const;
@Controller('platform')
@PlatformOnly()
export class PlatformController {
  constructor(
    private readonly platform: PlatformService,
    private readonly settings: PlatformSettingsService,
    private readonly audit: AuditService,
    private readonly fb: FacebookService,
  ) {}

  @RequirePlatformPermission('tenants_manage')
  @Get('overview')
  overview(@CurrentUser() u: AuthUser) {
    return this.platform.overview(scopeOf(u));
  }

  @RequirePlatformPermission('tenants_manage')
  @Get('jump')
  jump(@Query('q') q: string, @CurrentUser() u: AuthUser) {
    return this.platform.jump(q, scopeOf(u));
  }

  /** the dealership list (also the dealership picker of the Leads, Visitors, SEO … pages): any team member */
  @RequirePlatformPermission()
  @Get('tenants')
  tenants(@Query() q: { q?: string; status?: string }, @CurrentUser() u: AuthUser) {
    return this.platform.listTenants(q, scopeOf(u));
  }

  @RequirePlatformPermission('tenants_manage')
  @AllDealersOnly()
  @Post('tenants')
  createTenant(@Body() b: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.platform.createTenant(b, u);
  }

  @RequirePlatformPermission('tenants_manage')
  @DealerScope(BY_ID)
  @Get('tenants/:id')
  inspect(@Param('id') id: string) {
    return this.platform.inspect(id);
  }

  @RequirePlatformPermission('tenants_manage')
  @DealerScope(BY_ID)
  @Patch('tenants/:id')
  updateTenant(@Param('id') id: string, @Body() b: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.platform.updateTenant(id, b, u);
  }

  /** Facebook description style of a dealership: the 10 styles with a sample each, and the current choice */
  @RequirePlatformPermission('facebook_admin', 'tenants_manage')
  @DealerScope(BY_ID)
  @Get('tenants/:id/fb-copy-template')
  fbCopyTemplates(@Param('id') id: string) {
    return this.fb.copyTemplates(id);
  }

  /** { template: auto_rotate | template_1 … template_10 } */
  @RequirePlatformPermission('facebook_admin', 'tenants_manage')
  @DealerScope(BY_ID)
  @Put('tenants/:id/fb-copy-template')
  async setFbCopyTemplate(@Param('id') id: string, @Body() b: { template?: string }, @CurrentUser() u: AuthUser) {
    const out = await this.fb.setCopyTemplate(id, String(b.template || ''));
    await this.audit.record('tenant.fb_copy_template', { tenantId: id, actor: u.login, detail: { template: out.current } });
    return out;
  }

  /** the dealership's Facebook proxy (host:port only, never its login) */
  @RequirePlatformPermission('facebook_admin', 'tenants_manage')
  @DealerScope(BY_ID)
  @Get('tenants/:id/fb-proxy')
  fbProxy(@Param('id') id: string) {
    return this.fb.dealerProxy(id);
  }

  /** { proxy: "http://user:password@host:port" } — for every Facebook login of the dealership; "" removes it */
  @RequirePlatformPermission('facebook_admin', 'tenants_manage')
  @DealerScope(BY_ID)
  @Put('tenants/:id/fb-proxy')
  setFbProxy(@Param('id') id: string, @Body() b: { proxy?: string }, @CurrentUser() u: AuthUser) {
    return this.fb.setDealerProxy(id, String(b.proxy ?? ''), u.login);
  }

  /** the dealership's Facebook logins: last refresh check of "Your listings", and when the next one may be started */
  @RequirePlatformPermission('facebook_admin', 'tenants_manage')
  @DealerScope(BY_ID)
  @Get('tenants/:id/fb-refresh')
  fbRefresh(@Param('id') id: string) {
    return this.fb.adminRefreshChecks(id);
  }

  /** { login } — "Check now" for one Facebook login (once per 45 minutes; dealers cannot start it themselves) */
  @RequirePlatformPermission('facebook_admin', 'tenants_manage')
  @DealerScope(BY_ID)
  @Post('tenants/:id/fb-refresh/scan')
  fbRefreshScan(@Param('id') id: string, @Body() b: { login?: string }, @CurrentUser() u: AuthUser) {
    return this.fb.adminRefreshScan(id, String(b.login ?? ''), u.login);
  }

  @RequirePlatformPermission('tenants_manage')
  @DealerScope(BY_ID)
  @Delete('tenants/:id')
  deleteTenant(@Param('id') id: string, @Query('confirm') confirm: string, @CurrentUser() u: AuthUser) {
    return this.platform.deleteTenant(id, confirm, u);
  }

  @RequirePlatformPermission('tenants_manage')
  @DealerScope(TENANT_QUERY)
  @Get('inventory')
  inventory(@Query() q: { q?: string; tenantId?: string; status?: string; page?: string }, @CurrentUser() u: AuthUser) {
    return this.platform.inventory(q, scopeOf(u));
  }

  @RequirePlatformPermission('leads_messages')
  @DealerScope(TENANT_QUERY)
  @Get('leads')
  leads(@Query() q: { q?: string; tenantId?: string; status?: string; page?: string }, @CurrentUser() u: AuthUser) {
    return this.platform.leads(q, scopeOf(u));
  }

  @RequirePlatformPermission('tenants_manage')
  @Get('accounts')
  accounts(@Query() q: { filter?: string; q?: string }, @CurrentUser() u: AuthUser) {
    return this.platform.accounts(q, scopeOf(u));
  }

  @RequirePlatformPermission('tenants_manage')
  @DealerScope({ from: 'param', key: 'id', entity: 'dealerUser' })
  @Get('accounts/:id')
  account(@Param('id') id: string) {
    return this.platform.account(id);
  }

  @RequirePlatformPermission('tenants_manage')
  @DealerScope({ from: 'param', key: 'id', entity: 'dealerUser' })
  @Patch('accounts/:id')
  updateAccount(@Param('id') id: string, @Body() b: { disabled?: boolean; password?: string }, @CurrentUser() u: AuthUser) {
    return this.platform.updateAccount(id, b, u);
  }

  // Platform owners: replaced by Teams & Permissions (/platform-admin/team, platform-team module)

  /** the whole log: "Team & Roles"; one dealership's history (its Activity tab): also "Dealerships & Tenants" */
  @Get('activity')
  @RequirePlatformPermission('team_manage', 'tenants_manage')
  // a dealership-limited login: only its dealerships' entries (never the platform's own)
  @DealerScope({ ...TENANT_QUERY, noGlobal: true })
  activity(@Query() q: { tenantId?: string; action?: string; page?: string }, @CurrentUser() u: AuthUser) {
    if (!hasPlatform(u, ['team_manage']) && (!q.tenantId || q.tenantId === 'platform')) {
      throw new ForbiddenException('Your Platform Admin account does not have access to this section');
    }
    return this.platform.activity(q, scopeOf(u));
  }

  /** a team member sees only the settings groups of their modules (SETTINGS_GROUP_PERMISSION) */
  @Get('settings')
  @RequirePlatformPermission('themes_feeds_integrations', 'billing_manage', 'support_messages')
  async getSettings(@CurrentUser() u: AuthUser) {
    return this.visibleSettings(u, await this.settings.publicView());
  }

  @Put('settings')
  @RequirePlatformPermission('themes_feeds_integrations', 'billing_manage', 'support_messages')
  @AllDealersOnly()
  async saveSettings(@Body() b: Record<string, Record<string, unknown>>, @CurrentUser() u: AuthUser) {
    const denied = Object.keys(b || {}).filter((g) => !SETTINGS_GROUP_PERMISSION[g] || !hasPlatform(u, [SETTINGS_GROUP_PERMISSION[g]]));
    if (denied.length && u.platformRole === 'MEMBER') throw new ForbiddenException(`Your Platform Admin account cannot change these settings: ${denied.join(', ')}`);
    const cargurusBefore = !!(await this.settings.all(true)).features.cargurus;
    const out = this.visibleSettings(u, await this.settings.save(b));
    // the CarGurus default went from off to on: dealerships that follow the default start with their CarGurus feed ON
    if (!cargurusBefore && (await this.settings.all(true)).features.cargurus) await this.platform.activateCargurusForInheriting();
    await this.audit.record('platform.settings', { actor: u.login, detail: { groups: Object.keys(b || {}) } });
    return out;
  }

  private visibleSettings<T extends object>(u: AuthUser, view: T): Partial<T> {
    if (u.platformRole !== 'MEMBER') return view;
    return Object.fromEntries(Object.entries(view).filter(([g]) => SETTINGS_GROUP_PERMISSION[g] && hasPlatform(u, [SETTINGS_GROUP_PERMISSION[g]]))) as Partial<T>;
  }

  @RequirePlatformPermission('facebook_admin')
  @Get('system')
  system() {
    return this.platform.system();
  }
}
