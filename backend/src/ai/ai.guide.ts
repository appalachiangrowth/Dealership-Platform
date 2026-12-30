/**
 * "Just tell it" command bar — what the portal has, for requests the bar can't do itself.
 *
 * The bar never sends the dealer to another page unless they asked to open one. When no action (ai.actions.ts) can do
 * a request, it says so and tells where it is done, from three lists:
 *   pages    — the portal's own menu, sent with every request: a new page in the menu is known at once
 *   screen   — the buttons and sections of the page that is open now, also sent by the portal: new ones are known at once
 *   FEATURES — how things that need explaining are done. A new feature that is not on every page: add one line here.
 */
import { OWN_STUDIO_TENANTS } from '../media/own-studio.service.js';
import type { Permission } from '../common/permissions.js';

export type PortalPage = { href: string; label: string; key?: string };
export type Screen = { path: string; vehicleId: string; controls: string[]; dirty: boolean };

type Feature = {
  perm: Permission;
  what: string;
  how: string;
  only?: (tenantId: string) => boolean;
  /** words of a request that surely mean this one: then it doesn't depend on the AI's answer */
  when?: RegExp;
  /** its button on the vehicle's page, or the page it is on */
  button?: string;
  href?: string;
};

const FEATURES: Feature[] = [
  {
    perm: 'inventory',
    what: 'change / remove / replace the background of vehicle photos (studio background)',
    how: 'open the vehicle, go to Photos and press Studio Background (White hall, Blue stage or Plain white), then save',
    only: (t) => OWN_STUDIO_TENANTS.has(t),
    when: /^(?!.*\b(web ?site|site|page|home|banner|hero|theme)\b).*\bback ?(ground|drop)/i,
    button: 'Studio Background',
    href: '/dealer/inventory',
  },
  { perm: 'inventory', what: 'add, delete or reorder photos of a vehicle', how: 'open the vehicle and use the Photos section' },
  { perm: 'inventory', what: 'edit the VIN, mileage, colors, engine, options or description of a vehicle', how: 'open the vehicle and change it in the form, then save' },
  { perm: 'inventory', what: '360° view or walkaround video of a vehicle', how: 'open the vehicle: it is below the photos, if the website design supports it' },
  { perm: 'inventory', what: 'sell a car with paperwork / make a bill of sale', how: 'open the vehicle and press Sell car / Bill of Sale', when: /\bbill of sale\b/i, button: 'Sell car / Bill of Sale', href: '/dealer/inventory' },
  { perm: 'inventory', what: 'recommend a vehicle to another dealer', how: 'open the vehicle and press Recommend to dealer', when: /\brecommend\b/i, button: 'Recommend to dealer', href: '/dealer/inventory' },
  { perm: 'inventory', what: 'add a vehicle', how: 'press Add vehicle in the menu' },
  { perm: 'design', what: 'change the look, theme or brand colors of the website', how: 'on the Design & Colors page', when: /\b(theme|brand colou?rs?|web ?site colou?rs?)\b/i, href: '/dealer/design' },
  { perm: 'business', what: 'change the logo, favicon or standard processing fee', how: 'on the Business Details page', when: /\b(logo|favicon|processing fee)\b/i, href: '/dealer/business' },
  { perm: 'content', what: 'change headlines, the about us text and other words on the website', how: 'on the Website Content page' },
  { perm: 'content', what: 'change the bands (logo, phone) drawn on vehicle photos', how: 'on the Photo branding page. This is NOT the background of the photo' },
];

