import { Body, Controller, Get, Headers, HttpCode, Post, Query } from '@nestjs/common';
import { ClientIp, CurrentUser, Perms, TenantId } from '../common/decorators.js';
import type { AuthUser } from '../common/auth.types.js';
import { ThemeCheckoutService } from './theme-checkout.service.js';

/**
 * Dealership Portal › Design & colors: buy a paid design online (Stripe Checkout).
 * The dealership and the login come from the verified token (AuthGuard → TenantId / CurrentUser), never from the body;
 * the body carries the theme id only (no price, no amount, no return address).
 */
@Controller('dealer/design/checkout')
@Perms('design')
export class ThemeCheckoutController {
  constructor(private readonly checkout: ThemeCheckoutService) {}

  /** → { url } of the Stripe payment page */
  @Post()
  @HttpCode(200)
  create(
    @TenantId() tenantId: string,
    @CurrentUser() user: AuthUser,
    @Body() body: { themeId?: unknown },
    @Headers('origin') origin: string | undefined,
    @Headers('referer') referer: string | undefined,
    @ClientIp() ip: string,
  ) {
    return this.checkout.createCheckout(tenantId, user, body?.themeId, origin || referer, ip);
  }

  /** back from Stripe: { status, themeId, themeName, unlocked } of this dealership's payment */
  @Get('status')
  status(@TenantId() tenantId: string, @Query('session_id') sessionId: string) {
    return this.checkout.status(tenantId, sessionId);
  }
}
