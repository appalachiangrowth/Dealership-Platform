'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { BadgeCheck, Check, CheckCheck, CircleDollarSign, Clock, ImagePlus, Loader2, Mic, Minus, RotateCcw, Send, Square, Trash2, X } from 'lucide-react';
import { api, mediaUrl } from '@/lib/api';
import { useToast } from '@/components/toast';
import { Badge, Button, Field, Input, Modal, cx } from '@/components/ui';

/**
 * The conversation of one design request, for both tracks (Add Pages, Build Your Own Theme) and both sides: the dealer
 * portals and Platform Admin use this same file. `role` decides whose messages are on the right.
 */

export type RequestStatus = 'NEW' | 'IN_REVIEW' | 'NEEDS_INFO' | 'PAYMENT_ASSIGNED' | 'IN_PROGRESS' | 'COMPLETED' | 'DECLINED';
export type Role = 'DEALER' | 'ADMIN';
export type RequestQuote = {
  id: string;
  amount: number;
  currency: string;
  billing: 'ONE_TIME' | 'MONTHLY' | 'YEARLY';
  planLabel: string;
  notes: string;
  status: 'DRAFT' | 'SENT' | 'PAID';
  label: string;
  sentAt: string | null;
  paymentReference: string;
  paymentReportedAt: string | null;
  paidAt: string | null;
  paidBy?: string;
};
export type RequestMessage = {
  id: string;
  sender: Role;
  kind: 'TEXT' | 'STATUS' | 'QUOTE_SENT' | 'QUOTE_CANCELED' | 'PAYMENT_REPORTED' | 'QUOTE_PAID';
  name: string;
  text: string;
  images: string[];
  voiceNoteUrl: string;
  readAt: string | null;
  createdAt: string;
};
export type ThreadData = {
  id: string;
  status: RequestStatus;
  infoRequestedAt: string | null;
  messages: RequestMessage[];
  quotes: RequestQuote[];
  pay: { zelle: { recipient: string; name: string; note: string } | null; instructions: string } | null;
};
/** a request as the lists return it */
export type ThreadRequest = {
  id: string;
  title: string;
  description: string;
  colorText?: string;
  images?: string[];
  voiceNoteUrl?: string;
  submittedBy?: string;
  createdAt: string;
  status: RequestStatus;
  infoRequestedAt: string | null;
  quote: RequestQuote | null;
  unread: number;
  lastMessage: RequestMessage | null;
};

export const STATUS: Record<RequestStatus, { label: string; color: string }> = {
  NEW: { label: 'Submitted', color: 'blue' },
  IN_REVIEW: { label: 'Under review', color: 'amber' },
  NEEDS_INFO: { label: 'Needs info', color: 'red' },
  PAYMENT_ASSIGNED: { label: 'Payment assigned', color: 'violet' },
  IN_PROGRESS: { label: 'In progress', color: 'blue' },
  COMPLETED: { label: 'Completed', color: 'green' },
  DECLINED: { label: 'Declined', color: 'red' },
};

/** sidebar badges and lists load again */
export const REQUESTS_CHANGED = 'pa:design-requests';
export const requestsChanged = () => window.dispatchEvent(new Event(REQUESTS_CHANGED));

/* ───────────────── progress ───────────────── */

type StepState = 'done' | 'current' | 'skipped' | 'todo';
const ORDER: RequestStatus[] = ['NEW', 'IN_REVIEW', 'NEEDS_INFO', 'PAYMENT_ASSIGNED', 'IN_PROGRESS', 'COMPLETED'];

export function stepsOf(r: Pick<ThreadRequest, 'status' | 'infoRequestedAt' | 'quote'>): { id: RequestStatus; label: string; state: StepState; due?: boolean }[] {
  const at = ORDER.indexOf(r.status);
  const quote = r.quote && r.quote.status !== 'DRAFT' ? r.quote : null;
  return ORDER.map((id, i) => {
    const paid = id === 'PAYMENT_ASSIGNED' && quote?.status === 'PAID';
    let state: StepState = r.status === 'COMPLETED' || i < at || paid ? 'done' : i === at ? 'current' : 'todo';
    // steps this request did not need
    if (state === 'done' && id === 'NEEDS_INFO' && !r.infoRequestedAt) state = 'skipped';
    if (state === 'done' && id === 'PAYMENT_ASSIGNED' && !quote) state = 'skipped';
    const due = id === 'PAYMENT_ASSIGNED' && quote?.status === 'SENT' && state === 'done';
    return { id, label: due ? 'Payment due' : paid ? 'Paid' : STATUS[id].label, state, due };
  });
}

