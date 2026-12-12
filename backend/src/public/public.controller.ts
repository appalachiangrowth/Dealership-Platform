import { Body, Controller, ForbiddenException, Get, Header, Headers, HttpCode, Logger, NotFoundException, Param, Post, Query, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { PublicService } from './public.service.js';
import type { PublicVehicleQuery, StorefrontFeedQuery } from './public.service.js';
import { LEAD_PHOTO_MAX_BYTES, LEAD_PHOTO_MAX_FILES, LeadsService } from '../leads/leads.service.js';
import type { PublicLeadInput } from '../leads/leads.service.js';
import { FeedsService } from '../feeds/feeds.service.js';
import { CargurusService } from '../cargurus/cargurus.service.js';
import { PlatformSettingsService } from '../platform-settings/platform-settings.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ClientIp, Public } from '../common/decorators.js';

/**
 * Endpoints the public dealer websites (frontend) call. The dealership is chosen by the website's host name:
 * ?host=bluemotors.com  (or the X-Site-Host header).
 */
@Controller('public')
@Public()
export class PublicController {
  private readonly log = new Logger('PublicLeads');

  constructor(
    private readonly pub: PublicService,
    private readonly leads: LeadsService,
    private readonly feeds: FeedsService,
    private readonly cargurus: CargurusService,
    private readonly platform: PlatformSettingsService,
    private readonly prisma: PrismaService,
  ) {}

  private host(q?: string, h?: string) {
    return q || h || '';
  }

  @Get('site')
  site(@Query('host') host: string, @Headers('x-site-host') h: string, @Query('theme') theme?: string) {
    return this.pub.site(this.host(host, h), theme);
  }

  @Get('vehicles')
  vehicles(@Query() q: PublicVehicleQuery & { host?: string }, @Headers('x-site-host') h: string) {
    return this.pub.vehicles(this.host(q.host, h), q);
  }

  @Get('vehicles/:slug')
  vehicle(@Param('slug') slug: string, @Query('host') host: string, @Headers('x-site-host') h: string) {
    return this.pub.vehicle(this.host(host, h), slug);
  }

  @Get('posts')
  posts(@Query('host') host: string, @Headers('x-site-host') h: string, @Query('page') page?: string) {
    return this.pub.posts(this.host(host, h), Math.max(1, parseInt(page || '1', 10) || 1));
  }

  @Get('posts/:slug')
  post(@Param('slug') slug: string, @Query('host') host: string, @Headers('x-site-host') h: string) {
    return this.pub.post(this.host(host, h), slug);
  }

  /** Template-engine context for the original theme files (frontend). */
  @Get('theme-context')
  themeContext(@Query('host') host: string, @Headers('x-site-host') h: string, @Query('theme') theme?: string) {
    return this.pub.themeContext(this.host(host, h), theme);
  }

  /**
   * Paged storefront feed for the designs (websites: api/feed-public.php?page=… / ?featured=1 / ?facets=1 / ?id=…).
   * Never returns more than 16 vehicles (12 for ?featured=1), so a dealership with 30,000 cars stays light on phones.
   */
  @Get('feed')
  feed(@Query() q: StorefrontFeedQuery & { host?: string }, @Headers('x-site-host') h: string) {
    return this.pub.storefrontFeed(this.host(q.host, h), q);
  }

  /** /inventory.json in the original format (capped: INVENTORY_JSON_MAX, default 1000 vehicles). */
  @Get('inventory.json')
  inventoryJson(@Query('host') host: string, @Headers('x-site-host') h: string) {
    return this.pub.inventoryJson(this.host(host, h));
  }

  @Get('sitemap')
  sitemap(@Query('host') host: string, @Headers('x-site-host') h: string) {
    return this.pub.sitemap(this.host(host, h));
  }

  /**
   * Inquiry from the contact form / vehicle request / test drive / trade-in / financing forms (storefront api/lead.php).
   * The dealership is chosen by the website host first (?host= / X-Site-Host), exactly like every other /public endpoint.
   * When the host does not match a dealership (a custom domain not yet in Platform Admin › Dealers › Domains, a
   * www./root mismatch on an old record, a proxy that dropped the Host header…), the dealer id the storefront sends
   * (body dealerSlug / dealerId, or the X-Dealer-Slug header) is used, the same fallback the visitor tracker
   * (/public/track) already has. Before, such an inquiry got a 404 and was lost while the visitor tracking kept working.
   */
  @Post('leads')
  async lead(
    @Query('host') host: string,
    @Headers('x-site-host') h: string,
    @Body() b: PublicLeadInput,
    @ClientIp() ip: string,
    @Headers('x-visitor-user-agent') vua?: string,
    @Headers('user-agent') ua?: string,
    @Headers('x-dealer-slug') slugHeader?: string,
    @Query('tenant') tenantQuery?: string,
  ) {
    const siteHost = this.host(host, h);
    const slug = String(b?.dealerSlug || b?.dealerId || slugHeader || tenantQuery || '').trim().toLowerCase();
    const t = await this.leadTenant(siteHost, slug);
    return this.leads.submit(t.id, b, ip, vua || ua || '');
  }

  /**
   * Trade-in photos (storefront /api/leads/upload → here), sent BEFORE the inquiry: multipart field "photos", up to 20
   * photos (JPG / PNG / WebP / HEIC / HEIF / AVIF ...), 10 MB each, 25 MB together, all stored as JPEG → { urls: ["/uploads/<dealer>/trade-in/<YYYY>/<MM>/<file>.jpeg", …] }.
   * The inquiry (POST /public/leads) then carries those addresses in "photos". Same dealership rules as /public/leads:
   * the website host (?host= / X-Site-Host) first, else the dealer id (X-Dealer-Slug, ?tenant= / ?dealerSlug=, or the
   * form fields tenant / dealerSlug — the shared address https://sites.…/?tenant=<dealer>).
   */
  @Post('leads/upload')
  @HttpCode(200)
  @UseInterceptors(
    FilesInterceptor('photos', LEAD_PHOTO_MAX_FILES, {
      storage: memoryStorage(),
      limits: { fileSize: LEAD_PHOTO_MAX_BYTES, files: LEAD_PHOTO_MAX_FILES, fields: 10, fieldSize: 1024, parts: LEAD_PHOTO_MAX_FILES + 10 },
    }),
  )
  async leadUpload(
    @Query('host') host: string,
    @Headers('x-site-host') h: string,
    @UploadedFiles() files: { buffer: Buffer; originalname: string; size: number }[],
    @ClientIp() ip: string,
    @Headers('x-dealer-slug') slugHeader?: string,
    @Query('dealerSlug') slugQuery?: string,
    @Query('tenant') tenantQuery?: string,
    // text fields of the multipart form (multer): dealerSlug / tenant
    @Body() form?: { dealerSlug?: string; tenant?: string },
  ) {
    const slug = String(slugHeader || slugQuery || tenantQuery || form?.dealerSlug || form?.tenant || '').trim().toLowerCase();
    const t = await this.leadTenant(this.host(host, h), slug);
    return this.leads.uploadPhotos(t.id, files || [], ip);
  }

  /** host → dealership; else the dealer id sent with the inquiry. Logs every inquiry that cannot be placed. */
  private async leadTenant(siteHost: string, slug: string) {
    let first: unknown;
    if (siteHost) {
      try {
        return await this.pub.tenantFor(siteHost);
      } catch (e) {
        if (e instanceof ForbiddenException) throw e; // suspended dealership: never accept via the fallback either
        first = e;
      }
    }
    if (/^[a-z0-9][a-z0-9-]{1,39}$/.test(slug)) {
      const t = await this.prisma.tenant.findUnique({ where: { id: slug } });
      if (t && t.status !== 'SUSPENDED') {
        this.log.warn(`Inquiry for host "${siteHost}" matched no domain; saved for dealership "${slug}" (dealer id sent by the website). Add the domain in Platform Admin › Dealers.`);
        return t;
      }
    }
    this.log.error(`Inquiry REJECTED: host "${siteHost}" and dealer id "${slug}" match no dealership. Check the website's domain / NEXT_PUBLIC_TENANT.`);
    throw first ?? new NotFoundException({ message: 'No dealership is connected to this address yet', code: 'unknown_site' });
  }

  @Get('feeds/inventory.xml')
  @Header('Content-Type', 'application/xml; charset=utf-8')
  async xml(@Query('host') host: string, @Headers('x-site-host') h: string) {
    if (!(await this.platform.get('feeds', 'inventoryXml', true))) throw new NotFoundException();
    const t = await this.pub.tenantFor(this.host(host, h));
    return (await this.feeds.xml(t.id)).xml;
  }

  /** Private CSV link for CarGurus: only the approved live feed, only with the dealer's feed key. */
  @Get('feeds/cargurus.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  async cgCsv(@Query('host') host: string, @Headers('x-site-host') h: string, @Query('key') key: string) {
    const t = await this.pub.tenantFor(this.host(host, h));
    const s = await this.prisma.tenantSettings.findUnique({ where: { tenantId: t.id }, select: { feedToken: true } });
    if (!s?.feedToken || !key || key !== s.feedToken) throw new ForbiddenException('Private feed');
    const csv = await this.cargurus.liveFeed(t.id);
    if (!csv) throw new NotFoundException('No approved CarGurus feed yet');
    return csv;
  }
}
