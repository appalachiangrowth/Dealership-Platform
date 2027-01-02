import { AsyncLocalStorage } from 'async_hooks';
import { createHash } from 'crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'fs/promises';
import { join } from 'path';

/**
 * A saved copy of what the API last answered (page texts, menu, vehicles, addresses), so this website stays up while the
 * API restarts or is down, and pages do not wait for it every time.
 *   · up to 30 s old: the copy is used, the API is not asked
 *   · older: the API is asked; when it does not answer (or answers 5xx) the last copy is used, up to 24 h old
 *   · no copy yet and the API is restarting: waits for it a few seconds instead of failing
 *   · 403 / 404 (suspended dealership, unpublished page, sold vehicle): passed on, and the copy is thrown away
 * One copy per address, in memory (bounded); a backup on disk (.next/cache, not in git) survives a website restart.
 * Previews from the portals, form posts and the CarGurus / XML feeds never use it.
 */
const FRESH = 30_000;
const KEEP = 24 * 3600_000;
const WAIT = 8_000;
const MAX_ENTRIES = 400;
const MAX_CHARS = 30_000_000;
const MAX_FILES = 400;
const DISK_EVERY = 5 * 60_000;
const DIR = join(process.cwd(), '.next', 'cache', 'saved-copies');
const SAVED = /^\/public\/(?:theme-context|feed|inventory\.json|sitemap|seo\/(?:resolve|links)|(?:posts|pages)\/[^/]+)$/;

type Copy = { at: number; used: number; disk: number; url: string; type: string; body: string };
type Store = { copies: Map<string, Copy>; chars: number; running: Map<string, Promise<Copy | Response>>; downUntil: number; warm?: ReturnType<typeof setInterval> };
// one store for every route of the website (each route is bundled separately)
const g = globalThis as unknown as { __savedCopies?: Store };
const store: Store = (g.__savedCopies ??= { copies: new Map(), chars: 0, running: new Map(), downUntil: 0 });

/** true while a portal preview is rendered: always live content */
export const liveOnly = new AsyncLocalStorage<boolean>();

/** the API cannot be reached and there is no copy: the website answers 503 "try again", never a 500 */
export class ApiDown extends Error {}

const fileOf = (key: string) => join(DIR, createHash('sha1').update(key).digest('hex') + '.json');
const answer = (c: Copy) => new Response(c.body, { status: 200, headers: { 'Content-Type': c.type } });
/** the caller's own time limit (related vehicles: 2.5 s) still counts */
const within = <T,>(p: Promise<T>, signal?: AbortSignal | null) =>
  !signal ? p : Promise.race([p, new Promise<never>((_, no) => (signal.aborted ? no(signal.reason) : signal.addEventListener('abort', () => no(signal.reason), { once: true })))]);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

function drop(key: string) {
  const c = store.copies.get(key);
  if (!c) return;
  store.copies.delete(key);
  store.chars -= c.body.length;
}

function keep(key: string, c: Copy) {
  drop(key);
  store.copies.set(key, c);
  store.chars += c.body.length;
  for (const k of store.copies.keys()) {
    if (store.copies.size <= MAX_ENTRIES && store.chars <= MAX_CHARS) break;
    if (k !== key) drop(k); // the one unused for the longest time
  }
}

/** addresses nobody set up (bots try thousands) are not worth a file */
const onDisk = (key: string, body: string) => !(key.startsWith('/public/seo/resolve') && /"type":"none"/.test(body));

async function toDisk(key: string, c: Copy) {
  const file = fileOf(key);
  try {
    await mkdir(DIR, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify({ at: c.at, type: c.type, body: c.body }));
    await rename(tmp, file);
    const files = await readdir(DIR);
    if (files.length <= MAX_FILES) return;
    const aged = await Promise.all(files.map(async (f) => ({ f, at: (await stat(join(DIR, f)).catch(() => null))?.mtimeMs ?? 0 })));
    aged.sort((a, b) => a.at - b.at);
    await Promise.all(aged.slice(0, files.length - MAX_FILES + 40).map(({ f }) => rm(join(DIR, f), { force: true })));
  } catch {
    /* a full or read-only disk: the copy in memory still works */
  }
}

