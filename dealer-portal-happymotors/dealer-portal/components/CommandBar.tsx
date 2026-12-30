'use client';

/**
 * "Just tell it" — the bar at the top of every page of the portal.
 * Type or speak and it DOES it: "Turn off the CarGurus feed", "Change our phone to (540) 555-0199",
 * "Open Saturdays 9 to 5", "Mark the 2021 Civic as sold", "Post the Escape to Facebook Marketplace",
 * "Which cars have fewer than 5 photos?", or simply search ("2019 Camry", a VIN, a stock number).
 * Simple changes run straight away and show "Done — …" with Undo and a link to the setting; deleting or changing
 * many things at once shows the changes first and waits for one click on Confirm. A page is only opened when the dealer
 * asks for one; what the bar can't do it says here, with a button to where it is done. It knows new features by itself:
 * the menu (DealerShell) and the buttons of the open page go along with every request. The page that shows the data
 * reloads it at once ("portal-data-changed").
 */
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { AlertTriangle, Check, CheckCircle2, Loader2, Mic, Search, Sparkles, Square, Trash2, X } from 'lucide-react';
import { aiApi, extractAudio } from '@/lib/ai';
import { api } from '@/lib/api';
import { useToast } from './toast';
import { cx } from './ui';

type Change = {
  id: string; kind?: 'vehicle' | 'lead' | 'setting' | 'facebook'; target?: string; sub?: string;
  car: string; stock: string; what: string; before: string; after: string; destructive?: boolean; undoable?: boolean;
};
/** what happened after an action ran */
type Result = { executed?: boolean; changes: Change[]; errors: string[]; notes?: string[]; undo?: boolean; summary?: string; areas?: string[]; link?: { href: string; label: string } | null };
type CarLite = { id: string; name: string; stock: string; ext: string; price: number | null; status: string; photos: number };
type Plan = {
  intent: 'action' | 'question' | 'search' | 'navigate' | 'cannot' | 'unclear';
  reply: string;
  search: string;
  /** cannot: the button on this page that does it */
  control?: string;
  car_ids: string[];
  cars: CarLite[];
  actions: unknown[];
  changes: Change[];
  errors: string[];
  noAi?: boolean;
  notes?: string[];
  /** ran straight away */
  executed?: boolean;
  undo?: boolean;
  summary?: string;
  areas?: string[];
  link?: { href: string; label: string } | null;
  /** waits for Confirm */
  planId?: string;
  needsConfirm?: boolean;
  confirmReason?: string;
};

const EXAMPLES = [
  'Turn off the CarGurus feed',
  'Mark the silver Corolla as sold for $16,500',
  'Lower the price by $300 on cars listed over 60 days',
  'Post the Buick to Facebook Marketplace',
  'Change our phone number to (540) 555-0199',
  'We are open Saturdays 9am to 5pm',
  'Which cars have fewer than 5 photos?',
];

export type PortalPage = { href: string; label: string };

