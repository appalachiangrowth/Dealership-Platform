'use client';

/**
 * "Studio Background" (Photoroom) for the photos of a vehicle, on Add Vehicle and Edit Vehicle.
 *  - ✨ on a photo: that photo (also to do it again)
 *  - the button above the photos: every photo that has none yet, a few at a time, with progress and Cancel
 * POST /dealer/media/studio-background makes the picture; it takes the place of the photo in the form and is saved with
 * the vehicle. With a test key nothing is replaced: the pictures are only shown.
 * Blue Motors only. For every other dealership useStudioBackground() returns null and the photo grids stay as they are
 * (the backend refuses them too).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, ExternalLink, Loader2, Sparkles, Undo2 } from 'lucide-react';
import { api, mediaUrl } from '@/lib/api';
import { runPool } from '@/lib/photo-upload';
import { useTenant } from './DealerShell';
import { useToast } from './toast';
import { Button, Modal, cx } from './ui';

const STUDIO_BACKGROUND_TENANT = 'blue-motors';
/** photos at Photoroom at the same time */
const CONCURRENCY = 2;
/** the batch stops by itself after this many failures in a row */
const MAX_FAILS = 3;

export const BUSY_MESSAGE = 'Studio Background is still working. Wait until it is done, or press Cancel.';

type Mode = 'studio' | 'plain';
type Answer = { ok: true; url: string; original: string; applied: boolean; note?: string } | { ok: false; reason: string; fatal?: boolean };
type Picture = Extract<Answer, { ok: true }>;
/** url: '' = the photo is only in the browser so far */
type FormPhoto = { key: string; url: string };
type Result = { pictures: Picture[]; /** empty for a single photo */ summary: string; single: boolean };
type Batch = { finished: number; total: number; stopping: boolean };

const MODES: { id: Mode; label: string; title: string }[] = [
  { id: 'studio', label: 'Showroom', title: 'AI showroom background with a soft shadow' },
  { id: 'plain', label: 'White', title: 'Plain white background' },
];

export type StudioBackground = {
  busy: boolean;
  /** above the photos */
  bar: React.ReactNode;
  /** on every photo */
  photoButtons: (key: string) => React.ReactNode;
  /** the result (rendered once per page) */
  dialog: React.ReactNode;
  /** a finished picture was rotated: it still counts as done, and still knows its original */
  rotated: (from: string, to: string) => void;
};

const count = (n: number) => `${n} photo${n === 1 ? '' : 's'}`;

