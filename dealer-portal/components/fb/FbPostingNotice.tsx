'use client';

/**
 * The "don't click on the Facebook screen" notice of FB Poster, one wording everywhere:
 *   before  = next to the Post button · posting = while a post runs · needsYou = Facebook waits for the dealer
 *   waiting = more cars are in line, nothing is being posted right now · done = finished (stays until closed / a new run)
 */
import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Hand, Loader2, X } from 'lucide-react';
import { cx } from '@/components/ui';
import { fbFinished, fbPhase, type FbState } from '@/lib/facebook';

export const DONT_CLICK = 'Don’t click on the Facebook screen until posting is complete.';

const TONE = {
  warn: 'border-[#F59E0B] bg-[#FEF3C7] text-[#78350F]',
  act: 'border-[#DC2626] bg-[#FEE2E2] text-[#7F1D1D]',
  ok: 'border-[#86EFAC] bg-[#ECFDF5] text-[#14532D]',
  info: 'border-[#CBD5E1] bg-[#F1F5F9] text-[#334155]',
};

export function FbNotice({ tone, icon, children, onClose, className }: { tone: keyof typeof TONE; icon?: 'spin'; children: React.ReactNode; onClose?: () => void; className?: string }) {
  const Icon = icon === 'spin' ? Loader2 : tone === 'ok' ? CheckCircle2 : tone === 'act' ? Hand : AlertTriangle;
  return (
    <div role={tone === 'act' ? 'alert' : 'status'} className={cx('flex items-start gap-2 rounded-lg border px-3.5 py-2.5 text-[13px] font-medium leading-snug', TONE[tone], className)}>
      <Icon className={cx('mt-px h-[18px] w-[18px] shrink-0', icon === 'spin' && 'animate-spin')} aria-hidden />
      <span className="min-w-0 flex-1">{children}</span>
      {onClose && (
        <button type="button" onClick={onClose} aria-label="Close this message" className="-my-0.5 rounded p-0.5 opacity-70 hover:opacity-100">
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}

/** the notice that fits the current status; before = also show the reminder while nothing runs */
export function FbPostingNotice({ state, before = false, className }: { state: FbState | null; before?: boolean; className?: string }) {
  const [closed, setClosed] = useState('');
  const phase = fbPhase(state);
  if (phase === 'needsYou')
    return (
      <FbNotice tone="act" className={className}>
        <b>Facebook needs you.</b> Follow the message at the top of the Facebook screen, then click Next and Publish there.
      </FbNotice>
    );
  if (phase === 'posting')
    return (
      <FbNotice tone="warn" icon="spin" className={className}>
        <b>Posting now.</b> {DONT_CLICK}
      </FbNotice>
    );
  if (phase === 'waiting')
    return (
      <FbNotice tone="info" className={className}>
        <b>More posts are waiting.</b> The next one starts by itself. {DONT_CLICK}
      </FbNotice>
    );
  const end = fbFinished(state);
  if (end && end.key !== closed)
    return (
      <FbNotice tone={end.ok ? 'ok' : 'warn'} onClose={() => setClosed(end.key)} className={className}>
        <b>{end.title}</b> {end.text}
      </FbNotice>
    );
  return before ? (
    <FbNotice tone="warn" className={className}>
      <b>Before you post:</b> once posting starts, don’t click on the Facebook screen until it is complete. You can keep using the rest of the portal.
    </FbNotice>
  ) : null;
}
