import { Body, Controller, Delete, Get, Header, Headers, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { SeoService } from './seo.service.js';
import { SeoRedirectsService } from './seo-redirects.service.js';
import { PublicService } from '../public/public.service.js';
import { CurrentUser, PlatformOnly, Public, RequirePlatformPermission, DealerScope } from '../common/decorators.js';
import type { AuthUser } from '../common/auth.types.js';

/**
 * Platform Admin › SEO & URLs (platform owners only). Served on /platform/seo/* like the rest of Platform Admin,
 * and on /admin/seo/* as well.
 */
@Controller(['platform/seo', 'admin/seo'])
@PlatformOnly()
@RequirePlatformPermission('seo_urls')
@DealerScope({ from: 'param', key: 'dealerId' })
export class SeoAdminController {
  constructor(
    private readonly seo: SeoService,
    private readonly redirects: SeoRedirectsService,
  ) {}

  /** dealership address, every page's URL + meta, vehicle template, vehicles (?q= &page= &pageSize=), redirects */
  @Get(':dealerId')
  get(@Param('dealerId') dealerId: string, @Query() q: { q?: string; page?: string; pageSize?: string }) {
    return this.seo.adminGet(dealerId, q);
  }

  /** { pages: [{ key, path, metaTitle, metaDescription, ogTitle, ogDescription, ogImage, canonicalUrl, mainKeyword, schemaMarkup }] } */
  @Put(':dealerId/pages')
  pages(@Param('dealerId') dealerId: string, @Body() b: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.seo.savePages(dealerId, b, u);
  }

  /** { inventoryBase, titleTemplate, descriptionTemplate, regenerate? } — also gives missing vehicles their slug */
  @Put(':dealerId/vehicle-template')
  template(@Param('dealerId') dealerId: string, @Body() b: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.seo.saveVehicleTemplate(dealerId, b, u);
  }

  /** rebuilds every slug that was not typed by hand (old addresses 301 to the new ones) */
  @Post(':dealerId/vehicles/regenerate')
  regenerate(@Param('dealerId') dealerId: string, @CurrentUser() u: AuthUser) {
    return this.seo.regenerate(dealerId, u);
  }

  /** { slug?, metaTitle?, metaDescription? } — slug "" = automatic clean slug again */
  @Patch(':dealerId/vehicles/:vehicleId')
  vehicle(@Param('dealerId') dealerId: string, @Param('vehicleId') vehicleId: string, @Body() b: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.seo.patchVehicle(dealerId, vehicleId, b, u);
  }

  /* ---------------- Vehicle Schema (JSON-LD) ---------------- */

  /** ?q=&status=available|sold|draft&schema=valid|attention|overridden&page=&pageSize= */
  @Get(':dealerId/vehicle-schema')
  schemaList(@Param('dealerId') dealerId: string, @Query() q: { q?: string; status?: string; schema?: string; page?: string; pageSize?: string }) {
    return this.seo.schemaList(dealerId, q);
  }

  /** the exact JSON-LD of one vehicle, and which fields are filled in */
  @Get(':dealerId/vehicle-schema/:vehicleId')
  schemaOne(@Param('dealerId') dealerId: string, @Param('vehicleId') vehicleId: string) {
    return this.seo.schemaOne(dealerId, vehicleId);
  }

  /** { override } — the same answer with this override, nothing is saved */
  @Post(':dealerId/vehicle-schema/:vehicleId/preview')
  schemaPreview(@Param('dealerId') dealerId: string, @Param('vehicleId') vehicleId: string, @Body() b: { override?: string }) {
    return this.seo.schemaOne(dealerId, vehicleId, b?.override ?? '');
  }

  /** { override: JSON text } — "" = automatic again */
  @Put(':dealerId/vehicle-schema/:vehicleId')
  schemaSave(@Param('dealerId') dealerId: string, @Param('vehicleId') vehicleId: string, @Body() b: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.seo.saveSchema(dealerId, vehicleId, b, u);
  }

  /* ---------------- URL Redirects (301 / 302 / 307 / 410) ---------------- */

  /** ?q=&type=301|302|307|410&status=active|inactive&page=&pageSize= */
  @Get(':dealerId/redirects')
  redirectList(@Param('dealerId') dealerId: string, @Query() q: { q?: string; type?: string; status?: string; page?: string; pageSize?: string }) {
    return this.redirects.list(dealerId, q);
  }

  /** CSV: source_url,destination_url,type,status */
  @Get(':dealerId/redirects/export')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  redirectExport(@Param('dealerId') dealerId: string) {
    return this.redirects.exportCsv(dealerId);
  }

  /** { sourceUrl, destinationUrl?, statusCode: 301|302|307|410, isActive? } */
  @Post(':dealerId/redirects')
  redirectCreate(@Param('dealerId') dealerId: string, @Body() b: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.redirects.create(dealerId, b, u);
  }

  /** { rows: [{ source_url, destination_url, type, status }], missingDestination?: 'skip' | 'gone' } */
  @Post(':dealerId/redirects/import')
  redirectImport(@Param('dealerId') dealerId: string, @Body() b: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.redirects.import(dealerId, b, u);
  }

  /** { ids, action: 'activate' | 'deactivate' | 'delete' } */
  @Post(':dealerId/redirects/bulk')
  redirectBulk(@Param('dealerId') dealerId: string, @Body() b: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.redirects.bulk(dealerId, b, u);
  }

  /** any of { sourceUrl, destinationUrl, statusCode, isActive } (isActive alone = the status pill) */
  @Patch(':dealerId/redirects/:id')
  redirectUpdate(@Param('dealerId') dealerId: string, @Param('id') id: string, @Body() b: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.redirects.update(dealerId, id, b, u);
  }

  @Delete(':dealerId/redirects/:id')
  redirectDelete(@Param('dealerId') dealerId: string, @Param('id') id: string, @CurrentUser() u: AuthUser) {
    return this.redirects.remove(dealerId, id, u);
  }
}

/** The dealer websites ask how to answer an address (?host=dealer-domain, like the other /public endpoints). */
@Controller('public/seo')
@Public()
export class SeoPublicController {
  constructor(
    private readonly seo: SeoService,
    private readonly pub: PublicService,
  ) {}

  /**
   * ?host=…&path=/used-cars&id=<vehicle.html ?id>&search=<the address's query, e.g. "?dealer=1&id=2">
   * → page | vehicle | redirect | gone | none, plus the link map
   */
  @Get('resolve')
  async resolve(@Query('host') host: string, @Headers('x-site-host') h: string, @Query('path') path: string, @Query('id') id?: string, @Query('search') search?: string, @Query('origin') origin?: string) {
    const t = await this.pub.tenantFor(host || h || '');
    return this.seo.resolve(t.id, path || '', id, typeof search === 'string' ? search.slice(0, 2000) : undefined, typeof origin === 'string' ? origin : undefined);
  }

  /** link map + every clean address (website link rewriting, sitemap.xml) */
  @Get('links')
  async links(@Query('host') host: string, @Headers('x-site-host') h: string) {
    const t = await this.pub.tenantFor(host || h || '');
    return this.seo.linksFor(t.id);
  }
}
