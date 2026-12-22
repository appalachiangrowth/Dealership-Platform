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
export type RefreshVehicle = { id: string; title: string; listing: RefreshListing; queued: boolean; refreshing?: boolean };
export type RefreshCheck = { scanning: boolean; lastScanAt: string | null; scanError: string; nextManualScanAt: string | null };
export type RefreshApproval = { id: string; action: string };

export const needsApproval = (v: RefreshVehicle) => APPROVE.includes(v.listing.refreshActionType || '');

/** why the row's Refresh button is grey ('' = blue: Facebook offers a refresh) */
export function refreshOff(v: RefreshVehicle): string {
  const l = v.listing;
  if (v.refreshing) return 'Waiting in the queue';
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

/** when Facebook was last checked for refreshes, and "Check now" */
export function RefreshCheckLine({ check, paused, busy, onCheck }: { check: RefreshCheck; paused: boolean; busy: boolean; onCheck: () => void }) {
  const wait = check.nextManualScanAt ? Math.ceil((new Date(check.nextManualScanAt).getTime() - Date.now()) / 60_000) : 0;
  return (
    <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1 border-b border-slate-100 px-5 py-2 text-xs text-slate-500">
      {!!check.scanError && !check.scanning && <span className="text-red-600">Last check did not finish: {check.scanError}</span>}
      <span>{check.scanning ? 'Checking your listings on Facebook…' : check.lastScanAt ? `Listings checked ${ago(check.lastScanAt)}` : 'Listings not checked yet'}</span>
      {!check.scanning && (
        <button
          type="button"
          onClick={onCheck}
          disabled={busy || paused || wait > 0}
          title={wait > 0 ? `You can check again in ${wait} minute${wait === 1 ? '' : 's'}` : ''}
          className="font-semibold text-blue-700 hover:underline disabled:cursor-not-allowed disabled:text-slate-400 disabled:no-underline"
        >
          Check now
        </button>
      )}
    </div>
  );
}

/**
 * Approval of Delete & Relist / Relist. One vehicle: approve or cancel. Refresh All: the renewals go anyway, each
 * relist only when its box is ticked (none is ticked at the start).
 */
export function RefreshApprovalModal({ vehicles, all, busy, onClose, onConfirm }: { vehicles: RefreshVehicle[]; all: boolean; busy: boolean; onClose: () => void; onConfirm: (approved: RefreshApproval[]) => void }) {
  const relists = vehicles.filter(needsApproval);
  const renewals = vehicles.length - relists.length;
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const action = (v: RefreshVehicle) => ACTION_NAME[v.listing.refreshActionType || ''] || '';
  const chosen = all ? relists.filter((v) => ticked.has(v.id)) : relists;
  const total = renewals + chosen.length;
  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={all ? 'Refresh all listings' : `Approve ${action(relists[0])}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={busy} disabled={!total} onClick={() => onConfirm(chosen.map((v) => ({ id: v.id, action: v.listing.refreshActionType || '' })))}>
            {all ? `Refresh ${total} listing${total === 1 ? '' : 's'}` : `Approve ${action(relists[0])}`}
          </Button>
        </>
      }
    >
      {all ? (
        <div className="space-y-3">
          {renewals > 0 && (
            <p>
              {renewals} listing{renewals === 1 ? ' is' : 's are'} renewed automatically.
            </p>
          )}
          <p>
            For {relists.length === 1 ? 'this vehicle' : `these ${relists.length} vehicles`} Facebook replaces the old listing with a new one. Tick the ones you approve.
          </p>
          <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
            {relists.map((v) => (
              <li key={v.id}>
                <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={ticked.has(v.id)}
                    onChange={() =>
                      setTicked((x) => {
                        const n = new Set(x);
                        if (!n.delete(v.id)) n.add(v.id);
                        return n;
                      })
                    }
                    className="h-4 w-4 accent-blue-700"
                  />
                  <span className="min-w-0 flex-1 truncate font-semibold text-slate-900">{v.title}</span>
                  <Badge color="amber">{action(v)}</Badge>
                </label>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <div className="space-y-2">
          <p className="font-semibold text-slate-900">{relists[0].title}</p>
          <p>Facebook offers {action(relists[0])} for this vehicle. Approve to proceed?</p>
          <p>The old listing is replaced with a new one, so its link changes.</p>
        </div>
      )}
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
