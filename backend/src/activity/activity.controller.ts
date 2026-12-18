import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ActivityService, type PeopleQuery, type RangeQuery, type TrackInput } from './activity.service.js';
import { ClientIp, CurrentUser, DealerScope, Perms, PlatformOnly, Public, TenantId, RequirePlatformPermission } from '../common/decorators.js';
import { scopeOf } from '../common/dealer-scope.js';
import { cleanIp } from './activity.geo.js';
import type { AuthUser } from '../common/auth.types.js';

/** first value of a header that may be URL-encoded (Vercel) */
const hv = (v?: string) => {
  const s = String(v || '').split(',')[0].trim();
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/**
 * Storefront tracker (frontend app/api/track → here). The dealership comes from the website host (?host= /
 * X-Site-Host, like every /public endpoint) or the dealer slug in the body; unknown sites are ignored.
 * Visitor IP: X-Visitor-IP from the storefront (its own pick: CF-Connecting-IP → first public X-Forwarded-For →
 * X-Real-IP; "none" = no usable address, so this request's own address — the storefront server — is never used);
 * older storefronts without it: the first public X-Forwarded-For address.
 * Area: the edge proxy's headers first (Cloudflare / Vercel / Nginx GeoIP2, X-Visitor-Geo-Source says which), else
 * the offline database (activity.geo.ts). Nothing is sent to another service.
 */
@Controller('public')
@Public()
export class ActivityPublicController {
  constructor(private readonly activity: ActivityService) {}

  @Post('track')
  @HttpCode(202)
  track(
    @Query('host') host: string,
    @Headers() h: Record<string, string | undefined>,
    @Body() b: TrackInput,
    @ClientIp() ip: string,
  ) {
    return this.activity.track(b || {}, {
      host: host || h['x-site-host'] || '',
      ip: h['x-visitor-ip'] !== undefined ? (h['x-visitor-ip'] === 'none' ? '' : cleanIp(h['x-visitor-ip'])) : ip,
      geoSource: h['x-visitor-geo-source'] || (h['cf-ipcountry'] || h['cf-ipcity'] ? 'cf-header' : h['x-vercel-ip-country'] ? 'vercel-header' : h['x-geoip-country'] ? 'nginx-geoip' : ''),
      userAgent: h['x-visitor-user-agent'] || h['user-agent'] || '',
      city: hv(h['x-visitor-city'] || h['cf-ipcity'] || h['x-vercel-ip-city'] || h['x-geoip-city']),
      region: hv(h['x-visitor-region'] || h['cf-region'] || h['x-vercel-ip-country-region'] || h['x-geoip-region']),
      country: hv(h['x-visitor-country'] || h['cf-ipcountry'] || h['x-vercel-ip-country'] || h['x-geoip-country'] || h['x-country-code']),
    });
  }
}

/** Dealership Portal: a lead's website journey (only the dealership's own leads). */
@Controller('dealer/leads')
@Perms('leads')
export class ActivityDealerController {
  constructor(private readonly activity: ActivityService) {}

  @Get(':id/activity')
  leadActivity(@TenantId() t: string, @Param('id') id: string) {
    return this.activity.leadActivity(t, id);
  }
}

/** Platform Admin › Visitor Intelligence (platform owners only). */
@Controller('platform/visitors')
@PlatformOnly()
@RequirePlatformPermission('visitor_intelligence')
// a dealership-limited login: ?tenantId= must be one of its dealerships, and "all" means all of ITS dealerships
@DealerScope({ from: 'query', key: 'tenantId' })
export class ActivityPlatformController {
  constructor(private readonly activity: ActivityService) {}

  /** ?range= today | yesterday | 7 | 30 | 90 | custom (&from=&to= YYYY-MM-DD, whole days 12:00 AM → 12:00 AM) &tenantId= */
  @Get('overview')
  overview(@Query() q: RangeQuery, @CurrentUser() u: AuthUser) {
    return this.activity.overview(q, scopeOf(u));
  }

  /**
   * each visitor of the period once: ?segment=all|repeat|new &intent=high &event=vdp|call|whatsapp|contact|directions|lead|browse
   * &lead=linked|anonymous &area=US|US|Texas|US|Texas|Dallas|unknown &q= &page= &pageSize= (+ range)
   */
  @Get('people')
  people(@Query() q: PeopleQuery, @CurrentUser() u: AuthUser) {
    return this.activity.people(q, scopeOf(u));
  }

  /** one visitor's whole journey: ?tenantId=&visitorId= */
  @Get('journey')
  journey(@Query() q: { tenantId?: string; visitorId?: string }, @CurrentUser() u: AuthUser) {
    return this.activity.journey(q, scopeOf(u));
  }

  /** where one vehicle's viewers are: ?tenantId=&vehicleId= (+ range) */
  @Get('vehicle-areas')
  vehicleAreas(@Query() q: RangeQuery & { vehicleId?: string }, @CurrentUser() u: AuthUser) {
    return this.activity.vehicleAreas(q, scopeOf(u));
  }

  /** vehicle demand: ?tenantId= &q= &limit= (+ range) */
  @Get('top-vehicles')
  topVehicles(@Query() q: RangeQuery & { q?: string; limit?: string }, @CurrentUser() u: AuthUser) {
    return this.activity.topVehicles(q, scopeOf(u));
  }

  /**
   * ?visitorId= limits the stream to one visitor (with ?tenantId= to one dealership); ?eventType= one type, a comma list
   * or a group (CONTACT_CLICKS = WhatsApp + call, LEAD_FORMS = form started + inquiry); ?days=1|7|30|90 = time range
   */
  @Get('feed')
  feed(@Query() q: { tenantId?: string; eventType?: string; linked?: string; visitorId?: string; days?: string; page?: string; pageSize?: string }, @CurrentUser() u: AuthUser) {
    return this.activity.feed(q, scopeOf(u));
  }

  /** unique visitors for the Visitor filter: ?tenantId= (empty = every dealership) &q= search &limit= */
  @Get('list')
  list(@Query() q: { tenantId?: string; q?: string; limit?: string }, @CurrentUser() u: AuthUser) {
    return this.activity.visitors(q, scopeOf(u));
  }
}
