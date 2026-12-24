import { Body, Controller, Get, Header, Param, Patch, Post, Query, StreamableFile } from '@nestjs/common';
import { RecommendationsService } from './recommendations.service.js';
import { NetworkSearchService } from './network-search.service.js';
import { CurrentUser, Perms, Public, TenantId } from '../common/decorators.js';
import type { AuthUser } from '../common/auth.types.js';

/**
 * Dealer portal › Recommendations: one dealership recommends a vehicle to another. Every endpoint works on the
 * logged-in dealership. Also under /dealer/…, the prefix the portal uses (it sends the dealership in support mode).
 */
@Controller(['recommendations', 'dealer/recommendations'])
@Perms('inventory')
export class RecommendationsController {
  constructor(
    private readonly recommendations: RecommendationsService,
    private readonly network: NetworkSearchService,
  ) {}

  /** ?q= — while typing: vehicles for sale at the other dealerships, the same vehicle as one line */
  @Get('network/suggest')
  suggest(@TenantId() t: string, @Query('q') q?: string) {
    return this.network.suggest(t, q);
  }

  /** ?q=&page= — those vehicles, nearest dealership first, with its place and phone but never its name */
  @Get('network')
  search(@TenantId() t: string, @Query('q') q?: string, @Query('page') page?: string) {
    return this.network.search(t, q, page);
  }

  /** first photo of a vehicle that is for sale, from an address that does not name the dealership (an <img> has no login) */
  @Public()
  @Get('photo/:vehicleId')
  @Header('Cache-Control', 'public, max-age=86400')
  @Header('X-Content-Type-Options', 'nosniff')
  async photo(@Param('vehicleId') id: string): Promise<StreamableFile> {
    return new StreamableFile(await this.network.photo(id), { type: 'image/jpeg', disposition: 'inline' });
  }

  /** the other active dealerships ("Select dealer"): place, distance and phone, nearest first */
  @Get('dealers')
  dealers(@TenantId() t: string) {
    return this.network.dealers(t);
  }

  /** ?q= name, stock number, VIN or website link — own vehicles for sale, to pick one */
  @Get('vehicles')
  vehicles(@TenantId() t: string, @Query('q') q?: string) {
    return this.recommendations.pickVehicles(t, q);
  }

  /** { pending } — sidebar badge */
  @Get('count')
  count(@TenantId() t: string) {
    return this.recommendations.count(t);
  }

  /** ?page=&pageSize= or ?id= (the page that holds this recommendation) */
  @Get('received')
  received(@TenantId() t: string, @Query() q: { page?: string; pageSize?: string; id?: string }) {
    return this.recommendations.list(t, 'received', q);
  }

  @Get('sent')
  sent(@TenantId() t: string, @Query() q: { page?: string; pageSize?: string }) {
    return this.recommendations.list(t, 'sent', q);
  }

  /** { vehicleId, message? } about a vehicle found at another dealership, or { vehicleId, toDealerId, message? } with an own one */
  @Post()
  create(@TenantId() t: string, @Body() b: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.recommendations.create(t, b || {}, u);
  }

  /** { status: VIEWED | INTERESTED | DECLINED } — the receiving dealership only */
  @Patch(':id/status')
  setStatus(@TenantId() t: string, @Param('id') id: string, @Body() b: { status?: unknown }, @CurrentUser() u: AuthUser) {
    return this.recommendations.setStatus(t, id, b?.status, u);
  }
}
