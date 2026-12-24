import 'dotenv/config';
import 'reflect-metadata';
import { NestFactory, Reflector } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { join } from 'path';
import { mkdirSync } from 'fs';
import compression from 'compression';
import express from 'express';
import { AppModule } from './app.module.js';
import { assertJwtSecret } from './common/jwt.js';
import { AuthGuard } from './common/auth.guard.js';
import { PrismaService } from './prisma/prisma.service.js';
import { FacebookService } from './facebook/facebook.service.js';
import { attachFbViewSocket } from './facebook/fb-view-socket.js';
import { thumbnailMiddleware } from './media/thumbs.js';
import { STRIPE_WEBHOOK_PATH } from './payments/stripe-webhook.controller.js';
import { PAYPAL_WEBHOOK_PATH, SQUARE_WEBHOOK_PATH } from './payments/provider-webhooks.controller.js';

// one failing Facebook step or e-mail must never take the whole API (and every dealer's Chrome) down
process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));
process.on('uncaughtException', (e) => console.error('[uncaughtException]', e));

async function bootstrap() {
  assertJwtSecret();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: true });
  // Stripe webhook (paid themes): the body stays the exact raw bytes Stripe signed — registered BEFORE the JSON
  // parser, which then skips this request — so stripe.webhooks.constructEvent() can verify the signature
  app.use(STRIPE_WEBHOOK_PATH, express.raw({ type: '*/*', limit: '1mb' }));
  // PayPal and Square sign the raw bytes too
  app.use([PAYPAL_WEBHOOK_PATH, SQUARE_WEBHOOK_PATH], express.raw({ type: '*/*', limit: '1mb' }));
  app.useBodyParser('json', { limit: '20mb' });
  // the visitor's real address comes from Nginx on the same server (X-Forwarded-For) — never from anyone else
  app.set('trust proxy', process.env.TRUST_PROXY || 'loopback, linklocal, uniquelocal');
  app.disable('x-powered-by');

  // Speed: gzip every JSON answer (inventory lists shrink ~8x). Images are already compressed and are skipped.
  app.use(compression({ threshold: 1024 }));

  // Speed: every answer carries its own server time (X-Response-Time / Server-Timing, visible in the browser's
  // Network tab), and slow ones are logged — `pm2 logs | grep SLOW` lists the slowest endpoints.
  const SLOW_MS = Number(process.env.SLOW_REQUEST_MS) || 800;
  app.use((req: any, res: any, next: () => void) => {
    const t0 = process.hrtime.bigint();
    const writeHead = res.writeHead;
    res.writeHead = function (...args: any[]) {
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      if (!res.headersSent) {
        res.setHeader('X-Response-Time', `${ms.toFixed(1)}ms`);
        res.setHeader('Server-Timing', `app;dur=${ms.toFixed(1)}`);
      }
      if (ms >= SLOW_MS) console.warn(`[SLOW] ${ms.toFixed(0)}ms ${req.method} ${String(req.originalUrl || req.url).split('?')[0]} -> ${res.statusCode}`);
      return writeHead.apply(this, args);
    };
    next();
  });

  app.enableCors({
    // Dealer websites live on many domains, so any origin may call the API.
    // Admin calls use a Bearer token (no cookies), so this is safe.
    origin: (origin, cb) => cb(null, true),
    credentials: false,
    // X-Dealer-Slug: the dealership id a storefront sends with an inquiry (fallback when the host is not matched)
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Tenant-Id', 'X-Site-Host', 'X-Dealer-Slug', 'X-Visitor-User-Agent'],
    exposedHeaders: ['Content-Disposition', 'X-Frame-Seq', 'X-Response-Time', 'Server-Timing'],
  });

  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));

  // Photos: /uploads/<dealership>/<year>/<month>/<file>
  const uploads = join(process.cwd(), 'uploads');
  mkdirSync(uploads, { recursive: true });
  // Card-size copies for the websites: /uploads/…/photo.jpeg?w=600 (media/thumbs.ts); without ?w= the original is served
  app.use('/uploads', thumbnailMiddleware(uploads));
  app.useStaticAssets(uploads, {
    prefix: '/uploads/',
    maxAge: '30d',
    setHeaders: (res) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'");
    },
  });
  // Design preview images: /themes/<id>.jpg
  app.useStaticAssets(join(process.cwd(), 'public'), { maxAge: '7d' });

  // PM2 restart / server reboot: close every Facebook Chrome cleanly first (their logins stay saved)
  app.enableShutdownHooks();

  const port = process.env.PORT || 4000;
  // big video uploads from a phone may take longer than Node's 5 minutes per request (headers keep their own 60 s limit)
  app.getHttpServer().requestTimeout = 30 * 60_000;
  await app.listen(port, process.env.HOST || '0.0.0.0'); // HOST=127.0.0.1 on a VPS behind Nginx

  // FB Poster live view: pictures + clicks/typing over one WebSocket (/dealer/facebook/view/ws); the HTTP
  // /view/frame and /view/input endpoints stay as the fallback
  attachFbViewSocket(app.getHttpServer(), {
    guard: new AuthGuard(app.get(Reflector), app.get(PrismaService)),
    fb: app.get(FacebookService),
  });
  console.log(`Dealer Platform API running on http://${process.env.HOST || 'localhost'}:${port} (${process.env.NODE_ENV || 'development'})`);
}

bootstrap().catch((err) => {
  console.error('Failed to start application:', err);
  process.exit(1);
});
