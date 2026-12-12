'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import {
  Brush,
  CheckCircle2,
  Clock,
  FilePlus2,
  ImagePlus,
  LayoutTemplate,
  Mail,
  MessageCircle,
  Mic,
  Palette,
  PanelTop,
  Phone,
  Plus,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useApi } from '@/lib/useApi';
import { useToast } from '@/components/toast';
import { Badge, Button, Input, Spinner, Textarea, cx } from '@/components/ui';

/* ─────────── Dealer Portal › Design & colors › "Add Pages" and "Build Your Own Theme" ─────────── */

type Category = 'ADD_PAGE' | 'CUSTOM_THEME';
type Status = 'NEW' | 'IN_REVIEW' | 'IN_PROGRESS' | 'COMPLETED' | 'DECLINED';
type Contact = 'PORTAL' | 'EMAIL' | 'PHONE';

type DesignRequest = {
  id: string;
  requestCategory: Category;
  designAreas: string[];
  pageSlug: string;
  layoutStyle: string;
  requestedSections: string[];
  title: string;
  targetPage: string;
  description: string;
  colorText?: string;
  images?: string[];
  voiceNoteUrl?: string;
  status: Status;
  adminNotes: string;
  createdAt: string;
  updatedAt: string;
};

type Data = {
  items: DesignRequest[];
  support: { email: string; phone: string; note: string };
  contact: { email: string; phone: string };
};

export const STATUS: Record<Status, { label: string; color: string; step: number }> = {
  NEW: { label: 'New', color: 'blue', step: 1 },
  IN_REVIEW: { label: 'In review', color: 'amber', step: 2 },
  IN_PROGRESS: { label: 'In progress', color: 'violet', step: 3 },
  COMPLETED: { label: 'Completed', color: 'green', step: 4 },
  DECLINED: { label: 'Declined', color: 'red', step: 0 },
};

export const AREAS: { id: string; label: string; desc: string; Icon: React.ElementType }[] = [
  { id: 'FULL_THEME', label: 'Full custom theme', desc: 'A bespoke website design made for your brand', Icon: Sparkles },
  { id: 'NEW_SECTION', label: 'Add new section to an existing page', desc: 'A new block on Home, Inventory, About…', Icon: LayoutTemplate },
  { id: 'COLORS_TYPOGRAPHY', label: 'Color scheme & typography', desc: 'Brand colors, light / dark look, fonts', Icon: Palette },
  { id: 'HEADER_FOOTER', label: 'Header / navigation / footer redesign', desc: 'Logo area, menu, footer layout', Icon: PanelTop },
  { id: 'WIDGET_BANNER', label: 'Custom interactive widget / banner', desc: 'Promo banner, trust badges, video showcase…', Icon: Brush },
];

const fmtDate = (s: string) => new Date(s).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const telHref = (p: string) => 'tel:' + p.replace(/[^\d+]/g, '');
const waHref = (p: string) => 'https://wa.me/' + p.replace(/\D/g, '');

/* ───────────────── sub-menu ───────────────── */

const TABS = [
  { href: '/dealer/design', label: 'Theme & colors', Icon: Palette },
  { href: '/dealer/design/pages', label: 'Add Pages', Icon: FilePlus2 },
  { href: '/dealer/design/custom', label: 'Build Your Own Theme', Icon: Sparkles },
];

/** Design & colors › Theme & colors | Add Pages | Build Your Own Theme */
export function DesignSubNav({ className }: { className?: string }) {
  const pathname = usePathname() || '';
  return (
    <nav aria-label="Design & colors" className={cx('flex flex-wrap gap-1 rounded-xl border border-slate-200 bg-slate-100/70 p-1', className)}>
      {TABS.map((t) => {
        const on = t.href === '/dealer/design' ? pathname === '/dealer/design' : pathname.startsWith(t.href);
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={on ? 'page' : undefined}
            className={cx(
              'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition sm:text-sm',
              on ? 'bg-white text-blue-700 shadow-sm ring-1 ring-slate-200' : 'text-slate-600 hover:bg-white/70 hover:text-slate-900',
            )}
          >
            <t.Icon className="h-4 w-4" /> {t.label}
          </Link>
        );
      })}
    </nav>
  );
}

/* ───────────────── page ───────────────── */

