'use client';

/**
 * "Studio Background" (Photoroom) for the cover photo.
 *  - saved with the vehicle: POST /dealer/vehicles/:id/studio-background (the server swaps the photo itself)
 *  - only uploaded so far:   POST /dealer/media/studio-background (the photo is swapped in the form, saved with it)
 * Blue Motors only. For every other dealership useStudioBackground() returns null and the photo grids stay as they are
 * (the backend refuses them too).
 */
import { useState } from 'react';
import { Copy, ExternalLink, Loader2, Sparkles } from 'lucide-react';
import { api, mediaUrl } from '@/lib/api';
import { brandRun } from '@/lib/branding';
import { useTenant } from './DealerShell';
import { useToast } from './toast';
import { Button, Modal, cx } from './ui';

const STUDIO_BACKGROUND_TENANT = 'blue-motors';

type Mode = 'studio' | 'plain';
type Answer = { ok: true; url: string; original: string; applied: boolean; note?: string } | { ok: false; reason: string };
type Done = Extract<Answer, { ok: true }> & { /** swapped on the server already */ saved: boolean };

const MODES: { id: Mode; label: string; title: string }[] = [
  { id: 'studio', label: 'Showroom', title: 'AI showroom background with a soft shadow' },
  { id: 'plain', label: 'White', title: 'Plain white background' },
];

export type StudioBackground = {
  /** above the photos */
  bar: React.ReactNode;
  /** on the cover photo */
  coverButton: React.ReactNode;
  /** the result (rendered once per page) */
  dialog: React.ReactNode;
};

