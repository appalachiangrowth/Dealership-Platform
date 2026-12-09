import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Walkaround video results, cached by video fingerprint, so the same video always gives the same photos
 * (and a re-upload is near-instant, without new AI calls).
 *
 * Key = sha256(fingerprint | portal pipeline version | server pipeline version | vision model): the SAME video gives the
 * SAME photos on every portal (the fingerprint is a hash of the video's own bytes, so only someone who already has the
 * exact video can hit its entry); a new prompt, rule or model version never reuses an old result.
 * Stored as JSON files in backend/storage/ai-cache/video (git-ignored, kept by deploys) plus a small memory cache.
 */
const DIR = process.env.AI_VIDEO_CACHE_DIR || join(process.cwd(), 'storage', 'ai-cache', 'video');
const TTL_MS = 90 * 24 * 3600 * 1000;
const MAX_FILES = 5000;
const MAX_BYTES = 512 * 1024;
const MEM_MAX = 200;

const mem = new Map<string, { at: number; data: unknown }>();
let puts = 0;

export const FINGERPRINT_RE = /^[a-f0-9]{64}$/;
export const VERSION_RE = /^[A-Za-z0-9._-]{1,40}$/;

export function videoCacheKey(fingerprint: string, clientVersion: string, serverVersion: string, model: string) {
  return createHash('sha256').update(['shared', fingerprint, clientVersion, serverVersion, model].join('|')).digest('hex');
}

function remember(key: string, data: unknown) {
  mem.delete(key);
  mem.set(key, { at: Date.now(), data });
  while (mem.size > MEM_MAX) mem.delete(mem.keys().next().value as string);
}

export async function videoCacheGet(key: string): Promise<unknown | null> {
  const m = mem.get(key);
  if (m && Date.now() - m.at < TTL_MS) return m.data;
  try {
    const file = join(DIR, `${key}.json`);
    const st = await stat(file);
    if (Date.now() - st.mtimeMs > TTL_MS) return null;
    const data = JSON.parse(await readFile(file, 'utf8'));
    remember(key, data);
    return data;
  } catch {
    return null;
  }
}

/** false when the result is too big to keep */
export async function videoCachePut(key: string, data: unknown): Promise<boolean> {
  const text = JSON.stringify(data);
  if (Buffer.byteLength(text) > MAX_BYTES) return false;
  remember(key, data);
  try {
    await mkdir(DIR, { recursive: true });
    const file = join(DIR, `${key}.json`);
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, text, 'utf8');
    await rename(tmp, file); // never a half-written file
    if (++puts % 50 === 0) void prune();
  } catch {
    /* the memory copy still works until the next restart */
  }
  return true;
}

/** drops expired results, and the oldest ones beyond MAX_FILES */
async function prune() {
  try {
    const names = (await readdir(DIR)).filter((n) => n.endsWith('.json'));
    const files = await Promise.all(names.map(async (n) => ({ n, t: (await stat(join(DIR, n))).mtimeMs })));
    files.sort((a, b) => b.t - a.t);
    const now = Date.now();
    for (let i = 0; i < files.length; i++) {
      if (i >= MAX_FILES || now - files[i].t > TTL_MS) await unlink(join(DIR, files[i].n)).catch(() => undefined);
    }
  } catch {
    /* nothing to prune */
  }
}
