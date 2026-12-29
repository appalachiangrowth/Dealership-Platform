'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, ImagePlus, Link2, RotateCw, Sparkles, Upload, Wand2 } from 'lucide-react';
import { api, mediaUrl } from '@/lib/api';
import { rotateImageSource } from '@/lib/ai';
import { PhotoGrid, type PendingPhoto } from './PhotoGrid';
import { UploadProgress } from './UploadProgress';
import { STUDIO_CONCURRENCY, UPLOAD_CONCURRENCY, optimizePhoto, runPool } from '@/lib/photo-upload';
import { PHOTO_STUDIO_ENABLED, type StudioChoice, studioUploadQuery, useStudioChoice, useStudioInfo, useStudioStatus, useStudioSwitch } from '@/lib/photo-studio';
import { PhotoStudio, type StudioResult } from './PhotoStudio';
import type { StudioBackground } from './StudioBackground';
import { useToast } from './toast';
import { Button, Input, Spinner, Toggle, cx } from './ui';

/**
 * Vehicle photos are always stored as .jpeg by the server (any format: JPG, PNG, WebP, AVIF, HEIC, GIF, BMP — rotated
 * upright, transparency on white). Here, very large photos are only made smaller before the upload so it is faster;
 * formats this browser cannot read (HEIC on most browsers) are sent as they are and converted by the server.
 */
const MAX_SIDE = 2400;
async function webReady(f: File): Promise<File> {
  if (!/^image\//.test(f.type) || f.type === 'image/gif') return f;
  const okType = f.type === 'image/jpeg' || f.type === 'image/png';
  if (okType && f.size <= 2.5 * 1024 * 1024) return f;
  try {
    const bmp = await createImageBitmap(f);
    const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    if (okType && k === 1 && f.type === 'image/png') return f; // keep PNG transparency when no resize is needed
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k);
    c.height = Math.round(bmp.height * k);
    const g = c.getContext('2d');
    if (!g) return f;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.88));
    if (!blob) return f;
    return new File([blob], f.name.replace(/\.[a-z0-9]+$/i, '') + '.jpg', { type: 'image/jpeg' });
  } catch {
    return f; // the browser cannot read this format: the server decides
  }
}

/** what the photo pickers accept (HEIC / AVIF named too: some systems do not count them as image/*) */
export const PHOTO_ACCEPT = 'image/*,.jpg,.jpeg,.png,.webp,.avif,.heic,.heif,.gif,.bmp';

/** A pasted web photo link → downloaded by the server and saved as one of the dealer's own .jpeg photos. */
export async function photoFromLink(link: string, enhance: boolean, background?: string): Promise<{ url: string; enhanced: boolean; note: string }> {
  // Photo Studio off for this portal: never ask the server to put a linked photo on a studio background
  const useStudio = PHOTO_STUDIO_ENABLED && enhance;
  const r = await api<{ url: string; enhanced?: boolean; enhanceNote?: string }>('/dealer/media/from-url', {
    body: { url: link, enhance: useStudio, background: useStudio ? background : undefined },
  });
  return { url: r.url, enhanced: !!r.enhanced, note: r.enhanceNote || '' };
}

/**
 * One vehicle photo → its address on the server. Big phone photos are made smaller first (optimizePhoto);
 * `optimize: false` for a photo that was already optimized (Add Vehicle prepares them when they are picked).
 */
export async function uploadPhoto(file: File, opts: { optimize?: boolean } = {}): Promise<string> {
  const form = new FormData();
  form.append('files', opts.optimize === false ? file : await optimizePhoto(file, file.name));
  const r = await api<{ files: { url: string }[]; errors: { file: string; error: string }[] }>('/dealer/media', { form });
  if (r.errors.length) throw new Error(r.errors.map((e) => `${e.file}: ${e.error}`).join('\n'));
  return r.files[0].url;
}