async function lastCopy(key: string, url: string): Promise<Copy | null> {
  const c = store.copies.get(key);
  if (c) return Date.now() - c.at < KEEP ? c : null;
  try {
    const d = JSON.parse(await readFile(fileOf(key), 'utf8')) as { at: number; type: string; body: string };
    if (typeof d.body !== 'string' || Date.now() - d.at > KEEP) return null;
    const back: Copy = { at: d.at, used: Date.now(), disk: d.at, url, type: d.type, body: d.body };
    keep(key, back);
    return back;
  } catch {
    return null;
  }
}

/** asks the API; a good answer replaces the copy. Anything else is returned (or thrown) as it came */
async function ask(key: string, url: string, signal: AbortSignal): Promise<Copy | Response> {
  const res = await fetch(url, { cache: 'no-store', signal });
  if (res.status !== 200) {
    if (res.status < 500) {
      drop(key);
      void rm(fileOf(key), { force: true }).catch(() => undefined);
    }
    return new Response(await res.arrayBuffer(), { status: res.status, headers: { 'Content-Type': res.headers.get('content-type') || 'application/json' } });
  }
  const body = await res.text();
  const old = store.copies.get(key);
  const now = Date.now();
  const c: Copy = { at: now, used: old?.used ?? now, disk: old?.disk ?? 0, url, type: res.headers.get('content-type') || 'application/json; charset=utf-8', body };
  if (now - c.disk > DISK_EVERY && onDisk(key, body)) {
    c.disk = now;
    void toDisk(key, c);
  }
  keep(key, c);
  return c;
}

/** the same address asked twice at once: one request to the API */
function once(key: string, url: string, ms: number): Promise<Copy | Response> {
  const running = store.running.get(key);
  if (running) return running.then((r) => (r instanceof Response ? r.clone() : r));
  const p = ask(key, url, AbortSignal.timeout(ms)).finally(() => store.running.delete(key));
  store.running.set(key, p);
  return p.then((r) => (r instanceof Response ? r.clone() : r));
}

/** while there are visitors, the addresses they use most recently are refreshed before they get old */
function startWarming() {
  if (store.warm) return;
  store.warm = setInterval(() => {
    const now = Date.now();
    if (now < store.downUntil) return;
    [...store.copies]
      .filter(([k, c]) => now - c.used < 10 * 60_000 && now - c.at > 15_000 && !/[?&](?:q|search)=/.test(k) && !/"type":"(?:redirect|gone)"/.test(c.body.slice(0, 40)))
      .sort((a, b) => b[1].used - a[1].used)
      .slice(0, 12)
      .forEach(([k, c]) => void once(k, c.url, 10_000).catch(() => undefined));
  }, 20_000);
  store.warm.unref?.();
}

/** null = not one of the saved addresses: the caller asks the API itself */
export async function savedCopy(url: string, path: string, query: Record<string, string>, init: RequestInit): Promise<Response | null> {
  if (!SAVED.test(path) || (init.method && init.method !== 'GET') || init.body || query.theme || query.preview || liveOnly.getStore()) return null;
  startWarming();
  const key = url.slice(url.indexOf('/public/'));
  const now = Date.now();
  const hit = store.copies.get(key);
  if (hit) {
    // most recently used last (keep() removes from the front)
    store.copies.delete(key);
    store.copies.set(key, hit);
    hit.used = now;
    if (now - hit.at < FRESH) return answer(hit);
  }
  const copy = await lastCopy(key, url);
  if (copy && now < store.downUntil) return answer(copy);
  const until = now + WAIT;
  for (;;) {
    let bad: Response | null = null;
    try {
      const r = await within(once(key, url, copy ? 4_000 : 15_000), init.signal);
      if (!(r instanceof Response)) return answer(r);
      if (r.status < 500) return r;
      bad = r;
    } catch {
      /* not reachable, or too slow */
    }
    if (copy) {
      store.downUntil = Date.now() + 5_000; // do not make every visitor wait for an API that is down
      return answer(copy);
    }
    if (bad && ![502, 503, 504].includes(bad.status)) return bad;
    if (Date.now() >= until || init.signal?.aborted) {
      if (bad) return bad;
      throw new ApiDown('The API does not answer');
    }
    await pause(500);
  }
}
