import { ForbiddenException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import type { AuthUser } from './auth.types.js';

/**
 * Dealership (tenant) scope of a Platform Admin login — Teams & Permissions.
 * null = every dealership (Super Admins, and members with "All dealerships"); a list = only those dealerships.
 *
 * AuthGuard already refuses requests that name a dealership outside the scope (@DealerScope, support mode); these
 * helpers make the LIST endpoints show only the permitted dealerships.
 */
export type DealerScopeList = string[] | null;

export const NO_DEALER_ACCESS = 'Your Platform Admin account does not have access to this dealership';

export function scopeOf(u?: AuthUser | null): DealerScopeList {
  return u && u.kind === 'owner' && Array.isArray(u.dealerScope) ? u.dealerScope : null;
}

export function canSeeTenant(u: AuthUser | null | undefined, tenantId: string | null | undefined): boolean {
  const s = scopeOf(u);
  return s === null || (!!tenantId && s.includes(tenantId));
}

export function assertTenant(u: AuthUser | null | undefined, tenantId: string | null | undefined) {
  if (!canSeeTenant(u, tenantId)) throw new ForbiddenException(NO_DEALER_ACCESS);
}

/** Prisma filter: { tenantId: { in: [...] } } for a limited login, {} otherwise */
export function scopeWhere(scope: DealerScopeList): { tenantId?: { in: string[] } } {
  return scope === null ? {} : { tenantId: { in: scope } };
}

/** raw SQL: `AND "tenantId" IN (...)` for a limited login (an empty list matches nothing), nothing otherwise */
export function scopeSql(scope: DealerScopeList, column = '"tenantId"'): Prisma.Sql {
  if (scope === null) return Prisma.empty;
  if (!scope.length) return Prisma.sql`AND FALSE`;
  return Prisma.sql`AND ${Prisma.raw(column)} IN (${Prisma.join(scope)})`;
}
