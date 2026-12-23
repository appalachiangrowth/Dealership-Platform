'use client';

import { useState } from 'react';
import { AlertTriangle, ExternalLink, RefreshCw } from 'lucide-react';
import { ago } from '@/lib/format';
import { Badge, Button, Modal, cx } from '@/components/ui';
import { safeHttps } from '@/components/fb/FbSafety';

/**
 * Refresh of Marketplace listings through Facebook's own buttons. The server reads "Your listings" in the background
 * and saves which of the four actions Facebook offers; Renew runs at once, Delete & Relist / Relist only after the
 * dealer approved it here (the server checks that again).
 */

/** listing states with a listing on Facebook: the Refresh button takes the place of Post */
export const ON_FACEBOOK = ['published', 'in_review', 'needs_attention', 'unconfirmed'];
const APPROVE = ['delete_and_relist', 'relist'];
const ACTION_NAME: Record<string, string> = { renew: 'Renew', renew_again: 'Renew Again', delete_and_relist: 'Delete & Relist', relist: 'Relist' };
const ISSUE_NAME: Record<string, string> = { needs_attention: 'Needs attention', flagged: 'Flagged', duplicate: 'Duplicate' };

export type RefreshListing = {
  status: string; url: string; error: string; mine: boolean; retryAfter: string | null;
  refreshEligible: boolean; refreshActionType: string | null; lastRefreshedAt: string | null; fbIssue: string; fbIssueText: string; refreshError: string;
};
export type RefreshVehicle = { id: string; title: string; listing: RefreshListing; queued: boolean; refreshing?: boolean; refreshHeld?: boolean };
/** the daily refresh limit: places left now, and refreshes waiting for a later day */
export type RefreshPace = { dailyLimit: number; leftToday: number; waiting: number; nextAt: string | null };
export type RefreshCheck = { scanning: boolean; lastScanAt: string | null; scanError: string };
export type RefreshApproval = { id: string; action: string };

export const needsApproval = (v: RefreshVehicle) => APPROVE.includes(v.listing.refreshActionType || '');

/** why the row's Refresh button is grey ('' = blue: Facebook offers a refresh) */
export function refreshOff(v: RefreshVehicle): string {
  const l = v.listing;
  if (v.refreshing) return 'Waiting in the queue';
  if (v.refreshHeld) return 'Queued for a later day';
  if (v.queued) return 'This vehicle is in the Facebook queue';
  if (!l.mine) return "Posted with another team member's Facebook login";
  if (!l.refreshEligible) return 'Facebook does not offer a refresh for this listing yet';
  if (needsApproval(v) && l.retryAfter) return 'Facebook flagged this car. It can be relisted after the 48-hour wait';
  return '';
}

/** what is wrong with a listing on Facebook (null = nothing) */
export function listingIssue(v: RefreshVehicle): { label: string; text: string } | null {
  const l = v.listing;
  if (!ON_FACEBOOK.includes(l.status)) return null;
  if (l.fbIssue) return { label: ISSUE_NAME[l.fbIssue] || 'Needs attention', text: l.fbIssueText || 'Facebook shows a warning on this listing.' };
  if (l.status === 'needs_attention') return { label: /similar|duplicate/i.test(l.error) ? 'Duplicate' : 'Needs attention', text: l.error || 'Open it on Facebook to see why.' };
  if (l.refreshError) return { label: 'Refresh failed', text: l.refreshError };
  if (l.error) return { label: l.status === 'unconfirmed' ? 'Unconfirmed' : 'Error', text: l.error };
  return null;
}

