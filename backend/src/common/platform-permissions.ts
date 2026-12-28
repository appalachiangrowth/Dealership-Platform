/**
 * Platform Admin Teams & Permissions.
 *
 * Every Platform Admin login (PlatformOwner row) is either
 *   SUPER_ADMIN — everything, always (every module, every dealership); the original owner accounts are this
 *   MEMBER      — only the modules switched on for that person (any combination), and either every dealership
 *                 (dealerAccessMode ALL) or only the dealerships picked for them (SELECTED + allowedTenantIds)
 *
 * Enforced on the API by AuthGuard + @RequirePlatformPermission(...) + @DealerScope(...) — hiding a menu item in the
 * admin app is only the convenience layer. A Platform Admin endpoint WITHOUT @RequirePlatformPermission is Super Admin
 * only (safe default: a new endpoint is never accidentally open to a restricted member).
 */

/**
 * Module keys and labels. Labels are the section names in the Platform Admin sidebar; `pages` lists every sidebar
 * page / tab a module opens, so the Team page can show exactly where each switch applies.
 */
export const PLATFORM_PERMISSIONS = {
  tenants_manage: {
    label: 'Dealerships & Tenants',
    desc: 'Create, edit, suspend and delete dealerships, their domains and dealer logins, and open a dealership in support mode.',
    pages: ['Overview', 'Dealerships', 'Dealer accounts', 'Inventory', 'State forms (VSA 17A)'],
  },
  pages_content: {
    label: 'Pages & Site Content',
    desc: 'Website pages, header menus and footers of the dealership sites.',
    pages: ['Pages & Site Content'],
  },
  seo_urls: {
    label: 'SEO & URLs',
    desc: 'Meta titles and descriptions, vehicle SEO, sitemaps, URL redirects and the media library of each dealership.',
    pages: ['SEO & URLs'],
  },
  visitor_intelligence: {
    label: 'Visitor Intelligence',
    desc: 'Visitor analytics, traffic insights, IP / location logs and the live activity stream.',
    pages: ['Visitor Intelligence'],
  },
  leads_messages: {
    label: 'Leads & Messages',
    desc: 'Customer inquiries sent from the dealership websites.',
    pages: ['Leads & inquiries'],
  },
  support_messages: {
    label: 'Support & Tickets',
    desc: 'Read, answer and resolve the support messages dealers send; the support contact shown to dealers.',
    pages: ['Support messages', 'Platform settings › Support'],
  },
  themes_feeds_integrations: {
    label: 'Themes, Feeds & Integrations',
    desc: 'Themes and releases, design requests, the media library, CarGurus / XML feeds, feature flags, mail server and API keys.',
    pages: ['Themes & releases', 'Design requests', 'CarGurus audit', 'Walkaround music', 'Feature flags', 'Platform settings › Mail server, Feeds, Integrations'],
  },
  facebook_admin: {
    label: 'Facebook & Proxies',
    desc: 'Facebook tools of each dealership (FB Poster, live browser, proxies, description style) and server health.',
    pages: ['System', 'Dealership › Facebook description style'],
  },
  billing_manage: {
    label: 'Billing & Plans',
    desc: 'Paid design licenses and theme purchase requests, dealer sign-up and payment settings.',
    pages: ['Payments', 'Themes & releases › Requests, Payments', 'Dealership › Theme licenses', 'Platform settings › Sign-ups'],
  },
  team_manage: {
    label: 'Team & Roles',
    desc: 'Invite, edit and disable Platform Admin team members and their permissions; the activity log.',
    pages: ['Team & permissions', 'Activity log'],
  },
} as const;

export type PlatformPermission = keyof typeof PLATFORM_PERMISSIONS;
export const ALL_PLATFORM_PERMISSIONS = Object.keys(PLATFORM_PERMISSIONS) as PlatformPermission[];

/**
 * Older module keys still found in saved accounts (before the 2026-12-04 rename). They are read as their new
 * modules, so nobody loses access even before the SQL migration rewrites them.
 */
