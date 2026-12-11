import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { VehiclesService } from './vehicles.service.js';
import type { VehicleQuery } from './vehicles.service.js';
import { CurrentUser, Perms, TenantId } from '../common/decorators.js';
import type { AuthUser } from '../common/auth.types.js';

@Controller('dealer/vehicles')
@Perms('inventory')
export class VehiclesController {
  constructor(private readonly vehicles: VehiclesService) {}

  @Get()
  list(@TenantId() t: string, @Query() q: VehicleQuery) {
    return this.vehicles.list(t, q);
  }

  @Get('field-rules')
  rules(@TenantId() t: string) {
    return this.vehicles.rules(t);
  }

  @Put('field-rules')
  saveRules(@TenantId() t: string, @Body() body: { rules?: Record<string, string>; skipDraft?: boolean }) {
    return this.vehicles.saveRules(t, body);
  }

  @Post('bulk')
  bulk(@TenantId() t: string, @Body() body: { ids?: string[]; action?: string }, @CurrentUser() u: AuthUser) {
    return this.vehicles.bulk(t, body, u);
  }

  @Post('import')
  import(@TenantId() t: string, @Body() body: { rows?: Record<string, unknown>[]; mode?: 'publish' | 'draft'; enhancePhotos?: boolean }, @CurrentUser() u: AuthUser) {
    return this.vehicles.import(t, body, u);
  }

  /** Defaults for a new vehicle from Business details (Default processing fee) — before ':id' */
  @Get('defaults')
  defaults(@TenantId() t: string) {
    return this.vehicles.defaults(t);
  }

  /** Auto White Studio Background progress for imported photo links (before ':id') */
  @Get('photo-jobs')
  photoJob(@TenantId() t: string) {
    return this.vehicles.photoJob(t);
  }

  /** duplicate VIN check for the Add / Edit vehicle forms: ?vin=<vin>&id=<vehicle being edited> → none | active | sold */
  @Get('vin-check')
  vinCheck(@TenantId() t: string, @Query('vin') vin = '', @Query('id') id = '') {
    return this.vehicles.vinCheck(t, vin, id || undefined);
  }

  /** duplicate stock number check for the Add / Edit vehicle forms: ?stock=<stock>&id=<vehicle being edited> → none | active */
  @Get('stock-check')
  stockCheck(@TenantId() t: string, @Query('stock') stock = '', @Query('id') id = '') {
    return this.vehicles.stockCheck(t, stock, id || undefined);
  }

  @Get(':id')
  get(@TenantId() t: string, @Param('id') id: string) {
    return this.vehicles.get(t, id);
  }

  @Post()
  create(@TenantId() t: string, @Body() body: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.vehicles.create(t, body, u);
  }

  @Patch(':id')
  update(@TenantId() t: string, @Param('id') id: string, @Body() body: Record<string, unknown>, @CurrentUser() u: AuthUser) {
    return this.vehicles.update(t, id, body, u);
  }

  @Delete(':id')
  remove(@TenantId() t: string, @Param('id') id: string, @CurrentUser() u: AuthUser) {
    return this.vehicles.remove(t, id, u);
  }
}
