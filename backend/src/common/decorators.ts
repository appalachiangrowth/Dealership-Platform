import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Permission } from './permissions.js';
import type { PlatformPermission } from './platform-permissions.js';
import type { AuthUser, AuthedRequest } from './auth.types.js';
import { cleanIp, isVisitorIp } from '../activity/activity.geo.js';

export const IS_PUBLIC = 'isPublic';
export const PERMS = 'perms';
export const PLATFORM_ONLY = 'platformOnly';
export const ANY_USER = 'anyUser';

/** No login needed. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Dealership endpoint: needs ANY of the listed permissions in the current dealership. */
export const Perms = (...perms: Permission[]) => SetMetadata(PERMS, perms);

/** Platform Admin only (platform owners). */
export const PlatformOnly = () => SetMetadata(PLATFORM_ONLY, true);

/** Any logged-in user (owner or dealer), no dealership needed. */
export const AnyUser = () => SetMetadata(ANY_USER, true);

export const PLATFORM_PERMS = 'platformPerms';
/**
 * Platform Admin Teams & Permissions: a restricted team member (role MEMBER) needs ANY of these modules.
 * Super Admins always pass. No arguments = any active Platform Admin login.
 * On a Platform Admin endpoint without this decorator only a Super Admin gets in (safe default).
 * On a dealership endpoint (@Perms) it decides which members may use it in support mode (X-Tenant-Id).
 * A method's decorator replaces its controller's.
 */
export const RequirePlatformPermission = (...perms: PlatformPermission[]) => SetMetadata(PLATFORM_PERMS, perms);

/** models whose rows belong to one dealership (tenantId), for @DealerScope({ entity }) */
export type ScopedEntity = 'designRequest' | 'supportMessage' | 'themeLicenseRequest' | 'dealerUser' | 'sitePage';
export interface DealerScopeRule {
  /** where the value is: a route param, a query value or a JSON body field */
  from: 'param' | 'query' | 'body';
  key: string;
  /** the value is the id of this row; its dealership is looked up */
  entity?: ScopedEntity;
  /** a dealership-limited login must name a dealership (a missing value is refused) */
  required?: boolean;
  /** "every dealership" (all / platform / a shared row) is refused even for reading */
  noGlobal?: boolean;
  /** a shared row may be used as the source of a change (e.g. copy a shared page into one's own dealership) */
  globalOk?: boolean;
}
export const DEALER_SCOPE = 'dealerScope';
export const ALL_DEALERS_ONLY = 'allDealersOnly';
/**
 * Teams & Permissions — dealership scope: for a login limited to some dealerships, the dealership named in the
 * request (param / query / body, or the row it points to) must be one of them; "every dealership" values (all,
 * shared rows) may only be read. A method's rules replace its controller's.
 */
export const DealerScope = (...rules: DealerScopeRule[]) => SetMetadata(DEALER_SCOPE, rules);
/** platform-wide changes (themes for everyone, platform settings, new dealerships…): every-dealership logins only */
export const AllDealersOnly = () => SetMetadata(ALL_DEALERS_ONLY, true);

export const CurrentUser = createParamDecorator((_d: unknown, ctx: ExecutionContext): AuthUser => {
  const req = ctx.switchToHttp().getRequest<AuthedRequest>();
  return req.auth!;
});

/** The dealership the request works on (resolved and checked by AuthGuard). */
export const TenantId = createParamDecorator((_d: unknown, ctx: ExecutionContext): string => {
  const req = ctx.switchToHttp().getRequest<AuthedRequest>();
  return req.tenantId!;
});

/**
 * The caller's real IP behind Cloudflare / Nginx: CF-Connecting-IP → the first public address in X-Forwarded-For →
 * X-Real-IP → the connection's own address (private / loopback addresses and this server's own are skipped while a
 * public one is available).
 */
export const ClientIp = createParamDecorator((_d: unknown, ctx: ExecutionContext): string => {
  const req = ctx.switchToHttp().getRequest<AuthedRequest & { socket?: { remoteAddress?: string } }>();
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v.join(',') : v || '');
  const candidates = [one(req.headers['cf-connecting-ip']), ...one(req.headers['x-forwarded-for']).split(','), one(req.headers['x-real-ip'])].map(cleanIp).filter(Boolean);
  const pick = candidates.find(isVisitorIp) || cleanIp(req.ip) || cleanIp(req.socket?.remoteAddress) || candidates[0] || '';
  return pick.slice(0, 64);
});
