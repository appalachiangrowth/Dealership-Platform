'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import {
  Brush,
  FilePlus2,
  ImagePlus,
  LayoutTemplate,
  Mail,
  MessageCircle,
  Palette,
  PanelTop,
  Phone,
  Plus,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useApi } from '@/lib/useApi';
import { useToast } from '@/components/toast';
import { Badge, Button, Drawer, Input, Spinner, Textarea, cx } from '@/components/ui';
import { audioExt, messageText, QuoteCard, REQUESTS_CHANGED, RequestStepper, RequestThread, requestsChanged, STATUS, stepsOf, uploadRequestFile, VoiceNote, type Picked, type RequestStatus, type ThreadData, type ThreadRequest } from '@/components/RequestThread';

/* ─────────── Dealer Portal › Design & colors › "Add Pages" and "Build Your Own Theme" ─────────── */

type Category = 'ADD_PAGE' | 'CUSTOM_THEME' | 'SEO';
const TRACKS: Record<Category, { label: string; tag: string; border: string }> = {
  ADD_PAGE: { label: 'Add Pages', tag: 'bg-blue-100 text-blue-800', border: 'border-l-blue-500' },
  CUSTOM_THEME: { label: 'Build Your Own Theme', tag: 'bg-emerald-100 text-emerald-800', border: 'border-l-emerald-500' },
  SEO: { label: 'SEO Services', tag: 'bg-amber-100 text-amber-900', border: 'border-l-amber-500' },
};

type DesignRequest = ThreadRequest & {
  requestCategory: Category;
  designAreas: string[];
  pageSlug: string;
  layoutStyle: string;
  requestedSections: string[];
  targetPage: string;
  updatedAt: string;
};

export type RequestsData = {
  items: DesignRequest[];
  support: { email: string; phone: string; note: string };
  contact: { email: string; phone: string };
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

/** the dealership's requests of one track (SEO on its own page; the two design tracks share one list), and the open chat */
export function useRequests(track: Category) {
  const { data, loading, error, reload } = useApi<RequestsData>('/dealer/design-requests');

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
    // and every 30 s while the page is open, and at once after something happened in a chat
    const onChange = () => void reload();
    const timer = setInterval(onFocus, 30_000);
    window.addEventListener(REQUESTS_CHANGED, onChange);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener(REQUESTS_CHANGED, onChange);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [reload]);

  const items = (data?.items || []).filter((r) => (r.requestCategory === 'SEO') === (track === 'SEO'));
  const [openId, setOpenId] = useState(''); // the request whose chat is open
  const [pickedId, setPickedId] = useState(''); // the request shown in the tracker at the top (the last one opened)
  const openChat = (id: string) => {
    setPickedId(id);
    setOpenId(id);
  };
  const ofTrack = items.filter((r) => r.requestCategory === track);
  // top tracker: the one opened last, else a new reply, else the request still being worked on, else the latest
  const top = items.find((r) => r.id === pickedId) || ofTrack.find((r) => r.unread) || ofTrack.find((r) => r.status !== 'COMPLETED' && r.status !== 'DECLINED') || ofTrack[0];
  const opened = items.find((r) => r.id === openId);
  return { data: data && { ...data, items }, loading, error, reload, top, opened, openChat, closeChat: () => setOpenId('') };
}

export function DesignRequests({ mode }: { mode: 'pages' | 'custom' }) {
  const track: Category = mode === 'pages' ? 'ADD_PAGE' : 'CUSTOM_THEME';
  const { data, loading, error, reload, top, opened, openChat, closeChat } = useRequests(track);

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

      {top && <ProgressPanel request={top} onOpen={() => openChat(top.id)} />}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <SimpleForm key={mode} mode={mode} data={data} onSent={reload} />
        <aside className="space-y-4">
          <SupportCard data={data} loading={loading} />
        </aside>
      </div>

      <RequestList data={data} loading={loading} error={error} track={track} onOpen={openChat} />
      {opened && <ChatDrawer key={opened.id} request={opened} onClose={closeChat} />}
    </div>
  );
}

/* ───────────────── the simple form (Add Pages and Build Your Own Theme) ───────────────── */

