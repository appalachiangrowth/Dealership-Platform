import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../prisma/prisma.service.js';
import { ALL_DEALERS_ONLY, ANY_USER, DEALER_SCOPE, IS_PUBLIC, PERMS, PLATFORM_ONLY, PLATFORM_PERMS, type DealerScopeRule } from './decorators.js';
import { ALL_PERMISSIONS, Permission, permsFor, DealerRoleId } from './permissions.js';
import { dealerScopeOf, effectivePlatformPerms, normRole, type PlatformPermission } from './platform-permissions.js';
import { NO_DEALER_ACCESS } from './dealer-scope.js';
import type { AuthUser, AuthedRequest } from './auth.types.js';
import { verifyToken } from './jwt.js';

/**
 * One global guard for the whole API.
 *  - @Public()        → no login
 *  - @PlatformOnly()  → platform owner
 *  - @Perms(...)      → dealership endpoint; dealer users work on their own dealership,
 *                       platform owners pick one with the X-Tenant-Id header ("support mode").
 *  - @AnyUser()       → any login
 * Endpoints without any of these default to platform-only, so nothing is accidentally open.
 *
 * Platform Admin Teams & Permissions (common/platform-permissions.ts): a Super Admin passes every platform check.
 * A restricted team member (MEMBER) needs @RequirePlatformPermission(...) on the endpoint and one of its modules;
 * a platform endpoint without that decorator is Super Admin only. In support mode (a dealership endpoint with
 * X-Tenant-Id) a member needs "Dealerships & Tenants" — or one of the modules the endpoint names with
 * @RequirePlatformPermission.
 *
 * Dealership scope: a member limited to some dealerships (dealerScope) only reaches those — support mode
 * (X-Tenant-Id), the live browser socket and every Platform Admin endpoint with @DealerScope rules; platform-wide
 * changes (@AllDealersOnly) need access to every dealership. List endpoints filter themselves (common/dealer-scope.ts).
 */
/** token → user, dealership id → status: kept for a few seconds so most requests need no database trip at all */
const USER_TTL = 20_000;
const userCache = new Map<string, { at: number; user: AuthUser | null; tenantStatus?: string }>();
const tenantCache = new Map<string, { at: number; status: string | null }>();
function fresh<T extends { at: number }>(m: Map<string, T>, k: string, ttl: number): T | undefined {
  const v = m.get(k);
  if (v && Date.now() - v.at < ttl) return v;
  if (v) m.delete(k);
  return undefined;
}
// keep the caches small
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of userCache) if (now - v.at > USER_TTL) userCache.delete(k);
  for (const [k, v] of tenantCache) if (now - v.at > USER_TTL) tenantCache.delete(k);
}, 60_000).unref();
/** call when a login is disabled / a dealership suspended, to apply it at once (otherwise within 20 s) */
export function forgetAuthCache() {
  userCache.clear();
  tenantCache.clear();
}

const NO_ACCESS = 'Your Platform Admin account does not have access to this section';
/** a restricted Platform Admin team member (not a Super Admin) */
const isMember = (u: AuthUser) => u.kind === 'owner' && u.platformRole === 'MEMBER';
/** Super Admin, or a member with ANY of the modules */
export const hasPlatform = (u: AuthUser, need: PlatformPermission[]) =>
  u.kind === 'owner' && (u.platformRole !== 'MEMBER' || need.some((p) => (u.platformPerms || []).includes(p)));