export function useStudioBackground(o: {
  photos: FormPhoto[];
  /** the page is saving: wait */
  disabled?: boolean;
  /** uploads a photo that is only in the browser and gives its address; '' = the photo is gone */
  upload?: (key: string) => Promise<string>;
  /** puts another address in the place of a photo in the form; false = the photo is not in the form anymore */
  swap: (from: string, to: string) => boolean;
  /** takes over what the server changed on a saved vehicle, and gives the photos as they are now */
  sync?: () => Promise<FormPhoto[]>;
}): StudioBackground | null {
  const { tenant } = useTenant();
  const toast = useToast();
  const on = tenant?.id === STUDIO_BACKGROUND_TENANT;
  const [mode, setMode] = useState<Mode>('studio');
  /** keys of the photos at Photoroom now */
  const [working, setWorking] = useState<string[]>([]);
  const [batch, setBatch] = useState<Batch | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  /** finished picture → the photo it was made from */
  const originals = useRef<Record<string, string>>({});
  /** photos the dealer put back: the batch leaves them alone */
  const restored = useRef(new Set<string>());
  /** addresses the server was asked about */
  const asked = useRef(new Set<string>());
  const [, redraw] = useState(0);
  const running = useRef(false);
  const stop = useRef(false);
  const now = useRef(o);
  now.current = o;

  /** which photos of a saved vehicle are finished pictures (made earlier, or by the server after a save) */
  const lookUp = useCallback(async (urls: string[]) => {
    const images = urls.filter((u) => u && !asked.current.has(u));
    if (!images.length) return;
    const r = await api<{ originals: Record<string, string> }>('/dealer/media/studio-background/originals', { body: { images } });
    images.forEach((u) => asked.current.add(u));
    originals.current = { ...r.originals, ...originals.current };
    redraw((n) => n + 1);
  }, []);
  const urls = o.photos.map((p) => p.url).filter(Boolean).join('\n');
  useEffect(() => {
    if (on && urls) void lookUp(urls.split('\n')).catch(() => {}); // asked again before a batch starts
  }, [on, urls, lookUp]);

  if (!on) return null;

  const busy = !!batch || working.length > 0;
  const todo = (photos: FormPhoto[]) => photos.filter((p) => !p.url || (!originals.current[p.url] && !restored.current.has(p.url)));
  const left = todo(o.photos).length;
  const finishedPhotos = o.photos.filter((p) => originals.current[p.url]).length;

  /** one photo; null = it left the form before it was sent */
  const make = async (key: string): Promise<Answer | null> => {
    setWorking((x) => [...x, key]);
    try {
      const p = now.current.photos.find((x) => x.key === key);
      if (!p) return null;
      const from = p.url || (await now.current.upload?.(key));
      if (!from) return null;
      const r = await api<Answer>('/dealer/media/studio-background', { body: { image: from, mode } });
      if (!r.ok || !r.applied) return r;
      originals.current = { ...originals.current, [r.url]: r.original };
      asked.current.add(r.url);
      if (!now.current.swap(from, r.url)) return { ...r, applied: false, note: 'The photo was changed or removed meanwhile, so the new picture was not used' };
      return r;
    } catch (e) {
      return { ok: false, reason: (e as Error).message.replace(/\.$/, '') };
    } finally {
      setWorking((x) => x.filter((k) => k !== key));
    }
  };

  const one = async (key: string) => {
    if (running.current || o.disabled) return;
    running.current = true;
    try {
      const r = await make(key);
      if (r?.ok) setResult({ pictures: [r], summary: '', single: true });
      else if (r) toast.error(`${r.reason}. The photo was not changed.`);
    } finally {
      running.current = false;
    }
  };

  const all = async () => {
    if (running.current || o.disabled) return;
    running.current = true;
    stop.current = false;
    setBatch({ finished: 0, total: left, stopping: false });
    const pictures: Picture[] = [];
    let failed = 0;
    let inARow = 0;
    let sent = 0;
    let reason = '';
    let gaveUp = false;
    try {
      const photos = (await o.sync?.()) || o.photos;
      await lookUp(photos.map((p) => p.url));
      const list = todo(photos);
      setBatch((b) => b && { ...b, total: list.length });
      if (!list.length) {
        toast.ok('Every photo has a studio background already.');
        return;
      }
      await runPool(list, CONCURRENCY, async (p) => {
        if (stop.current) return;
        sent++;
        const r = await make(p.key);
        if (r?.ok) {
          pictures.push(r);
          inARow = 0;
        } else if (r) {
          failed++;
          reason = r.reason;
          // no credits, wrong key…: the other photos would fail too
          if (r.fatal || ++inARow >= MAX_FAILS) stop.current = gaveUp = true;
        }
        setBatch((b) => b && { ...b, finished: b.finished + 1 });
      });
      const skipped = list.length - sent;
      const summary = [
        failed ? `${count(failed)} could not be done: ${reason}.` : '',
        skipped ? `${gaveUp ? 'Stopped' : 'Cancelled'}: ${count(skipped)} not sent to Photoroom.` : '',
      ].filter(Boolean).join(' ');
      if (pictures.length) setResult({ pictures, summary, single: false });
      else if (failed) toast.error(`${summary} No photo was changed.`);
      else if (skipped) toast.ok('Cancelled. No photo was changed.');
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      running.current = false;
      setBatch(null);
    }
  };

  const restore = (from: string) => {
    const original = originals.current[from];
    if (!original || running.current) return;
    if (!now.current.swap(from, original)) {
      toast.error('That photo is not in the form anymore.');
      return;
    }
    restored.current.add(original);
    asked.current.add(original);
    setResult((r) => {
      const pictures = r?.pictures.filter((p) => p.url !== from) || [];
      return r && pictures.length ? { ...r, pictures } : null;
    });
    toast.ok('The original photo is back. Save the vehicle to keep it.');
  };

  const hint = batch
    ? batch.stopping
      ? 'The photos already sent are being finished.'
      : 'Each photo can take up to 20 seconds. Keep this page open.'
    : working.length
      ? 'Photoroom is working on the photo. This can take up to 20 seconds.'
      : [
          finishedPhotos ? `${count(finishedPhotos)} done.` : '',
          left ? 'Use ✨ on a photo to change only that one.' : 'Use ✨ on a photo to do it again.',
        ].filter(Boolean).join(' ');

  const applied = !!result?.pictures.some((p) => p.applied);
  const first = result?.pictures[0];
  const href = (u: string) => new URL(mediaUrl(u), window.location.href).href;

  return {
    busy,
    rotated: (from, to) => {
      const original = originals.current[from];
      if (original) originals.current = { ...originals.current, [to]: original };
      if (restored.current.has(from)) restored.current.add(to);
      asked.current.add(to);
    },
    dialog: (
      <Modal
        open={!!result}
        onClose={() => setResult(null)}
        size="lg"
        title={!result ? '' : applied ? (result.single ? 'The photo has a new background' : `${count(result.pictures.filter((p) => p.applied).length)} with a new background`) : 'Preview: the vehicle keeps its photos'}
        footer={
          <>
            {result?.single && first?.applied && (
              <Button type="button" variant="secondary" onClick={() => restore(first.url)}>Use the original</Button>
            )}
            <Button type="button" className="!text-white" onClick={() => setResult(null)}>Done</Button>
          </>
        }
      >
        {result && first && (
          <div className="space-y-3">
            {result.summary && <p className="rounded-lg bg-amber-50 p-3 font-medium text-amber-900">{result.summary}</p>}
            {!applied && first.note && <p className="rounded-lg bg-amber-50 p-3 font-medium text-amber-900">{first.note}.</p>}
            {applied && (
              <p className="rounded-lg bg-blue-50 p-3 font-medium text-blue-900">
                {result.single ? 'Save the vehicle to keep this photo.' : 'Check the interior and close-up photos, and put the original back where the new one looks wrong. Then save the vehicle.'}
              </p>
            )}
            {result.single ? (
              <>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={mediaUrl(first.url)} alt="With the new background" className="w-full rounded-lg bg-slate-100" />
                <details>
                  <summary className="cursor-pointer text-xs font-semibold text-slate-600">Show the original photo</summary>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={mediaUrl(first.original)} alt="Original" className="mt-2 w-full rounded-lg bg-slate-100" />
                </details>
                <div className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2">
                  <span className="min-w-0 flex-1 truncate font-mono text-xs" title={href(first.url)}>{href(first.url)}</span>
                  <button
                    type="button"
                    title="Copy the address"
                    aria-label="Copy the address"
                    className="rounded p-1 text-slate-500 hover:bg-slate-100"
                    onClick={() => navigator.clipboard.writeText(href(first.url)).then(() => toast.ok('Copied'), () => toast.error('Could not copy the address.'))}
                  >
                    <Copy className="h-4 w-4" />
                  </button>
                  <a href={href(first.url)} target="_blank" rel="noopener noreferrer" title="Open the photo" aria-label="Open the photo" className="rounded p-1 text-slate-500 hover:bg-slate-100">
                    <ExternalLink className="h-4 w-4" />
                  </a>
                </div>
              </>
            ) : (
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {result.pictures.map((p) => (
                  <li key={p.url} className="space-y-1 text-xs">
                    <a href={href(p.url)} target="_blank" rel="noopener noreferrer" title="Open the photo">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={mediaUrl(p.url)} alt="With the new background" className="aspect-[4/3] w-full rounded-lg bg-slate-100 object-cover" />
                    </a>
                    {p.applied ? (
                      <button type="button" onClick={() => restore(p.url)} className="font-semibold !text-violet-700 underline">Use the original</button>
                    ) : (
                      applied && <span className="text-slate-500">Not used: changed or removed meanwhile</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </Modal>
    ),
    bar: !o.photos.length ? null : (
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-violet-200 bg-violet-50 px-3 py-2">
        <Button type="button" size="sm" className="!text-white" onClick={() => void all()} disabled={busy || !left || o.disabled} loading={!!batch}>
          {!batch && <Sparkles className="h-4 w-4" />}{' '}
          {batch ? (batch.stopping ? 'Stopping…' : `Processing ${Math.min(batch.finished + 1, batch.total)} of ${batch.total}…`) : left ? `Studio Background (${count(left)})` : 'Studio Background: all done'}
        </Button>
        {batch && (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={batch.stopping}
            onClick={() => {
              stop.current = true;
              setBatch((b) => b && { ...b, stopping: true });
            }}
          >
            Cancel
          </Button>
        )}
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
        <span role="status" className="text-xs text-slate-600">{hint}</span>
      </div>
    ),
    photoButtons: (key) => {
      const url = o.photos.find((p) => p.key === key)?.url || '';
      const spinning = working.includes(key);
      return (
        <>
          {originals.current[url] && (
            <button
              type="button"
              onClick={() => restore(url)}
              disabled={busy || o.disabled}
              title="Use the original photo"
              aria-label="Use the original photo"
              className="flex h-7 w-7 items-center justify-center rounded-full bg-white/95 !text-violet-700 shadow transition hover:bg-violet-50 disabled:opacity-60"
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => void one(key)}
            disabled={busy || o.disabled}
            title={`Studio Background on this photo: ${mode === 'studio' ? 'showroom' : 'white'}`}
            aria-label="Studio Background on this photo"
            className={cx('flex h-7 w-7 items-center justify-center rounded-full bg-violet-700 !text-white shadow transition hover:bg-violet-800', busy && !spinning && 'opacity-60')}
          >
            {spinning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
          </button>
        </>
      );
    },
  };
}