export async function uploadFiles(files: FileList | File[], folder?: string): Promise<string[]> {
  if (!folder) {
    // vehicle photos: one photo per request, 6 at a time (the server handles the photos of one request one by one)
    const list = Array.from(files);
    const urls: string[] = new Array(list.length);
    const errors: string[] = [];
    await runPool(list, UPLOAD_CONCURRENCY, async (f, i) => {
      try {
        urls[i] = await uploadPhoto(f);
      } catch (e) {
        errors.push((e as Error).message);
      }
    });
    if (errors.length) throw new Error(errors.join('\n'));
    return urls;
  }
  const form = new FormData();
  for (const f of Array.from(files)) form.append('files', await webReady(f));
  const r = await api<{ files: { url: string }[]; errors: { file: string; error: string }[] }>(`/dealer/media${folder ? `?folder=${folder}` : ''}`, { form });
  if (r.errors.length) throw new Error(r.errors.map((e) => `${e.file}: ${e.error}`).join('\n'));
  return r.files.map((f) => f.url);
}

/**
 * One vehicle photo put on a Photo Studio background (default: white cyclorama studio), or kept as it is
 * (enhanced = false + note why). One photo per request, so no request waits too long.
 */
export async function uploadStudioPhoto(file: File, choice?: StudioChoice): Promise<{ url: string; enhanced: boolean; note: string }> {
  // Photo Studio off for this portal: a plain upload, never a background replacement
  if (!PHOTO_STUDIO_ENABLED) return { url: await uploadPhoto(file), enhanced: false, note: '' };
  const form = new FormData();
  form.append('files', await optimizePhoto(file, file.name));
  const r = await api<{ files: { url: string; enhanced?: boolean; enhanceNote?: string }[]; errors: { file: string; error: string }[] }>(
    `/dealer/media?${choice ? studioUploadQuery(choice) : 'enhance=1'}`,
    { form },
  );
  if (r.errors.length) throw new Error(r.errors.map((e) => `${e.file}: ${e.error}`).join('\n'));
  const f = r.files[0];
  return { url: f.url, enhanced: !!f.enhanced, note: f.enhanceNote || '' };
}

/**
 * Ordered photo list for a vehicle or post. First photo = cover.
 * studio: show the "Auto White Studio Background" switch (vehicle photos) — on by default, remembered in this browser.
 * background: the "Studio Background" buttons of StudioBackground.tsx (vehicle photos).
 */