export function DesignRequests({ mode }: { mode: 'pages' | 'custom' }) {
  const { data, loading, error, reload } = useApi<Data>('/dealer/design-requests');

  // see the team's replies without reloading the page: when the dealer comes back to the tab — only if it is
  // visible, never two requests at once, and not more often than every 30 s
  const refreshing = useRef(false);
  const lastRefresh = useRef(Date.now());
  useEffect(() => {
    const onFocus = () => {
      if (document.visibilityState !== 'visible' || refreshing.current || Date.now() - lastRefresh.current < 30_000) return;
      refreshing.current = true;
      lastRefresh.current = Date.now();
      void Promise.resolve(reload()).finally(() => {
        refreshing.current = false;
      });
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [reload]);

  return (
    <div className="space-y-6">
      <div>
        <DesignSubNav />
        <div className="mt-5">
          <div className={cx('text-xs font-bold uppercase tracking-wider', mode === 'pages' ? 'text-blue-700' : 'text-emerald-700')}>Design & colors</div>
          <h1 className="mt-1 font-heading text-2xl font-extrabold text-slate-900">{mode === 'pages' ? 'Add Pages' : 'Build Your Own Theme'}</h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-500">Tell us what you need in a few words or record a quick voice note—our team will build it for you.</p>
        </div>
      </div>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <SimpleForm key={mode} mode={mode} data={data} onSent={reload} />
        <aside className="space-y-4">
          <SupportCard data={data} loading={loading} />
        </aside>
      </div>

      <MyRequests data={data} loading={loading} error={error} highlight={mode === 'pages' ? 'ADD_PAGE' : 'CUSTOM_THEME'} />
    </div>
  );
}

/* ───────────────── the simple form (Add Pages and Build Your Own Theme) ───────────────── */

const COLOR_PRESETS = ['Black & Gold', 'Navy & White', 'Red & Black', 'Blue & Silver', 'Green & White', 'Match my logo'];
const MAX_IMAGES = 10;
const MAX_IMAGE_MB = 15;
const MAX_VOICE_SECONDS = 5 * 60;

type Picked = { file: File; url: string };

const fmtTime = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** the browser's best audio format: WebM (Chrome / Android / Edge), Ogg (Firefox), MP4 (Safari / iPhone) */
function pickAudioMime(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  return ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/aac'].find((m) => MediaRecorder.isTypeSupported(m)) || '';
}
const audioExt = (type: string) => (/ogg/.test(type) ? 'ogg' : /mp4|aac|m4a/.test(type) ? 'm4a' : 'webm');

/** Record Voice Note: record → stop → listen → delete / record again */
function VoiceNote({ value, onChange, disabled }: { value: Blob | null; onChange: (b: Blob | null) => void; disabled?: boolean }) {
  const [state, setState] = useState<'idle' | 'recording'>('idle');
  const [secs, setSecs] = useState(0);
  const [err, setErr] = useState('');
  const rec = useRef<MediaRecorder | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const [preview, setPreview] = useState('');

  useEffect(() => {
    if (!value) {
      setPreview('');
      return;
    }
    const u = URL.createObjectURL(value);
    setPreview(u);
    return () => URL.revokeObjectURL(u);
  }, [value]);

  // leaving the page while recording: stop the microphone
  useEffect(
    () => () => {
      if (timer.current) clearInterval(timer.current);
      try {
        rec.current?.stream.getTracks().forEach((t) => t.stop());
      } catch {
        /* already stopped */
      }
    },
    [],
  );

  async function start() {
    setErr('');
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setErr('Voice notes are not supported in this browser. Please type your request instead.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = pickAudioMime();
      const r = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      const parts: BlobPart[] = [];
      r.ondataavailable = (e) => e.data.size && parts.push(e.data);
      r.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        if (timer.current) clearInterval(timer.current);
        const blob = new Blob(parts, { type: r.mimeType || mime || 'audio/webm' });
        onChange(blob.size ? blob : null);
        setState('idle');
      };
      rec.current = r;
      r.start(1000);
      setSecs(0);
      setState('recording');
      const t0 = Date.now();
      timer.current = setInterval(() => {
        const s = (Date.now() - t0) / 1000;
        setSecs(s);
        if (s >= MAX_VOICE_SECONDS && r.state === 'recording') r.stop();
      }, 250);
    } catch {
      setErr('We could not use your microphone. Please allow microphone access and try again.');
    }
  }

  const stop = () => rec.current?.state === 'recording' && rec.current.stop();

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
      {state === 'recording' ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-2 text-sm font-semibold text-red-600">
            <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-red-600" /> Recording… {fmtTime(secs)}
          </span>
          <Button type="button" variant="secondary" onClick={stop}>
            <Square className="h-4 w-4" /> Stop
          </Button>
        </div>
      ) : value && preview ? (
        <div className="flex flex-wrap items-center gap-3">
          <audio controls src={preview} className="h-10 max-w-full flex-1" />
          <Button type="button" variant="secondary" onClick={() => void start()} disabled={disabled}>
            <RotateCcw className="h-4 w-4" /> Re-record
          </Button>
          <button type="button" onClick={() => onChange(null)} disabled={disabled} className="inline-flex items-center gap-1 text-sm font-medium text-red-600 hover:underline">
            <Trash2 className="h-4 w-4" /> Delete
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="secondary" onClick={() => void start()} disabled={disabled}>
            <Mic className="h-4 w-4" /> Record Voice Note
          </Button>
          <span className="text-xs text-slate-500">Prefer to talk? Just tell us what you want.</span>
        </div>
      )}
      {err && <p className="mt-2 text-xs text-red-600">{err}</p>}
    </div>
  );
}

