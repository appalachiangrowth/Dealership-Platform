import { Body, Controller, Get, Headers, HttpCode, Logger, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { ClientIp, CurrentUser, Perms, TenantId } from '../common/decorators.js';
import { rateLimit } from '../common/util.js';
import type { AuthUser } from '../common/auth.types.js';
import { ThemeCheckoutService } from './theme-checkout.service.js';
import { ThemePaymentsService } from './theme-payments.service.js';
import { PaypalService } from './paypal.service.js';
import { SquareService } from './square.service.js';
import { ZelleService } from './zelle.service.js';

/**
 * Dealership Portal › Design & colors: buy a paid design online (Stripe Checkout, PayPal, Square, or a Zelle transfer).
 * The dealership and the login come from the verified token (AuthGuard → TenantId / CurrentUser), never from the body;
 * the body carries the theme id only (no price, no amount, no return address).
 */
@Controller('dealer/design/checkout')
@Perms('design')
export class ThemeCheckoutController {
  private readonly log = new Logger('ThemePayments');

  constructor(
    private readonly checkout: ThemeCheckoutService,
    private readonly payments: ThemePaymentsService,
    private readonly paypal: PaypalService,
    private readonly square: SquareService,
    private readonly zelle: ZelleService,
  ) {}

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
    return this.checkout.createCheckout(tenantId, user, body?.themeId, { origin, referer }, ip);
  }

  /** → { orderId } for the PayPal / Venmo / Pay Later buttons */
  @Post('paypal')
  @HttpCode(200)
  paypalOrder(@TenantId() tenantId: string, @CurrentUser() user: AuthUser, @Body() body: { themeId?: unknown }, @ClientIp() ip: string) {
    return this.paypal.createOrder(tenantId, user, body?.themeId, ip);
  }

  /** the dealer approved the order: take the payment on the server → { restart, status, unlocked, … } */
  @Post('paypal/capture')
  @HttpCode(200)
  paypalCapture(@TenantId() tenantId: string, @Body() body: { orderId?: unknown }) {
    return this.paypal.capture(tenantId, body?.orderId);
  }

  /** → { url } of the Square payment page */
  @Post('square')
  @HttpCode(200)
  squareLink(
    @TenantId() tenantId: string,
    @CurrentUser() user: AuthUser,
    @Body() body: { themeId?: unknown },
    @Headers('origin') origin: string | undefined,
    @Headers('referer') referer: string | undefined,
    @ClientIp() ip: string,
  ) {
    return this.square.createLink(tenantId, user, body?.themeId, { origin, referer }, ip);
  }

  /** "I sent the money with Zelle" (multipart: themeId, reference, note, optional "proof" picture) */
  @Post('zelle')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('proof', { storage: memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } }))
  zelleSent(
    @TenantId() tenantId: string,
    @CurrentUser() user: AuthUser,
    @Body() body: { themeId?: unknown; reference?: unknown; note?: unknown },
    @UploadedFile() proof: { buffer: Buffer } | undefined,
    @ClientIp() ip: string,
  ) {
    return this.zelle.submit(tenantId, user, body || {}, proof, ip);
  }

  /**
   * After a payment: { status, themeId, themeName, unlocked } of this dealership's purchase. ?session_id= Stripe,
   * ?purchase= PayPal / Square — for those a payment whose webhook is late is looked up at the provider (at most every
   * 5 seconds), so the design never depends on the browser saying "paid".
   */
  @Get('status')
  async status(@TenantId() tenantId: string, @Query('session_id') sessionId: string, @Query('purchase') purchaseId: string) {
    if (!purchaseId) return this.checkout.status(tenantId, sessionId);
    const p = await this.payments.purchase(tenantId, purchaseId);
    if (p.status === 'PENDING' && (p.provider === 'paypal' || p.provider === 'square') && rateLimit(`pay-verify|${p.id}`, 1, 5)) {
      try {
        await (p.provider === 'paypal' ? this.paypal.verify(p) : this.square.verify(p));
      } catch (e) {
        this.log.warn(`${p.provider} purchase ${p.id} could not be checked yet: ${String((e as Error).message).slice(0, 200)}`);
      }
    }
    return this.payments.statusOf(p.id);
  }
}