/** older portals don't send their menu: these pages, by key */
export const DEFAULT_PAGES: PortalPage[] = [
  { key: 'overview', href: '/dealer', label: 'Home' },
  { key: 'inventory', href: '/dealer/inventory', label: 'Inventory' },
  { key: 'add_vehicle', href: '/dealer/inventory/ai', label: 'Add vehicle' },
  { key: 'import', href: '/dealer/inventory/import', label: 'Import vehicles' },
  { key: 'leads', href: '/dealer/leads', label: 'Leads & Inquiries' },
  { key: 'facebook', href: '/dealer/facebook', label: 'Facebook' },
  { key: 'marketplace', href: '/dealer/facebook/marketplace', label: 'Facebook Marketplace' },
  { key: 'cargurus', href: '/dealer/cargurus', label: 'CarGurus' },
  { key: 'business', href: '/dealer/business', label: 'Business Details' },
  { key: 'design', href: '/dealer/design', label: 'Design & Colors' },
  { key: 'content', href: '/dealer/content', label: 'Website Content' },
  { key: 'branding', href: '/dealer/content/branding', label: 'Photo branding' },
  { key: 'blog', href: '/dealer/blog', label: 'Blog & News' },
  { key: 'team', href: '/dealer/team', label: 'Team & Permissions' },
];

const words = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** the portal's menu: only its own pages */
export function cleanPages(input: unknown): PortalPage[] {
  const out = new Map<string, PortalPage>();
  for (const p of (Array.isArray(input) ? input : []).slice(0, 60)) {
    const href = String((p as PortalPage)?.href ?? '');
    const label = words((p as PortalPage)?.label, 60);
    if (!label || href.length > 120 || !/^\/dealer(\/[\w/-]*)?(\?[\w=&-]*)?$/.test(href) || out.has(href)) continue;
    out.set(href, { href, label, key: DEFAULT_PAGES.find((d) => d.href === href)?.key });
  }
  return out.size ? [...out.values()] : DEFAULT_PAGES;
}

export function cleanScreen(input: unknown): Screen {
  const s = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const path = words(s.path, 160);
  const controls = [...new Set((Array.isArray(s.controls) ? s.controls : []).slice(0, 80).map((c) => words(c, 60)).filter((c) => c.length > 2))].slice(0, 60);
  return { path, vehicleId: path.match(/^\/dealer\/(?:inventory|vehicles)\/([\w-]{8,})$/)?.[1] || '', controls, dirty: s.dirty === true };
}

export function guideText(tenantId: string, perms: readonly string[]): string {
  return FEATURES.filter((f) => perms.includes(f.perm) && (!f.only || f.only(tenantId)))
    .map((f) => `- ${f.what}: ${f.how}`)
    .join('\n');
}

/** the feature a request surely means, in a sentence, with its button on this screen or its page */
export function knownFeature(text: string, tenantId: string, perms: readonly string[], screen: Screen, carOpen: boolean): { reply: string; control: string; href: string } | null {
  const f = FEATURES.find((x) => x.when?.test(text) && perms.includes(x.perm) && (!x.only || x.only(tenantId)));
  if (!f) return null;
  const how = carOpen ? f.how.replace(/^open the vehicle(, | and |: )/, '') : f.how;
  const control = (f.button && screen.controls.find((c) => c.startsWith(f.button!))) || '';
  return { reply: `I can't do that from here, but you can: ${how}.`, control, href: control || (carOpen && f.button) ? '' : f.href || '' };
}

/** they said to open / show something, not to change something or how it works: only then a page is opened */
export function asksToOpen(text: string): boolean {
  const t = text.toLowerCase();
  if (/\b(how|why|where|can't|cannot)\b/.test(t)) return false;
  return /^(please |pls |can you |could you |i want to |i'd like to |let me )*(open|go|goto|take me|bring me|bring up|pull up|show|see|view|visit|navigate|jump|switch to|back to)\b/.test(t.trim());
}

/** the AI's sentence for something it did not do must not sound as if it did */
export function honestReply(reply: string): string {
  const r = reply.trim();
  return !r || /^(ok|okay|sure|done|opening|changing|taking|going|showing|updating|setting|removing|replacing|turning|adding|here|i'm|i am|i will|i'll|let me|let's)\b/i.test(r) ? "I can't do that from here." : r;
}
