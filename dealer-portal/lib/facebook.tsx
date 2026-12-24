'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, API_URL, auth, loginEnded } from './api';

/** FB Poster: one Facebook login per dealer user, running in a browser on the server. */

export type FbItem = { name: string; url: string };
export type FbResult = { url: string; name: string; status: string; note?: string; error?: string };
export type FbJob = {
  runId?: string; status: 'queued' | 'running' | 'finished'; total: number; ok: number; failed: number; cancelled: boolean;
  /** the vehicle this post is for (empty for posts from FB Poster) */
  label?: string;
  startedAt: number; finishedAt: number | null; nextAt: number | null; results: FbResult[];
};
export type FbLog = { seq: number; at: number; msg: string };

/** one vehicle of the Marketplace batch (the progress bar at the top of every page) */
export type MpBatchItem = {
  id: string; action: string; verb: string; name: string; position: number;
  status: 'queued' | 'running' | 'done' | 'attention' | 'failed' | 'cancelled';
  step: string; error: string; outcome: string; tries: number;
  queuedAt: number; startedAt: number | null; endedAt: number | null;
};
/** every vehicle queued for Marketplace since the queue was last empty */
export type MpBatch = {
  id: number; startedAt: number; finishedAt: number | null; nextAt: number | null;
  total: number; done: number; attention: number; failed: number; cancelled: number; queued: number; running: number;
  items: MpBatchItem[];
};
/**
 * Safety status (GET state → safety, or GET status): the 24 h safety pause, the next start of the safe queue and
 * the rolling 24-hour budget (5 Marketplace listings + 5 Page posts). Times are ISO strings from the server's clock.
 */
export type FbSafety = {
  serverTime: string;
  cooldownUntil: string | null;
  cooldownReason: string;
  /** where the cooldown stopped the queue: 1 of 5 cars posted, stopped on the 2nd (name) */
  cooldownProgress?: { posted: number; total: number; stoppedAt: string; stoppedIndex: number } | null;
  consecutiveErrors: number;
  nextRunAt: string | null;
  gapSeconds: number;
  /** after an early "Resume posting": about 15 minutes between posts and refreshes */
  warmingUp?: boolean;
  queuePosition: number;
  totalQueued: number;
  marketplaceUsedToday: number;
  marketplaceQueued: number;
  marketplaceLimit: number;
  pagePostsUsedToday: number;
  pagePostsQueued: number;
  pageLimit: number;
  /** limit used up: when the oldest of the last 24 hours leaves the window (one more is free) */
  marketplaceResetAt?: string | null;
  pageResetAt?: string | null;
};

/** the safety pause is on (from the server's clock, corrected for this computer's clock) */
export const fbPaused = (s: FbSafety | null | undefined) =>
  !!s?.cooldownUntil && new Date(s.cooldownUntil).getTime() - new Date(s.serverTime).getTime() > 0;
/** what is still allowed in the rolling 24 hours (queued ones already hold a place) */
export const fbLeft = (s: FbSafety | null | undefined) => ({
  mp: s ? Math.max(0, s.marketplaceLimit - s.marketplaceUsedToday - s.marketplaceQueued) : 5,
  page: s ? Math.max(0, s.pageLimit - s.pagePostsUsedToday - s.pagePostsQueued) : 5,
});

export type FbState = {
  browserOpen: boolean;
  loggedIn: boolean | null;
  busy: boolean;
  busyWhat: string;
  view: boolean;
  url: string;
  job: FbJob | null;
  mp: { active: { vehicleId: string; action: string } | null; queue: { id: string; action: string }[]; running: boolean; report: unknown; batch?: MpBatch | null };
  /** Page posts waiting for the current one to finish */
  postQueue?: { runId?: string; label: string; total: number }[];
  safety?: FbSafety;
  logSeq: number;
  account: {
    fbUserId: string; fbName: string; connectedAt: string | null; actingAs: { url?: string; name?: string; verified?: boolean };
    pages: FbItem[]; groups: FbItem[]; proxy: string;
  };
  screen: { width: number; height: number };
};

type Ctx = {
  state: FbState | null;
  logs: FbLog[];
  error: string;
  refresh: () => Promise<void>;
  /** live browser panel open in the portal */
  viewOpen: boolean;
  setViewOpen: (v: boolean) => void;
};

/**
 * GET /dealer/facebook/state, shared: while one request for the same query is on its way, every other caller
 * (FB Poster page, activity bar, Post-to-Facebook popup) gets that same answer instead of starting another request.
 */
