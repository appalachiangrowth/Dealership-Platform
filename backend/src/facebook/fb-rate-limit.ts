import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthedRequest } from '../common/auth.types.js';
import { rateLimit } from '../common/util.js';

/**
 * Per-user rate limit for expensive FB Poster endpoints (starting Chrome, bulk AI text, posting with uploads).
 * In memory — right for the single-process PM2 deployment. Counted per login (user id), per endpoint.
 *   @FbRateLimit(6, 60)   → at most 6 calls a minute
 */
const KEY = 'fb_rate_limit';
export const FbRateLimit = (max: number, windowSec: number) => SetMetadata(KEY, { max, windowSec });

@Injectable()
export class FbRateLimitGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const rule = this.reflector.get<{ max: number; windowSec: number } | undefined>(KEY, ctx.getHandler());
    if (!rule) return true;
    const req = ctx.switchToHttp().getRequest<AuthedRequest & { route?: { path?: string } }>();
    const who = req.auth ? `${req.auth.kind}:${req.auth.id}` : String(req.ip || 'anon');
    const what = `${ctx.getClass().name}.${ctx.getHandler().name}`;
    if (rateLimit(`fb:${what}:${who}`, rule.max, rule.windowSec)) return true;
    throw new HttpException(
      { statusCode: 429, message: `Too many requests — please wait ${rule.windowSec >= 60 ? 'a minute' : 'a few seconds'} and try again.`, code: 'rate_limited' },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
