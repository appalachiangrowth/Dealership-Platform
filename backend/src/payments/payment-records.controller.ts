import { Controller, Get, Param, Query } from '@nestjs/common';
import { CurrentUser, PlatformOnly, RequirePlatformPermission } from '../common/decorators.js';
import type { AuthUser } from '../common/auth.types.js';
import { PaymentRecordsService, type PaymentQuery } from './payment-records.service.js';

/** Platform Admin › Payments (read-only). The service keeps a limited login inside its own dealerships. */
@Controller('platform/payments')
@PlatformOnly()
@RequirePlatformPermission('billing_manage')
export class PaymentRecordsController {
  constructor(private readonly records: PaymentRecordsService) {}

  @Get()
  list(@Query() q: PaymentQuery, @CurrentUser() u: AuthUser) {
    return this.records.list(q, u);
  }

  /** source: purchase | request | quote (which table the record is in) */
  @Get(':source/:id')
  detail(@Param('source') source: string, @Param('id') id: string, @CurrentUser() u: AuthUser) {
    return this.records.detail(source, id, u);
  }
}