const COLOR_PRESETS = ['Black & Gold', 'Navy & White', 'Red & Black', 'Blue & Silver', 'Green & White', 'Match my logo'];
const MAX_IMAGES = 10;
const MAX_IMAGE_MB = 15;
const BASE = '/dealer/design-requests';
const UPLOAD = `${BASE}/upload`;

function SimpleForm({ mode, data, onSent }: { mode: 'pages' | 'custom'; data: RequestsData | null; onSent: () => Promise<void> | void }) {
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
        urls.push(await uploadRequestFile(UPLOAD, images[i].file, images[i].file.name || `image-${i + 1}.jpg`));
      }
      let voiceNoteUrl = '';
      if (voice) {
        setSending('Uploading voice note…');
        voiceNoteUrl = await uploadRequestFile(UPLOAD, voice, `voice-note.${audioExt(voice.type)}`);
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
        <Input id="dr-colors" className="mt-2" value={colors} onChange={(e) => setColors(e.target.value)} maxLength={200} placeholder="" disabled={busy} />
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
          placeholder=""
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

export function SupportCard({ data, loading }: { data: RequestsData | null; loading: boolean }) {
  const support = data?.support;
  return (
    <div className="rounded-2xl border border-slate-200 bg-gradient-to-br from-slate-900 to-slate-800 p-5 text-white shadow-sm">
      <div className="flex items-center gap-2 text-sm font-semibold">
        <Sparkles className="h-4 w-4 text-amber-300" /> Need to discuss directly?
      </div>
      <p className="mt-1 text-sm text-slate-300">{support?.note || 'Talk to the platform team about your idea.'}</p>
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
        {data && !support?.email && !support?.phone && <p className="rounded-xl bg-white/10 px-3 py-2.5 text-xs text-slate-300">Share your vision above, and let&apos;s bring it to life with our creativity!</p>}
        {!data && loading && <Spinner className="h-4 w-4" />}
      </div>
    </div>
  );
}

/* ───────────────── progress of one request, at the top of the page ───────────────── */

const NEXT: Record<RequestStatus, string> = {
  NEW: 'We have your request and will look at it soon.',
  IN_REVIEW: 'Our team is looking at your request.',
  NEEDS_INFO: 'We need something from you. Please answer in the chat.',
  PAYMENT_ASSIGNED: 'Your payment is ready. Work starts once it is confirmed.',
  IN_PROGRESS: 'Our team is working on it now.',
  COMPLETED: 'All done. Write to us in the chat if you need a change.',
  DECLINED: '',
};

function TrackTag({ track }: { track: Category }) {
  const t = TRACKS[track] || TRACKS.CUSTOM_THEME;
  return <span className={cx('rounded-full px-2 py-0.5 text-[11px] font-bold', t.tag)}>{t.label}</span>;
}

const NewReply = ({ n }: { n: number }) => (
  <span className="inline-flex items-center gap-1 rounded-full bg-blue-700 px-2 py-0.5 text-[11px] font-bold text-white">
    <MessageCircle className="h-3 w-3" /> {n === 1 ? 'New reply' : `${n} new replies`}
  </span>
);

export function ProgressPanel({ request: r, onOpen }: { request: DesignRequest; onOpen: () => void }) {
  const due = r.quote?.status === 'SENT';
  return (
    <section aria-label="Request progress" className="rounded-2xl border border-slate-300 bg-white p-5 shadow-sm">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <b className="break-words text-slate-900">{r.title}</b>
            <TrackTag track={r.requestCategory} />
            {r.unread > 0 && <NewReply n={r.unread} />}
          </div>
          <p className="mt-0.5 text-sm text-slate-600">{NEXT[r.status]}</p>
        </div>
        <Button onClick={onOpen} variant={due ? 'success' : 'primary'}>
          <MessageCircle className="h-4 w-4" /> {due && !r.quote?.paymentReportedAt ? `Review and pay ${r.quote?.label}` : 'Open chat'}
        </Button>
      </div>
      <RequestStepper request={r} />
    </section>
  );
}

/* ───────────────── chat of one request ───────────────── */

export function ChatDrawer({ request, onClose }: { request: DesignRequest; onClose: () => void }) {
  const [data, setData] = useState<ThreadData | null>(null);
  const [rev, setRev] = useState(0);
  // the thread is newer than the list behind it
  const live: ThreadRequest = data ? { ...request, status: data.status, infoRequestedAt: data.infoRequestedAt, quote: data.quotes[0] || null } : request;
  const quote = data?.quotes.find((q) => q.status === 'SENT') || data?.quotes[0];
  return (
    <Drawer open onClose={onClose} title={<span className="line-clamp-1 break-all">{request.title}</span>}>
      <div className="-mx-6 -my-5 flex h-[calc(100%+2.5rem)] flex-col">
        <div className="shrink-0 space-y-3 border-b border-slate-200 px-4 py-4 sm:px-6">
          <RequestStepper request={live} />
          {data && quote && (
            <QuoteCard
              key={quote.id}
              quote={quote}
              pay={data.pay}
              path={`${BASE}/${request.id}`}
              onData={(d) => {
                setData(d);
                setRev((n) => n + 1);
                requestsChanged();
              }}
            />
          )}
        </div>
        <RequestThread rev={rev} request={request} role="DEALER" base={BASE} onData={setData} className="flex-1" />
      </div>
    </Drawer>
  );
}

/* ───────────────── My requests ───────────────── */

export function RequestList({ data, loading, error, track, onOpen }: { data: RequestsData | null; loading: boolean; error: string; track: Category; onOpen: (id: string) => void }) {
  const [show, setShow] = useState<'all' | Category>('all');
  const all = data?.items || [];
  const items = show === 'all' ? all : all.filter((r) => r.requestCategory === show);
  const count = (c: Category) => all.filter((r) => r.requestCategory === c).length;
  return (
    <div className="rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
        <div>
          <div className="font-semibold text-slate-900">My requests</div>
          <div className="text-xs text-slate-500">Open a request to chat with the platform team.</div>
        </div>
        <div className="flex items-center gap-1.5">
          {loading && data && <Spinner className="h-4 w-4 text-slate-400" />}
          {track !== 'SEO' && (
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
                v === track && show !== v && 'ring-1 ring-inset ring-slate-300',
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
          const m = r.lastMessage;
          return (
            <li key={r.id}>
              <button
                type="button"
                onClick={() => onOpen(r.id)}
                className={cx('block w-full border-l-4 px-5 py-4 text-left transition hover:bg-slate-50 focus-visible:bg-slate-50', (TRACKS[r.requestCategory] || TRACKS.CUSTOM_THEME).border, r.unread > 0 && 'bg-blue-50/60')}
              >
                <span className="flex flex-wrap items-start justify-between gap-3">
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <b className="break-words text-slate-900">{r.title}</b>
                      {track !== 'SEO' && <TrackTag track={r.requestCategory} />}
                      {r.unread > 0 && <NewReply n={r.unread} />}
                    </span>
                    <span className="mt-0.5 block text-xs text-slate-500">
                      {page && r.pageSlug && <span className="font-mono">/{r.pageSlug} · </span>}
                      {!page && r.designAreas?.length > 0 && <>{r.designAreas.map((a) => AREAS.find((x) => x.id === a)?.label || a).join(', ')} · </>}
                      Sent {fmtDate(r.createdAt)}
                      {r.updatedAt !== r.createdAt && <> · Updated {fmtDate(r.updatedAt)}</>}
                    </span>
                  </span>
                  <Badge color={st.color}>{st.label}</Badge>
                </span>
                {r.status !== 'DECLINED' && (
                  <span className="mt-3 flex max-w-md gap-1.5" aria-hidden>
                    {stepsOf(r).map((s) => (
                      <span key={s.id} className={cx('h-1.5 flex-1 rounded-full', s.due ? 'bg-amber-500' : s.state === 'done' ? 'bg-emerald-600' : s.state === 'current' ? 'bg-blue-700' : s.state === 'skipped' ? 'bg-slate-400' : 'bg-slate-200')} />
                    ))}
                  </span>
                )}
                {m && (
                  <span className={cx('mt-2.5 line-clamp-1 text-sm', r.unread ? 'font-semibold text-slate-900' : 'text-slate-600')}>
                    {m.kind === 'TEXT' && `${m.sender === 'DEALER' ? 'You' : m.name}: `}
                    {messageText(m)}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