/** Submitted → Under review → Needs info → Payment assigned → In progress → Completed */
export function RequestStepper({ request }: { request: Pick<ThreadRequest, 'status' | 'infoRequestedAt' | 'quote'> }) {
  if (request.status === 'DECLINED') return <p className="rounded-lg bg-red-50 px-3 py-2 text-sm font-semibold text-red-800">This request was declined. See the messages for the reason.</p>;
  const steps = stepsOf(request);
  const now = Math.max(0, ORDER.indexOf(request.status));
  return (
    <div>
      {/* phones: one line and a bar */}
      <div className="sm:hidden">
        <div className="mb-1.5 flex items-baseline justify-between text-sm">
          <b className="text-slate-900">{steps[now].label}</b>
          <span className="text-xs text-slate-500">
            Step {now + 1} of {steps.length}
          </span>
        </div>
        <div className="flex gap-1" aria-hidden>
          {steps.map((s) => (
            <span key={s.id} className={cx('h-2 flex-1 rounded-full', s.due ? 'bg-amber-500' : s.state === 'done' ? 'bg-emerald-600' : s.state === 'current' ? 'bg-blue-700' : s.state === 'skipped' ? 'bg-slate-400' : 'bg-slate-200')} />
          ))}
        </div>
      </div>
      <ol className="hidden sm:flex" aria-label="Progress">
        {steps.map((s, i) => (
          <li key={s.id} aria-current={s.state === 'current' ? 'step' : undefined} className="relative flex min-w-0 flex-1 flex-col items-center px-1 text-center">
            {i > 0 && <span aria-hidden className={cx('absolute right-1/2 top-4 h-1 w-full -translate-y-1/2', s.state === 'todo' ? 'bg-slate-200' : 'bg-emerald-600')} />}
            <span
              className={cx(
                'relative z-10 flex h-8 w-8 items-center justify-center rounded-full text-sm font-bold ring-4 ring-white',
                s.due
                  ? 'bg-amber-500 text-white'
                  : s.state === 'done'
                    ? 'bg-emerald-600 text-white'
                    : s.state === 'current'
                      ? 'bg-blue-700 text-white ring-blue-200'
                      : s.state === 'skipped'
                        ? 'bg-slate-400 text-white'
                        : 'border-2 border-slate-300 bg-white text-slate-500',
              )}
            >
              {s.due ? <CircleDollarSign className="h-4 w-4" /> : s.state === 'done' ? <Check className="h-4 w-4" strokeWidth={3} /> : s.state === 'skipped' ? <Minus className="h-4 w-4" strokeWidth={3} /> : i + 1}
            </span>
            <span className={cx('mt-1.5 text-xs leading-tight', s.state === 'current' ? 'font-bold text-blue-800' : s.state === 'done' ? 'font-semibold text-slate-800' : 'text-slate-500')}>{s.label}</span>
            {s.state === 'skipped' && <span className="text-[11px] text-slate-400">Not needed</span>}
          </li>
        ))}
      </ol>
    </div>
  );
}

/* ───────────────── voice note recorder (request forms and chat) ───────────────── */

const MAX_VOICE_SECONDS = 5 * 60;

export type Picked = { file: File; url: string };

const fmtTime = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** the browser's best audio format: WebM (Chrome / Android / Edge), Ogg (Firefox), MP4 (Safari / iPhone) */
function pickAudioMime(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  return ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/aac'].find((m) => MediaRecorder.isTypeSupported(m)) || '';
}
export const audioExt = (type: string) => (/ogg/.test(type) ? 'ogg' : /mp4|aac|m4a/.test(type) ? 'm4a' : 'webm');