export const LEGACY_PERMISSIONS: Record<string, PlatformPermission[]> = {
  pages_seo: ['pages_content', 'seo_urls'],
  themes_feeds: ['themes_feeds_integrations'],
};

export type PlatformRole = 'SUPER_ADMIN' | 'MEMBER';
export const PLATFORM_ROLES: Record<PlatformRole, { label: string; desc: string }> = {
  SUPER_ADMIN: { label: 'Super Admin', desc: 'Every module and every dealership, including the team. Cannot be restricted.' },
  MEMBER: { label: 'Team member', desc: 'Only the modules switched on below, for the dealerships chosen below.' },
};

/** Quick presets: they pre-fill the switches; every switch can still be changed one by one. */
export const PLATFORM_PRESETS: Record<string, { label: string; desc: string; perms: PlatformPermission[] }> = {
  SEO_MARKETING: {
    label: 'SEO & Marketing Specialist',
    desc: 'SEO & URLs, Pages & Site Content and Visitor Intelligence.',
    perms: ['seo_urls', 'pages_content', 'visitor_intelligence'],
  },
  SUPPORT_LEADS: { label: 'Support & Leads Agent', desc: 'Support messages and customer inquiries.', perms: ['support_messages', 'leads_messages'] },
  MARKETING_SUPPORT: {
    label: 'Marketing & Support',
    desc: 'SEO, site content, visitor analytics, inquiries and support.',
    perms: ['seo_urls', 'pages_content', 'visitor_intelligence', 'leads_messages', 'support_messages'],
  },
  DEALERSHIP_MANAGER: {
    label: 'Dealership Manager',
    desc: 'Everything about the dealerships themselves, without platform-wide settings or the team.',
    perms: ['tenants_manage', 'pages_content', 'seo_urls', 'visitor_intelligence', 'leads_messages', 'support_messages', 'facebook_admin'],
  },
  FULL_ADMIN: { label: 'Full Admin', desc: 'Every module (still a team member, not a Super Admin).', perms: [...ALL_PLATFORM_PERMISSIONS] },
};

export const normRole = (r: unknown): PlatformRole => (String(r || '').toUpperCase() === 'MEMBER' ? 'MEMBER' : 'SUPER_ADMIN');

/** only known keys (older keys translated), no duplicates, catalog order */
export function cleanPlatformPerms(list: unknown): PlatformPermission[] {
  if (!Array.isArray(list)) return [];
  const want = new Set<string>();
  for (const x of list) {
    const k = String(x);
    for (const p of LEGACY_PERMISSIONS[k] || [k]) want.add(p);
  }
  return ALL_PLATFORM_PERMISSIONS.filter((p) => want.has(p));
}

/** what a login can actually use: a Super Admin everything, a member their own list */
export function effectivePlatformPerms(role: unknown, perms: unknown): PlatformPermission[] {
  return normRole(role) === 'SUPER_ADMIN' ? [...ALL_PLATFORM_PERMISSIONS] : cleanPlatformPerms(perms);
}

// ───────────────────────── dealership (tenant) scope ─────────────────────────

export type DealerAccessMode = 'ALL' | 'SELECTED';
export const normAccessMode = (m: unknown): DealerAccessMode => (String(m || '').toUpperCase() === 'SELECTED' ? 'SELECTED' : 'ALL');

/** the dealerships a login may work on: null = every dealership (Super Admins always) */
export function dealerScopeOf(role: unknown, mode: unknown, ids: unknown): string[] | null {
  if (normRole(role) === 'SUPER_ADMIN' || normAccessMode(mode) === 'ALL') return null;
  return Array.isArray(ids) ? [...new Set(ids.map((x) => String(x)).filter(Boolean))] : [];
}

/** the settings groups (Platform settings / Feature flags pages) and the module that may see and change each */
export const SETTINGS_GROUP_PERMISSION: Record<string, PlatformPermission> = {
  smtp: 'themes_feeds_integrations',
  keys: 'themes_feeds_integrations',
  feeds: 'themes_feeds_integrations',
  features: 'themes_feeds_integrations',
  support: 'support_messages',
  signup: 'billing_manage',
  payment: 'billing_manage',
};