export function useStudioBackground(o: {
  /** the vehicle this cover photo is saved with; empty = the vehicle, or this photo, is not saved yet */
  vehicleId?: string;
  /** address of the cover photo; empty = no photo, or not uploaded yet */
  cover?: string;
  /** uploads the cover photo when it is only in the browser so far, and gives its address */
  uploadCover?: () => Promise<string>;
  hasPhotos: boolean;
  /** the page is saving: wait */
  disabled?: boolean;
  /** puts the new photo in the form. saved = the server has it already. false = the photo is not in the form anymore */
  onApplied: (from: string, to: string, saved: boolean) => boolean;
  /** puts the original back in the form */
  onRestore: (from: string, to: string) => void;
}): StudioBackground | null {
  const { tenant } = useTenant();
  const toast = useToast();
  const [mode, setMode] = useState<Mode>('studio');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  /** finished picture → the photo it was made from */
  const [originals, setOriginals] = useState<Record<string, string>>({});
  if (tenant?.id !== STUDIO_BACKGROUND_TENANT) return null;

  const ready = o.hasPhotos && !o.disabled;
  const original = o.cover ? originals[o.cover] : undefined;
  const hint = busy
    ? 'Photoroom is working on the cover photo. This can take up to 20 seconds.'
    : 'Changes the background of the cover photo.';

  const run = async () => {
    if (!ready || busy) return;
    setBusy(true);
    try {
      const cover = o.cover || (await o.uploadCover?.());
      if (!cover) return;
      const saved = !!o.vehicleId;
      const r = await api<Answer>(saved ? `/dealer/vehicles/${o.vehicleId}/studio-background` : '/dealer/media/studio-background', { body: { image: cover, mode } });
      if (!r.ok) {
        toast.error(`${r.reason}. The photo was not changed.`);
        return;
      }
      if (r.applied && !o.onApplied(cover, r.url, saved)) {
        setDone({ ...r, saved, applied: false, note: 'The cover photo was changed or removed meanwhile, so the new picture was not used' });
        return;
      }
      if (r.applied) {
        setOriginals((x) => ({ ...x, [r.url]: r.original }));
        if (saved) void brandRun(); // the new cover gets the branding bands again (when photo branding is on)
      }
      setDone({ ...r, saved });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const restore = (from: string, to: string) => {
    o.onRestore(from, to);
    setDone(null);
    toast.ok('The original photo is back. Save the vehicle to keep it.');
  };

  const link = done ? new URL(mediaUrl(done.url), window.location.href).href : '';
  return {
    dialog: (
      <Modal
        open={!!done}
        onClose={() => setDone(null)}
        size="lg"
        title={done?.applied ? 'The cover photo has a new background' : 'Preview: the vehicle keeps its photo'}
        footer={
          <>
            {done?.applied && (
              <Button
                type="button"
                variant="secondary"
                onClick={() => restore(done.url, done.original)}
              >
                Use the original
              </Button>
            )}
            <Button type="button" className="!text-white" onClick={() => setDone(null)}>Done</Button>
          </>
        }
      >
        {done && (
          <div className="space-y-3">
            {!done.applied && done.note && <p className="rounded-lg bg-amber-50 p-3 font-medium text-amber-900">{done.note}.</p>}
            {done.applied && !done.saved && <p className="rounded-lg bg-blue-50 p-3 font-medium text-blue-900">Save the vehicle to keep this photo.</p>}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={mediaUrl(done.url)} alt="With the new background" className="w-full rounded-lg bg-slate-100" />
            <details>
              <summary className="cursor-pointer text-xs font-semibold text-slate-600">Show the original photo</summary>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={mediaUrl(done.original)} alt="Original" className="mt-2 w-full rounded-lg bg-slate-100" />
            </details>
            <div className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2">
              <span className="min-w-0 flex-1 truncate font-mono text-xs" title={link}>{link}</span>
              <button
                type="button"
                title="Copy the address"
                aria-label="Copy the address"
                className="rounded p-1 text-slate-500 hover:bg-slate-100"
                onClick={() => navigator.clipboard.writeText(link).then(() => toast.ok('Copied'), () => toast.error('Could not copy the address.'))}
              >
                <Copy className="h-4 w-4" />
              </button>
              <a href={link} target="_blank" rel="noopener noreferrer" title="Open the photo" aria-label="Open the photo" className="rounded p-1 text-slate-500 hover:bg-slate-100">
                <ExternalLink className="h-4 w-4" />
              </a>
            </div>
          </div>
        )}
      </Modal>
    ),
    bar: !o.hasPhotos ? null : (
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-violet-200 bg-violet-50 px-3 py-2">
        <Button type="button" size="sm" className="!text-white" onClick={() => void run()} disabled={!ready} loading={busy}>
          {!busy && <Sparkles className="h-4 w-4" />} {busy ? 'Working…' : 'Studio Background'}
        </Button>
        <div role="radiogroup" aria-label="Background" className="inline-flex rounded-lg border border-violet-200 bg-white p-0.5">
          {MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={mode === m.id}
              title={m.title}
              disabled={busy}
              onClick={() => setMode(m.id)}
              className={cx('rounded-md px-2.5 py-1 text-xs font-semibold transition disabled:opacity-60', mode === m.id ? 'bg-violet-700 !text-white' : 'text-slate-600 hover:bg-violet-50')}
            >
              {m.label}
            </button>
          ))}
        </div>
        {original && !busy && (
          <button type="button" disabled={o.disabled} onClick={() => restore(o.cover!, original)} className="text-xs font-semibold !text-violet-700 underline disabled:opacity-60">
            Use the original
          </button>
        )}
        <span role="status" className="text-xs text-slate-600">{hint}</span>
      </div>
    ),
    coverButton: ready ? (
      <button
        type="button"
        onClick={() => void run()}
        disabled={busy}
        title={`Studio Background: ${mode === 'studio' ? 'showroom' : 'white'}`}
        aria-label="Studio Background on the cover photo"
        className="flex h-7 w-7 items-center justify-center rounded-full bg-violet-700 !text-white shadow transition hover:bg-violet-800 disabled:opacity-80"
      >
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
      </button>
    ) : null,
  };
}
