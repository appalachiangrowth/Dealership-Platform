'use client';

/**
 * "Studio Background" for the photos of a vehicle, on Add Vehicle and Edit Vehicle. Two makers:
 *  - Photoroom (purple ✨):  POST /dealer/media/studio-background. Blue Motors only. With a test key nothing is replaced,
 *    only shown.
 *  - Our Studio (green):    POST /dealer/media/custom-studio-background; the dealer picks one of its backgrounds (BACKDROPS)
 * A picture takes the place of the photo in the form and is saved with the vehicle. The Compare window switches a photo
 * between Original, Photoroom and Our Studio.
 * Only EXTERIOR photos (and open doors photographed from outside) have these buttons: POST /dealer/media/classify-photos looks at each photo once. A photo that was
 * not checked (yet) has none.
 * The button above the photos makes every exterior photo that has none yet, with progress and Cancel: with Photoroom where
 * the dealership has it, else with Our Studio.
 * Only for the dealerships in STUDIO_TENANTS: they do not have the old Photo Studio (ImageUploader.tsx). For every other
 * dealership useStudioBackground() returns null and the photo grids stay as they are (the backend refuses them too).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Aperture, ChevronLeft, ChevronRight, Columns2, Copy, Loader2, Maximize2, Sparkles, Undo2, X } from 'lucide-react';
import { api, mediaUrl } from '@/lib/api';
import { runPool } from '@/lib/photo-upload';
import { useTenant } from './DealerShell';
import { useToast } from './toast';
import { Button, Modal, cx } from './ui';
import whiteHall from './studio/white-hall.jpg';
import blueStage from './studio/blue-stage.jpg';

const STUDIO_TENANTS: readonly string[] = ['blue-motors', 'happy-motors', 'peerless-auto-sales'];
const PHOTOROOM_TENANT = 'blue-motors';
/** photos made at the same time (Our Studio makes one after the other on the server) */
const CONCURRENCY: Record<Engine, number> = { photoroom: 2, custom: 1 };
/** the batch stops by itself after this many failures in a row */
const MAX_FAILS = 3;
/** photos per exterior check */
const CHECK_SIZE = 8;

export const BUSY_MESSAGE = 'Studio Background is still working. Wait until it is done, or press Cancel.';

/** Photoroom's backgrounds */
type Mode = 'studio' | 'plain';
/** the backgrounds of Our Studio */
type Backdrop = 'hall' | 'stage' | 'plain';
type Answer = { ok: true; url: string; original: string; applied: boolean; note?: string } | { ok: false; reason: string; fatal?: boolean };
type Picture = Extract<Answer, { ok: true }>;
/** url: '' = the photo is only in the browser so far; data = a small base64 JPEG of it, for the exterior check */
type FormPhoto = { key: string; url: string; data?: string };
type Engine = 'photoroom' | 'custom';
type Kind = 'exterior' | 'non_exterior';
type Result = { pictures: Picture[]; summary: string };
/** the pictures made from one photo; preview = only to look at (test key) */
type Variants = Partial<Record<Engine, { url: string; preview?: boolean }>>;

const ENGINES: Record<Engine, { label: string; path: string }> = {
  photoroom: { label: 'Photoroom', path: '/dealer/media/studio-background' },
  custom: { label: 'Our Studio', path: '/dealer/media/custom-studio-background' },
};

/** exterior or not, by address: kept while the portal is open, so no photo is checked twice */
const kindOf = new Map<string, Kind>();
type Batch = { finished: number; total: number; stopping: boolean };

const MODES: { id: Mode; label: string; title: string }[] = [
  { id: 'studio', label: 'Showroom', title: 'AI showroom background with a soft shadow' },
  { id: 'plain', label: 'White', title: 'Plain white background' },
];

const BACKDROPS: { id: Backdrop; label: string; title: string; image: string }[] = [
  { id: 'hall', label: 'White hall', title: 'Bright white hall with a round stage', image: whiteHall.src },
  { id: 'stage', label: 'Blue stage', title: 'Blue glass stage on a light background', image: blueStage.src },
  { id: 'plain', label: 'Plain white', title: 'Plain white studio, no stage', image: '' },
];
const BACKDROP_KEY = 'studio-backdrop';