/** Record Voice Note: record → stop → listen → delete / record again */
export function VoiceNote({ value, onChange, disabled, autoStart, onRecording }: { value: Blob | null; onChange: (b: Blob | null) => void; disabled?: boolean; /** chat: the microphone button was already pressed */ autoStart?: boolean; onRecording?: (on: boolean) => void }) {
  const [state, setState] = useState<'idle' | 'recording'>('idle');
  const [secs, setSecs] = useState(0);
  const [err, setErr] = useState('');
  const rec = useRef<MediaRecorder | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const [preview, setPreview] = useState('');
  const gone = useRef(false);

  useEffect(() => {
    if (!value) {
      setPreview('');
      return;
    }
    const u = URL.createObjectURL(value);
    setPreview(u);
    return () => URL.revokeObjectURL(u);
  }, [value]);

  useEffect(() => onRecording?.(state === 'recording'), [state]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (autoStart && !value) void start();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // leaving the page while recording: stop the microphone
  useEffect(
    () => () => {
      gone.current = true;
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
      // closed while the browser was asking for the microphone
      if (gone.current) return stream.getTracks().forEach((t) => t.stop());
      const mime = pickAudioMime();
      const r = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      const parts: BlobPart[] = [];
      r.ondataavailable = (e) => e.data.size && parts.push(e.data);
      r.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        if (timer.current) clearInterval(timer.current);
        if (gone.current) return;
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


/** one file → { url } of the dealership's own uploads */
export async function uploadRequestFile(path: string, file: Blob, name: string): Promise<string> {
  const form = new FormData();
  form.append('file', file, name);
  return (await api<{ url: string }>(path, { method: 'POST', form })).url;
}

/* ───────────────── messages ───────────────── */

const time = (s: string) => new Date(s).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function Media({ images, voice }: { images?: string[]; voice?: string }) {
  return (
    <>
      {!!images?.length && (
        <div className={cx('mt-2 grid gap-1.5', images.length === 1 ? 'grid-cols-1' : 'grid-cols-2')}>
          {images.map((u, i) => (
            <a key={u} href={mediaUrl(u)} target="_blank" rel="noopener noreferrer" title="Open full size">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={mediaUrl(u)} alt={`Picture ${i + 1}`} loading="lazy" className={cx('w-full rounded-lg bg-white object-cover', images.length === 1 ? 'max-h-64' : 'aspect-square')} />
            </a>
          ))}
        </div>
      )}
      {voice && <audio controls preload="metadata" src={mediaUrl(voice)} className="mt-2 h-10 w-64 max-w-full" />}
    </>
  );
}

function Bubble({ mine, name, role, at, seen, unread, children }: { mine: boolean; name: string; role: Role; at: string; seen?: boolean | null; unread?: boolean; children: React.ReactNode }) {
  return (
    <div className={cx('flex flex-col', mine ? 'items-end' : 'items-start')}>
      <div className="mb-1 flex flex-wrap items-center gap-1.5 text-xs">
        <b className="text-slate-800">{mine ? 'You' : name}</b>
        {name !== 'Platform team' && <span className="text-slate-500">{role === 'ADMIN' ? 'Platform team' : 'Dealer'}</span>}
        <span className="text-slate-400">{time(at)}</span>
        {unread && <span className="rounded-full bg-blue-700 px-1.5 text-[10px] font-bold text-white">New</span>}
      </div>
      <div className={cx('max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm', mine ? 'rounded-tr-sm bg-blue-700 text-white' : 'rounded-tl-sm bg-slate-100 text-slate-900')}>{children}</div>
      {mine && seen !== undefined && seen !== null && (
        <span className={cx('mt-1 inline-flex items-center gap-1 text-[11px]', seen ? 'text-blue-700' : 'text-slate-400')}>
          {seen ? <CheckCheck className="h-3.5 w-3.5" /> : <Check className="h-3.5 w-3.5" />} {seen ? 'Read' : 'Sent'}
        </span>
      )}
    </div>
  );
}

/** a message in one line, for lists and for the steps inside the thread */
export function messageText(m: RequestMessage): string {
  if (m.kind === 'STATUS') return `Status changed to ${STATUS[m.text as RequestStatus]?.label || m.text}`;
  if (m.kind === 'QUOTE_SENT') return `Payment assigned: ${m.text}`;
  if (m.kind === 'QUOTE_CANCELED') return `Payment withdrawn: ${m.text}`;
  if (m.kind === 'PAYMENT_REPORTED') return `Payment sent by the dealer, confirmation number ${m.text}`;
  if (m.kind === 'QUOTE_PAID') return `Payment received: ${m.text}`;
  return m.text || (m.voiceNoteUrl ? 'Voice note' : `${m.images.length} picture${m.images.length === 1 ? '' : 's'}`);
}

/* ───────────────── thread + composer ───────────────── */

export function RequestThread({
  request,
  role,
  base,
  onData,
  rev = 0,
  className,
}: {
  request: ThreadRequest;
  role: Role;
  /** '/dealer/design-requests' or '/platform/design-requests' */
  base: string;
  /** the newest thread (status, payment) after every load */
  onData?: (d: ThreadData) => void;
  /** a new number loads the thread again (a change made next to it); a half-written message stays */
  rev?: number;
  className?: string;
}) {
  const [data, setData] = useState<ThreadData | null>(null);
  const [error, setError] = useState('');
  /** messages that were unread when the window was opened keep their "New" mark while it is open */
  const fresh = useRef(new Set<string>());
  const seq = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  const shown = useRef('');
  /** the newest message is on screen: stay there while pictures load */
  const atEnd = useRef(true);
  const top = useRef(0);
  const path = `${base}/${request.id}`;

  const apply = useCallback(
    (d: ThreadData) => {
      setData(d);
      setError('');
      onData?.(d);
      const other = d.messages.filter((m) => m.sender !== role && !m.readAt);
      if (!other.length) return;
      other.forEach((m) => fresh.current.add(m.id));
      // on screen = read
      void api(`${path}/read`, { body: { until: other[other.length - 1].createdAt } })
        .then(requestsChanged)
        .catch(() => undefined);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [path, role],
  );

  const load = useCallback(async () => {
    const n = ++seq.current;
    try {
      const d = await api<ThreadData>(`${path}/thread`);
      if (n === seq.current) apply(d);
    } catch (e) {
      if (n === seq.current) setError((e as Error).message);
    }
  }, [path, apply]);

  useEffect(() => {
    void load();
    const visible = () => document.visibilityState === 'visible' && void load();
    const t = setInterval(visible, 10_000);
    document.addEventListener('visibilitychange', visible);
    return () => {
      seq.current++;
      clearInterval(t);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [load]);
  useEffect(() => {
    if (rev) void load();
  }, [rev]); // eslint-disable-line react-hooks/exhaustive-deps

  // a new message: scroll to it
  const last = data?.messages.at(-1)?.id || (data ? 'none' : '');
  useEffect(() => {
    if (!last || last === shown.current) return;
    shown.current = last;
    atEnd.current = true;
    box.current?.scrollTo({ top: box.current.scrollHeight });
  }, [last]);

  const mine = (r: Role) => r === role;
  return (
    <div className={cx('flex min-h-0 flex-col', className)}>
      <div
        ref={box}
        role="log"
        aria-label="Messages"
        onScroll={(e) => {
          const el = e.currentTarget;
          // only scrolling up leaves the end; a picture that makes the list longer does not
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 60) atEnd.current = true;
          else if (el.scrollTop < top.current) atEnd.current = false;
          top.current = el.scrollTop;
        }}
        onLoadCapture={(e) => {
          if (atEnd.current) e.currentTarget.scrollTop = e.currentTarget.scrollHeight;
        }}
        className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-6">
        {/* the request itself is the first message */}
        <Bubble mine={mine('DEALER')} name={request.submittedBy || 'Dealer'} role="DEALER" at={request.createdAt}>
          <p className="whitespace-pre-line break-words">{request.description}</p>
          {request.colorText && <p className="mt-1.5 opacity-90">Colors: {request.colorText}</p>}
          <Media images={request.images} voice={request.voiceNoteUrl} />
        </Bubble>
        {!data && !error && <Loader2 className="mx-auto h-5 w-5 animate-spin text-slate-400" />}
        {data?.messages.map((m) =>
          m.kind === 'TEXT' ? (
            <Bubble key={m.id} mine={mine(m.sender)} name={m.name} role={m.sender} at={m.createdAt} seen={mine(m.sender) ? !!m.readAt : null} unread={fresh.current.has(m.id)}>
              {m.text && <p className="whitespace-pre-line break-words">{m.text}</p>}
              <Media images={m.images} voice={m.voiceNoteUrl} />
            </Bubble>
          ) : (
            <p key={m.id} className={cx('text-center text-xs', m.kind === 'QUOTE_PAID' ? 'font-semibold text-emerald-700' : 'text-slate-500')}>
              {messageText(m)} · {time(m.createdAt)}
            </p>
          ),
        )}
        {error && (
          <p className="text-center text-sm text-red-700">
            {error}{' '}
            <button type="button" className="font-semibold underline" onClick={() => void load()}>
              Try again
            </button>
          </p>
        )}
      </div>
      <Composer
        path={path}
        upload={role === 'ADMIN' ? `${path}/upload` : `${base}/upload`}
        onSent={(d) => {
          seq.current++;
          apply(d);
          requestsChanged();
        }}
      />
    </div>
  );
}

const MAX_IMAGES = 10;
const MAX_IMAGE_MB = 15;

function Composer({ path, upload, onSent }: { path: string; upload: string; onSent: (d: ThreadData) => void }) {
  const [text, setText] = useState('');
  const [images, setImages] = useState<Picked[]>([]);
  const [voice, setVoice] = useState<Blob | null>(null);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [recording, setRecording] = useState(false);
  const [sending, setSending] = useState('');
  const [error, setError] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const urls = useRef<Picked[]>([]);
  urls.current = images;
  useEffect(() => () => urls.current.forEach((p) => URL.revokeObjectURL(p.url)), []);

  function add(list: FileList | File[] | null) {
    const files = Array.from(list || []);
    const ok = files.filter((f) => (/^image\//.test(f.type) || /\.(heic|heif)$/i.test(f.name)) && f.size <= MAX_IMAGE_MB * 1024 * 1024);
    const room = MAX_IMAGES - images.length;
    setError(ok.length < files.length ? `Some files were skipped: pictures only, up to ${MAX_IMAGE_MB} MB each.` : ok.length > room ? `You can add up to ${MAX_IMAGES} pictures to one message.` : '');
    setImages((cur) => [...cur, ...ok.slice(0, Math.max(0, room)).map((f) => ({ file: f, url: URL.createObjectURL(f) }))]);
    if (file.current) file.current.value = '';
  }

  const empty = !text.trim() && !images.length && !voice;
  async function send() {
    if (empty || sending || recording) return;
    setError('');
    try {
      const sent: string[] = [];
      for (let i = 0; i < images.length; i++) {
        setSending(`Uploading picture ${i + 1} of ${images.length}…`);
        sent.push(await uploadRequestFile(upload, images[i].file, images[i].file.name || `image-${i + 1}.jpg`));
      }
      if (voice) setSending('Uploading voice note…');
      const voiceNoteUrl = voice ? await uploadRequestFile(upload, voice, `voice-note.${audioExt(voice.type)}`) : '';
      setSending('Sending…');
      const d = await api<ThreadData>(`${path}/messages`, { body: { text: text.trim(), images: sent, voiceNoteUrl } });
      images.forEach((p) => URL.revokeObjectURL(p.url));
      setText('');
      setImages([]);
      setVoice(null);
      setVoiceOpen(false);
      onSent(d);
    } catch (e) {
      setError((e as Error).message || 'The message was not sent. Please try again.');
    } finally {
      setSending('');
    }
  }

  const tool = 'flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 disabled:opacity-50';
  return (
    <div className="shrink-0 border-t border-slate-200 bg-white px-3 py-3 sm:px-5">
      {images.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-2">
          {images.map((p, i) => (
            <span key={p.url} className="relative h-14 w-14 overflow-hidden rounded-lg border border-slate-200 bg-slate-100">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.url} alt={p.file.name} className="h-full w-full object-cover" />
              <button
                type="button"
                aria-label={`Remove ${p.file.name}`}
                disabled={!!sending}
                onClick={() => {
                  URL.revokeObjectURL(p.url);
                  setImages((cur) => cur.filter((_, j) => j !== i));
                }}
                className="absolute right-0.5 top-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-black/70 text-white"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      {voiceOpen && (
        <div className="mb-2">
          <VoiceNote
            value={voice}
            autoStart
            disabled={!!sending}
            onRecording={setRecording}
            onChange={(b) => {
              setVoice(b);
              if (!b) setVoiceOpen(false);
            }}
          />
        </div>
      )}
      <div className="flex items-end gap-1">
        <button type="button" className={tool} aria-label="Add pictures" title="Add pictures" disabled={!!sending} onClick={() => file.current?.click()}>
          <ImagePlus className="h-5 w-5" />
        </button>
        <button type="button" className={cx(tool, voiceOpen && 'bg-slate-100 text-blue-700')} aria-label="Record a voice note" title="Record a voice note" disabled={!!sending || recording || !!voice} onClick={() => setVoiceOpen((v) => !v)}>
          <Mic className="h-5 w-5" />
        </button>
        <textarea
          rows={Math.min(5, Math.max(1, text.split('\n').length))}
          value={text}
          maxLength={5000}
          disabled={!!sending}
          aria-label="Message"
          placeholder="Write a message"
          onChange={(e) => setText(e.target.value)}
          onPaste={(e) => {
            if (e.clipboardData.files.length) {
              e.preventDefault();
              add(e.clipboardData.files);
            }
          }}
          onKeyDown={(e) => {
            // Enter sends on a computer; on a phone the button does
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia('(pointer: fine)').matches) {
              e.preventDefault();
              void send();
            }
          }}
          className="min-h-10 min-w-0 flex-1 resize-none rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20"
        />
        <Button className="h-10 shrink-0" onClick={() => void send()} loading={!!sending} disabled={empty || recording} aria-label="Send message">
          {!sending && <Send className="h-4 w-4" />}
        </Button>
      </div>
      <input ref={file} type="file" accept="image/*,.heic,.heif" multiple hidden onChange={(e) => add(e.target.files)} />
      {(sending || error) && <p className={cx('mt-1.5 text-xs', error ? 'text-red-700' : 'text-slate-500')}>{error || sending}</p>}
    </div>
  );
}

/* ───────────────── the payment, as the dealer sees it ───────────────── */

export function QuoteCard({ quote, pay, path, onData }: { quote: RequestQuote; pay: ThreadData['pay']; /** '/dealer/design-requests/<id>' */ path: string; onData: (d: ThreadData) => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const paid = quote.status === 'PAID';

  async function report() {
    setBusy(true);
    try {
      onData(await api<ThreadData>(`${path}/quotes/${quote.id}/reported`, { body: { reference: reference.trim() } }));
      setOpen(false);
      setReference('');
      toast.ok('Thank you. We will confirm your payment shortly.');
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Payment" className={cx('rounded-xl border-2 p-3.5', paid ? 'border-emerald-600 bg-emerald-50' : 'border-violet-600 bg-violet-50')}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <b className="text-lg text-slate-900">{quote.label}</b>
            {quote.billing === 'ONE_TIME' && <span className="text-xs text-slate-600">One-time</span>}
            {paid && (
              <Badge color="green">
                <BadgeCheck className="h-3 w-3" /> Paid
              </Badge>
            )}
          </div>
          {quote.planLabel && <p className="text-sm font-medium text-slate-800">{quote.planLabel}</p>}
          {quote.notes && <p className="mt-0.5 max-h-24 overflow-y-auto whitespace-pre-line text-sm text-slate-600">{quote.notes}</p>}
          {!paid && quote.paymentReportedAt && (
            <p className="mt-1 flex items-center gap-1.5 text-sm font-medium text-violet-900">
              <Clock className="h-4 w-4 shrink-0" /> We are confirming your payment ({quote.paymentReference})
            </p>
          )}
        </div>
        {!paid && (
          <Button variant={quote.paymentReportedAt ? 'secondary' : 'success'} onClick={() => setOpen(true)}>
            {quote.paymentReportedAt ? 'Change number' : `Pay ${quote.label}`}
          </Button>
        )}
      </div>

      <Modal
        open={open}
        onClose={() => !busy && setOpen(false)}
        title={`Pay ${quote.label}`}
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button onClick={() => void report()} loading={busy} disabled={reference.trim().length < 4}>
              I sent the payment
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {pay?.zelle && (
            <div>
              <p className="mb-1 font-semibold text-slate-900">Send it with Zelle</p>
              <dl className="space-y-1 rounded-lg border border-slate-200 p-3 text-slate-900">
                <div className="flex gap-3"><dt className="w-16 text-slate-500">Send to</dt><dd className="min-w-0 select-all break-all font-semibold">{pay.zelle.recipient}</dd></div>
                <div className="flex gap-3"><dt className="w-16 text-slate-500">Name</dt><dd className="font-semibold">{pay.zelle.name}</dd></div>
                <div className="flex gap-3"><dt className="w-16 text-slate-500">Amount</dt><dd className="font-semibold">{quote.currency} {quote.amount.toFixed(2)}</dd></div>
              </dl>
              {pay.zelle.note && <p className="mt-1 text-xs text-slate-500">{pay.zelle.note}</p>}
            </div>
          )}
          {pay?.instructions && <p className="whitespace-pre-line rounded-lg border border-slate-200 p-3 text-slate-800">{pay.instructions}</p>}
          {!pay?.zelle && !pay?.instructions && <p>Ask us in the chat how you would like to pay, then enter the confirmation number here.</p>}
          <Field label="Confirmation number" hint="Your bank or payment app shows it after you pay. We check it before the work starts.">
            <Input value={reference} maxLength={80} autoComplete="off" onChange={(e) => setReference(e.target.value)} />
          </Field>
        </div>
      </Modal>
    </section>
  );
}