const inflight = new Map<string, Promise<unknown>>();
export function fbState<T = FbState & { logs: FbLog[] }>(query = ''): Promise<T> {
  let p = inflight.get(query) as Promise<T> | undefined;
  if (!p) {
    p = api<T>(`/dealer/facebook/state${query}`).finally(() => inflight.delete(query));
    inflight.set(query, p);
  }
  return p;
}

/** what the dealer should do with the Facebook screen right now */
export type FbPhase = 'idle' | 'posting' | 'needsYou' | 'waiting';
export function fbPhase(s: FbState | null | undefined): FbPhase {
  if (!s) return 'idle';
  const now = s.mp?.batch?.items.find((it) => it.status === 'running');
  if (now && /^(Needs you|Waiting for you)/i.test(now.step || '')) return 'needsYou';
  if (s.job?.status === 'running' || now || (s.mp?.active && s.mp.active.action !== 'refresh_scan')) return 'posting';
  // a safety pause may need the dealer on the Facebook screen (code, password): no "don't click" then
  if (fbPaused(s.safety)) return 'idle';
  return s.postQueue?.length || s.mp?.queue?.length || (s.mp?.batch && !s.mp.batch.finishedAt) ? 'waiting' : 'idle';
}

/** how the last run ended (null = nothing finished in the last 30 minutes) */
export function fbFinished(s: FbState | null | undefined): { key: string; ok: boolean; title: string; text: string } | null {
  if (!s) return null;
  const now = s.safety?.serverTime ? new Date(s.safety.serverTime).getTime() : Date.now();
  const job = s.job && s.job.status !== 'running' && s.job.finishedAt ? s.job : null;
  const batch = s.mp?.batch?.finishedAt ? s.mp.batch : null;
  const mpLast = !!batch && (!job || batch.finishedAt! >= job.finishedAt!);
  const at = mpLast ? batch!.finishedAt! : job?.finishedAt || 0;
  if (!at || now - at > 30 * 60_000) return null;
  const total = mpLast ? batch!.total : job!.total;
  const done = mpLast ? batch!.done : job!.results.filter((r) => r.status === 'done').length;
  const free = 'You can use the Facebook screen again.';
  const key = `${mpLast ? 'mp' : 'job'}:${at}`;
  if (total > 0 && done === total) return { key, ok: true, title: 'Posting complete.', text: free };
  return { key, ok: false, title: `Posting finished: ${done} of ${total} done.`, text: `See the details for what still needs attention. ${free}` };
}

/** something is running on the dealer's Facebook browser (worth following closely) */
export const fbBusy = (s: Partial<FbState> | null | undefined) =>
  !!s && (!!s.busy || s.job?.status === 'running' || !!s.postQueue?.length || !!s.mp?.active || !!s.mp?.queue?.length || !!s.mp?.running || !!(s.mp?.batch && !s.mp.batch.finishedAt));

/* ───────────────────────── one shared status poll for the whole portal ─────────────────────────
 * The bar at the top of every page, the "Post to Facebook" popup and the FB Poster pages all need the same status.
 * One poller serves them all:
 *   - inside FB Poster the FbProvider already asks for the status with its log lines; it feeds this store, and the
 *     store does not ask on its own while it does;
 *   - elsewhere the store asks with ?peek=1 (status only, never keeps an idle Facebook browser awake):
 *     every 3 s right after something was started (15 s) or while a popup follows a post, 10 s while something runs,
 *     60 s otherwise; nothing while the tab is hidden;
 *   - listeners are only called when the status really changed (the server's clock is left out of the comparison).
 */
type Listener = (s: FbState) => void;
const live = {
  snap: null as FbState | null,
  sig: '',
  listeners: new Set<Listener>(),
  fast: 0, // subscribers that follow a run closely (popup)
  fastUntil: 0,
  provider: null as null | (() => Promise<void>),
  providerAt: 0,
  timer: null as ReturnType<typeof setTimeout> | null,
  off: false, // 401 / 403 / 404: FB Poster not available for this login
  started: false,
};
const sigOf = (s: unknown) => JSON.stringify(s, (k, v) => (k === 'serverTime' ? undefined : v));

/** a new status (from the store's own poll or from FbProvider): listeners run only when something changed */
function publish(s: FbState) {
  const sig = sigOf(s);
  if (sig === live.sig) return;
  live.sig = sig;
  live.snap = s;
  for (const fn of [...live.listeners]) {
    try {
      fn(s);
    } catch {
      /* one bad listener never stops the others */
    }
  }
}