export function ImageUploader({ value, onChange, max = 60, studio: studioProp = false, background }: { value: string[]; onChange: (v: string[]) => void; max?: number; studio?: boolean; background?: StudioBackground | null }) {
  // Photo Studio / Enhance / "Studio background on upload" are turned off for this portal (lib/photo-studio.ts)
  const studio = studioProp && PHOTO_STUDIO_ENABLED;
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState('');
  const [linkBusy, setLinkBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const [studioOn, setStudioOn] = useStudioSwitch();
  const studioStatus = useStudioStatus();
  const studioInfo = useStudioInfo();
  const [choice] = useStudioChoice();
  /** photos ticked for the Photo Studio (urls) */
  const [picked, setPicked] = useState<string[]>([]);
  const [studioOpen, setStudioOpen] = useState<{ photos: string[]; start: number } | null>(null);
  const [rotatingUrl, setRotatingUrl] = useState<string | null>(null);
  const rotateOne = async (u: string) => {
    if (rotatingUrl) return;
    setRotatingUrl(u);
    try {
      const r = await rotateImageSource(mediaUrl(u), 90);
      URL.revokeObjectURL(r.url);
      const nextUrl = await uploadPhoto(new File([r.blob], 'rotated.jpg', { type: 'image/jpeg' }), { optimize: false });
      background?.rotated(u, nextUrl);
      onChange(valueRef.current.map((x) => (x === u ? nextUrl : x)));
    } catch (e) {
      toast.error((e as Error)?.message || 'Could not rotate photo.');
    } finally {
      setRotatingUrl(null);
    }
  };
  const bgName =
    choice.id.startsWith('transparent') ? 'a transparent cut-out' : choice.id === 'custom' ? 'your custom background' : studioInfo?.backgrounds.find((b) => b.id === choice.id)?.name || 'White Cyclorama Studio';
  /** live progress of the photos being uploaded (or put on a studio background) */
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  /** the photos on their way: local previews shown the moment they are picked */
  const [pending, setPending] = useState<PendingPhoto[]>([]);
  /** "✓ 18 photos uploaded" for a moment after a batch */
  const [finished, setFinished] = useState<number | null>(null);
  useEffect(() => {
    if (finished === null) return;
    const t = setTimeout(() => setFinished(null), 3500);
    return () => clearTimeout(t);
  }, [finished]);
  // the latest photo list (photos finishing while the list was reordered or changed are added to the current list)
  const valueRef = useRef(value);
  valueRef.current = value;
  // local previews (object URLs): each one is released when its photo arrives, and all of them when leaving the page
  const previews = useRef(new Set<string>());
  useEffect(() => {
    const set = previews.current;
    return () => {
      set.forEach((u) => URL.revokeObjectURL(u));
      set.clear();
    };
  }, []);
  const toast = useToast();
  // a server without the feature saves photos as they are, so only ask for it when it is (or may be) installed
  const enhance = studio && studioOn && studioStatus?.available !== false;

  async function add(files: FileList | File[]) {
    if (!files.length) return;
    if (busy) return toast.error('Please wait until the photos being uploaded are done.');
    const list = Array.from(files).slice(0, Math.max(0, max - valueRef.current.length));
    if (!list.length) return toast.error(`At most ${max} photos`);
    // every photo shows up at once as a local preview; it is replaced by the uploaded photo when that is done
    const stamp = Date.now();
    const items = list.map((file, i) => {
      const src = URL.createObjectURL(file);
      previews.current.add(src);
      return { key: `up-${stamp}-${i}`, file, src };
    });
    setBusy(true);
    setFinished(null);
    setPending(items.map(({ key, src }) => ({ key, src })));
    setProgress({ done: 0, total: items.length });
    const results: (string | null | undefined)[] = new Array(items.length); // undefined = on its way, null = failed
    let flushed = 0;
    let done = 0;
    let ok = 0;
    let enhanced = 0;
    const kept: string[] = [];
    const failed: string[] = [];
    // photos are added in the order they were picked: each finished one joins the list once the ones before it are in
    const flush = () => {
      const urls: string[] = [];
      const gone: typeof items = [];
      while (flushed < items.length && results[flushed] !== undefined) {
        const r = results[flushed];
        if (r) urls.push(r);
        gone.push(items[flushed]);
        flushed++;
      }
      if (!gone.length) return;
      if (urls.length) {
        const next = [...valueRef.current, ...urls].slice(0, max);
        valueRef.current = next;
        onChange(next);
      }
      const keys = new Set(gone.map((x) => x.key));
      setPending((p) => p.filter((x) => !keys.has(x.key)));
      for (const x of gone) {
        URL.revokeObjectURL(x.src);
        previews.current.delete(x.src);
      }
    };
    try {
      // pipelined: each photo is resized and uploaded in its own slot, 6 at a time (3 with a studio background, heavy
      // work on the server); photos already on the vehicle are never sent again — only these new files
      await runPool(items, enhance ? STUDIO_CONCURRENCY : UPLOAD_CONCURRENCY, async (it, i) => {
        try {
          if (enhance) {
            const r = await uploadStudioPhoto(it.file, choice);
            results[i] = r.url;
            if (r.enhanced) enhanced++;
            else kept.push(`${it.file.name}: ${r.note || 'kept as it is'}`);
          } else {
            results[i] = await uploadPhoto(it.file);
          }
          ok++;
        } catch (err) {
          results[i] = null;
          failed.push(`${it.file.name}: ${(err as Error).message}`);
        }
        done++;
        setProgress({ done, total: items.length });
        flush();
      });
      if (enhanced) toast.ok(`${enhanced} photo${enhanced === 1 ? '' : 's'} put on ${bgName}`);
      if (kept.length) toast.ok(`${kept.length} photo${kept.length === 1 ? '' : 's'} kept as uploaded (${kept.slice(0, 3).join(' · ')}${kept.length > 3 ? ' …' : ''})`);
      if (failed.length) toast.error(failed.join('\n'));
    } finally {
      // anything left (should not happen) is cleared with its preview
      setPending([]);
      for (const x of items) {
        if (previews.current.delete(x.src)) URL.revokeObjectURL(x.src);
      }
      setBusy(false);
      setProgress(null);
      if (ok) setFinished(ok);
    }
  }


  /** Photo Studio results: replace each original in place, or add the new photo right after it */
  const studioDone = (results: StudioResult[], mode: 'replace' | 'new') => {
    let next = [...value];
    for (const r of results) {
      const i = next.indexOf(r.source);
      if (mode === 'replace') next = i >= 0 ? next.map((u, k) => (k === i ? r.url : u)) : [...next, r.url];
      else next = i >= 0 ? [...next.slice(0, i + 1), r.url, ...next.slice(i + 1)] : [...next, r.url];
    }
    onChange(next.slice(0, max));
    setPicked([]);
  };
  const togglePick = (u: string) => setPicked((p) => (p.includes(u) ? p.filter((x) => x !== u) : [...p, u]));
  const studioReady = studio && studioStatus?.available !== false;


  return (
    <div>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          void add(e.dataTransfer.files);
        }}
        aria-busy={busy}
        className={cx('vf-drop rounded-xl border-2 border-dashed p-4 transition', drag || busy ? 'vf-over border-blue-500 bg-blue-50' : 'border-slate-300 bg-slate-50')}
      >
        {/* live upload progress (uploading / done) */}
        <UploadProgress
          done={progress?.done ?? 0}
          total={progress?.total ?? 0}
          label={enhance && busy ? 'Uploading photos and adding the studio background' : linkBusy ? 'Adding the photo' : 'Uploading photos'}
          finished={finished}
        />
        {studioReady && value.length > 0 && (
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => setStudioOpen({ photos: picked.length ? value.filter((u) => picked.includes(u)) : [value[0]], start: 0 })}
            >
              <Wand2 className="h-4 w-4" /> {picked.length > 1 ? `Enhance ${picked.length} selected photos` : picked.length === 1 ? 'Enhance selected photo' : 'Open Photo Studio'}
            </Button>
            <button type="button" className="text-xs font-semibold text-slate-600 hover:text-blue-700" onClick={() => setPicked(picked.length === value.length ? [] : [...value])}>
              {picked.length === value.length ? 'Clear selection' : 'Select all'}
            </button>
            <span className="text-xs text-slate-500">Tick photos to enhance several at once.</span>
          </div>
        )}
        {background?.bar}
        {background?.dialog}
        {(value.length > 0 || pending.length > 0) && (
          <>
          {/* shared PhotoGrid: same look and drag-and-drop as Add Vehicle (drag a photo anywhere; slot 1 = Cover Photo) */}
          <div className="mb-4">
            <PhotoGrid items={value} onChange={onChange} keyOf={(u) => u} srcOf={(u) => mediaUrl(u)} pending={pending}
              actions={(u) => (
                <>
                  {background?.photoButtons(u)}
                  <button
                    type="button"
                    onClick={() => void rotateOne(u)}
                    disabled={rotatingUrl === u || !!background?.busy}
                    className="flex h-7 w-7 items-center justify-center rounded-full bg-white/95 text-slate-700 shadow transition hover:bg-slate-100 disabled:opacity-50"
                    title="Rotate 90° clockwise"
                    aria-label="Rotate photo 90° clockwise"
                  >
                    <RotateCw className={cx('h-3.5 w-3.5', rotatingUrl === u && 'animate-spin')} />
                  </button>
                  {studioReady && (
                    <>
                      <button
                        type="button"
                        onClick={() => togglePick(u)}
                        title={picked.includes(u) ? 'Unselect' : 'Select for Photo Studio'}
                        aria-pressed={picked.includes(u)}
                        className={cx(
                          'flex h-7 w-7 items-center justify-center rounded-full border-2 shadow transition',
                          picked.includes(u) ? 'border-blue-600 bg-blue-600 text-white' : 'border-white bg-black/35 text-transparent hover:text-white/70',
                        )}
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setStudioOpen({ photos: [u], start: 0 })}
                        className="flex h-7 w-7 items-center justify-center rounded-full bg-white/95 text-blue-700 shadow transition hover:bg-blue-50"
                        title="Photo Studio: change background"
                        aria-label="Photo Studio: change background"
                      >
                        <Wand2 className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                </>
              )} />
          </div>
          </>
        )}
        {studio && (
          <div className="mb-3 flex flex-wrap items-start justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2">
            <Toggle
              checked={studioOn}
              onChange={setStudioOn}
              label="Studio background on upload"
              desc={
                studioStatus && !studioStatus.available
                  ? `Not set up on the server yet — photos are saved as uploaded (${studioStatus.reason}).`
                  : `New photos go on ${bgName}. Interior and close-up photos are kept as they are.`
              }
            />
            {studioReady ? (
              <button type="button" className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:underline" onClick={() => setStudioOpen({ photos: value.length ? [value[0]] : [], start: 0 })} disabled={!value.length} title={value.length ? 'Choose the background in Photo Studio' : 'Add a photo first'}>
                <Sparkles className="h-4 w-4" /> Change background
              </button>
            ) : (
              <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" />
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="secondary" onClick={() => ref.current?.click()} disabled={busy} aria-disabled={busy}>
            <Upload className="h-4 w-4" /> {busy ? 'Uploading…' : 'Upload photos'}
          </Button>
          <span className="text-xs text-slate-500">or drag photos here · JPG, PNG, WebP, AVIF, HEIC, GIF · saved as JPEG · first photo is the cover</span>
          <input
            ref={ref}
            type="file"
            accept={PHOTO_ACCEPT}
            multiple
            hidden
            disabled={busy}
            onChange={(e) => {
              if (e.target.files) void add(e.target.files);
              e.target.value = '';
            }}
          />
        </div>
        <div className="mt-3 flex gap-2">
          <div className="relative flex-1">
            <Link2 className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <Input className="pl-9" placeholder="…or paste a photo link (https://…)" value={url} onChange={(e) => setUrl(e.target.value)} />
          </div>
          <Button
            type="button"
            variant="secondary"
            loading={linkBusy}
            onClick={async () => {
              const link = url.trim();
              if (!/^https?:\/\//.test(link)) return toast.error('Paste a link that starts with https://');
              if (value.length >= max) return toast.error(`At most ${max} photos`);
              // the photo is copied to the dealership's own photos as a .jpeg (feeds always get a .jpeg link)
              setLinkBusy(true);
              if (enhance) setProgress({ done: 0, total: 1 });
              try {
                const r = await photoFromLink(link, enhance, choice.id === 'custom' ? undefined : choice.id);
                onChange([...valueRef.current, r.url].slice(0, max));
                setUrl('');
                if (r.enhanced) toast.ok(`Photo put on ${bgName}`);
                else if (enhance && r.note) toast.ok(`Photo saved as JPEG (kept as it is: ${r.note})`);
              } catch (e) {
                toast.error(`${(e as Error).message}. Download the photo and upload it instead.`);
              } finally {
                setLinkBusy(false);
                setProgress(null);
              }
            }}
          >
            Add link
          </Button>
        </div>
      </div>
      {studio && studioOpen && studioOpen.photos.length > 0 && (
        <PhotoStudio photos={studioOpen.photos} start={studioOpen.start} onClose={() => setStudioOpen(null)} onDone={studioDone} />
      )}
    </div>
  );
}

/** One image (logo, cover, share image). */
export function SingleImage({ value, onChange, folder = 'site', label = 'Upload image', round }: { value: string; onChange: (v: string) => void; folder?: string; label?: string; round?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  return (
    <div className="flex items-center gap-4">
      <div className={cx('flex h-20 w-20 items-center justify-center overflow-hidden bg-slate-100 ring-1 ring-slate-200', round ? 'rounded-full' : 'rounded-xl')}>
        {busy ? <Spinner /> : value ? <img src={mediaUrl(value)} alt="" className="h-full w-full object-contain" /> : <ImagePlus className="h-6 w-6 text-slate-400" />}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" size="sm" onClick={() => ref.current?.click()}>
          {label}
        </Button>
        {value && (
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange('')}>
            Remove
          </Button>
        )}
      </div>
      <input
        ref={ref}
        type="file"
        accept="image/*"
        hidden
        onChange={async (e) => {
          if (!e.target.files?.length) return;
          setBusy(true);
          try {
            const [u] = await uploadFiles(e.target.files, folder);
            onChange(u);
          } catch (err) {
            toast.error((err as Error).message);
          } finally {
            setBusy(false);
            e.target.value = '';
          }
        }}
      />
    </div>
  );
}
