'use client';

import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Ban, CheckCircle2, Clock3, Loader2, Monitor, PauseCircle, ShieldCheck, Store, Users } from 'lucide-react';
import { fb, fbLeft, useFb, type FbSafety, type FbState } from '@/lib/facebook';
import { cx } from '../ui';
import { useToast } from '../toast';

/* =====================================================================================================
 *  FB Poster safety (Phase 1): everything the dealer needs to see about the automatic posting —
 *   1. the Safety Pause banner (24 h circuit breaker) with a live countdown and "Resume posting"
 *   2. the live queue bar ("Publishing vehicle 2 of 5", "Next vehicle posts in 04:32")
 *   3. the rolling 24-hour budget: Marketplace X / 5 and Business Pages Y / 5
 *   4. the status badge of every vehicle (MpListingStatus)
 *  Every time comes from the server's clock (serverTime), so a dealer PC with a wrong clock still counts right,
 *  and reopening the page after closing the tab shows the exact time left.
 * ===================================================================================================== */

/** seconds left until `target` (ISO), ticking every second; null when there is no target */
export function useCountdown(target: string | null | undefined, serverTime?: string) {
  // the server's clock minus this computer's, measured when the answer arrived
  const offset = useRef(0);
  useEffect(() => {
    if (serverTime) offset.current = new Date(serverTime).getTime() - Date.now();
  }, [serverTime]);
  const calc = () => (target ? Math.max(0, Math.round((new Date(target).getTime() - (Date.now() + offset.current)) / 1000)) : null);
  const [left, setLeft] = useState<number | null>(calc);
  useEffect(() => {
    setLeft(calc());
    if (!target) return;
    // 1 s ticks only while someone can see them (it is recalculated from the clock when the tab is shown again)
    const t = setInterval(() => {
      if (!document.hidden) setLeft(calc());
    }, 1000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, serverTime]);
  return left;
}

/** 4:32 · 1:04:32 → "04:32" / "01:04:32" (hours always shown with showHours) */
export function clock(sec: number, showHours = false) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const p = (n: number) => String(n).padStart(2, '0');
  return h || showHours ? `${p(h)}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
}

// ───────────────────────────────────────── 1. Cooldown notice ─────────────────────────────────────────

const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;

/**
 * The cooldown in plain words: what Facebook said, where the queue stopped, and whether the dealer has to do anything.
 * "wait" = Facebook slowed things down (limit / try again later): nothing to do, posting restarts by itself.
 * "action" = Facebook wants something from the dealer (confirm it's you, log in again).
 */
export function explainCooldown(safety: FbSafety) {
  const reason = safety.cooldownReason || '';
  const quoted = (reason.match(/"([^"]+)"/) || [])[1] || '';
  const p = safety.cooldownProgress;
  const action = /checkpoint|two-step|verification|logged this account out|password|recover|locked or restricted/i.test(reason);
  const what = /logged this account out|password/i.test(reason)
    ? 'Facebook asked for your Facebook password again.'
    : /checkpoint|two-step|verification|recover/i.test(reason)
      ? 'Facebook asked to confirm it’s you.'
      : /locked or restricted/i.test(reason)
        ? 'Facebook showed a notice about this account.'
        : /flagged \d+ vehicles in a row/i.test(reason)
          ? 'Facebook flagged several cars in a row as similar to other listings.'
          : /failed back to back/i.test(reason)
            ? 'Two posting steps in a row did not go through.'
            : 'Facebook asked us to slow down.';
  const where = p && p.total
    ? p.stoppedIndex
      ? `${p.posted} of ${p.total} car${p.total === 1 ? '' : 's'} ${p.posted === 1 ? 'was' : 'were'} posted, then this came up while posting the ${ordinal(p.stoppedIndex)} car${p.stoppedAt ? ` (${p.stoppedAt})` : ''}.`
      : `${p.posted} of ${p.total} car${p.total === 1 ? '' : 's'} ${p.posted === 1 ? 'was' : 'were'} posted before the cooldown started.`
    : '';
  return { action, what, where, said: quoted };
}

/**
 * Cooldown notice (the 24 h circuit breaker), deliberately calm and short: the account is NOT locked; automatic
 * posting simply takes a break. Shows what happened, where the queue stopped, and the time left.
 */
export function SafetyPauseBanner({
  safety,
  onOpenBrowser,
  onResume,
  resuming,
  compact,
}: {
  safety: FbSafety;
  onOpenBrowser: () => void;
  onResume: () => void;
  resuming?: boolean;
  /** narrow places (the Post to Facebook popup) */
  compact?: boolean;
}) {
  const left = useCountdown(safety.cooldownUntil, safety.serverTime);
  if (!safety.cooldownUntil || left === 0) return null;
  const x = explainCooldown(safety);
  return (
    <section role="status" aria-live="polite" className="rounded-[14px] border border-[#FCD34D] bg-[#FFFBEB] px-5 py-4">
      <div className={cx('flex gap-3', compact ? 'flex-col' : 'flex-col sm:flex-row sm:items-start')}>
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#FEF3C7] text-[#B45309]">
          <Clock3 className="h-[18px] w-[18px]" aria-hidden />
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h2 className="m-0 text-[15px] font-bold text-[#78350F]">Cooldown period active</h2>
            <span className="text-[13px] font-semibold text-[#92400E]">
              Posting resumes in <span className="font-mono tabular-nums">{left === null ? '—' : clock(left, true)}</span>
            </span>
          </div>
          <p className="m-0 text-[13.5px] leading-snug text-[#451A03]">
            {x.what} {x.where}
            {x.said && <span className="text-[#78350F]"> Facebook said: “{x.said}”</span>}
          </p>
          <p className="m-0 text-[13px] leading-snug text-[#78350F]">
            {x.action
              ? 'Your account is not locked. Open Facebook and finish what it asks, then you can resume early — or simply wait for the cooldown to end.'
              : `Your account is not locked. To keep it safe, automatic posting takes a 24-hour break, then the waiting cars are posted by themselves. Nothing else is needed.`}
          </p>
        </div>
        <div className={cx('flex shrink-0 flex-wrap items-center gap-2', !compact && 'sm:flex-col sm:items-stretch')}>
          <button
            type="button"
            onClick={onOpenBrowser}
            className="inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-lg border border-[#FCD34D] bg-white px-3 text-[13px] font-semibold text-[#78350F] transition hover:bg-[#FEF3C7]"
          >
            <Monitor className="h-4 w-4" aria-hidden /> {x.action ? 'Open Facebook' : 'Check Facebook'}
          </button>
          <button
            type="button"
            onClick={onResume}
            disabled={resuming}
            title="Only if you checked Facebook and everything looks fine"
            className="inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-lg px-3 text-[13px] font-semibold text-[#92400E] underline-offset-2 transition hover:underline disabled:opacity-60"
          >
            {resuming ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <CheckCircle2 className="h-4 w-4" aria-hidden />} Resume early
          </button>
        </div>
      </div>
    </section>
  );
}

// ───────────────────────────────────────── 2. Live queue bar ─────────────────────────────────────────

type QueueView = {
  kind: 'mp' | 'page';
  position: number;
  total: number;
  done: number;
  /** the vehicle / Page being posted now ('' while waiting) */
  current: string;
  step: string;
};

/** what is queued or running now, from the live state (Marketplace batch first, then Page posts) */
export function queueView(state: Pick<FbState, 'mp' | 'job' | 'postQueue' | 'safety'> | null): QueueView | null {
  if (!state) return null;
  const b = state.mp?.batch;
  if (b && !b.finishedAt && b.total) {
    const running = b.items.find((it) => it.status === 'running');
    const done = b.done + b.attention + b.failed + b.cancelled;
    return { kind: 'mp', total: b.total, done, position: Math.min(b.total, done + 1), current: running?.name || '', step: running?.step || '' };
  }
  const j = state.job;
  const extra = (state.postQueue || []).reduce((n, q) => n + q.total, 0);
  if ((j && j.status !== 'finished') || extra) {
    const total = (j && j.status !== 'finished' ? j.total : 0) + extra;
    const done = j && j.status !== 'finished' ? j.results.filter((r) => !['waiting', 'running', 'retry'].includes(r.status)).length : 0;
    const cur = j?.results.find((r) => r.status === 'running' || r.status === 'retry');
    return { kind: 'page', total, done, position: Math.min(total, done + 1), current: cur ? cur.name : '', step: cur ? (cur.status === 'retry' ? 'Trying again' : 'Posting') : '' };
  }
  return null;
}

export function LiveQueueBar({ view, safety }: { view: QueueView; safety?: FbSafety | null }) {
  const left = useCountdown(safety?.nextRunAt, safety?.serverTime);
  const waiting = left !== null && left > 0 && !view.current;
  const noun = view.kind === 'mp' ? 'vehicle' : 'post';
  const pct = Math.round((view.done / Math.max(1, view.total)) * 100);
  return (
    <section role="status" aria-live="polite" className="overflow-hidden rounded-[14px] border border-[#BFDBFE] bg-[#EFF6FF]">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 pt-4">
        <span className={cx('flex h-10 w-10 shrink-0 items-center justify-center rounded-full', waiting ? 'bg-[#DBEAFE] text-[#1D4ED8]' : 'bg-[#2563EB] text-white')}>
          {waiting ? <Clock3 className="h-5 w-5" aria-hidden /> : <Loader2 className="h-5 w-5 animate-spin" aria-hidden />}
        </span>
        <div className="min-w-[220px] flex-1">
          <div className="text-[15px] font-bold text-[#0F172A]">
            {view.kind === 'mp' ? 'Publishing vehicle' : 'Publishing post'} {view.position} of {view.total}
          </div>
          <div className="text-[13px] text-[#1E3A8A]">
            {waiting ? (
              <>
                Next {noun} posts in <span className="font-mono text-[15px] font-bold tabular-nums text-[#1D4ED8]">{clock(left!)}</span> — human safety spacing active
              </>
            ) : view.current ? (
              <>
                Now: <span className="font-semibold">{view.current}</span>
                {view.step ? <span className="text-[#475569]"> · {view.step}</span> : null}
              </>
            ) : (
              'Starting the next one…'
            )}
          </div>
        </div>
        <div className="text-right text-[13px] font-semibold text-[#1E3A8A]">
          <span className="text-[18px] font-bold text-[#0F172A]">{view.done}</span> / {view.total} done
        </div>
      </div>
      <div className="px-5 pb-1 pt-3">
        <div className="h-2.5 overflow-hidden rounded-full bg-[#DBEAFE]" role="progressbar" aria-valuemin={0} aria-valuemax={view.total} aria-valuenow={view.done} aria-label="Queue progress">
          <div className="h-full rounded-full bg-[#2563EB] transition-all duration-700" style={{ width: `${Math.max(pct, 3)}%` }} />
        </div>
      </div>
      <p className="m-0 flex items-center gap-2 px-5 pb-3.5 pt-2 text-[12.5px] text-[#334155]">
        <ShieldCheck className="h-4 w-4 shrink-0 text-[#15803D]" aria-hidden />
        You can safely close this tab or shut down your computer — your queue continues running on the server.
      </p>
    </section>
  );
}

// ───────────────────────────────────────── 3. Daily quota meters ─────────────────────────────────────────

/** "next one from 3:40 PM" — when the oldest post of the last 24 hours leaves the window */
function freeAgain(at?: string | null) {
  if (!at) return 'more within 24 hours';
  const d = new Date(at);
  const sameDay = d.toDateString() === new Date().toDateString();
  return `next one from ${d.toLocaleString('en-US', sameDay ? { hour: 'numeric', minute: '2-digit' } : { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`;
}

export function QuotaMeters({ safety }: { safety: FbSafety }) {
  const cards = [
    { key: 'mp', icon: Store, label: 'Marketplace · last 24 h', used: safety.marketplaceUsedToday, queued: safety.marketplaceQueued, limit: safety.marketplaceLimit, unit: 'listings', resetAt: safety.marketplaceResetAt },
    { key: 'page', icon: Users, label: 'Business Pages · last 24 h', used: safety.pagePostsUsedToday, queued: safety.pagePostsQueued, limit: safety.pageLimit, unit: 'posts', resetAt: safety.pageResetAt },
  ];
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {cards.map((c) => {
        const taken = Math.min(c.limit, c.used + c.queued);
        const full = taken >= c.limit;
        // a reached limit is normal (it is the plan for the day), so it is shown calmly, never in red
        const near = false;
        return (
          <div
            key={c.key}
            className={cx(
              'flex items-center gap-4 rounded-[14px] border bg-white px-4 py-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.05)]',
              full ? 'border-[#CBD5E1] bg-[#F8FAFC]' : near ? 'border-[#FCD34D]' : 'border-[#E5E9F0]',
            )}
          >
            <span
              className={cx(
                'flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px]',
                full ? 'bg-[#E2E8F0] text-[#475569]' : near ? 'bg-[#FEF3C7] text-[#92400E]' : 'bg-[#E8F7EE] text-[#15803D]',
              )}
            >
              <c.icon className="h-5 w-5" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[12px] font-semibold uppercase tracking-[0.04em] text-[#526077]">{c.label}</div>
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-[22px] font-bold tabular-nums text-[#0F172A]">
                  {taken} / {c.limit}
                </span>
                <span className="text-[13px] font-medium text-[#526077]">{c.unit} used</span>
              </div>
              <div className="mt-1.5 flex gap-1" aria-hidden>
                {Array.from({ length: c.limit }, (_, i) => (
                  <span
                    key={i}
                    className={cx(
                      'h-1.5 flex-1 rounded-full',
                      i < c.used ? (full ? 'bg-[#64748B]' : 'bg-[#16A34A]') : i < c.used + c.queued ? 'bg-[#93C5FD]' : 'bg-[#E2E8F0]',
                    )}
                  />
                ))}
              </div>
              <div className={cx('mt-1 text-[12px]', full ? 'font-medium text-[#475569]' : 'text-[#64748B]')}>
                {full
                  ? c.queued
                    ? `All ${c.limit} are planned · ${c.queued} waiting in the queue · ${freeAgain(c.resetAt)}`
                    : `All ${c.limit} done for now · ${freeAgain(c.resetAt)}`
                  : c.queued
                    ? `${c.queued} waiting in the queue · ${c.limit - taken} left`
                    : `${c.limit - taken} left`}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ───────────────────────────────────────── 4. Per-vehicle status ─────────────────────────────────────────

type Tone = 'green' | 'blue' | 'indigo' | 'amber' | 'red' | 'slate' | 'violet';
const TONE: Record<Tone, string> = {
  green: 'bg-[#DCFCE7] text-[#166534] ring-[#86EFAC]',
  blue: 'bg-[#DBEAFE] text-[#1E40AF] ring-[#93C5FD]',
  indigo: 'bg-[#E0E7FF] text-[#3730A3] ring-[#A5B4FC]',
  amber: 'bg-[#FEF3C7] text-[#92400E] ring-[#FCD34D]',
  red: 'bg-[#FEE2E2] text-[#991B1B] ring-[#FCA5A5]',
  slate: 'bg-[#F1F5F9] text-[#334155] ring-[#CBD5E1]',
  violet: 'bg-[#EDE9FE] text-[#5B21B6] ring-[#C4B5FD]',
};

export type MpListingLike = { status: string; error?: string; retryAfter?: string | null };

/** the badge + plain-language line for one vehicle's Marketplace state */
export function mpStatusOf(l: MpListingLike, o: { queued?: boolean; queuePosition?: number; working?: boolean } = {}): { tone: Tone; label: string; sub: string; spin?: boolean } {
  const st = o.working ? 'publishing' : o.queued && !['publishing'].includes(l.status) ? 'queued' : l.status;
  switch (st) {
    case 'published':
      return { tone: 'green', label: 'Published', sub: 'Live on Facebook Marketplace' };
    case 'in_review':
      return { tone: 'blue', label: 'In Review', sub: 'Submitted — Facebook standard review in progress' };
    case 'queued':
      return { tone: 'indigo', label: o.queuePosition ? `Queued (#${o.queuePosition})` : 'Queued', sub: 'Waiting in safe queue (~5 min gap)' };
    case 'publishing':
      return { tone: 'blue', label: 'Publishing…', sub: 'Filling in Facebook’s form now', spin: true };
    case 'paused':
      return /being posted/i.test(l.error || '')
        ? { tone: 'amber', label: 'Paused — Cooldown', sub: 'It was being posted when the cooldown started — check Facebook, then post it again if needed' }
        : { tone: 'amber', label: 'Paused — Cooldown', sub: 'Waiting — it is posted by itself after the cooldown' };
    case 'needs_attention': {
      const similar = /similar|duplicate/i.test(l.error || '');
      if (l.retryAfter || similar) {
        return similar
          ? { tone: 'amber', label: 'Similar Listing — Skipped', sub: 'Skipped: Facebook flagged as similar to an existing listing (48h cooldown on this car; other cars continue)' }
          : { tone: 'amber', label: 'Needs Attention — Skipped', sub: 'Skipped: Facebook flagged this listing (48h cooldown on this car; other cars continue)' };
      }
      return { tone: 'red', label: 'Needs attention on Facebook', sub: 'Open it on Facebook to see why' };
    }
    case 'awaiting_publish':
      return { tone: 'amber', label: 'Needs you', sub: 'Finish the form in Live Browser, then press Publish' };
    case 'unconfirmed':
      return { tone: 'amber', label: 'Unconfirmed', sub: 'Published, but the link was not found yet — paste it here' };
    case 'failed':
      return { tone: 'red', label: 'Failed', sub: 'Not posted — see the reason below' };
    case 'sold':
      return { tone: 'violet', label: 'Sold', sub: 'Marked as sold on Facebook' };
    case 'removed':
      return { tone: 'slate', label: 'Removed', sub: 'No longer on Facebook' };
    default:
      return { tone: 'slate', label: 'Not listed', sub: 'Not on Facebook Marketplace yet' };
  }
}

export function MpListingStatus(props: { listing: MpListingLike; queued?: boolean; queuePosition?: number; working?: boolean; compact?: boolean }) {
  const s = mpStatusOf(props.listing, props);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className={cx('inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-[3px] text-[12px] font-bold ring-1 ring-inset', TONE[s.tone])}>
        {s.spin ? (
          <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
        ) : s.label.startsWith('Paused') ? (
          <PauseCircle className="h-3.5 w-3.5" aria-hidden />
        ) : (
          <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden />
        )}
        {s.label}
      </span>
      {!props.compact && <span className="text-[12px] leading-snug text-[#526077]">{s.sub}</span>}
    </div>
  );
}

// ───────────────────────────────────────── everything together (top of FB Poster) ─────────────────────────────────────────

/** banner + queue bar + quota meters, from the shared FB Poster state; used by the FB Poster header */
export function FbSafetyPanel({ placement }: { placement: 'top' | 'status' }) {
  const { state, refresh, setViewOpen } = useFb();
  const toast = useToast();
  const [resuming, setResuming] = useState(false);
  const safety = state?.safety;
  if (!state || !safety) return null;

  if (placement === 'top') {
    const openBrowser = () => {
      setViewOpen(true);
      void fb.post('connect').catch(() => {});
      setTimeout(() => document.getElementById('fb-live-browser')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 150);
    };
    const resume = async () => {
      setResuming(true);
      try {
        await fb.post('resume');
        toast.ok('Posting resumed. The 5-per-day limits and the 5-minute spacing still apply.');
        await refresh();
      } catch (e) {
        toast.error((e as Error).message);
      } finally {
        setResuming(false);
      }
    };
    return <SafetyPauseBanner safety={safety} onOpenBrowser={openBrowser} onResume={resume} resuming={resuming} />;
  }

  const view = queueView(state);
  return (
    <div className="space-y-3">
      {view && <LiveQueueBar view={view} safety={safety} />}
      <QuotaMeters safety={safety} />
    </div>
  );
}

/** why a post button is off (cooldown / daily budget), '' when it may be used — calm, plain words */
export function fbBlockReason(safety: FbSafety | null | undefined, kind: 'mp' | 'page', want = 1): string {
  if (!safety) return '';
  if (safety.cooldownUntil && new Date(safety.cooldownUntil).getTime() > new Date(safety.serverTime).getTime()) {
    const at = new Date(new Date(safety.cooldownUntil).getTime() - new Date(safety.serverTime).getTime() + Date.now());
    return `You are in the cooldown period — posting resumes ${at.toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}.`;
  }
  const left = fbLeft(safety)[kind];
  const limit = kind === 'mp' ? safety.marketplaceLimit : safety.pageLimit;
  if (left <= 0) {
    const at = kind === 'mp' ? safety.marketplaceResetAt : safety.pageResetAt;
    return kind === 'mp'
      ? `All ${limit} Marketplace listings of the last 24 hours are used — ${freeAgain(at)}.`
      : `All ${limit} Page posts of the last 24 hours are used — ${freeAgain(at)}.`;
  }
  if (want > left) return kind === 'mp' ? `${left} Marketplace listing${left === 1 ? '' : 's'} left in the last 24 hours.` : `${left} Page post${left === 1 ? '' : 's'} left in the last 24 hours — untick ${want - left === 1 ? 'a Page' : `${want - left} Pages`}.`;
  return '';
}

// ───────────────────────────────────────── VIN guard layer 2: another dealership has this VIN for sale ─────────────────────────────────────────

export const CROSS_DEALER_ACTIVE_VIN = 'CROSS_DEALER_ACTIVE_VIN';
/** the dealership that has the VIN for sale: name and contact details from its Business details */
export type CrossDealerContact = { name: string; phone: string; email: string };
/** a vehicle that cannot be published: its VIN is for sale at another dealership (hard block, no override) */
export type CrossDealerVin = { id: string; label: string; vin: string; year?: number | null; make?: string; model?: string; dealer?: CrossDealerContact };
/** what POST mp/publish answers */
export type MpPublishResult = {
  queued: number;
  rejected: { id: string; error: string; code?: string }[];
  /** CROSS_DEALER_ACTIVE_VIN: these vehicles were NOT queued (the others of the batch were) */
  code?: string;
  crossDealer?: CrossDealerVin[];
};
/** the rejections worth showing as errors (the cross-dealer ones get their own dialog instead) */
export const publishErrors = (r: MpPublishResult) => r.rejected.filter((x) => x.code !== CROSS_DEALER_ACTIVE_VIN);
export const crossDealerOf = (r: MpPublishResult) => (r.code === CROSS_DEALER_ACTIVE_VIN && r.crossDealer?.length ? r.crossDealer : null);

/** an external link is only rendered when it is a real https:// address (never javascript:, data:, …) */
export function safeHttps(url: string | null | undefined): string {
  const u = String(url || '').trim();
  if (!/^https:\/\//i.test(u)) return '';
  try {
    return new URL(u).protocol === 'https:' ? u : '';
  } catch {
    return '';
  }
}

/**
 * "Vehicle Active at Another Dealership": publishing is blocked (no override) until the other dealership marks the
 * car as SOLD or removes it. Shows that dealership's name and contact details for each blocked vehicle; one button.
 */
export function CrossDealerVinModal({ items, onClose }: { items: CrossDealerVin[] | null; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!items) return;
    closeRef.current?.focus();
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [items, onClose]);
  if (!items) return null;
  const one = items.length === 1 ? items[0] : null;
  const contactOf = (d?: CrossDealerContact) => (d ? [d.phone, d.email].filter(Boolean).join(' / ') : '');
  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-[rgba(15,23,42,0.6)] px-4"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div role="alertdialog" aria-modal="true" aria-labelledby="xvin-h" aria-describedby="xvin-d" className="w-full max-w-[540px] overflow-hidden rounded-2xl bg-white shadow-[0_24px_60px_rgba(15,23,42,0.35)]">
        <div className="flex items-start gap-3 border-b border-[#FECACA] bg-[#FEF2F2] px-5 py-4">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#FEE2E2] text-[#B91C1C]">
            <Ban className="h-5 w-5" aria-hidden />
          </span>
          <div className="min-w-0">
            <h2 id="xvin-h" className="m-0 text-[17px] font-bold text-[#0F172A]">
              Vehicle Active at Another Dealership
            </h2>
            <p id="xvin-d" className="m-0 mt-1 text-[14px] leading-snug text-[#7F1D1D]">
              {one?.dealer ? (
                <>
                  This VIN is currently listed as active by <b>{one.dealer.name}</b>
                  {contactOf(one.dealer) ? ` — ${contactOf(one.dealer)}` : ''}. Please contact them to mark this vehicle as <b>SOLD</b> or remove it before you can
                  publish it on Facebook Marketplace.
                </>
              ) : (
                <>
                  {items.length === 1 ? 'This VIN is' : 'These VINs are'} currently listed as active by another dealership. Please contact them to mark{' '}
                  {items.length === 1 ? 'this vehicle' : 'each vehicle'} as <b>SOLD</b> or remove it before you can publish it on Facebook Marketplace.
                </>
              )}
            </p>
          </div>
        </div>
        <ul className="m-0 max-h-[260px] list-none space-y-2 overflow-y-auto px-5 py-4">
          {items.map((x) => {
            const name = [x.year, x.make, x.model].filter(Boolean).join(' ') || x.label || 'Vehicle';
            const contact = contactOf(x.dealer);
            return (
              <li key={x.id} className="flex flex-col gap-0.5 rounded-lg border border-[#E5E9F0] bg-[#F8FAFC] px-3 py-2.5">
                <span className="text-sm font-semibold text-[#0F172A]">{name}</span>
                <span className="font-mono text-[12px] text-[#526077]">VIN {x.vin}</span>
                {x.dealer && (
                  <span className="mt-1 text-[13px] text-[#334155]">
                    Listed by <b>{x.dealer.name}</b>
                    {x.dealer.phone && (
                      <>
                        {' · '}
                        <a href={`tel:${x.dealer.phone.replace(/[^\d+]/g, '')}`} className="font-semibold text-[#1D4ED8] hover:underline">
                          {x.dealer.phone}
                        </a>
                      </>
                    )}
                    {x.dealer.email && (
                      <>
                        {' · '}
                        <a href={`mailto:${x.dealer.email}`} className="font-semibold text-[#1D4ED8] hover:underline">
                          {x.dealer.email}
                        </a>
                      </>
                    )}
                    {!contact && <span className="text-[#64748B]"> · no contact details on file</span>}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
        <div className="flex justify-end border-t border-[#E5E9F0] bg-[#F8FAFC] px-5 py-3.5">
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            className="inline-flex min-h-[42px] items-center justify-center rounded-lg border border-[#CBD5E1] bg-white px-5 text-sm font-semibold text-[#0F172A] hover:bg-[#F1F5F9]"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
