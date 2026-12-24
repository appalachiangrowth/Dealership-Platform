import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { RecommendationsService } from './recommendations.service.js';
import { CurrentUser, Perms, TenantId } from '../common/decorators.js';
import type { AuthUser } from '../common/auth.types.js';

/**
 * Dealer portal › Recommendations: one dealership recommends a vehicle to another. Every endpoint works on the
 * logged-in dealership. Also under /dealer/…, the prefix the portal uses (it sends the dealership in support mode).
 */
@Controller(['recommendations', 'dealer/recommendations'])
@Perms('inventory')
export class RecommendationsController {
  constructor(private readonly recommendations: RecommendationsService) {}

  /** the other active dealerships ("Select dealer") */
  @Get('dealers')
  dealers(@TenantId() t: string) {
    return this.recommendations.dealers(t);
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

  /** { toDealerId, vehicleId, message? } */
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