async function pollOnce(): Promise<FbState | null> {
  if (live.off) return null;
  // FB Poster is open and its provider asked a moment ago: use that answer
  if (live.provider && Date.now() - live.providerAt < 2500 && live.snap) return live.snap;
  if (live.provider) {
    await live.provider().catch(() => undefined);
    return live.snap;
  }
  try {
    const s = await fbState<FbState & { logs?: FbLog[] }>('?peek=1');
    const { logs: _l, ...rest } = s;
    void _l;
    publish(rest as FbState);
    return live.snap;
  } catch (e) {
    const st = (e as { status?: number }).status;
    // (a 401 that ended the login already left this page; any other 401 was a passing one: keep asking)
    if (st === 403 || st === 404) live.off = true;
    return null;
  }
}

function schedule() {
  if (live.timer) clearTimeout(live.timer);
  live.timer = null;
  if (!live.listeners.size || live.off || typeof document === 'undefined' || document.visibilityState !== 'visible') return;
  const s = live.snap;
  const ms = Date.now() < live.fastUntil || (live.fast > 0 && fbBusy(s)) ? 3000 : fbBusy(s) ? (live.provider ? 3000 : 10000) : live.provider ? 15000 : 60000;
  live.timer = setTimeout(() => {
    void pollOnce().finally(schedule);
  }, ms);
}

function startLive() {
  if (live.started || typeof window === 'undefined') return;
  live.started = true;
  // the popup / FB Poster announce a new post: follow it closely for a moment
  window.addEventListener('fb-activity', () => {
    live.fastUntil = Date.now() + 15000;
    void pollOnce().finally(schedule);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void pollOnce().finally(schedule);
    else if (live.timer) {
      clearTimeout(live.timer);
      live.timer = null;
    }
  });
}

/** the shared status: ask now (several callers at the same moment share one request) */
export const fbLive = {
  refresh: () => pollOnce().finally(schedule),
  current: () => live.snap,
  subscribe(fn: Listener): () => void {
    startLive();
    live.listeners.add(fn);
    if (live.snap) fn(live.snap);
    if (live.listeners.size === 1 || !live.snap) void pollOnce().finally(schedule);
    return () => {
      live.listeners.delete(fn);
      if (!live.listeners.size && live.timer) {
        clearTimeout(live.timer);
        live.timer = null;
      }
    };
  },
  /** follow closely (every 3 s while something runs) until the returned function is called */
  follow(): () => void {
    live.fast++;
    schedule();
    let done = false;
    return () => {
      if (done) return;
      done = true;
      live.fast = Math.max(0, live.fast - 1);
    };
  },
};

/** the shared status as React state (null until the first answer); enabled=false: not asked at all */
export function useFbLive(enabled = true): FbState | null {
  const [s, setS] = useState<FbState | null>(() => (enabled ? live.snap : null));
  useEffect(() => {
    if (!enabled) return;
    return fbLive.subscribe(setS);
  }, [enabled]);
  return enabled ? s : null;
}

const FbCtx = createContext<Ctx>({ state: null, logs: [], error: '', refresh: async () => {}, viewOpen: false, setViewOpen: () => {} });
export const useFb = () => useContext(FbCtx);

export function FbProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<FbState | null>(null);
  const [logs, setLogs] = useState<FbLog[]>([]);
  const [error, setError] = useState('');
  const [viewOpen, setViewOpen] = useState(false);
  const logSeq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);
  const sig = useRef('');

  const busyRef = useRef(false);
  const refresh = useCallback(async () => {
    try {
      const s = await fbState(`?log=${logSeq.current}`);
      if (!alive.current) return;
      busyRef.current = fbBusy(s);
      // the server restarted: its log numbering starts again
      if (s.logSeq < logSeq.current) {
        logSeq.current = 0;
        setLogs(s.logs);
      } else if (s.logs.length) setLogs((l) => [...l, ...s.logs].slice(-300));
      logSeq.current = s.logSeq;
      const { logs: _l, ...rest } = s;
      void _l;
      live.providerAt = Date.now();
      publish(rest); // the bar at the top and an open popup use this answer too (no second request)
      // unchanged status: no re-render of FB Poster
      const next = sigOf(rest);
      if (next !== sig.current) {
        sig.current = next;
        setState(rest);
      }
      setError((e) => (e ? '' : e));
    } catch (e) {
      if (alive.current) setError((e as Error).message);
    }
  }, []);

  // poll: every 3 s while something runs or the live browser is open, every 15 s otherwise; paused while the tab is hidden
  const viewRef = useRef(false);
  viewRef.current = viewOpen;
  useEffect(() => {
    alive.current = true;
    live.provider = refresh; // the shared store uses this poll while FB Poster is open
    const schedule = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      if (!alive.current || document.visibilityState !== 'visible') return; // resumes on visibilitychange
      timer.current = setTimeout(loop, busyRef.current || viewRef.current ? 3000 : 15000);
    };
    const loop = async () => {
      if (document.visibilityState === 'visible') await refresh();
      schedule();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void loop();
      else if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
    };
    const onActivity = () => void loop();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('fb-activity', onActivity);
    void loop();
    return () => {
      alive.current = false;
      if (live.provider === refresh) live.provider = null;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('fb-activity', onActivity);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [refresh]);

  // one object per real change (consumers do not re-render on every poll)
  const value = useMemo(() => ({ state, logs, error, refresh, viewOpen, setViewOpen }), [state, logs, error, refresh, viewOpen]);
  return <FbCtx.Provider value={value}>{children}</FbCtx.Provider>;
}