/** every posted listing with a problem, above the table */
export function RefreshIssues({ vehicles }: { vehicles: RefreshVehicle[] }) {
  const [all, setAll] = useState(false);
  const items = vehicles.flatMap((v) => {
    const issue = listingIssue(v);
    return issue ? [{ v, issue }] : [];
  });
  if (!items.length) return null;
  return (
    <section role="alert" className="border-b border-red-200 bg-red-50 px-5 py-3">
      <h3 className="flex items-center gap-2 text-sm font-bold text-red-900">
        <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
        {items.length} listing{items.length === 1 ? ' needs' : 's need'} attention on Facebook
      </h3>
      <ul className="mt-2 space-y-1.5">
        {(all ? items : items.slice(0, 3)).map(({ v, issue }) => (
          <li key={v.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slate-700">
            <Badge color="red">{issue.label}</Badge>
            <span className="font-semibold text-slate-900">{v.title || 'Untitled vehicle'}</span>
            <span className="min-w-0">{issue.text}</span>
            {!!safeHttps(v.listing.url) && (
              <a href={safeHttps(v.listing.url)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-semibold text-blue-700 hover:underline">
                View <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </li>
        ))}
      </ul>
      {items.length > 3 && (
        <button type="button" onClick={() => setAll(!all)} className="mt-2 text-sm font-semibold text-red-800 hover:underline">
          {all ? 'Show less' : `Show all ${items.length}`}
        </button>
      )}
    </section>
  );
}

/** when Facebook was last checked for refreshes (a check by hand is started in Platform Admin) */
export function RefreshCheckLine({ check }: { check: RefreshCheck }) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1 border-b border-slate-100 px-5 py-2 text-xs text-slate-500">
      {!!check.scanError && !check.scanning && <span className="text-red-600">Last check did not finish: {check.scanError}</span>}
      <span>{check.scanning ? 'Checking your listings on Facebook…' : check.lastScanAt ? `Listings checked ${ago(check.lastScanAt)}` : 'Listings not checked yet'}</span>
    </div>
  );
}

/** refreshes waiting for a later day, with a way out */
export function RefreshWaiting({ pace, busy, onCancel }: { pace: RefreshPace; busy: boolean; onCancel: () => void }) {
  if (!pace.waiting) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-blue-200 bg-blue-50 px-5 py-2.5 text-sm text-blue-900">
      <span className="min-w-0 flex-1">
        {pace.waiting} car{pace.waiting === 1 ? ' is' : 's are'} waiting to be refreshed, up to {pace.dailyLimit} per day.
        {pace.nextAt && ` Next one: ${new Date(pace.nextAt).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}.`}
      </span>
      <Button size="sm" variant="secondary" loading={busy} onClick={onCancel}>
        Cancel refreshes
      </Button>
    </div>
  );
}

/** "20 cars will be queued: 5 will refresh today (2 minutes apart), and the remaining 15 …" */
export function paceText(total: number, pace: RefreshPace, warmingUp: boolean): string {
  const cars = (n: number) => `${n} car${n === 1 ? '' : 's'}`;
  const gap = warmingUp ? 'about 15 minutes apart, because posting was resumed early' : '2 minutes apart';
  const today = Math.min(total, pace.leftToday);
  const later = total - today;
  if (!later) return `${cars(total)} will be refreshed today${total > 1 ? ` (${gap})` : ''}.`;
  const batches = later > pace.dailyLimit ? `in batches of ${pace.dailyLimit} per day` : 'on the next day';
  if (!today) return `${cars(total)} will be queued. Today's refreshes are already used or taken, so ${total === 1 ? 'it' : 'they'} will run automatically ${pace.waiting ? `after the ${cars(pace.waiting)} already waiting, up to ${pace.dailyLimit} per day` : batches}.`;
  return `${cars(total)} will be queued: ${today} will refresh today${today > 1 ? ` (${gap})` : ''}, and the remaining ${later} will run automatically ${batches}.`;
}

/** the approvals the server needs: each Delete & Relist / Relist by vehicle and exactly the action shown to the dealer */
const approvalsOf = (vehicles: RefreshVehicle[]): RefreshApproval[] =>
  vehicles.filter(needsApproval).map((v) => ({ id: v.id, action: v.listing.refreshActionType || '' }));

type ConfirmProps = { busy: boolean; onClose: () => void; onConfirm: (approved: RefreshApproval[]) => void };

/** one vehicle: Delete & Relist / Relist runs only after this approval */
export function RefreshApprovalModal({ vehicle, busy, onClose, onConfirm }: ConfirmProps & { vehicle: RefreshVehicle }) {
  const action = ACTION_NAME[vehicle.listing.refreshActionType || ''] || '';
  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={`Approve ${action}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={busy} onClick={() => onConfirm(approvalsOf([vehicle]))}>
            Approve {action}
          </Button>
        </>
      }
    >
      <div className="space-y-2">
        <p className="font-semibold text-slate-900">{vehicle.title}</p>
        <p>Facebook offers {action} for this vehicle. Approve to proceed?</p>
        <p>The old listing is replaced with a new one, so its link changes.</p>
      </div>
    </Modal>
  );
}

/** Refresh All: one confirmation for every eligible listing; confirming also approves the relists counted here */
export function RefreshAllModal({ vehicles, pace, warmingUp, busy, onClose, onConfirm }: ConfirmProps & { vehicles: RefreshVehicle[]; pace: RefreshPace; warmingUp: boolean }) {
  const relists = vehicles.filter(needsApproval);
  const renewals = vehicles.length - relists.length;
  const relistNames = [...new Set(relists.map((v) => ACTION_NAME[v.listing.refreshActionType || '']))].join(' / ');
  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title="Refresh all listings"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={busy} onClick={() => onConfirm(approvalsOf(vehicles))}>
            Refresh all
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="font-semibold text-slate-900">Are you sure you want to refresh all eligible listings?</p>
        <p>{paceText(vehicles.length, pace, warmingUp)}</p>
        <ul className="list-disc space-y-1 pl-5">
          {renewals > 0 && (
            <li>
              {renewals} listing{renewals === 1 ? '' : 's'} will be renewed.
            </li>
          )}
          {relists.length > 0 && (
            <li>
              {relists.length} listing{relists.length === 1 ? '' : 's'} will be replaced with {relists.length === 1 ? 'a new one' : 'new ones'} ({relistNames}), so {relists.length === 1 ? 'its link changes' : 'their links change'}.
            </li>
          )}
        </ul>
        <p>Refreshes run automatically in the background. You can leave this page. Each car is checked again first, and sold or removed cars are skipped.</p>
      </div>
    </Modal>
  );
}

/** toolbar: every listing Facebook offers a refresh for */
export function RefreshAllButton({ count, paused, busy, onClick }: { count: number; paused: boolean; busy: boolean; onClick: () => void }) {
  return (
    <span title={paused ? 'Refreshing continues after the cooldown' : count ? '' : 'Facebook offers no refresh right now'} className="inline-flex">
      <Button variant={count ? 'primary' : 'secondary'} size="sm" disabled={!count || paused} loading={busy} onClick={onClick}>
        {!busy && <RefreshCw className="h-3.5 w-3.5" />} Refresh All{count ? ` (${count})` : ''}
      </Button>
    </span>
  );
}

/** the row's button: blue as soon as Facebook offers one of its refresh actions, grey otherwise */
export function RefreshButton({ vehicle, paused, busy, onClick }: { vehicle: RefreshVehicle; paused: boolean; busy: boolean; onClick: () => void }) {
  const off = paused ? 'Refreshing continues after the cooldown' : refreshOff(vehicle);
  return (
    <span title={off} className="inline-flex">
      <Button size="sm" variant={off ? 'secondary' : 'primary'} disabled={!!off} loading={busy} onClick={onClick} className={cx(!!off && '!border-slate-200 !bg-slate-200 !text-slate-600')}>
        Refresh
      </Button>
    </span>
  );
}
