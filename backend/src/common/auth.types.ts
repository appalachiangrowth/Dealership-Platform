import type { Permission } from './permissions.js';
import type { PlatformPermission, PlatformRole } from './platform-permissions.js';

export interface TokenPayload {
  sub: string;
  kind: 'owner' | 'dealer';
  tenantId?: string;
  /**
   * Platform Admin logins: role + enabled modules at login time ("*" = Super Admin). Informational only — every
   * request re-reads the login from the database (AuthGuard), so a change of permissions applies at once.
   */
  role?: PlatformRole;
  perms?: string[];
  /** Platform Admin logins: ALL dealerships or only the SELECTED ones (informational, like role / perms) */
  dealers?: 'ALL' | string[];
}

/** Who is calling (attached to the request by AuthGuard). */
export interface AuthUser {
  kind: 'owner' | 'dealer';
  id: string;
  login: string;
  name: string;
  email: string;
  role: string; // owner: SUPER_ADMIN | MEMBER · dealer: a DealerRole
  /** dealership permissions (dealer logins; a platform login in support mode) */
  perms: Permission[];
  /** Platform Admin logins only */
  platformRole?: PlatformRole;
  platformPerms?: PlatformPermission[];
  /** Platform Admin logins: the dealerships this login may work on — null / undefined = every dealership */
  dealerScope?: string[] | null;
  /** dealer: own dealership. owner: the dealership chosen with the X-Tenant-Id header (support mode) */
  tenantId?: string;
  support?: boolean;
}

export interface AuthedRequest {
  auth?: AuthUser;
  tenantId?: string;
  headers: Record<string, string | string[] | undefined>;
  ip?: string;
  method?: string;
  params?: Record<string, unknown>;
  query?: Record<string, unknown>;
  body?: unknown;
}
