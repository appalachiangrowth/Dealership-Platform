/**
 * Platform Admin Teams & Permissions.
 *
 * Every Platform Admin login (PlatformOwner row) is either
 *   SUPER_ADMIN — everything, always (wildcard "*"); the original owner accounts are this
 *   MEMBER      — only the modules switched on for that person (any combination)
 *
 * Enforced on the API by AuthGuard + @RequirePlatformPermission(...) — hiding a menu item in the admin app is only
 * the convenience layer. A Platform Admin endpoint WITHOUT that decorator is Super Admin only (safe default: a new
 * endpoint is never accidentally open to a restricted member).
 */

export const PLATFORM_PERMISSIONS = {
  pages_seo: {
    label: 'Pages & SEO',
    desc: 'Platform and dealer pages, menus and footers, meta titles and descriptions, sitemaps, redirects and the media library.',
  },
  visitor_intelligence: {
    label: 'Visitor Intelligence',
    desc: 'Visitor analytics, traffic insights, IP / location logs and the live activity stream.',
  },
  leads_messages: {
    label: 'Leads & Messages',
    desc: 'Customer inquiries from every dealership website.',
  },
  support_messages: {
    label: 'Support & Tickets',
    desc: 'Read, answer and resolve the support messages dealers send; the support contact shown to dealers.',
  },
  tenants_manage: {
    label: 'Dealerships & Tenants',
    desc: 'Overview, create, edit, suspend and delete dealerships, domains, dealer logins, inventory, state forms — and open a dealership in support mode.',
  },
  themes_feeds: {
    label: 'Themes, Feeds & Integrations',
    desc: 'Themes and releases, design requests, CarGurus / XML feeds, feature flags, mail server and API keys.',
  },
  facebook_admin: {
    label: 'Facebook & Proxies',
    desc: 'Facebook tools of every dealership (FB Poster, live browser, proxies, description style) and server health.',
  },
  billing_manage: {
    label: 'Billing & Plans',
    desc: 'Paid design licences and theme purchase requests, dealer sign-up and payment settings.',
  },
  team_manage: {
    label: 'Team & Roles',
    desc: 'Invite, edit and disable Platform Admin team members and their permissions; the activity log.',
  },
} as const;

export type PlatformPermission = keyof typeof PLATFORM_PERMISSIONS;
export const ALL_PLATFORM_PERMISSIONS = Object.keys(PLATFORM_PERMISSIONS) as PlatformPermission[];

export type PlatformRole = 'SUPER_ADMIN' | 'MEMBER';
export const PLATFORM_ROLES: Record<PlatformRole, { label: string; desc: string }> = {
  SUPER_ADMIN: { label: 'Super Admin', desc: 'Full access to everything, including the team. Cannot be restricted.' },
  MEMBER: { label: 'Team member', desc: 'Only the modules switched on below.' },
};

/** Quick presets: they pre-fill the switches; every switch can still be changed one by one. */
export const PLATFORM_PRESETS: Record<string, { label: string; desc: string; perms: PlatformPermission[] }> = {
  SEO_ANALYTICS: { label: 'SEO & Analytics Specialist', desc: 'Pages & SEO and Visitor Intelligence.', perms: ['pages_seo', 'visitor_intelligence'] },
  SUPPORT_LEADS: { label: 'Support & Leads Agent', desc: 'Support messages and customer inquiries.', perms: ['support_messages', 'leads_messages'] },
  MARKETING_SUPPORT: {
    label: 'Marketing & Support',
    desc: 'SEO, visitor analytics, inquiries and support.',
    perms: ['pages_seo', 'visitor_intelligence', 'leads_messages', 'support_messages'],
  },
  FULL_ADMIN: { label: 'Full Admin', desc: 'Every module (still a team member, not a Super Admin).', perms: [...ALL_PLATFORM_PERMISSIONS] },
};

export const normRole = (r: unknown): PlatformRole => (String(r || '').toUpperCase() === 'MEMBER' ? 'MEMBER' : 'SUPER_ADMIN');

/** only known keys, no duplicates, catalog order */
export function cleanPlatformPerms(list: unknown): PlatformPermission[] {
  if (!Array.isArray(list)) return [];
  const want = new Set(list.map((x) => String(x)));
  return ALL_PLATFORM_PERMISSIONS.filter((p) => want.has(p));
}

/** what a login can actually use: a Super Admin everything, a member their own list */
export function effectivePlatformPerms(role: unknown, perms: unknown): PlatformPermission[] {
  return normRole(role) === 'SUPER_ADMIN' ? [...ALL_PLATFORM_PERMISSIONS] : cleanPlatformPerms(perms);
}

/** the settings groups (Platform settings / Feature flags pages) and the module that may see and change each */
export const SETTINGS_GROUP_PERMISSION: Record<string, PlatformPermission> = {
  smtp: 'themes_feeds',
  keys: 'themes_feeds',
  feeds: 'themes_feeds',
  features: 'themes_feeds',
  support: 'support_messages',
  signup: 'billing_manage',
  payment: 'billing_manage',
};