const plain = (t: string) =>
  t
    .toLowerCase()
    .replace(/&/g, ' ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\b(and|page|the|my|our)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** "Blog & News", "open leads", "go to the CarGurus page": a page of the menu, without asking the AI */
function namedPage(text: string, pages: PortalPage[]): PortalPage | null {
  const said = text.trim().replace(/^(please\s+)?(open|go to|goto|take me to|show me|show|view)\s+/i, '');
  const name = plain(said);
  if (!name) return null;
  const same = pages.find((p) => plain(p.label) === name);
  if (same || said === text.trim()) return same || null;
  // "open …" with only a part of the name
  const hits = pages.filter((p) => name.split(' ').every((w) => plain(p.label).split(' ').includes(w)));
  return hits.length === 1 ? hits[0] : null;
}

const onScreen = (el: HTMLElement) => el.offsetParent !== null;
const labelOf = (el: HTMLElement) => (el.innerText || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
const CONTROLS = 'button, a, h2, h3, [role="tab"], [role="switch"]';

/** the buttons and sections of the page that is open (not its rows of data) */
function screenNow(): { path: string; controls: string[]; dirty: boolean } {
  const path = window.location.pathname.replace(/^.*?(?=\/dealer(\/|$))/, '');
  const controls = new Set<string>();
  // customers' names and deals stay here
  if (!/^\/dealer\/(leads|deals)/.test(path))
    document.querySelectorAll<HTMLElement>('main').forEach((m) =>
      m.querySelectorAll<HTMLElement>(CONTROLS).forEach((el) => {
        if (controls.size >= 60 || el.closest('tr, li') || !onScreen(el)) return;
        const t = labelOf(el);
        if (t.length > 2 && t.length <= 60) controls.add(t);
      }),
    );
  return { path, controls: [...controls], dirty: unsaved() };
}

/** a form on this page has changes that are not saved (it would warn before the browser leaves) */
function unsaved(): boolean {
  const e = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
}

/** scrolls to a button of this page and lights it up */
function pointTo(label: string): boolean {
  const el = Array.from(document.querySelectorAll<HTMLElement>('main button, main a, main h2, main h3, main [role="tab"], main [role="switch"]')).find((x) => onScreen(x) && labelOf(x) === label);
  if (!el) return false;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  if (el.matches('button, a')) el.focus({ preventScroll: true });
  el.animate(
    [{ boxShadow: '0 0 0 0 rgba(124,58,237,0)' }, { boxShadow: '0 0 0 5px rgba(124,58,237,0.75)' }, { boxShadow: '0 0 0 0 rgba(124,58,237,0)' }],
    { duration: 900, iterations: 4 },
  );
  return true;
}

/** A plain search (a VIN, a stock number, "2019 Camry") doesn't need the AI. */
const ACTION_WORDS =
  /\b(sold|sell|price|prices|lower|raise|increase|reduce|drop|cut|mark|feature|featured|unfeature|draft|drafts|publish|unpublish|post|facebook|marketplace|cargurus|feed|feeds|turn|enable|disable|switch|stop|start|on|off|phone|number|email|address|hours|open|closed|closing|opening|lead|leads|inquir\w*|branding|logo|name|which|what|how|many|much|show|list|delete|remove|hide|change|set|update|make|add|go|older|over|under|days|photos?|average|total|cheapest|most|least|newest|oldest)\b|\?/i;
const looksLikeSearch = (t: string) => !ACTION_WORDS.test(t) && t.split(/\s+/).length <= 4;
/** surely a vehicle: a VIN, a stock number or a model year */
const surelyVehicle = (t: string) => /\b((19|20)\d\d|[A-HJ-NPR-Z0-9]{17}|[A-Z]{0,4}-?\d{3,})\b/i.test(t);

const money = (n: number | null) => (n == null ? '' : `$${Math.round(n).toLocaleString('en-US')}`);

export function CommandBar({ enabled = true, pages = [] }: { enabled?: boolean; pages?: PortalPage[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const toast = useToast();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [focus, setFocus] = useState(false);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [planText, setPlanText] = useState('');
  const [error, setError] = useState('');
  const [applying, setApplying] = useState(false);
  const [done, setDone] = useState<{ msg: string; undo: boolean; link: { href: string; label: string } | null; at: number } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  // close the card when the page changes
  useEffect(() => {
    setPlan(null);
    setError('');
  }, [pathname]);

  // Ctrl/⌘ + K focuses the bar from anywhere
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        inputRef.current?.focus();
      }
      if (e.key === 'Escape') {
        setPlan(null);
        setError('');
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);

  // click outside closes the examples
  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setFocus(false);
    };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);

  const searchInventory = useCallback(
    (term: string) => {
      setPlan(null);
      setFocus(false);
      router.push(`/dealer/inventory${term ? `?q=${encodeURIComponent(term)}` : ''}`);
      // the Inventory page may already be open: tell it about the new search
      setTimeout(() => window.dispatchEvent(new Event('dealer-search')), 50);
    },
    [router],
  );

  const run = async (raw?: string) => {
    const t = (raw ?? text).trim();
    if (!t) {
      inputRef.current?.focus();
      return;
    }
    if (raw !== undefined) setText(raw);
    setError('');
    setPlan(null);
    setFocus(false);
    const page = namedPage(t, pages);
    if (page) {
      openPage(t, { href: page.href, label: `Open ${page.label}` }, `Opening ${page.label}.`);
      return;
    }
    const search = looksLikeSearch(t);
    if (!enabled || (search && surelyVehicle(t))) {
      searchInventory(t);
      return;
    }
    setBusy(true);
    try {
      // a few words: a vehicle when the inventory has it, anything else is for the AI
      if (search && (await api<{ total?: number }>(`/dealer/vehicles?q=${encodeURIComponent(t)}&pageSize=1`).catch(() => null))?.total) {
        searchInventory(t);
        return;
      }
      const r = await aiApi<Plan>('command', { text: t, pages, screen: screenNow() });
      if (r.intent === 'search') {
        searchInventory(r.search || t);
        return;
      }
      if (r.intent === 'navigate' && r.link) {
        openPage(t, r.link, r.reply || 'Opening…');
        return;
      }
      // it was done straight away
      if (r.intent === 'action' && r.executed) {
        setText('');
        finished(r);
        // problems or notes next to what was done: keep the card open to show them
        if (r.errors.length || (r.notes || []).length) {
          setPlan(r);
          setPlanText(t);
        }
        return;
      }
      setPlan(r);
      setPlanText(t);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /** they asked for a page. With changes that are not saved it waits for a click */
  const openPage = (t: string, link: { href: string; label: string }, msg: string) => {
    if (unsaved()) {
      setPlan({ intent: 'cannot', reply: 'You have changes on this page that are not saved yet. Save them first, or open the page anyway.', search: '', car_ids: [], cars: [], actions: [], changes: [], errors: [], link });
      setPlanText(t);
      return;
    }
    toast.ok(msg);
    setText('');
    setPlan(null);
    router.push(link.href);
  };

  /** after a change: "Done — …" with Undo / View, and the page showing that data reloads it */
  const finished = (a: Result) => {
    if (a.changes.length) {
      const msg = a.summary || `${a.changes.length} change${a.changes.length > 1 ? 's' : ''} saved`;
      const at = Date.now();
      setDone({ msg, undo: !!a.undo, link: a.link || null, at });
      setTimeout(() => setDone((u) => (u?.at === at ? null : u)), 20000);
    }
    refreshPortal(a.areas || []);
  };
  const refreshPortal = (areas: string[]) => {
    if (!areas.length) return;
    window.dispatchEvent(new CustomEvent('portal-data-changed', { detail: { areas } }));
    if (areas.includes('inventory')) window.dispatchEvent(new Event('inventory-changed'));
    if (areas.includes('facebook')) window.dispatchEvent(new Event('fb-activity')); // the Marketplace progress bar
  };

  const confirm = async () => {
    if (!plan) return;
    setApplying(true);
    try {
      const a = await aiApi<Result>('command/apply', plan.planId ? { planId: plan.planId } : { actions: plan.actions });
      setPlan(null);
      setText('');
      finished(a);
      if (a.errors.length) toast.error(a.errors.join(' '));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setApplying(false);
    }
  };

  const doUndo = async () => {
    try {
      const r = await aiApi<{ undone: number; errors: string[]; areas?: string[] }>('command/undo', {});
      setDone(null);
      toast.ok(r.undone === 1 ? 'Undone — it is back as it was.' : `Undone — ${r.undone} changes are back as they were.`);
      if (r.errors.length) toast.error(r.errors.join(' '));
      refreshPortal(r.areas || ['inventory']);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <div ref={boxRef} className="relative min-w-0 max-w-[720px] flex-[1_1_320px]">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
        autoComplete="off"
        className="flex min-h-[44px] items-center gap-2 rounded-[10px] border border-[#E5E9F0] bg-[#F4F6FA] pl-3 pr-1.5 text-[#526077] focus-within:border-[#8B5CF6] focus-within:bg-white focus-within:shadow-[0_0_0_3px_rgba(139,92,246,0.15)]"
      >
        {enabled ? <Sparkles className="h-[18px] w-[18px] shrink-0 text-[#7C3AED]" /> : <Search className="h-[18px] w-[18px] shrink-0" />}
        <label htmlFor="dealer-search" className="sr-only">
          Tell the portal what to do, or search your vehicles
        </label>
        <input
          id="dealer-search"
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onFocus={() => setFocus(true)}
          placeholder={enabled ? 'Ask me anything...' : 'Search vehicles by make, model, VIN or stock number…'}
          className="min-w-0 flex-1 border-0 bg-transparent text-sm text-[#0F172A] outline-none placeholder:text-[#64748B]"
        />
        {enabled && <VoiceButton onText={(t) => setText((x) => `${x.trim() ? `${x.trim()} ` : ''}${t}`.trim())} onError={(m) => toast.error(m)} onDone={() => inputRef.current?.focus()} />}
        <span className="hidden rounded-[5px] border border-[#CBD5E1] px-1.5 py-0.5 text-[11px] font-semibold text-[#526077] xl:inline">Ctrl K</span>
        <button
          type="submit"
          disabled={busy}
          className="inline-flex h-8 min-w-[52px] items-center justify-center rounded-lg bg-[#7C3AED] px-3 text-[13px] font-semibold text-white hover:bg-[#6D28D9] disabled:opacity-70"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Go'}
        </button>
      </form>

      {/* examples */}
      {enabled && focus && !text && !plan && !busy && (
        <div className="absolute left-0 right-0 top-[calc(100%+6px)] z-50 rounded-xl border border-[#E5E9F0] bg-white p-2.5 shadow-[0_12px_32px_rgba(15,23,42,0.14)] sm:p-3">
          <div className="mb-1.5 text-xs font-semibold uppercase tracking-[0.06em] text-[#64748B] sm:mb-2">Try saying</div>
          <div className="flex flex-wrap gap-1.5 sm:gap-2">
            {/* phones show only the first 2 suggestions (keeps the dropdown above the VIN section); all of them from sm up */}
            {EXAMPLES.map((x, i) => (
              <button
                key={x}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void run(x)}
                className={`${i >= 2 ? 'hidden sm:inline-flex' : 'inline-flex'} rounded-full border border-[#E9E3FF] bg-[#F7F5FF] px-3 py-1.5 text-left text-[12.5px] font-medium text-[#5B3FD6] hover:bg-[#EFEAFF]`}
              >
                {x}
              </button>
            ))}
          </div>
        </div>
      )}

      {busy && (
        <div className="absolute left-0 right-0 top-[calc(100%+6px)] z-50 flex items-center gap-2 rounded-xl border border-[#E9E3FF] bg-[#F7F5FF] px-4 py-3 text-sm font-medium text-[#5B3FD6] shadow-lg">
          <Loader2 className="h-4 w-4 animate-spin" /> On it…
        </div>
      )}

      {error && (
        <div className="absolute left-0 right-0 top-[calc(100%+6px)] z-50 flex items-start gap-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-sm text-[#7F1D1D] shadow-lg">
          <span className="flex-1">{error}</span>
          <button type="button" onClick={() => setError('')} aria-label="Close" className="text-[#B91C1C]">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {plan && (
        <div className="absolute left-0 top-[calc(100%+6px)] z-50 w-[min(760px,calc(100vw-2rem))] rounded-xl border border-[#E5E9F0] bg-white shadow-[0_16px_40px_rgba(15,23,42,0.18)]">
          <div className="flex max-h-[70vh] flex-col gap-3 overflow-y-auto p-4">
            <div className="flex items-start gap-2.5">
              <Sparkles className="mt-0.5 h-[18px] w-[18px] shrink-0 text-[#7C3AED]" />
              <div className="flex-1 text-sm font-semibold text-[#0F172A]">
                {plan.intent === 'action' && !plan.executed && !plan.changes.length && plan.errors.length ? 'I couldn’t do that.' : plan.reply}
              </div>
              <button type="button" onClick={() => setPlan(null)} aria-label="Close" className="text-[#64748B] hover:text-[#0F172A]">
                <X className="h-4 w-4" />
              </button>
            </div>
            {plan.executed && plan.changes.length > 0 && (
              <div className="flex items-start gap-2 rounded-[10px] border border-[#BBE5CB] bg-[#E8F7EE] px-3 py-2 text-[13px] text-[#14532D]">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#15803D]" />
                <span>
                  <b>Done — {plan.summary}.</b> {plan.changes.length > 1 && plan.changes.map((c) => `${c.target || c.car}: ${c.after}`).join(' · ')}
                </span>
              </div>
            )}
            {(plan.notes || []).length > 0 && (
              <div className="rounded-[10px] border border-[#DBEAFE] bg-[#EFF6FF] px-3 py-2 text-[13px] text-[#1E3A8A]">
                {(plan.notes || []).map((n, i) => (
                  <div key={i}>{n}</div>
                ))}
              </div>
            )}
            {plan.errors.length > 0 && (
              <div className="rounded-[10px] border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[13px] text-[#78350F]">
                {plan.errors.map((e, i) => (
                  <div key={i}>⚠ {e}</div>
                ))}
              </div>
            )}

            {plan.intent === 'action' && !plan.executed && plan.changes.length > 0 && (
              <>
                <div className="overflow-x-auto rounded-[10px] border border-[#E5E9F0]">
                  <table className="w-full text-[13px]">
                    <thead className="bg-[#F8FAFC] text-left text-[11.5px] uppercase tracking-[0.04em] text-[#526077]">
                      <tr>
                        <th className="px-3 py-2">{plan.changes.every((c) => !c.kind || c.kind === 'vehicle' || c.kind === 'facebook') ? 'Car' : 'Item'}</th>
                        <th className="px-3 py-2">Change</th>
                        <th className="px-3 py-2">Now</th>
                        <th className="px-3 py-2">After</th>
                      </tr>
                    </thead>
                    <tbody>
                      {plan.changes.map((c) => (
                        <tr key={`${c.kind || 'vehicle'}:${c.id}`} className="border-t border-[#EEF1F6]">
                          <td className="px-3 py-2">
                            <b className="text-[#0F172A]">{c.target || c.car}</b>
                            {(c.sub || c.stock) && <div className="text-xs text-[#64748B]">{c.sub || c.stock}</div>}
                          </td>
                          <td className="px-3 py-2 text-[#334155]">{c.what}</td>
                          <td className="px-3 py-2 text-[#64748B]">{c.before}</td>
                          <td className={cx('px-3 py-2 font-bold', c.destructive ? 'text-[#B91C1C]' : 'text-[#15803D]')}>{c.after}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {plan.confirmReason && (
                  <div className="flex items-start gap-2 rounded-[10px] border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-[13px] text-[#7F1D1D]">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#DC2626]" />
                    <span>
                      <b>Please confirm.</b> {plan.confirmReason}
                    </span>
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={applying}
                    onClick={() => void confirm()}
                    autoFocus
                    className={cx(
                      'inline-flex min-h-[38px] items-center gap-2 rounded-lg px-4 text-sm font-semibold text-white disabled:opacity-70',
                      plan.changes.some((c) => c.destructive) ? 'bg-[#DC2626] hover:bg-[#B91C1C]' : 'bg-[#2563EB] hover:bg-[#1D4ED8]',
                    )}
                  >
                    {applying ? <Loader2 className="h-4 w-4 animate-spin" /> : plan.changes.some((c) => c.destructive) ? <Trash2 className="h-4 w-4" /> : <Check className="h-4 w-4" />}
                    {plan.changes.some((c) => c.destructive)
                      ? `Yes, delete${plan.changes.length > 1 ? ` ${plan.changes.length} items` : ''}`
                      : `Confirm${plan.changes.length > 1 ? ` ${plan.changes.length} changes` : ''}`}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPlan(null);
                      toast.ok('Canceled. Nothing changed.');
                    }}
                    className="inline-flex min-h-[38px] items-center rounded-lg border border-[#CBD5E1] bg-white px-4 text-sm font-semibold text-[#0F172A] hover:bg-[#F8FAFC]"
                  >
                    Cancel
                  </button>
                  <span className="text-xs text-[#64748B]">
                    {plan.changes.some((c) => c.destructive) ? 'Deleting cannot be undone.' : 'Nothing changes until you confirm. You can undo afterwards.'}
                  </span>
                </div>
              </>
            )}
            {plan.intent === 'action' && !plan.changes.length && !plan.errors.length && !(plan.notes || []).length && (
              <span className="text-[13px] text-[#64748B]">Nothing needs changing: it’s already like that.</span>
            )}
            {plan.executed && plan.link && (
              <Link href={plan.link.href} onClick={() => setPlan(null)} className="text-[13px] font-semibold text-[#1D4ED8] hover:underline">
                {plan.link.label} →
              </Link>
            )}

            {plan.intent === 'cannot' && (plan.control || plan.link) && (
              <div className="flex flex-wrap gap-2">
                {plan.control && (
                  <button
                    type="button"
                    onClick={() => {
                      const label = plan.control || '';
                      setPlan(null);
                      if (!pointTo(label)) toast.error(`“${label}” is not on this page anymore.`);
                    }}
                    className="inline-flex min-h-[36px] items-center rounded-lg bg-[#7C3AED] px-3.5 text-[13px] font-semibold text-white hover:bg-[#6D28D9]"
                  >
                    Show me “{plan.control}”
                  </button>
                )}
                {plan.link && (
                  <Link
                    href={plan.link.href}
                    onClick={() => setPlan(null)}
                    className="inline-flex min-h-[36px] items-center rounded-lg border border-[#CBD5E1] bg-white px-3.5 text-[13px] font-semibold text-[#0F172A] hover:bg-[#F8FAFC]"
                  >
                    {plan.link.label}
                  </Link>
                )}
              </div>
            )}

            {(plan.intent === 'question' || plan.intent === 'unclear') && plan.cars.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {plan.cars.slice(0, 24).map((c) => (
                  <Link
                    key={c.id}
                    href={`/dealer/inventory/${c.id}`}
                    onClick={() => setPlan(null)}
                    className="rounded-full bg-[#EAF1FF] px-2.5 py-1 text-[12.5px] font-semibold text-[#1D4ED8] hover:bg-[#DBE7FE]"
                    title={[c.ext, money(c.price), `${c.photos} photos`].filter(Boolean).join(' · ')}
                  >
                    {c.name}
                    {c.stock ? ` · ${c.stock}` : ''}
                  </Link>
                ))}
                {plan.cars.length > 24 && <span className="text-xs text-[#64748B]">+{plan.cars.length - 24} more</span>}
              </div>
            )}
            {plan.intent === 'unclear' && plan.cars.length > 0 && <span className="text-[13px] text-[#64748B]">Try being more specific, e.g. add the year, color or stock number.</span>}
            {(plan.intent === 'question' || plan.intent === 'unclear') && (
              <div>
                <button type="button" onClick={() => searchInventory(plan.search || planText)} className="text-[13px] font-semibold text-[#1D4ED8] hover:underline">
                  Search the inventory for “{plan.search || planText}” →
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {done && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 left-1/2 z-[110] flex max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-wrap items-center gap-x-4 gap-y-1 rounded-xl bg-[#0F172A] px-4 py-3 text-sm text-white shadow-[0_10px_30px_rgba(15,23,42,0.3)]"
        >
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-[#4ADE80]" />
            <span>
              <b>Done</b> — {done.msg}
            </span>
          </span>
          {done.undo && (
            <button type="button" onClick={() => void doUndo()} className="font-bold text-[#93C5FD] hover:underline">
              Undo
            </button>
          )}
          {done.link && (
            <Link href={done.link.href} onClick={() => setDone(null)} className="font-bold text-[#93C5FD] hover:underline">
              {done.link.label}
            </Link>
          )}
          <button type="button" onClick={() => setDone(null)} aria-label="Close" className="text-[#94A3B8]">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Voice like a WhatsApp voice note: tap to start, tap again to stop. The words appear in the box first;
 * nothing runs until the dealer presses Go. Chrome / Edge / Safari use the browser's own speech recognition
 * (free, instant); other browsers record the voice and the AI turns it into words.
 */
export function VoiceButton({ onText, onError, onDone }: { onText: (t: string) => void; onError: (m: string) => void; onDone?: () => void }) {
  const [state, setState] = useState<'idle' | 'rec' | 'busy'>('idle');
  const [secs, setSecs] = useState(0);
  const rec = useRef<any>(null);
  const media = useRef<MediaRecorder | null>(null);
  const on = useRef(false);
  const useServer = useRef(false);
  const committed = useRef('');

  useEffect(() => {
    if (state !== 'rec') return;
    setSecs(0);
    const t0 = Date.now();
    const i = setInterval(() => setSecs(Math.floor((Date.now() - t0) / 1000)), 500);
    return () => clearInterval(i);
  }, [state]);

  const finish = () => {
    on.current = false;
    setState('idle');
    onDone?.();
  };

  const startBrowser = (SR: any) => {
    committed.current = '';
    const r = new SR();
    r.lang = 'en-US';
    r.continuous = true;
    r.interimResults = false;
    r.onresult = (e: any) => {
      for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) onText(String(e.results[i][0].transcript).trim());
    };
    r.onerror = (e: any) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        on.current = false;
        onError('Allow microphone access to use voice.');
      } else if (e.error === 'network') {
        on.current = false;
        useServer.current = true;
        onError("Browser voice isn't available here. Tap the microphone again to record instead.");
      }
    };
    // keep listening through pauses until the dealer taps stop
    r.onend = () => {
      if (on.current) {
        try {
          r.start();
        } catch {
          finish();
        }
      } else finish();
    };
    rec.current = r;
    on.current = true;
    r.start();
    setState('rec');
  };

  const startRecorder = async () => {
    if (!navigator.mediaDevices || !(window as any).MediaRecorder) {
      onError("Voice isn't supported in this browser. Please type instead.");
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      onError('Allow microphone access to use voice.');
      return;
    }
    const chunks: Blob[] = [];
    const m = new MediaRecorder(stream);
    m.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    m.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      setState('busy');
      try {
        const wav = await extractAudio(new Blob(chunks, { type: m.mimeType }), 60);
        if (!wav || !wav.data) throw new Error(wav?.silent ? 'No voice was heard. Please try again.' : "Couldn't read the recording. Please type instead.");
        const r = await aiApi<{ text: string }>('transcribe', { audio: wav.data });
        if (r.text) onText(r.text);
      } catch (e) {
        onError((e as Error).message);
      }
      finish();
    };
    media.current = m;
    on.current = true;
    m.start();
    setState('rec');
  };

  const click = () => {
    if (state === 'rec') {
      on.current = false;
      if (rec.current) {
        rec.current.stop();
        rec.current = null;
      } else if (media.current?.state === 'recording') media.current.stop();
      else finish();
      return;
    }
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (SR && !useServer.current) startBrowser(SR);
    else void startRecorder();
  };

  return (
    <>
      {state === 'rec' && (
        <span className="hidden items-center gap-1.5 whitespace-nowrap text-xs font-semibold text-[#B91C1C] sm:inline-flex">
          <i className="h-2 w-2 animate-pulse rounded-full bg-[#DC2626]" />
          {Math.floor(secs / 60)}:{String(secs % 60).padStart(2, '0')}
        </span>
      )}
      <button
        type="button"
        onClick={click}
        disabled={state === 'busy'}
        title={state === 'rec' ? 'Tap to stop' : 'Tap to speak. Tap again to stop.'}
        aria-label={state === 'rec' ? 'Stop recording' : 'Speak instead of typing'}
        className={cx(
          'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition',
          state === 'rec' ? 'bg-[#FEE2E2] text-[#B91C1C]' : 'text-[#526077] hover:bg-[#EEF1F6] hover:text-[#0F172A]',
        )}
      >
        {state === 'busy' ? <Loader2 className="h-4 w-4 animate-spin" /> : state === 'rec' ? <Square className="h-3.5 w-3.5 fill-current" /> : <Mic className="h-[18px] w-[18px]" />}
      </button>
    </>
  );
}
