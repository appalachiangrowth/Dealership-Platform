/**
 * Platform Admin Teams & Permissions — which module opens which page.
 * The backend enforces the same rules on every API call (@RequirePlatformPermission); this file only decides what
 * the sidebar shows and which pages a restricted team member may open.
 */

export type PlatformPerm =
  | 'pages_seo'
  | 'visitor_intelligence'
  | 'leads_messages'
  | 'support_messages'
  | 'tenants_manage'
  | 'themes_feeds'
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
  ['/platform/design-requests', ['themes_feeds']],
  ['/platform/cargurus', ['themes_feeds']],
  ['/platform/themes', ['themes_feeds', 'billing_manage']],
  ['/platform/pages', ['pages_seo']],
  ['/platform/seo', ['pages_seo']],
  ['/platform/features', ['themes_feeds']],
  ['/platform/settings', ['themes_feeds', 'billing_manage', 'support_messages']],
  ['/platform/system', ['facebook_admin']],
];
/** the Overview (/platform) is the fleet dashboard */
const OVERVIEW: PlatformPerm[] = ['tenants_manage'];

export function routePerms(path: string): PlatformPerm[] | null {
  const p = path.replace(/\/+$/, '') || '/';
  if (p === '/platform') return OVERVIEW;
  for (const [prefix, perms] of ROUTES) if (p === prefix || p.startsWith(prefix + '/')) return perms;
  return null; // not a Platform Admin page (or an unknown one): Super Admin only
}

/** Super Admin, or any of the modules (an empty list = everyone) */
export function allowed(user: { platformRole?: string; platformPerms?: string[] } | undefined, need: PlatformPerm[] | null): boolean {
  if (!user) return false;
  if (user.platformRole !== 'MEMBER') return true;
  if (!need) return false;
  if (!need.length) return true;
  return need.some((p) => (user.platformPerms || []).includes(p));
}

export const canOpen = (user: { platformRole?: string; platformPerms?: string[] } | undefined, path: string) => allowed(user, routePerms(path));