/** one file → /uploads/… (backend POST /dealer/design-requests/upload) */
async function uploadOne(file: Blob, name: string): Promise<string> {
  const form = new FormData();
  form.append('file', file, name);
  const r = await api<{ url: string }>('/dealer/design-requests/upload', { method: 'POST', form });
  return r.url;
}

function SimpleForm({ mode, data, onSent }: { mode: 'pages' | 'custom'; data: Data | null; onSent: () => Promise<void> | void }) {
  const toast = useToast();
  const [colors, setColors] = useState('');
  const [text, setText] = useState('');
  const [voice, setVoice] = useState<Blob | null>(null);
  const [images, setImages] = useState<Picked[]>([]);
  const [sending, setSending] = useState('');
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const page = mode === 'pages';

  useEffect(() => () => images.forEach((p) => URL.revokeObjectURL(p.url)), []); // eslint-disable-line react-hooks/exhaustive-deps

  function addImages(list: FileList | null) {
    setError('');
    const files = Array.from(list || []);
    const ok = files.filter((f) => (/^image\//.test(f.type) || /\.(heic|heif)$/i.test(f.name)) && f.size <= MAX_IMAGE_MB * 1024 * 1024);
    const room = MAX_IMAGES - images.length;
    if (ok.length < files.length) setError(`Some files were skipped — images only, up to ${MAX_IMAGE_MB} MB each.`);
    if (ok.length > room) setError(`You can add up to ${MAX_IMAGES} images.`);
    setImages((cur) => [...cur, ...ok.slice(0, Math.max(0, room)).map((file) => ({ file, url: URL.createObjectURL(file) }))]);
    if (fileRef.current) fileRef.current.value = '';
  }

  function removeImage(i: number) {
    setImages((cur) => {
      URL.revokeObjectURL(cur[i].url);
      return cur.filter((_, j) => j !== i);
    });
  }

  function addPreset(p: string) {
    setColors((c) => (c.trim() ? (c.includes(p) ? c : `${c.trim()}, ${p}`) : p));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (text.trim().length < 3 && !voice) {
      setError('Tell us what you need in a few words, or record a voice note.');
      return;
    }
    try {
      const urls: string[] = [];
      for (let i = 0; i < images.length; i++) {
        setSending(`Uploading image ${i + 1} of ${images.length}…`);
        urls.push(await uploadOne(images[i].file, images[i].file.name || `image-${i + 1}.jpg`));
      }
      let voiceNoteUrl = '';
      if (voice) {
        setSending('Uploading voice note…');
        voiceNoteUrl = await uploadOne(voice, `voice-note.${audioExt(voice.type)}`);
      }
      setSending('Sending…');
      await api('/dealer/design-requests', {
        method: 'POST',
        body: {
          form: 'simple',
          requestCategory: page ? 'ADD_PAGE' : 'CUSTOM_THEME',
          colorText: colors,
          description: text,
          images: urls,
          voiceNoteUrl,
          // the team can reach the dealer the usual way
          contactEmail: data?.contact.email || '',
          contactPhone: data?.contact.phone || '',
        },
      });
      images.forEach((p) => URL.revokeObjectURL(p.url));
      setColors('');
      setText('');
      setVoice(null);
      setImages([]);
      toast.ok('Request sent — our team will get back to you.');
      await onSent();
    } catch (err) {
      setError((err as Error).message || 'Something went wrong. Please try again.');
    } finally {
      setSending('');
    }
  }

  const busy = !!sending;
  return (
    <form onSubmit={submit} className="space-y-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
      {/* 1. colors */}
      <div>
        <label htmlFor="dr-colors" className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <Palette className="h-4 w-4 text-slate-500" /> Color preference
        </label>
        <Input id="dr-colors" className="mt-2" value={colors} onChange={(e) => setColors(e.target.value)} maxLength={200} placeholder="e.g. Black & Gold, Navy & White, or pick your colors" disabled={busy} />
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {COLOR_PRESETS.map((p) => (
            <button key={p} type="button" onClick={() => addPreset(p)} disabled={busy} className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:border-slate-300 hover:bg-slate-50">
              {p}
            </button>
          ))}
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-dashed border-slate-300 px-3 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50">
            <input type="color" className="h-4 w-4 cursor-pointer border-0 bg-transparent p-0" onChange={(e) => addPreset(e.target.value.toUpperCase())} disabled={busy} aria-label="Pick a color" />
            Pick a color
          </label>
        </div>
      </div>

      {/* 2. description + voice note */}
      <div>
        <label htmlFor="dr-text" className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <MessageCircle className="h-4 w-4 text-slate-500" /> {page ? 'What do you want added?' : 'What do you want built?'}
        </label>
        <Textarea
          id="dr-text"
          className="mt-2"
          rows={5}
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={5000}
          disabled={busy}
          placeholder={page ? 'e.g. A Service page with our hours, a photo of the shop and a button to book an appointment.' : 'e.g. A bold, modern look like a luxury dealer, with big photos of our cars on the home page.'}
        />
        <div className="mt-2">
          <VoiceNote value={voice} onChange={setVoice} disabled={busy} />
        </div>
      </div>

      {/* 3. images */}
      <div>
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <ImagePlus className="h-4 w-4 text-slate-500" /> Upload reference or custom images
        </div>
        <p className="mt-0.5 text-xs text-slate-500">Logos, banners, shop photos or screenshots of websites you like.</p>
        <div className="mt-2 flex flex-wrap gap-3">
          {images.map((p, i) => (
            <figure key={p.url} className="relative h-24 w-24 overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.url} alt={p.file.name} className="h-full w-full object-cover" onError={(e) => ((e.target as HTMLImageElement).style.visibility = 'hidden')} />
              <button type="button" onClick={() => removeImage(i)} disabled={busy} aria-label={`Remove ${p.file.name}`} className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80">
                <X className="h-3.5 w-3.5" />
              </button>
            </figure>
          ))}
          {images.length < MAX_IMAGES && (
            <button type="button" onClick={() => fileRef.current?.click()} disabled={busy} className="flex h-24 w-24 flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed border-slate-300 text-xs font-medium text-slate-500 hover:border-blue-400 hover:text-blue-700">
              <Plus className="h-5 w-5" /> Add images
            </button>
          )}
        </div>
        <input ref={fileRef} type="file" accept="image/*,.heic,.heif" multiple hidden onChange={(e) => addImages(e.target.files)} />
      </div>

      {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      <div className="flex flex-wrap items-center justify-end gap-3 border-t border-slate-100 pt-4">
        {sending && <span className="text-xs text-slate-500">{sending}</span>}
        <Button type="submit" loading={busy}>
          <Send className="h-4 w-4" /> Send request
        </Button>
      </div>
    </form>
  );
}

/* ───────────────── side cards ───────────────── */

function SupportCard({ data, loading }: { data: Data | null; loading: boolean }) {
  const support = data?.support;
  return (
    <div className="rounded-2xl border border-slate-200 bg-gradient-to-br from-slate-900 to-slate-800 p-5 text-white shadow-sm">
      <div className="flex items-center gap-2 text-sm font-semibold">
        <Sparkles className="h-4 w-4 text-amber-300" /> Need to discuss directly?
      </div>
      <p className="mt-1 text-sm text-slate-300">{support?.note || 'Talk to the platform team about your idea — we are happy to help you plan it.'}</p>
      <div className="mt-4 space-y-2">
        {support?.email && (
          <a href={`mailto:${support.email}?subject=${encodeURIComponent('Website request')}`} className="flex items-center gap-3 rounded-xl bg-white/10 px-3 py-2.5 text-sm font-medium hover:bg-white/15">
            <Mail className="h-4 w-4 text-blue-300" /> <span className="truncate">{support.email}</span>
          </a>
        )}
        {support?.phone && (
          <>
            <a href={telHref(support.phone)} className="flex items-center gap-3 rounded-xl bg-white/10 px-3 py-2.5 text-sm font-medium hover:bg-white/15">
              <Phone className="h-4 w-4 text-emerald-300" /> {support.phone}
            </a>
            <a href={waHref(support.phone)} target="_blank" rel="noopener" className="flex items-center gap-3 rounded-xl bg-emerald-500/90 px-3 py-2.5 text-sm font-semibold text-white hover:bg-emerald-500">
              <MessageCircle className="h-4 w-4" /> Message on WhatsApp
            </a>
          </>
        )}
        {data && !support?.email && !support?.phone && <p className="rounded-xl bg-white/10 px-3 py-2.5 text-xs text-slate-300">Send a request with the form — the team replies here.</p>}
        {!data && loading && <Spinner className="h-4 w-4" />}
      </div>
    </div>
  );
}

/* ───────────────── My requests (both views) ───────────────── */

function MyRequests({ data, loading, error, highlight }: { data: Data | null; loading: boolean; error: string; highlight: Category }) {
  const [show, setShow] = useState<'all' | Category>('all');
  const all = data?.items || [];
  const items = show === 'all' ? all : all.filter((r) => r.requestCategory === show);
  const count = (c: Category) => all.filter((r) => r.requestCategory === c).length;
  return (
    <div className="rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
        <div>
          <div className="font-semibold text-slate-900">My requests</div>
          <div className="text-xs text-slate-500">Status and replies from the platform team.</div>
        </div>
        <div className="flex items-center gap-1.5">
          {loading && data && <Spinner className="h-4 w-4 text-slate-400" />}
          {(
            [
              ['all', `All (${all.length})`, ''],
              ['ADD_PAGE', `Pages (${count('ADD_PAGE')})`, 'blue'],
              ['CUSTOM_THEME', `Own theme (${count('CUSTOM_THEME')})`, 'green'],
            ] as const
          ).map(([v, l, c]) => (
            <button
              key={v}
              onClick={() => setShow(v)}
              className={cx(
                'rounded-full px-3 py-1 text-xs font-semibold transition',
                show === v ? (c === 'blue' ? 'bg-blue-600 text-white' : c === 'green' ? 'bg-emerald-600 text-white' : 'bg-slate-900 text-white') : 'bg-slate-100 text-slate-600 hover:bg-slate-200',
                v === highlight && show !== v && 'ring-1 ring-inset ring-slate-300',
              )}
            >
              {l}
            </button>
          ))}
        </div>
      </div>
      {error && <p className="px-5 py-4 text-sm text-red-700">{error}</p>}
      {!error && !items.length && <div className="px-5 py-10 text-center text-sm text-slate-500">{loading ? 'Loading…' : 'No requests yet — your requests and their progress will show here.'}</div>}
      <ul className="divide-y divide-slate-100">
        {items.map((r) => {
          const st = STATUS[r.status] || STATUS.NEW;
          const page = r.requestCategory === 'ADD_PAGE';
          return (
            <li key={r.id} className={cx('border-l-4 px-5 py-4', page ? 'border-l-blue-500' : 'border-l-emerald-500')}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <b className="text-slate-900">{r.title}</b>
                    <span className={cx('rounded-full px-2 py-0.5 text-[11px] font-bold', page ? 'bg-blue-100 text-blue-700' : 'bg-emerald-100 text-emerald-700')}>{page ? 'Add Pages' : 'Build Your Own Theme'}</span>
                  </div>
                  <div className="mt-0.5 text-xs text-slate-500">
                    {page && r.pageSlug && <span className="font-mono">/{r.pageSlug} · </span>}
                    {!page && r.designAreas?.length > 0 && <>{r.designAreas.map((a) => AREAS.find((x) => x.id === a)?.label || a).join(', ')} · </>}
                    {r.voiceNoteUrl && <>Voice note · </>}
                    {r.images && r.images.length > 0 && <>{r.images.length} image{r.images.length === 1 ? '' : 's'} · </>}
                    Sent {fmtDate(r.createdAt)}
                    {r.updatedAt !== r.createdAt && <> · Updated {fmtDate(r.updatedAt)}</>}
                  </div>
                </div>
                <Badge color={st.color}>
                  {r.status === 'COMPLETED' ? <CheckCircle2 className="h-3 w-3" /> : <Clock className="h-3 w-3" />} {st.label}
                </Badge>
              </div>
              {st.step > 0 && (
                <div className="mt-3 flex max-w-md gap-1.5" aria-label={`Step ${st.step} of 4`}>
                  {[1, 2, 3, 4].map((n) => (
                    <span key={n} className={cx('h-1.5 flex-1 rounded-full', n <= st.step ? (st.step === 4 ? 'bg-emerald-500' : page ? 'bg-blue-600' : 'bg-emerald-600') : 'bg-slate-200')} />
                  ))}
                </div>
              )}
              {r.adminNotes && (
                <div className="mt-3 rounded-xl border border-blue-100 bg-blue-50/60 px-3 py-2 text-sm text-slate-700">
                  <div className="mb-0.5 text-[11px] font-bold uppercase tracking-wide text-blue-700">Reply from the team</div>
                  <p className="whitespace-pre-line">{r.adminNotes}</p>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