/** a photo as large as the window, with a cross. Escape, or a click beside the photo, closes it too; the window below stays open */
function PhotoView({ urls, at, onMove, onClose }: { urls: string[]; at: number; onMove: (at: number) => void; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  const many = urls.length > 1;
  useEffect(() => close.current?.focus(), []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (e.key !== 'Escape' && !(step && many)) return;
      // not for the window below as well
      e.stopImmediatePropagation();
      e.preventDefault();
      if (step) onMove((at + step + urls.length) % urls.length);
      else onClose();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [at, many, onClose, onMove, urls.length]);
  const round = 'flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white !text-slate-900 shadow-lg transition hover:bg-slate-200';
  return (
    <div role="dialog" aria-modal="true" aria-label="Photo" className="fixed inset-0 flex items-center justify-center bg-slate-950/90 p-3" style={{ zIndex: 70 }} onClick={onClose}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={mediaUrl(urls[at])} alt="" className="max-h-full max-w-full rounded-lg object-contain" onClick={(e) => e.stopPropagation()} />
      <button ref={close} type="button" onClick={onClose} title="Close" aria-label="Close" className={cx(round, 'absolute right-4 top-4')}>
        <X className="h-6 w-6" />
      </button>
      {many && (
        <div className="absolute inset-x-0 bottom-4 flex items-center justify-center gap-3" onClick={(e) => e.stopPropagation()}>
          <button type="button" onClick={() => onMove((at - 1 + urls.length) % urls.length)} title="Previous photo" aria-label="Previous photo" className={round}>
            <ChevronLeft className="h-6 w-6" />
          </button>
          <span className="rounded-full bg-white px-3 py-1 text-xs font-semibold text-slate-900 shadow-lg">{at + 1} of {urls.length}</span>
          <button type="button" onClick={() => onMove((at + 1) % urls.length)} title="Next photo" aria-label="Next photo" className={round}>
            <ChevronRight className="h-6 w-6" />
          </button>
        </div>
      )}
    </div>
  );
}

export type StudioBackground = {
  busy: boolean;
  /** above the photos */
  bar: React.ReactNode;
  /** on every exterior photo */
  photoButtons: (key: string) => React.ReactNode;
  /** the result (rendered once per page) */
  dialog: React.ReactNode;
  /** a finished picture was rotated: it still counts as done, and still knows its original */
  rotated: (from: string, to: string) => void;
};

/** a small picture of a background */
const Swatch = ({ image }: { image: string }) =>
  // eslint-disable-next-line @next/next/no-img-element
  image ? <img src={image} alt="" className="h-6 w-10 rounded object-cover" /> : <span className="h-6 w-10 rounded border border-slate-200 bg-gradient-to-b from-slate-100 to-white" />;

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
  const on = !!tenant && STUDIO_TENANTS.includes(tenant.id);
  const photoroom = tenant?.id === PHOTOROOM_TENANT;
  /** the maker of the button above the photos */
  const batchEngine: Engine = photoroom ? 'photoroom' : 'custom';
  const [mode, setMode] = useState<Mode>('studio');
  const [backdrop, setBackdrop] = useState<Backdrop>('hall');
  // the last choice on this computer
  useEffect(() => {
    try {
      const last = BACKDROPS.find((b) => b.id === localStorage.getItem(BACKDROP_KEY));
      if (last) setBackdrop(last.id);
    } catch {
      /* private window */
    }
  }, []);
  const pickBackdrop = (id: Backdrop) => {
    setBackdrop(id);
    try {
      localStorage.setItem(BACKDROP_KEY, id);
    } catch {
      /* private window */
    }
  };
  /** keys of the photos being made now */
  const [working, setWorking] = useState<string[]>([]);
  const [batch, setBatch] = useState<Batch | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  /** finished picture → the photo it was made from */
  const originals = useRef<Record<string, string>>({});
  /** photos the dealer put back: the batch leaves them alone */
  const restored = useRef(new Set<string>());
  /** addresses the server was asked about */
  const asked = useRef(new Set<string>());
  /** pictures per original photo */
  const variants = useRef<Record<string, Variants>>({});
  /** pictures of Our Studio made while this page is open: original → background → picture */
  const looks = useRef<Record<string, Partial<Record<Backdrop, string>>>>({});
  /** finished picture → who made it */
  const engineOf = useRef<Record<string, Engine>>({});
  /** address in the form (a copy with branding bands) → the photo it was made from */
  const alias = useRef<Record<string, string>>({});
  /** exterior or not, for photos that are only in the browser (by key) */
  const localKind = useRef(new Map<string, Kind>());
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState('');
  /** the original photo shown in the Compare window */
  const [compare, setCompare] = useState('');
  const [view, setView] = useState<{ urls: string[]; at: number } | null>(null); // the photo that is shown large
  const closeView = useCallback(() => setView(null), []);
  const moveView = useCallback((at: number) => setView((now) => now && { ...now, at }), []);
  const [, redraw] = useState(0);
  const running = useRef(false);
  const stop = useRef(false);
  const now = useRef(o);
  now.current = o;

  /** which photos of a saved vehicle are finished pictures (made earlier, or by the server after a save) */
  const lookUp = useCallback(async (urls: string[]) => {
    const images = urls.filter((u) => u && !asked.current.has(u));
    if (!images.length) return;
    const r = await api<{ originals: Record<string, string>; engines?: Record<string, Engine>; variants?: Record<string, Partial<Record<Engine, string>>> }>('/dealer/media/studio-background/originals', { body: { images } });
    images.forEach((u) => asked.current.add(u));
    originals.current = { ...r.originals, ...originals.current };
    engineOf.current = { ...r.engines, ...engineOf.current };
    for (const [original, v] of Object.entries(r.variants || {})) {
      const known = variants.current[original] || {};
      variants.current[original] = { ...(v.photoroom ? { photoroom: { url: v.photoroom } } : {}), ...(v.custom ? { custom: { url: v.custom } } : {}), ...known };
    }
    redraw((n) => n + 1);
  }, []);
  const urls = o.photos.map((p) => p.url).filter(Boolean).join('\n');
  useEffect(() => {
    if (on && urls) void lookUp(urls.split('\n')).catch(() => {}); // asked again before a batch starts
  }, [on, urls, lookUp]);

  const kind = (p: FormPhoto) => (p.url && kindOf.get(p.url)) || localKind.current.get(p.key);
  const unchecked = on ? o.photos.filter((p) => (p.url || p.data) && !kind(p)) : [];
  const uncheckedKeys = unchecked.map((p) => p.key).join('\n');
  /** photos that wait for the check, a few per request */
  const check = async () => {
    setChecking(true);
    try {
      const tried = new Set<string>();
      let error = '';
      for (;;) {
        // read again every time: photos may be added meanwhile
        const group = now.current.photos.filter((p) => (p.url || p.data) && !kind(p) && !tried.has(p.key)).slice(0, CHECK_SIZE);
        if (!group.length) break;
        group.forEach((p) => tried.add(p.key));
        const r = await api<{ photos: { key: string; type: Kind }[]; error: string }>('/dealer/media/classify-photos', {
          body: { photos: group.map((p) => (p.url ? { key: p.key, image: p.url } : { key: p.key, data: p.data })) },
        });
        for (const x of r.photos) {
          const p = group.find((g) => g.key === x.key);
          if (p?.url) kindOf.set(p.url, x.type);
          localKind.current.set(x.key, x.type);
        }
        redraw((n) => n + 1);
        error ||= r.error;
        if (r.error && !r.photos.length) break; // the AI does not answer: not once more for every photo
      }
      if (error) throw new Error(error);
    } catch (e) {
      setCheckError((e as Error).message.replace(/\.$/, ''));
    } finally {
      setChecking(false);
    }
  };
  const checkRef = useRef(check);
  checkRef.current = check;
  useEffect(() => {
    if (!uncheckedKeys || checking || checkError) return;
    const t = setTimeout(() => void checkRef.current(), 300); // photos often come in together
    return () => clearTimeout(t);
  }, [uncheckedKeys, checking, checkError]);

  if (!on) return null;

  const busy = !!batch || working.length > 0;
  const exterior = (p: FormPhoto) => kind(p) === 'exterior';
  const todo = (photos: FormPhoto[]) => photos.filter((p) => exterior(p) && (!p.url || (!originals.current[p.url] && !restored.current.has(p.url))));
  const originOf = (url: string) => originals.current[url] || alias.current[url] || url;
  const exteriorCount = o.photos.filter(exterior).length;
  const left = todo(o.photos).length;
  const finishedPhotos = o.photos.filter((p) => originals.current[p.url]).length;

  /** one photo; null = it left the form before it was sent */
  const make = async (key: string, engine: Engine, look: Backdrop = backdrop): Promise<Answer | null> => {
    setWorking((x) => [...x, key]);
    try {
      const p = now.current.photos.find((x) => x.key === key);
      if (!p) return null;
      const from = p.url || (await now.current.upload?.(key));
      if (!from) return null;
      const r = await api<Answer>(ENGINES[engine].path, { body: { image: from, mode: engine === 'custom' ? look : mode } });
      if (!r.ok) return r;
      if (r.original !== from && !originals.current[from]) alias.current[from] = r.original;
      variants.current[r.original] = { ...variants.current[r.original], [engine]: { url: r.url, preview: !r.applied } };
      if (engine === 'custom') looks.current[r.original] = { ...looks.current[r.original], [look]: r.url };
      engineOf.current[r.url] = engine;
      kindOf.set(r.original, 'exterior').set(r.url, 'exterior');
      if (!r.applied) return r;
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

  const one = async (key: string, engine: Engine, look?: Backdrop) => {
    if (running.current || o.disabled) return;
    running.current = true;
    try {
      const r = await make(key, engine, look);
      if (r?.ok) {
        setCompare(r.original);
        if (!r.applied && !variants.current[r.original][engine]?.preview) toast.error(`${r.note}.`);
      }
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
        toast.ok('Every exterior photo has a studio background already.');
        return;
      }
      await runPool(list, CONCURRENCY[batchEngine], async (p) => {
        if (stop.current) return;
        sent++;
        const r = await make(p.key, batchEngine);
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
        skipped ? `${gaveUp ? 'Stopped' : 'Cancelled'}: ${count(skipped)} left as ${skipped === 1 ? 'it was' : 'they were'}.` : '',
      ].filter(Boolean).join(' ');
      if (pictures.length) setResult({ pictures, summary });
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
    kindOf.set(original, 'exterior');
    setResult((r) => {
      const pictures = r?.pictures.filter((p) => p.url !== from) || [];
      return r && pictures.length ? { ...r, pictures } : null;
    });
    toast.ok('The original photo is back. Save the vehicle to keep it.');
  };

  /** the photo in the form that comes from this original */
  const inForm = (original: string) => o.photos.find((p) => p.url && originOf(p.url) === original);
  /** Compare window: another version of the photo goes in the form (nothing is made again) */
  const choose = (original: string, to: string) => {
    const p = inForm(original);
    if (!p || running.current || p.url === to) return;
    if (to === original) {
      if (originals.current[p.url]) restore(p.url);
      return;
    }
    originals.current = { ...originals.current, [to]: original };
    asked.current.add(to);
    kindOf.set(to, 'exterior');
    if (now.current.swap(p.url, to)) toast.ok('Photo changed. Save the vehicle to keep it.');
  };

  /** Compare window: Our Studio with another background; one that was made already is only put in the form */
  const changeLook = (key: string, original: string, look: Backdrop) => {
    const made = looks.current[original]?.[look];
    if (!made) return void one(key, 'custom', look);
    variants.current[original] = { ...variants.current[original], custom: { url: made } };
    engineOf.current[made] = 'custom';
    choose(original, made);
    redraw((n) => n + 1);
  };

  const hint = batch
    ? batch.stopping
      ? 'The photos already sent are being finished.'
      : `Each photo can take up to ${photoroom ? '20 seconds' : 'a minute'}. Keep this page open.`
    : working.length
      ? 'The new background is being made. This can take up to a minute.'
      : checkError
        ? `The photos could not be checked: ${checkError}.`
        : checking || unchecked.length
          ? 'Checking which photos show the outside of the vehicle…'
          : [
              `${exteriorCount} of ${count(o.photos.length)} ${exteriorCount === 1 ? 'is' : 'are'} exterior.`,
              finishedPhotos ? `${finishedPhotos} done.` : '',
            ].filter(Boolean).join(' ');

  const applied = !!result?.pictures.some((p) => p.applied);
  const first = result?.pictures[0];
  const shown = compare ? inForm(compare) : undefined;
  const made = variants.current[compare] || {};
  const href = (u: string) => new URL(mediaUrl(u), window.location.href).href;

  return {
    busy,
    rotated: (from, to) => {
      const k = kindOf.get(from);
      if (k) kindOf.set(to, k);
      if (engineOf.current[from]) engineOf.current[to] = engineOf.current[from];
      const original = originals.current[from];
      if (original) originals.current = { ...originals.current, [to]: original };
      if (restored.current.has(from)) restored.current.add(to);
      asked.current.add(to);
    },
    dialog: (
      <>
        <Modal
          open={!!compare}
          onClose={() => setCompare('')}
          size="xl"
          title="Compare the backgrounds"
          footer={<Button type="button" className="!text-white" onClick={() => setCompare('')}>Done</Button>}
        >
          {compare && (
            <div className="space-y-3">
              <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))' }}>
                {([['original', 'Original', { url: compare }], ...(photoroom ? [['photoroom', ENGINES.photoroom.label, made.photoroom]] : []), ['custom', ENGINES.custom.label, made.custom]] as [string, string, Variants[Engine]][]).map(([id, label, v]) => {
                  const used = !!shown && (originals.current[shown.url] ? engineOf.current[shown.url] === id : id === 'original');
                  return (
                    <div key={id} className={cx('space-y-2 rounded-lg border p-2', used ? 'border-violet-600 ring-1 ring-violet-600' : 'border-slate-200')} data-variant={id}>
                      <div className="flex items-center gap-1 text-xs font-semibold text-slate-700">
                        <span className="min-w-0 flex-1 truncate">{label}</span>
                        {v && (
                          <>
                            <button
                              type="button"
                              title="Copy the address"
                              aria-label={`Copy the address: ${label}`}
                              className="rounded p-1 text-slate-500 hover:bg-slate-100"
                              onClick={() => navigator.clipboard.writeText(href(v.url)).then(() => toast.ok('Copied'), () => toast.error('Could not copy the address.'))}
                            >
                              <Copy className="h-3.5 w-3.5" />
                            </button>
                            <button type="button" onClick={() => setView({ urls: [v.url], at: 0 })} title="Open the photo in full size" aria-label={`Open in full size: ${label}`} className="rounded p-1 text-slate-500 hover:bg-slate-100">
                              <Maximize2 className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                      {v ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={mediaUrl(v.url)} alt={label} onClick={() => setView({ urls: [v.url], at: 0 })} className="aspect-[4/3] w-full cursor-zoom-in rounded bg-slate-100 object-contain" />
                      ) : (
                        <div className="flex aspect-[4/3] items-center justify-center rounded bg-slate-100 text-xs text-slate-500">Not made yet</div>
                      )}
                      {used ? (
                        <p className="py-1.5 text-center text-xs font-semibold text-violet-700">In use</p>
                      ) : v?.preview ? (
                        <p className="py-1.5 text-center text-xs text-amber-800">Preview only (test key, watermark)</p>
                      ) : v ? (
                        <Button type="button" size="sm" variant="secondary" className="w-full" disabled={busy || o.disabled || !shown} onClick={() => choose(compare, v.url)}>Use this</Button>
                      ) : (
                        <Button type="button" size="sm" variant="secondary" className="w-full" loading={busy} disabled={busy || o.disabled || !shown || !exterior(shown)} onClick={() => shown && void one(shown.key, id as Engine)}>Make it</Button>
                      )}
                      {id === 'custom' && (
                        <div className="space-y-1 border-t border-slate-200 pt-2">
                          <p className="text-xs text-slate-600">{v ? 'Try another background' : 'Choose a background'}</p>
                          <div className="flex flex-wrap gap-1.5">
                            {BACKDROPS.map((b) => {
                              const here = !!v && looks.current[compare]?.[b.id] === v.url;
                              return (
                                <button
                                  key={b.id}
                                  type="button"
                                  title={b.title}
                                  aria-pressed={here}
                                  disabled={busy || o.disabled || !shown || !exterior(shown) || (here && used)}
                                  onClick={() => shown && changeLook(shown.key, compare, b.id)}
                                  className={cx('flex items-center gap-1.5 rounded-md border bg-white p-1 pr-2 text-xs font-semibold !text-slate-700 transition disabled:cursor-default', here ? 'border-emerald-700 ring-1 ring-emerald-700' : 'border-slate-300 hover:bg-emerald-50 disabled:opacity-60')}
                                >
                                  <Swatch image={b.image} />
                                  {b.label}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              <p className="text-xs text-slate-600">{shown ? 'The photo marked "In use" is in the form. Save the vehicle to keep it.' : 'This photo is not in the form anymore.'}</p>
            </div>
          )}
        </Modal>
        <Modal
          open={!!result}
          onClose={() => setResult(null)}
          size="lg"
          title={!result ? '' : applied ? `${count(result.pictures.filter((p) => p.applied).length)} with a new background` : 'Preview: the vehicle keeps its photos'}
          footer={<Button type="button" className="!text-white" onClick={() => setResult(null)}>Done</Button>}
        >
          {result && first && (
            <div className="space-y-3">
              {result.summary && <p className="rounded-lg bg-amber-50 p-3 font-medium text-amber-900">{result.summary}</p>}
              {!applied && first.note && <p className="rounded-lg bg-amber-50 p-3 font-medium text-amber-900">{first.note}.</p>}
              {applied && <p className="rounded-lg bg-blue-50 p-3 font-medium text-blue-900">Put the original back where the new picture looks wrong. Then save the vehicle.</p>}
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {result.pictures.map((p, i) => (
                  <li key={p.url} className="space-y-1 text-xs">
                    <button type="button" onClick={() => setView({ urls: result.pictures.map((q) => q.url), at: i })} title="Open the photo" className="block w-full cursor-zoom-in">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={mediaUrl(p.url)} alt="With the new background" className="aspect-[4/3] w-full rounded-lg bg-slate-100 object-cover" />
                    </button>
                    {p.applied ? (
                      <button type="button" onClick={() => restore(p.url)} className="font-semibold !text-violet-700 underline">Use the original</button>
                    ) : (
                      applied && <span className="text-slate-500">Not used: changed or removed meanwhile</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Modal>
        {view && <PhotoView urls={view.urls} at={view.at} onMove={moveView} onClose={closeView} />}
      </>
    ),
    bar: !o.photos.length ? null : (
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-violet-200 bg-violet-50 px-3 py-2">
        <Button type="button" size="sm" className="!text-white" onClick={() => void all()} disabled={busy || !left || o.disabled} loading={!!batch}>
          {!batch && <Sparkles className="h-4 w-4" />}{' '}
          {batch ? (batch.stopping ? 'Stopping…' : `Processing ${Math.min(batch.finished + 1, batch.total)} of ${batch.total}…`) : left ? `Studio Background (${count(left)})` : exteriorCount ? 'Studio Background: all done' : 'Studio Background'}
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
        {photoroom && (
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700">
            <Sparkles className="h-3.5 w-3.5 text-violet-700" /> Photoroom
            <span role="radiogroup" aria-label="Photoroom background" className="inline-flex rounded-lg border border-violet-200 bg-white p-0.5">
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
            </span>
          </span>
        )}
        <span className="inline-flex flex-wrap items-center gap-1.5 text-xs font-semibold text-slate-700">
          <Aperture className="h-3.5 w-3.5 text-emerald-700" /> Our Studio
          <span role="radiogroup" aria-label="Our Studio background" className="inline-flex flex-wrap gap-1">
            {BACKDROPS.map((b) => (
              <button
                key={b.id}
                type="button"
                role="radio"
                aria-checked={backdrop === b.id}
                title={b.title}
                disabled={busy}
                onClick={() => pickBackdrop(b.id)}
                className={cx('flex items-center gap-1.5 rounded-md border bg-white p-1 pr-2 text-xs font-semibold transition disabled:opacity-60', backdrop === b.id ? 'border-emerald-700 !text-emerald-800 ring-1 ring-emerald-700' : 'border-slate-300 !text-slate-600 hover:bg-emerald-50')}
              >
                <Swatch image={b.image} />
                {b.label}
              </button>
            ))}
          </span>
        </span>
        <span role="status" className="text-xs text-slate-600">{hint}</span>
        {checkError && !busy && (
          <button type="button" onClick={() => setCheckError('')} className="text-xs font-semibold !text-violet-700 underline">Check again</button>
        )}
      </div>
    ),
    photoButtons: (key) => {
      const p = o.photos.find((x) => x.key === key);
      if (!p) return null;
      const finished = !!originals.current[p.url];
      const isExterior = exterior(p);
      const spinning = working.includes(key);
      const off = busy || o.disabled;
      const round = 'flex h-7 w-7 items-center justify-center rounded-full shadow transition';
      const small = 'h-3.5 w-3.5';
      const has = p.url && Object.keys(variants.current[originOf(p.url)] || {}).length > 0;
      return (
        <>
          {/* a finished photo that is not an exterior one (made before the check) can still go back to its original */}
          {(isExterior ? has : finished) && (
            <span className="absolute bottom-full right-0 mb-1">
              {isExterior ? (
                <button type="button" onClick={() => setCompare(originOf(p.url))} title={photoroom ? 'Compare: Original, Photoroom, Our Studio' : 'Compare with the original, or try another background'} aria-label="Compare the backgrounds" className={cx(round, 'bg-white/95 !text-slate-700 hover:bg-slate-100')}>
                  <Columns2 className={small} />
                </button>
              ) : (
                <button type="button" onClick={() => restore(p.url)} disabled={off} title="Use the original photo" aria-label="Use the original photo" className={cx(round, 'bg-white/95 !text-violet-700 hover:bg-violet-50 disabled:opacity-60')}>
                  <Undo2 className={small} />
                </button>
              )}
            </span>
          )}
          {isExterior && (
            <>
              {photoroom && (
                <button
                  type="button"
                  onClick={() => void one(key, 'photoroom')}
                  disabled={off}
                  title={`Photoroom: ${mode === 'studio' ? 'showroom' : 'white'} background on this photo`}
                  aria-label="Studio Background on this photo"
                  className={cx(round, 'bg-violet-700 !text-white hover:bg-violet-800', busy && !spinning && 'opacity-60')}
                >
                  {spinning ? <Loader2 className={cx(small, 'animate-spin')} /> : <Sparkles className={small} />}
                </button>
              )}
              <button
                type="button"
                onClick={() => void one(key, 'custom')}
                disabled={off}
                title={`Our Studio: ${BACKDROPS.find((b) => b.id === backdrop)?.label} background on this photo`}
                aria-label="Our Studio on this photo"
                className={cx(round, 'bg-emerald-700 !text-white hover:bg-emerald-800', busy && !spinning && 'opacity-60')}
              >
                {spinning ? <Loader2 className={cx(small, 'animate-spin')} /> : <Aperture className={small} />}
              </button>
            </>
          )}
        </>
      );
    },
  };
}