/** where the portal lives (sub-path builds: /admin) — the part of the address before /dealer */
function basePath() {
  if (typeof window === 'undefined') return '';
  const i = window.location.pathname.indexOf('/dealer');
  return i > 0 ? window.location.pathname.slice(0, i) : '';
}

/** fetch with the login token (for pictures: live view frames, problem screenshots) */
export async function fbFetch(path: string, init: RequestInit = {}) {
  const headers: Record<string, string> = { ...(init.headers as Record<string, string>) };
  const token = auth.token();
  if (token) headers.Authorization = `Bearer ${token}`;
  const tenant = auth.supportTenant();
  if (tenant) headers['X-Tenant-Id'] = tenant;
  const res = await fetch(API_URL + path, { ...init, headers, cache: 'no-store' });
  // the login ran out: same as every other call — sign out and go to the login page
  if (res.status === 401 && typeof window !== 'undefined' && (await loginEnded(token))) {
    if (auth.token() === token) auth.clear(); // removes dp_token (and the support-mode dealership)
    const login = `${basePath()}/login`;
    if (!window.location.pathname.startsWith(login)) window.location.href = login;
  }
  return res;
}

/**
 * FB Poster live view over one WebSocket (pictures in, clicks / typing out).
 * Goes straight to the API when NEXT_PUBLIC_API_URL is an https:// address (wss://…), otherwise to this site's own
 * /api path on the same domain (Nginx passes that one path straight to the API: Next.js cannot carry WebSockets).
 * The login token travels as a WebSocket sub-protocol, never in the URL. null = no WebSocket here (use HTTP).
 */
export function fbViewSocket(): { url: string; protocols: string[] } | null {
  if (typeof window === 'undefined' || typeof WebSocket === 'undefined') return null;
  const base = /^https?:\/\//i.test(API_URL)
    ? API_URL.replace(/^http/i, 'ws')
    : `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}${API_URL.startsWith('/') ? API_URL : `/${API_URL}`}`;
  const protocols = ['fbview'];
  const token = auth.token();
  if (token) protocols.push(`bearer.${token}`);
  const tenant = auth.supportTenant();
  if (tenant) protocols.push(`tenant.${tenant}`);
  return { url: `${base.replace(/\/+$/, '')}/dealer/facebook/view/ws`, protocols };
}

export const fb = {
  post: <T = unknown>(path: string, body?: unknown) => api<T>(`/dealer/facebook/${path}`, { method: 'POST', body: body ?? {} }),
  put: <T = unknown>(path: string, body?: unknown) => api<T>(`/dealer/facebook/${path}`, { method: 'PUT', body: body ?? {} }),
  get: <T = unknown>(path: string) => api<T>(`/dealer/facebook/${path}`),
  del: <T = unknown>(path: string) => api<T>(`/dealer/facebook/${path}`, { method: 'DELETE' }),
};

/** "screenshot mp_unconfirmed_1793…png" in a log line → the file name */
export function screenshotIn(text: string): string | null {
  const m = String(text || '').match(/\b([a-z_]+_\d{10,}\.png)\b/i);
  return m ? m[1] : null;
}

export function FacebookIcon({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor">
      <path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z" />
    </svg>
  );
}

export type FbPostingConfig = {
  configured: boolean;
  page: FbItem | null;
  includePage: boolean;
  groups: FbItem[];
  collection: { id: string; name: string } | null;
  captionTemplate?: string;
  hashtags?: string;
  delayMin?: number;
  delayMax?: number;
  updatedAt?: string;
};

const STORAGE_KEY = 'fb_posting_config';

export function getSavedFbPostingConfig(): FbPostingConfig | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveFbPostingConfig(cfg: FbPostingConfig) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {}
}
