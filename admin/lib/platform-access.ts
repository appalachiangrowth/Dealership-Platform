/**
 * Platform Admin Teams & Permissions — which module opens which page, and which dealerships a login may open.
 * The backend enforces the same rules on every API call (@RequirePlatformPermission, @DealerScope); this file only
 * decides what the sidebar shows and which pages a restricted team member may open.
 */

export type PlatformPerm =
  | 'tenants_manage'
  | 'pages_content'
  | 'seo_urls'
  | 'visitor_intelligence'
  | 'leads_messages'
  | 'support_messages'
  | 'themes_feeds_integrations'
  | 'facebook_admin'
  | 'billing_manage'
  | 'team_manage';

/** route → modules that open it (any of). [] = every Platform Admin login. Most specific first. */
const ROUTES: [prefix: string, perms: PlatformPerm[]][] = [
  ['/platform/team', ['team_manage']],
  ['/platform/owners', ['team_manage']],
  ['/platform/activity', ['team_manage']],
  ['/platform/account', []],
  ['/platform/dealers', ['tenants_manage']],
  ['/platform/accounts', ['tenants_manage']],
  ['/platform/inventory', ['tenants_manage']],
  ['/platform/state-forms', ['tenants_manage']],
  ['/platform/leads', ['leads_messages']],
  ['/platform/visitors', ['visitor_intelligence']],
  ['/platform/support-messages', ['support_messages']],
  ['/platform/design-requests', ['themes_feeds_integrations']],
  ['/platform/cargurus', ['themes_feeds_integrations']],
  ['/platform/walkaround-music', ['themes_feeds_integrations']],
  ['/platform/themes', ['themes_feeds_integrations', 'billing_manage']],
  ['/platform/payments', ['billing_manage']],
  ['/platform/pages', ['pages_content']],
  ['/platform/seo', ['seo_urls']],
  ['/platform/features', ['themes_feeds_integrations']],
  ['/platform/settings', ['themes_feeds_integrations', 'billing_manage', 'support_messages']],
  ['/platform/system', ['facebook_admin']],
];
/** the Overview (/platform) is the fleet dashboard */
const OVERVIEW: PlatformPerm[] = ['tenants_manage'];

/** pages for every dealership at once: a login limited to some dealerships cannot open them */
const ALL_DEALERS_ONLY = ['/platform/dealers/new', '/platform/state-forms', '/platform/walkaround-music'];

/** the dealership a page is about, from its address (/platform/dealers/<id>, /platform/cargurus/<id>/…) */
function dealerOf(path: string): string | null {
  const m = path.match(/^\/platform\/(?:dealers|cargurus)\/([^/?#]+)/);
  if (!m || m[1] === 'new') return null;
  return decodeURIComponent(m[1]);
}

export function routePerms(path: string): PlatformPerm[] | null {
  const p = path.replace(/\/+$/, '') || '/';
  if (p === '/platform') return OVERVIEW;
  for (const [prefix, perms] of ROUTES) if (p === prefix || p.startsWith(prefix + '/')) return perms;
  return null; // not a Platform Admin page (or an unknown one): Super Admin only
}

export interface AccessUser {
  platformRole?: string;
  platformPerms?: string[];
  dealerAccessMode?: 'ALL' | 'SELECTED';
  allowedTenantIds?: string[];
}

/** Super Admin, or any of the modules (an empty list = everyone) */
export function allowed(user: AccessUser | undefined, need: PlatformPerm[] | null): boolean {
  if (!user) return false;
  if (user.platformRole !== 'MEMBER') return true;
  if (!need) return false;
  if (!need.length) return true;
  return need.some((p) => (user.platformPerms || []).includes(p));
}

/** the login may work on every dealership (Super Admins always) */
export const allDealers = (user: AccessUser | undefined) => !!user && (user.platformRole !== 'MEMBER' || user.dealerAccessMode !== 'SELECTED');

/** the login may open this dealership */
export const canDealer = (user: AccessUser | undefined, tenantId: string) => allDealers(user) || !!user?.allowedTenantIds?.includes(tenantId);

/** the module allows the page AND (for a dealership page) the dealership is one of the login's */
export function canOpen(user: AccessUser | undefined, path: string) {
  if (!allowed(user, routePerms(path))) return false;
  if (allDealers(user)) return true;
  const p = path.replace(/\/+$/, '');
  if (ALL_DEALERS_ONLY.some((x) => p === x || p.startsWith(x + '/'))) return false;
  const d = dealerOf(p);
  return !d || canDealer(user, d);
}
