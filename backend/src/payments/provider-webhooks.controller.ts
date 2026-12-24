import { BadRequestException, Controller, Headers, HttpCode, Logger, Post, Req } from '@nestjs/common';
import { Public } from '../common/decorators.js';
import { paypalReady, squareReady } from './providers.config.js';
import { PaypalService, type PaypalEvent } from './paypal.service.js';
import { SquareService, type SquareEvent } from './square.service.js';

/** the paths main.ts gives the raw (unparsed) body to: both signatures cover the exact bytes that were sent */
export const PAYPAL_WEBHOOK_PATH = '/payments/paypal/webhook';
export const SQUARE_WEBHOOK_PATH = '/payments/square/webhook';

/**
 * PayPal / Square → server notifications. Public (they have no login), so nothing in the body is used before its
 * signature is verified; a missing or wrong signature is answered 400. 200 for processed, repeated and ignored events;
 * an error while unlocking answers 500, so the event is delivered again.
 */
@Controller('payments')
export class ProviderWebhooksController {
  private readonly log = new Logger('PaymentWebhooks');

  constructor(
    private readonly paypal: PaypalService,
    private readonly square: SquareService,
  ) {}

  @Public()
  @Post('paypal/webhook')
  @HttpCode(200)
  async paypalWebhook(@Req() req: { body?: unknown }, @Headers() headers: Record<string, string | string[] | undefined>) {
    const raw = this.rawBody(req.body, paypalReady(), 'PayPal');
    if (!(await this.paypal.verifySignature(raw, headers))) this.reject('PayPal');
    const event = this.parse<PaypalEvent>(raw);
    const result = await this.paypal.handleEvent(event);
    if (result !== 'ignored') this.log.log(`PayPal ${event.event_type} ${event.id}: ${result}`);
    return { received: true };
  }

  @Public()
  @Post('square/webhook')
  @HttpCode(200)
  async squareWebhook(@Req() req: { body?: unknown }, @Headers('x-square-hmacsha256-signature') signature: string | undefined) {
    const raw = this.rawBody(req.body, squareReady(), 'Square');
    if (!this.square.verifySignature(raw, signature)) this.reject('Square');
    const event = this.parse<SquareEvent>(raw);
    const result = await this.square.handleEvent(event);
    if (result !== 'ignored') this.log.log(`Square ${event.type} ${event.event_id}: ${result}`);
    return { received: true };
  }

  private rawBody(body: unknown, ready: boolean, name: string): Buffer {
    if (!ready) {
      this.log.error(`${name} webhook received but ${name} is not completely set up in .env`);
      throw new BadRequestException('Webhook not configured');
    }
    if (!Buffer.isBuffer(body) || !body.length) throw new BadRequestException('Invalid payload');
    return body;
  }

  private reject(name: string): never {
    this.log.warn(`rejected ${name} webhook: invalid signature`);
    throw new BadRequestException('Invalid signature');
  }

  private parse<T>(raw: Buffer): T {
    try {
      const v: unknown = JSON.parse(raw.toString('utf8'));
      if (v && typeof v === 'object') return v as T;
    } catch {
      /* below */
    }
    throw new BadRequestException('Invalid payload');
  }
}