/** a copy: the request adds tenantId / support to it */
const copyUser = (u: AuthUser): AuthUser => ({
  ...u,
  perms: [...u.perms],
  ...(u.platformPerms ? { platformPerms: [...u.platformPerms] } : {}),
  ...(Array.isArray(u.dealerScope) ? { dealerScope: [...u.dealerScope] } : {}),
});

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly prisma: PrismaService) {}

  private meta<T>(key: string, ctx: ExecutionContext): T | undefined {
    return this.reflector.getAllAndOverride<T>(key, [ctx.getHandler(), ctx.getClass()]);
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const isPublic = this.meta<boolean>(IS_PUBLIC, ctx);

    const header = req.headers['authorization'];
    const raw = Array.isArray(header) ? header[0] : header;
    const token = raw?.startsWith('Bearer ') ? raw.slice(7) : '';
    if (token) req.auth = (await this.loadUser(token)) ?? undefined;

    if (isPublic) return true;
    if (!req.auth) throw new UnauthorizedException('Please log in');

    const perms = this.meta<Permission[]>(PERMS, ctx);
    const platformOnly = this.meta<boolean>(PLATFORM_ONLY, ctx);
    const anyUser = this.meta<boolean>(ANY_USER, ctx);

    if (anyUser && !perms) return true;

    const platformPerms = this.meta<PlatformPermission[]>(PLATFORM_PERMS, ctx);

    if (perms) {
      const tenantId = await this.resolveTenant(req);
      req.tenantId = tenantId;
      req.auth.tenantId = tenantId;
      // a restricted Platform Admin member in support mode: the modules this endpoint names decide
      if (isMember(req.auth) && platformPerms?.length) {
        if (!hasPlatform(req.auth, platformPerms)) throw new ForbiddenException(NO_ACCESS);
        return true;
      }
      if (perms.length && !perms.some((p) => req.auth!.perms.includes(p))) {
        throw new ForbiddenException(isMember(req.auth) ? NO_ACCESS : 'You do not have permission for this');
      }
      return true;
    }

    if (platformOnly || !anyUser) {
      if (req.auth.kind !== 'owner') throw new ForbiddenException('Platform Admin only');
      if (isMember(req.auth)) {
        // no decorator: Super Admin only · empty list: any Platform Admin login · otherwise any of the modules
        if (!platformPerms) throw new ForbiddenException('Only a Super Admin can do this');
        if (platformPerms.length && !hasPlatform(req.auth, platformPerms)) throw new ForbiddenException(NO_ACCESS);
      }
      // dealership scope (members limited to some dealerships)
      const scope = req.auth.dealerScope;
      if (Array.isArray(scope)) {
        if (this.meta<boolean>(ALL_DEALERS_ONLY, ctx)) {
          throw new ForbiddenException('This changes every dealership: it needs a Platform Admin account with access to all dealerships');
        }
        const rules = this.meta<DealerScopeRule[]>(DEALER_SCOPE, ctx);
        if (rules?.length) await this.checkDealerRules(req, rules, scope);
      }
      return true;
    }
    return true;
  }

  /**
   * The same login / dealership / permission checks as an HTTP request, for a WebSocket (FB Poster live view).
   * tenantHeader: the dealership a platform owner picked (support mode), like the X-Tenant-Id header.
   */
  async checkSocket(token: string, tenantHeader: string, perms: Permission[], platformPerms: PlatformPermission[] = []): Promise<{ user: AuthUser; tenantId: string }> {
    const user = token ? await this.loadUser(token) : null;
    if (!user) throw new UnauthorizedException('Please log in');
    const req: AuthedRequest = { auth: user, headers: { 'x-tenant-id': tenantHeader || undefined } };
    const tenantId = await this.resolveTenant(req);
    user.tenantId = tenantId;
    if (isMember(user) && platformPerms.length) {
      if (!hasPlatform(user, platformPerms)) throw new ForbiddenException(NO_ACCESS);
    } else if (perms.length && !perms.some((p) => user.perms.includes(p))) throw new ForbiddenException('You do not have permission for this');
    return { user, tenantId };
  }

  /** the dealership(s) a request names must be in the login's scope; shared / "all" values may only be read */
  private async checkDealerRules(req: AuthedRequest, rules: DealerScopeRule[], scope: string[]) {
    const read = String(req.method || 'GET').toUpperCase() === 'GET' || String(req.method || '').toUpperCase() === 'HEAD';
    for (const r of rules) {
      const src = (r.from === 'param' ? req.params : r.from === 'query' ? req.query : req.body) as Record<string, unknown> | undefined;
      const raw = src && typeof src === 'object' ? src[r.key] : undefined;
      const value = (Array.isArray(raw) ? raw[0] : raw) == null ? '' : String(Array.isArray(raw) ? raw[0] : raw).trim();
      // a JSON field sent as null means "every dealership" (e.g. a shared page)
      const nullBody = r.from === 'body' && raw === null && !!src && Object.prototype.hasOwnProperty.call(src, r.key);
      if (!value && !nullBody) {
        if (r.required) throw new ForbiddenException('Choose one of your dealerships first');
        continue;
      }
      let tenant: string | null = nullBody ? null : value;
      if (r.entity) {
        const delegate = (this.prisma as unknown as Record<string, { findUnique: (a: unknown) => Promise<{ tenantId: string | null } | null> }>)[r.entity];
        const row = await delegate.findUnique({ where: { id: value }, select: { tenantId: true } });
        if (!row) continue; // not found: the endpoint answers 404 itself
        tenant = row.tenantId;
      }
      const global = tenant === null || tenant === 'all' || tenant === 'platform';
      if (global) {
        if (r.noGlobal || (!read && !r.globalOk)) throw new ForbiddenException('This is shared by every dealership: it needs a Platform Admin account with access to all dealerships');
        continue;
      }
      if (!scope.includes(tenant as string)) throw new ForbiddenException(NO_DEALER_ACCESS);
    }
  }

  private async tenantStatus(id: string): Promise<string | null> {
    const hit = fresh(tenantCache, id, USER_TTL);
    if (hit) return hit.status;
    const t = await this.prisma.tenant.findUnique({ where: { id }, select: { status: true } });
    tenantCache.set(id, { at: Date.now(), status: t ? t.status : null });
    return t ? t.status : null;
  }

  private async resolveTenant(req: AuthedRequest): Promise<string> {
    const auth = req.auth!;
    if (auth.kind === 'dealer') {
      const status = await this.tenantStatus(auth.tenantId!);
      if (!status) throw new UnauthorizedException('Dealership not found');
      if (status === 'SUSPENDED') throw new ForbiddenException('This dealership is suspended. Please contact support.');
      return auth.tenantId!;
    }
    const h = req.headers['x-tenant-id'];
    const id = (Array.isArray(h) ? h[0] : h || '').trim();
    if (!id) throw new ForbiddenException('Choose a dealership first (X-Tenant-Id header)');
    if (!(await this.tenantStatus(id))) throw new ForbiddenException('Dealership not found');
    // a Platform Admin member limited to some dealerships: support mode only in those
    if (Array.isArray(auth.dealerScope) && !auth.dealerScope.includes(id)) throw new ForbiddenException(NO_DEALER_ACCESS);
    auth.support = true;
    return id;
  }

  private async loadUser(token: string): Promise<AuthUser | null> {
    const p = verifyToken(token);
    if (!p) return null;
    const hit = fresh(userCache, token, USER_TTL);
    // a copy: the request adds tenantId / support to it
    if (hit) return hit.user ? copyUser(hit.user) : null;
    const user = await this.lookupUser(p);
    userCache.set(token, { at: Date.now(), user });
    return user ? copyUser(user) : null;
  }

  private async lookupUser(p: NonNullable<ReturnType<typeof verifyToken>>): Promise<AuthUser | null> {
    if (p.kind === 'owner') {
      const o = await this.prisma.platformOwner.findUnique({ where: { id: p.sub } });
      if (!o || o.disabled) return null;
      const platformRole = normRole(o.role);
      const platformPerms = effectivePlatformPerms(platformRole, o.permissions);
      const dealerScope = dealerScopeOf(platformRole, o.dealerAccessMode, o.allowedTenantIds);
      return {
        kind: 'owner',
        id: o.id,
        login: o.login,
        name: o.name,
        email: o.email,
        role: platformRole,
        platformRole,
        platformPerms,
        dealerScope,
        // support mode (working inside a dealership): Super Admins and "Dealerships & Tenants" get the full portal
        perms: platformRole === 'SUPER_ADMIN' || platformPerms.includes('tenants_manage') ? [...ALL_PERMISSIONS] : [],
      };
    }
    // the user and the dealership status in ONE database trip
    const u = await this.prisma.dealerUser.findUnique({ where: { id: p.sub }, include: { tenant: { select: { status: true } } } });
    if (!u || u.disabled || u.tenantId !== p.tenantId) return null;
    if (u.tenant) tenantCache.set(u.tenantId, { at: Date.now(), status: u.tenant.status });
    return {
      kind: 'dealer',
      id: u.id,
      login: u.login,
      name: u.name,
      email: u.email,
      role: u.role,
      perms: permsFor(u.role as DealerRoleId, u.perms),
      tenantId: u.tenantId,
    };
  }
}
