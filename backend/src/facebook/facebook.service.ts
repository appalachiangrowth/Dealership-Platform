import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { extname, join, normalize } from 'path';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, unlink, writeFileSync } from 'fs';
import { freemem, totalmem } from 'os';
import { execFile } from 'child_process';
import { randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { TenantsService } from '../tenants/tenants.service.js';
import { BrandingService } from '../branding/branding.service.js';
import { UPLOAD_ROOT } from '../media/media.service.js';
import type { AuthUser } from '../common/auth.types.js';
import type { Prisma } from '../generated/prisma/client.js';
import { createFbSession, parseProxy, PAUSED_NOTE, SAFETY, VIEW_H, VIEW_W } from './fb-session.js';
import { COPY_TEMPLATE_IDS, DEFAULT_SETTINGS, aiCopy, cleanTags, fbDescription, templateCopy, templateSamples, validate } from './fb-copy.js';
import { isPlaceholderUrl, isRealPhotoFile, uniquePhotoCopy } from './fb-photos.js';

/** Everything the poster keeps on disk: Chrome profiles (= Facebook logins), problem screenshots, temp media. */
export const FB_STORAGE = process.env.FB_STORAGE_DIR || join(process.cwd(), 'storage', 'facebook');
const PROFILES = join(FB_STORAGE, 'profiles');
const DEBUG = join(FB_STORAGE, 'debug');
export const FB_TMP = join(FB_STORAGE, 'tmp');
mkdirSync(FB_TMP, { recursive: true });

const MB = 1024 * 1024;
/**
 * Chromes at the same time. Default: what the server's memory allows (about 450 MB per Facebook browser after
 * ~1.5 GB for the database, the API and the websites) — e.g. 8 GB → 12, 4 GB → 5. FB_MAX_BROWSERS overrides it.
 */
const MAX_BROWSERS = Math.max(1, Number(process.env.FB_MAX_BROWSERS) || Math.min(12, Math.floor((totalmem() / MB - 1536) / 450)) || 1);
/** no new Chrome when the server has less free memory than this (idle ones are closed first) */
const MIN_FREE_MB = Math.max(150, Number(process.env.FB_MIN_FREE_MB) || 400);
/** close a browser nobody is looking at (portal closed) after this many minutes — the login stays saved */
const IDLE_UNSEEN_MIN = Math.max(2, Number(process.env.FB_IDLE_MINUTES) || 10);
/**
 * …and one that is open but nobody has used (no click, typing, page change or posting) for this long — also while
 * the live browser is on screen: an idle remote login never stays open (RAM, and an unattended logged-in session)
 */
const IDLE_UNUSED_MIN = Math.max(2, Number(process.env.FB_LIVE_IDLE_MINUTES) || 10);
/** the database queue worker looks for work this often */
const QUEUE_TICK_MS = 3000;
/** what a finished queue job is called in the portal's progress list */
const JOB_VIEW: Record<string, string> = {
  PENDING: 'queued', PROCESSING: 'running', PUBLISHED: 'done', IN_REVIEW: 'done', DONE: 'done', NEEDS_ATTENTION: 'attention', FAILED: 'failed', PAUSED: 'cancelled', CANCELLED: 'cancelled',
};
const JOB_OUTCOME: Record<string, string> = { PUBLISHED: 'published', IN_REVIEW: 'in_review', NEEDS_ATTENTION: 'needs_attention' };
const normVin = (v: unknown) => String(v || '').replace(/\s+/g, '').toUpperCase();
/**
 * VIN guard layer 2: the VIN is in stock (not sold) at ANOTHER dealership on the platform. Publishing needs the
 * dealer's confirmation that the car is physically at their lot (confirmVinOwnership: true); the other dealership is
 * never named.
 */
export const CROSS_DEALER_ACTIVE_VIN = 'CROSS_DEALER_ACTIVE_VIN';
const CROSS_DEALER_TEXT = 'This VIN is currently listed as active by another dealer on the platform. Confirm it is physically at your lot to continue publishing.';
/** the 48 h VIN guard: a VIN the dealership sent to Marketplace is not posted again within this time */
const VIN_LOCK_MS = 48 * 3600_000;
/** an idle Chrome older than this is restarted (Chrome grows over the hours; a fresh one is lighter) */
const RECYCLE_HOURS = Math.max(1, Number(process.env.FB_RECYCLE_HOURS) || 6);
/** the live-view picture stream stops when nobody has asked for a picture for this long */
const VIEW_IDLE_MS = 60_000;

const FB_URL = /^https:\/\/(www\.|m\.|web\.)?facebook\.com\/.+/i;
/**
 * Daily safety budget per Facebook login — a hard ceiling, not a setting: 5 Marketplace listing attempts (published,
 * flagged and failed ones all count, so a failure never buys an extra try) and 5 Page / profile posts. Kept in the
 * database (FbAccount), so a restart never resets it. The day is the server's day.
 */
export const MP_DAILY_MAX = 5;
export const PAGE_DAILY_MAX = 5;
const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
type SafetyAccount = {
  cooldownUntil: Date | null; cooldownReason: string; consecutiveErrors: number; quotaDay: string; mpUsedToday: number; pageUsedToday: number;
  nextSlotAt?: Date | null;
};
/** one row of the database queue (FbQueueJob) */
type JobRow = {
  id: string; tenantId: string; userKey: string; vehicleId: string; action: string; opts: unknown; name: string; status: string; error: string;
  createdAt: Date; startedAt: Date | null; finishedAt: Date | null;
};
type JobRef = Pick<JobRow, 'id' | 'tenantId' | 'vehicleId' | 'action'>;
/** a Facebook login as the queue worker needs it */
type AccountRow = SafetyAccount & { id: string; tenantId: string; userKey: string; proxy: string };
/** the Marketplace queue of one Facebook login, from the database (what the portal's progress bar shows) */
type QueueView = Awaited<ReturnType<FacebookService['queueView']>>;
/** today's used budget from the account row (a row from an earlier day = nothing used yet) */
const budgetOf = (a: SafetyAccount) => (a.quotaDay === dayKey() ? { mp: a.mpUsedToday, page: a.pageUsedToday } : { mp: 0, page: 0 });
const pausedUntil = (a: SafetyAccount) => (a.cooldownUntil && a.cooldownUntil.getTime() > Date.now() ? a.cooldownUntil : null);
/** "Post to my profile": your own timeline */
const PROFILE_URL = 'https://www.facebook.com/me';
const MAX_MEDIA = 20;

type Session = ReturnType<typeof createFbSession>;
type Item = { name: string; url: string };
type MpSettings = typeof DEFAULT_SETTINGS;
type Listing = {
  status: string; url: string; fbId: string; postedPrice: number | null; error: string;
  publishedAt: string | null; checkedAt: string | null; retryAfter: string | null; postedBy: string; history: { at: string; note: string }[];
};

const safe = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
const nowIso = () => new Date().toISOString();
const isoOrNull = (v: unknown) => (v ? new Date(String(v)) : null);

export function userKey(u: AuthUser) {
  return u.kind === 'dealer' ? u.id : `owner-${u.id}`;
}

function cleanItems(items: unknown, max = 500): Item[] {
  const seen = new Set<string>();
  const out: Item[] = [];
  for (const it of Array.isArray(items) ? items : []) {
    const url = String((it && (it as Item).url) || '').trim();
    if (!FB_URL.test(url) || seen.has(url)) continue;
    seen.add(url);
    out.push({ name: String((it as Item).name || url).replace(/\s+/g, ' ').trim().slice(0, 200), url });
    if (out.length >= max) break;
  }
  return out;
}

function cleanPage(p: unknown): Item | Record<string, never> {
  const url = String((p && (p as Item).url) || '').trim();
  if (!FB_URL.test(url)) return {};
  return { url, name: String((p as Item).name || url).slice(0, 200) };
}

const num = (v: unknown) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(String(v).replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) ? Math.round(n) : null;
};

@Injectable()
export class FacebookService implements OnModuleInit, OnModuleDestroy {
  private sessions = new Map<string, Session & { tenantId: string; userKey: string }>();
  private proxies = new Map<string, string>();
  private settingsCache = new Map<string, MpSettings>();
  private nameFetched = new Set<string>();
  /** temp copies of web photos per vehicle task */
  private tempPhotos = new Map<string, string[]>();
  private writes: Promise<unknown> = Promise.resolve();
  private reaper?: NodeJS.Timeout;
  /** a Chrome start being made room for, per user: the live view and "Connect Facebook" arriving together share it */
  private rooming = new Map<string, Promise<void>>();
  private lastHealth = 0;
  /** daily budget updates, one after another per Facebook login (no two posts can take the last slot) */
  private budgetLocks = new Map<string, Promise<unknown>>();
  /** database queue worker: timer, running flag, and when each Facebook login last had a turn (round robin) */
  private queueTimer?: NodeJS.Timeout;
  private ticking = false;
  private lastServed = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenants: TenantsService,
    private readonly branding: BrandingService,
  ) {}

  async onModuleInit() {
    cleanupStaleTemp(); // media left from a run that was cut off by a restart
    await cleanupStaleChrome(); // Chromes / profile locks left by a crash or a hard restart
    // A job that was running when the server stopped cannot still be in progress (it may or may not have been
    // published: never posted again automatically, the dealer checks it). Waiting jobs simply carry on.
    const RESTART = 'The server was restarted while this listing was being posted. If it was published, paste the link; otherwise post again.';
    const cut = (await this.prisma.fbQueueJob.findMany({ where: { status: 'PROCESSING' }, select: { id: true, tenantId: true, vehicleId: true, action: true } }).catch(() => [])) as JobRef[];
    if (cut.length) {
      await this.prisma.fbQueueJob.updateMany({ where: { id: { in: cut.map((j) => j.id) } }, data: { status: 'FAILED', error: RESTART, finishedAt: new Date() } }).catch(() => undefined);
    }
    const waiting = (await this.prisma.fbQueueJob.findMany({ where: { status: 'PENDING', action: 'publish' }, select: { vehicleId: true } }).catch(() => [])) as { vehicleId: string }[];
    await this.prisma.fbListing
      .updateMany({
        where: {
          OR: [
            { status: { in: ['publishing', 'awaiting_publish'] } },
            // "queued" with no waiting job (from before the queue was in the database)
            { status: 'queued', vehicleId: { notIn: waiting.map((w) => w.vehicleId) } },
          ],
        },
        data: { status: 'failed', error: RESTART },
      })
      .catch(() => undefined);
    this.reaper = setInterval(() => void this.reap(), 60_000);
    this.reaper.unref?.();
    this.queueTimer = setInterval(() => void this.tick(), QUEUE_TICK_MS);
    this.queueTimer.unref?.();
  }

  async onModuleDestroy() {
    if (this.reaper) clearInterval(this.reaper);
    if (this.queueTimer) clearInterval(this.queueTimer);
    await Promise.all([...this.sessions.values()].map((s) => s.close().catch(() => undefined)));
  }

  // ───────────────────────── sessions (one Chrome per dealer user) ─────────────────────────

  private key(tenantId: string, uk: string) {
    return `${tenantId}::${uk}`;
  }

  private session(tenantId: string, uk: string) {
    const k = this.key(tenantId, uk);
    let s = this.sessions.get(k);
    if (s) return s;
    const made = createFbSession({
      profileDir: join(PROFILES, safe(tenantId), safe(uk)),
      debugDir: join(DEBUG, safe(tenantId)),
      hooks: {
        proxy: () => this.proxies.get(k) || '',
        autoPublish: () => (this.settingsCache.get(tenantId) || DEFAULT_SETTINGS).autoPublish,
        gapSeconds: () => (this.settingsCache.get(tenantId) || DEFAULT_SETTINGS).gapSeconds,
        getVehicle: (id: string, action?: string) => this.engineVehicle(tenantId, id, action),
        setListing: (id: string, patch: Partial<Listing>, note?: string) => this.queueListingWrite(tenantId, id, patch, note),
        releaseVehicle: (id: string) => this.releasePhotos(id),
        // safety: daily budget (true = allowed and counted), the 24 h pause, the error streak — all in the database
        attempt: (kind: 'mp' | 'page') => this.useBudget(tenantId, uk, kind),
        onCooldown: (until: Date, reason: string) => {
          void this.prisma.fbAccount
            .update({ where: { tenantId_userKey: { tenantId, userKey: uk } }, data: { cooldownUntil: until, cooldownReason: reason.slice(0, 300), consecutiveErrors: 0 } })
            .catch((e: unknown) => console.error('FB safety pause not saved:', (e as Error).message));
          void this.pauseJobs(tenantId, uk);
        },
        // the 5-minute spacing, kept in the database (a restart does not shorten it)
        onSlot: (at: Date) => {
          void this.prisma.fbAccount.update({ where: { tenantId_userKey: { tenantId, userKey: uk } }, data: { nextSlotAt: at } }).catch(() => undefined);
        },
        onTaskDone: (task: { jobId?: string; id: string; action: string }, r: { status: string; outcome: string; error: string; paused?: boolean }) =>
          void this.finishJob(tenantId, uk, task, r),
        onErrors: (n: number) => {
          void this.prisma.fbAccount.update({ where: { tenantId_userKey: { tenantId, userKey: uk } }, data: { consecutiveErrors: n } }).catch(() => undefined);
        },
        onJobDone: (job: { runId?: string; results: unknown[]; ok: number; failed: number; cancelled: boolean }) => {
          if (!job.runId) return;
          void this.prisma.fbPostRun
            .update({
              where: { id: job.runId },
              data: { results: job.results as Prisma.InputJsonValue, ok: job.ok, failed: job.failed, cancelled: job.cancelled, finishedAt: new Date() },
            })
            .catch(() => undefined);
        },
      },
    });
    s = Object.assign(made, { tenantId, userKey: uk });
    this.sessions.set(k, s);
    return s;
  }

  /**
   * Make room before a new Chrome starts: below the browser limit and with enough free memory.
   * Idle Chromes of other users are closed first (their logins stay saved); when every Chrome is busy posting,
   * wait up to ~40 s for one to finish before giving up with a friendly message.
   */
  private async makeRoom(except: string) {
    for (let attempt = 0; ; attempt++) {
      const open = [...this.sessions.entries()].filter(([, s]) => s.isOpen());
      const lowMem = freemem() / MB < MIN_FREE_MB;
      if (open.length < MAX_BROWSERS && !lowMem) return;
      const idle = open.filter(([k, s]) => k !== except && s.idle()).sort((a, b) => a[1].S.lastAction - b[1].S.lastAction);
      if (idle.length) {
        idle[0][1].log('Browser closed to make room for another user (the login is kept).');
        await idle[0][1].close().catch(() => undefined);
        await new Promise((r) => setTimeout(r, 400)); // let Chrome give its memory back
        continue;
      }
      if (attempt >= 20) {
        throw new ServiceUnavailableException(
          lowMem
            ? 'The server is short of memory right now (other dealers are posting). Try again in a few minutes.'
            : `The server is already posting for ${MAX_BROWSERS} other users. Try again in a few minutes.`,
        );
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
  }

  /** every minute: close unused Chromes, stop unwatched live views, restart frozen or old ones */
  private async reap() {
    const now = Date.now();
    const checkHealth = now - this.lastHealth > 5 * 60_000;
    if (checkHealth) this.lastHealth = now;
    for (const [k, s] of this.sessions) {
      try {
        if (s.isOpen() && s.viewOn() && now - s.S.lastFrame > VIEW_IDLE_MS && now - s.S.lastAction > VIEW_IDLE_MS) await s.viewStop().catch(() => undefined);
        if (!s.isOpen() || !s.idle()) {
          if (!s.isOpen() && now - s.S.lastSeen > 6 * 3600_000) this.sessions.delete(k);
          continue;
        }
        const unseen = now - s.S.lastSeen > IDLE_UNSEEN_MIN * 60_000;
        const unused = now - s.S.lastAction > IDLE_UNUSED_MIN * 60_000;
        const old = s.S.startedAt && now - s.S.startedAt > RECYCLE_HOURS * 3600_000 && now - s.S.lastAction > 2 * 60_000;
        if (unseen || unused) {
          s.log(`Browser closed after ${unseen ? IDLE_UNSEEN_MIN : IDLE_UNUSED_MIN} minutes without use (the login is kept; it starts again by itself, or press "Open Facebook").`);
          await s.close().catch(() => undefined);
        } else if (old) {
          s.log(`Browser restarted after ${RECYCLE_HOURS} hours to keep the server fast (the login is kept).`);
          await s.close().catch(() => undefined);
        } else if (checkHealth && !(await s.healthy())) {
          s.log('The Facebook browser stopped responding and was closed. It starts again by itself on the next post.');
          await s.close().catch(() => undefined);
        }
      } catch {
        await s.close().catch(() => undefined);
      }
    }
  }

  // ───────────────────────── access ─────────────────────────

  /** the dealership must have the Facebook feature switched on */
  private async ctx(tenantId: string, u: AuthUser) {
    const t = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { features: true } });
    if (!t) throw new NotFoundException('Dealership not found');
    const f = await this.tenants.features(t);
    if (!f.facebook) throw new ForbiddenException('FB Poster is not switched on for this dealership. Ask the platform owner.');
    const uk = userKey(u);
    // read first: this runs on every status poll, so no write unless the row is new
    const account =
      (await this.prisma.fbAccount.findUnique({ where: { tenantId_userKey: { tenantId, userKey: uk } } })) ??
      (await this.prisma.fbAccount.upsert({
        where: { tenantId_userKey: { tenantId, userKey: uk } },
        create: { tenantId, userKey: uk },
        update: {},
      }));
    this.proxies.set(this.key(tenantId, uk), account.proxy);
    // a pause saved in the database (another request, or before a restart) holds in the running session too
    const known = this.sessions.get(this.key(tenantId, uk));
    known?.setCooldown(account.cooldownUntil ? account.cooldownUntil.getTime() : 0, account.cooldownReason, account.consecutiveErrors);
    if (account.nextSlotAt) known?.setNextSlot(account.nextSlotAt.getTime());
    return { uk, account };
  }

  // ───────────────────────── safety (circuit breaker + daily budget) ─────────────────────────

  /** one more post of today's budget: false when the 5 are used (the count is kept in the database) */
  private useBudget(tenantId: string, uk: string, kind: 'mp' | 'page'): Promise<boolean> {
    const k = this.key(tenantId, uk);
    const run = (this.budgetLocks.get(k) || Promise.resolve()).then(async () => {
      const a = await this.prisma.fbAccount.findUnique({ where: { tenantId_userKey: { tenantId, userKey: uk } } });
      if (!a) return true;
      const day = dayKey();
      const used = budgetOf(a);
      const limit = kind === 'mp' ? MP_DAILY_MAX : PAGE_DAILY_MAX;
      if ((kind === 'mp' ? used.mp : used.page) >= limit) return false;
      await this.prisma.fbAccount.update({
        where: { id: a.id },
        data: { quotaDay: day, mpUsedToday: used.mp + (kind === 'mp' ? 1 : 0), pageUsedToday: used.page + (kind === 'page' ? 1 : 0) },
      });
      return true;
    });
    const tail = run.catch(() => undefined);
    this.budgetLocks.set(k, tail);
    void tail.then(() => {
      if (this.budgetLocks.get(k) === tail) this.budgetLocks.delete(k);
    });
    return run;
  }

  /** new posts are refused while the account is paused — before Chrome is even started */
  private assertNotPaused(a: SafetyAccount, s?: Session | null) {
    const sv = s?.safetyView();
    const until = pausedUntil(a) || (sv?.cooldownUntil ? new Date(sv.cooldownUntil) : null);
    if (!until) return;
    const reason = a.cooldownReason || sv?.cooldownReason || 'Facebook showed a warning on this account';
    void reason;
    throw new ConflictException(
      `You are in the cooldown period until ${until.toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}. ` +
        'Your Facebook account is not locked: automatic posting takes a 24-hour break to keep it safe, then starts again by itself.',
    );
  }

  /** the safety block of the status answer: pause, countdown, queue position, today's budget */
  private safetyOf(a: SafetyAccount, s?: Session | null, q?: QueueView | null) {
    const sv = s?.safetyView() ?? null;
    const used = budgetOf(a);
    const until = pausedUntil(a)?.toISOString() || sv?.cooldownUntil || null;
    const mpPending = q ? q.pendingPublishes : sv?.mpPublishesPending || 0;
    const pagePending = sv?.pagePostsPending || 0;
    // next start: the engine's countdown (page posts), or the database queue's next turn
    const slot = Math.max(a.nextSlotAt ? a.nextSlotAt.getTime() : 0, s ? s.nextSlot() : 0);
    const dbNext = q && q.pending > 0 && !q.processing && slot > Date.now() ? new Date(slot).toISOString() : null;
    const b = q?.batch;
    return {
      /** the server's clock: the portal counts down from it (a dealer PC with a wrong clock still shows the right time) */
      serverTime: new Date().toISOString(),
      cooldownUntil: until,
      cooldownReason: until ? a.cooldownReason || sv?.cooldownReason || 'Facebook showed a warning on this account' : '',
      /** where the pause stopped the queue: { posted, total, stoppedAt (car name), stoppedIndex } */
      cooldownProgress: until && q?.pausedRun ? q.pausedRun : null,
      consecutiveErrors: Math.max(a.consecutiveErrors, sv?.consecutiveErrors || 0),
      nextRunAt: until ? null : sv?.nextRunAt || dbNext,
      gapSeconds: sv?.gapSeconds || SAFETY.GAP_SECONDS,
      queuePosition: b && !b.finishedAt ? Math.min(b.total, b.total - b.queued - b.running + 1) : 0,
      totalQueued: b && !b.finishedAt ? b.total : 0,
      /** started today (kept in the database) */
      marketplaceUsedToday: used.mp,
      /** queued, not started yet (they already hold a place in today's budget) */
      marketplaceQueued: mpPending,
      marketplaceLimit: MP_DAILY_MAX,
      pagePostsUsedToday: used.page,
      pagePostsQueued: pagePending,
      pageLimit: PAGE_DAILY_MAX,
    };
  }

  // ───────────────────────── the Marketplace queue (PostgreSQL) ─────────────────────────

  /**
   * Adds jobs to the database queue. They wait there — also through a restart — and the worker starts them one at
   * a time per Facebook login, 5 minutes apart, taking turns with the other dealerships for the server's browsers.
   */
  private async enqueue(tenantId: string, uk: string, jobs: { vehicleId: string; action: string; name?: string; opts?: Record<string, unknown> }[]) {
    if (!jobs.length) return;
    // a car posted again by hand replaces its job paused by a cooldown (never two jobs for one car)
    await this.prisma.fbQueueJob.updateMany({
      where: { tenantId, userKey: uk, status: 'PAUSED', vehicleId: { in: jobs.map((j) => j.vehicleId) } },
      data: { status: 'CANCELLED', error: 'Replaced by a new post of this car.' },
    });
    await this.prisma.fbQueueJob.createMany({
      data: jobs.map((j) => ({ tenantId, userKey: uk, vehicleId: j.vehicleId, action: j.action, name: String(j.name || '').slice(0, 160), opts: (j.opts || {}) as Prisma.InputJsonValue })),
    });
    setTimeout(() => void this.tick(), 200);
  }

  /** is a job of this vehicle waiting or running? (the same vehicle is never queued twice) */
  private async jobOpen(tenantId: string, vehicleId: string, action?: string) {
    return !!(await this.prisma.fbQueueJob.findFirst({ where: { tenantId, vehicleId, ...(action ? { action } : {}), status: { in: ['PENDING', 'PROCESSING'] } }, select: { id: true } }));
  }

  /** a browser may start for this login: under the limit, enough memory, or an idle browser of someone else closed */
  private async tryRoom(k: string) {
    const open = [...this.sessions.entries()].filter(([, s]) => s.isOpen());
    const lowMem = freemem() / MB < MIN_FREE_MB;
    if (open.length < MAX_BROWSERS && !lowMem) return true;
    const idle = open.filter(([key, s]) => key !== k && s.idle()).sort((a, b) => a[1].S.lastAction - b[1].S.lastAction);
    if (!idle.length) return false;
    idle[0][1].log('Browser closed to make room for another dealership (the login is kept).');
    await idle[0][1].close().catch(() => undefined);
    return freemem() / MB >= MIN_FREE_MB || open.length - 1 < MAX_BROWSERS;
  }

  /**
   * The worker (every 3 s): for every Facebook login with waiting jobs, in turn — the one that waited longest first —
   * start its next job when it is not paused, its 5-minute spacing has passed and nothing else runs on its browser.
   * A full server simply makes the job wait for the next turn (no "server busy" error for the dealer).
   */
  private async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      // cooldowns that have ended: the cars that were waiting go back in line by themselves
      const ended = (await this.prisma.fbAccount.findMany({
        where: { cooldownUntil: { lte: new Date() } },
        select: { tenantId: true, userKey: true, cooldownUntil: true },
      })) as { tenantId: string; userKey: string; cooldownUntil: Date | null }[];
      for (const a of ended) await this.endCooldown(a.tenantId, a.userKey, a.cooldownUntil);
      const pending = (await this.prisma.fbQueueJob.findMany({ where: { status: 'PENDING' }, orderBy: { createdAt: 'asc' }, take: 2000 })) as JobRow[];
      if (!pending.length) return;
      const heads = new Map<string, JobRow>();
      for (const j of pending) if (!heads.has(this.key(j.tenantId, j.userKey))) heads.set(this.key(j.tenantId, j.userKey), j);
      const running = (await this.prisma.fbQueueJob.findMany({ where: { status: 'PROCESSING' }, select: { tenantId: true, userKey: true } })) as { tenantId: string; userKey: string }[];
      const busy = new Set(running.map((r) => this.key(r.tenantId, r.userKey)));
      const accounts = (await this.prisma.fbAccount.findMany({
        where: { OR: [...heads.values()].map((j) => ({ tenantId: j.tenantId, userKey: j.userKey })) },
      })) as AccountRow[];
      const accountOf = new Map<string, AccountRow>(accounts.map((a): [string, AccountRow] => [this.key(a.tenantId, a.userKey), a]));
      // round robin: the login that had its turn longest ago goes first
      const order = [...heads.entries()].sort((a, b) => (this.lastServed.get(a[0]) || 0) - (this.lastServed.get(b[0]) || 0) || a[1].createdAt.getTime() - b[1].createdAt.getTime());
      let roomLeft = true;
      for (const [k, job] of order) {
        if (busy.has(k)) continue;
        const a = accountOf.get(k);
        if (!a) continue;
        const s = this.sessions.get(k);
        if (pausedUntil(a) || s?.safetyView().cooldownUntil) {
          await this.pauseJobs(job.tenantId, job.userKey);
          continue;
        }
        const slot = Math.max(a.nextSlotAt ? a.nextSlotAt.getTime() : 0, s ? s.nextSlot() : 0);
        if (job.action !== 'verify' && slot > Date.now()) continue;
        if (s && (s.mpBusy() || !s.idle())) continue; // a Page post or a load runs on this browser: next tick
        if (!s?.isOpen()) {
          if (!roomLeft) continue;
          if (!(await this.tryRoom(k))) {
            roomLeft = false; // every browser is busy posting: the others wait for their turn too
            continue;
          }
        }
        // claim it (only one worker ever starts a job)
        const claimed = await this.prisma.fbQueueJob.updateMany({ where: { id: job.id, status: 'PENDING' }, data: { status: 'PROCESSING', startedAt: new Date() } });
        if (claimed.count !== 1) continue;
        const sess = this.session(job.tenantId, job.userKey);
        this.proxies.set(k, a.proxy);
        sess.setCooldown(a.cooldownUntil ? a.cooldownUntil.getTime() : 0, a.cooldownReason, a.consecutiveErrors);
        if (a.nextSlotAt) sess.setNextSlot(a.nextSlotAt.getTime());
        await this.mpSettings(job.tenantId); // fresh settings for the engine (auto publish, spacing, writing style)
        this.lastServed.set(k, Date.now());
        sess.mpEnqueue([{ id: job.vehicleId, action: job.action, name: job.name, opts: job.opts, jobId: job.id }]);
      }
    } catch (e) {
      console.error('FB queue worker:', (e as Error).message);
    } finally {
      this.ticking = false;
    }
  }

  /** the engine finished a job: its result goes to the database, and the next job can be started */
  private async finishJob(tenantId: string, uk: string, task: { jobId?: string; id: string; action: string }, r: { status: string; outcome: string; error: string; paused?: boolean }) {
    if (!task.jobId) return;
    const status = r.paused && r.status !== 'done'
      ? 'PAUSED'
      : r.status === 'cancelled'
        ? 'CANCELLED'
        : r.status === 'failed'
          ? 'FAILED'
          : r.status === 'attention'
            ? r.outcome === 'unconfirmed' ? 'DONE' : 'NEEDS_ATTENTION'
            : task.action === 'publish' && r.outcome === 'published'
              ? 'PUBLISHED'
              : task.action === 'publish' && r.outcome === 'in_review'
                ? 'IN_REVIEW'
                : 'DONE';
    await this.prisma.fbQueueJob
      .update({ where: { id: task.jobId }, data: { status, error: String(r.error || '').slice(0, 500), finishedAt: new Date() } })
      .catch(() => undefined);
    if (status === 'PAUSED') await this.pauseJobs(tenantId, uk);
    // Facebook logged out: the rest of this login's queue cannot go on
    if (status === 'FAILED' && /asked for login|Not logged in/i.test(r.error || '')) {
      await this.cancelJobs(tenantId, uk, 'Facebook asked for login again. Connect Facebook, then post again.');
    }
    setTimeout(() => void this.tick(), 300);
  }

  /** safety pause: every waiting job of this login stops (the dealer posts them again after the pause) */
  private async pauseJobs(tenantId: string, uk: string) {
    const jobs = (await this.prisma.fbQueueJob.findMany({ where: { tenantId, userKey: uk, status: 'PENDING' }, select: { id: true, vehicleId: true, action: true } })) as Omit<JobRef, 'tenantId'>[];
    if (!jobs.length) return;
    await this.prisma.fbQueueJob.updateMany({ where: { id: { in: jobs.map((j) => j.id) } }, data: { status: 'PAUSED', error: PAUSED_NOTE, finishedAt: new Date() } });
    for (const j of jobs) if (j.action === 'publish') this.queueListingWrite(tenantId, j.vehicleId, { status: 'paused', error: PAUSED_NOTE }, 'Paused: safety pause on the Facebook account');
  }

  /**
   * The cooldown is over (24 h passed, or the dealer resumed early): the pause is cleared and the cars that were
   * WAITING when it started go back in line (same order, the daily limit and the 5-minute spacing still apply).
   * The car that was being posted at that moment is not re-sent (it may already be on Facebook).
   */
  private async endCooldown(tenantId: string, uk: string, until: Date | null) {
    await this.prisma.fbAccount.update({ where: { tenantId_userKey: { tenantId, userKey: uk } }, data: { cooldownUntil: null, cooldownReason: '', consecutiveErrors: 0 } }).catch(() => undefined);
    const since = new Date((until ? until.getTime() : Date.now()) - SAFETY.COOLDOWN_MS - 10 * 60_000);
    const jobs = (await this.prisma.fbQueueJob.findMany({
      where: { tenantId, userKey: uk, status: 'PAUSED', startedAt: null, finishedAt: { gte: since } },
      select: { id: true, vehicleId: true, action: true },
    })) as Omit<JobRef, 'tenantId'>[];
    if (!jobs.length) return;
    await this.prisma.fbQueueJob.updateMany({ where: { id: { in: jobs.map((j) => j.id) } }, data: { status: 'PENDING', error: '', finishedAt: null } });
    for (const j of jobs) if (j.action === 'publish') this.queueListingWrite(tenantId, j.vehicleId, { status: 'queued', error: '' }, 'Back in the queue: the cooldown period ended');
  }

  /** Stop / logout: every waiting job of this login is taken out of the queue */
  private async cancelJobs(tenantId: string, uk: string, reason = 'Removed from the queue (stopped).') {
    const jobs = (await this.prisma.fbQueueJob.findMany({ where: { tenantId, userKey: uk, status: 'PENDING' }, select: { id: true, vehicleId: true, action: true } })) as Omit<JobRef, 'tenantId'>[];
    if (!jobs.length) return;
    await this.prisma.fbQueueJob.updateMany({ where: { id: { in: jobs.map((j) => j.id) } }, data: { status: 'CANCELLED', error: reason, finishedAt: new Date() } });
    for (const j of jobs) if (j.action === 'publish') this.queueListingWrite(tenantId, j.vehicleId, { status: 'none', error: '' }, 'Removed from queue');
  }

  /**
   * The queue of one login as the portal shows it: the waiting list and the current batch (every job queued since
   * the queue was last empty; a finished batch stays visible for 15 minutes).
   */
  private async queueView(tenantId: string, uk: string, s?: Session | null, slotAt?: Date | null) {
    const now = Date.now();
    const jobs = (await this.prisma.fbQueueJob.findMany({
      where: { tenantId, userKey: uk, createdAt: { gte: new Date(now - 24 * 3600_000) } },
      orderBy: { createdAt: 'asc' },
      take: 300,
    })) as JobRow[];
    const open = jobs.filter((j) => j.status === 'PENDING' || j.status === 'PROCESSING');
    const pending = open.filter((j) => j.status === 'PENDING');
    const recent = jobs.filter((j) => j.finishedAt && now - j.finishedAt.getTime() < 15 * 60_000);
    // the run the safety pause interrupted: how many cars went out, and which car it stopped on
    const pausedJobs = jobs.filter((j) => j.status === 'PAUSED');
    let pausedRun: { posted: number; total: number; stoppedAt: string; stoppedIndex: number } | null = null;
    if (pausedJobs.length) {
      const from = Math.min(...pausedJobs.map((j) => j.createdAt.getTime())) - 1000;
      const run = jobs.filter((j) => j.createdAt.getTime() >= from && j.action === 'publish');
      const stopped = pausedJobs.find((j) => j.startedAt) || null;
      pausedRun = {
        posted: run.filter((j) => j.status === 'PUBLISHED' || j.status === 'IN_REVIEW').length,
        total: run.length,
        stoppedAt: stopped ? stopped.name : '',
        stoppedIndex: stopped ? run.indexOf(stopped) + 1 : 0,
      };
    }
    const base = {
      pausedRun,
      queue: pending.map((j) => ({ id: j.vehicleId, action: j.action })),
      pending: pending.length,
      processing: open.length - pending.length,
      pendingPublishes: pending.filter((j) => j.action === 'publish').length,
      positions: new Map(pending.map((j, i) => [j.vehicleId, i + 1] as [string, number])),
    };
    if (!open.length && !recent.length) return { ...base, batch: null };
    const start = Math.min(...(open.length ? open : recent).map((j) => j.createdAt.getTime())) - 1000;
    const items = jobs.filter((j) => j.createdAt.getTime() >= start);
    const run = s?.mpRunning() || null;
    const view = items.map((j, i) => {
      const st = j.status === 'DONE' && j.error ? 'attention' : JOB_VIEW[j.status] || 'failed';
      return {
        id: j.vehicleId, action: j.action, verb: j.action === 'publish' ? 'Listing' : j.action === 'update' ? 'Updating the price of' : j.action === 'verify' ? 'Checking' : j.action === 'sold' ? 'Marking as sold' : 'Deleting the listing of',
        name: j.name, position: i + 1, status: st,
        step: j.status === 'PROCESSING' && run && run.id === j.vehicleId ? run.step : j.status === 'PROCESSING' ? 'Starting Facebook' : '',
        error: j.error, outcome: JOB_OUTCOME[j.status] || (j.status === 'DONE' && j.error ? 'unconfirmed' : ''), tries: 1,
        queuedAt: j.createdAt.getTime(), startedAt: j.startedAt ? j.startedAt.getTime() : null, endedAt: j.finishedAt ? j.finishedAt.getTime() : null,
      };
    });
    const count = (st: string) => view.filter((x) => x.status === st).length;
    const slot = Math.max(s ? s.nextSlot() : 0, slotAt ? slotAt.getTime() : 0);
    const finishedAt = open.length ? null : Math.max(...items.map((j) => (j.finishedAt ? j.finishedAt.getTime() : 0)));
    return {
      ...base,
      batch: {
        id: start,
        startedAt: start,
        finishedAt,
        nextAt: !base.processing && base.pending && slot > now ? slot : null,
        total: view.length,
        done: count('done'), attention: count('attention'), failed: count('failed'), cancelled: count('cancelled'), queued: count('queued'), running: count('running'),
        items: view,
      },
    };
  }

  /** GET /dealer/facebook/status — the safety status alone (cheap: never wakes Chrome) */
  async status(tenantId: string, u: AuthUser) {
    const { uk, account } = await this.ctx(tenantId, u);
    const s = this.sessions.get(this.key(tenantId, uk));
    return this.safetyOf(account, s, await this.queueView(tenantId, uk, s, account.nextSlotAt));
  }

  /**
   * POST /dealer/facebook/resume — the dealer fixed the problem in the live browser. Refused while the open Facebook
   * tab still shows a checkpoint / block / logout. The daily budget and the 5-minute spacing stay as they are.
   */
  async resume(tenantId: string, u: AuthUser) {
    const { uk, account } = await this.ctx(tenantId, u);
    const s = this.sessions.get(this.key(tenantId, uk));
    const still = s ? await s.riskNow().catch(() => null) : null;
    if (still) {
      throw new BadRequestException(`Facebook still shows a problem: ${still}. Open Live Browser, finish what Facebook asks (code, "Was this you?", password), then press Resume again.`);
    }
    s?.clearCooldown();
    await this.endCooldown(tenantId, uk, account.cooldownUntil);
    setTimeout(() => void this.tick(), 300);
    return { ok: true, safety: this.safetyOf({ ...account, cooldownUntil: null, cooldownReason: '', consecutiveErrors: 0 }, s, await this.queueView(tenantId, uk, s, account.nextSlotAt)) };
  }

  /** a session whose browser may be started (respects the browser limit) */
  private async live(tenantId: string, u: AuthUser) {
    const c = await this.ctx(tenantId, u);
    const k = this.key(tenantId, c.uk);
    const s = this.session(tenantId, c.uk);
    if (!s.isOpen()) {
      let p = this.rooming.get(k);
      if (!p) {
        p = this.makeRoom(k).finally(() => this.rooming.delete(k));
        this.rooming.set(k, p);
      }
      await p;
    }
    return { ...c, s };
  }

  private wrap<T>(p: Promise<T>): Promise<T> {
    return p.catch((e: Error) => {
      if (e && (e as { status?: number }).status) throw e;
      throw new BadRequestException(e?.message || String(e));
    });
  }

  private accountView(a: {
    fbUserId: string; fbName: string; connectedAt: Date | null; actingAs: unknown; pages: unknown; groups: unknown; proxy: string;
  }) {
    const p = parseProxy(a.proxy);
    return {
      fbUserId: a.fbUserId,
      fbName: a.fbName,
      connectedAt: a.connectedAt,
      actingAs: a.actingAs || {},
      pages: a.pages || [],
      groups: a.groups || [],
      proxy: p ? p.server.replace(/^\w+:\/\//, '') + (p.username ? ' (with login)' : '') : '',
    };
  }

  // ───────────────────────── connection & live view ─────────────────────────

  async state(tenantId: string, u: AuthUser, logAfter: number, peek = false) {
    const { uk, account } = await this.ctx(tenantId, u);
    const s = this.session(tenantId, uk);
    const st = await s.state(logAfter, peek);
    let a = account;
    if (st.loggedIn) {
      // from the last cookie check (never waits on Chrome: this endpoint is polled and must answer fast)
      const id: string = typeof s.cachedUserId === 'function' ? s.cachedUserId() : '';
      if (id && id !== a.fbUserId) {
        a = await this.prisma.fbAccount.update({
          where: { id: a.id },
          data: { fbUserId: id, fbName: '', connectedAt: new Date(), actingAs: {}, pages: [], groups: [] },
        });
      }
      if (id && !a.fbName && !this.nameFetched.has(`${a.id}:${id}`) && s.idle()) {
        this.nameFetched.add(`${a.id}:${id}`);
        void s.fetchName().then((name: string) => {
          if (name) void this.prisma.fbAccount.update({ where: { id: a.id }, data: { fbName: name } }).catch(() => undefined);
        });
      }
      if (!a.lastActiveAt || Date.now() - a.lastActiveAt.getTime() > 5 * 60_000) {
        void this.prisma.fbAccount.update({ where: { id: a.id }, data: { lastActiveAt: new Date() } }).catch(() => undefined);
      }
    }
    // the Marketplace queue lives in the database: its waiting list and progress come from there
    const q = await this.queueView(tenantId, uk, s, a.nextSlotAt);
    const mp = { ...st.mp, queue: q.queue, running: st.mp.running || q.processing > 0 || q.pending > 0, batch: q.batch };
    return { ...st, mp, safety: this.safetyOf(a, s, q), account: this.accountView(a), screen: { width: VIEW_W, height: VIEW_H } };
  }

  /**
   * Speed: called when the "Post to Facebook" popup or FB Poster opens. Starts Chrome with the saved login in the
   * background, so pressing Post does not have to wait for it. Never starts anything for a login that was never made.
   */
  async warm(tenantId: string, u: AuthUser) {
    const { uk, account } = await this.ctx(tenantId, u);
    if (!account.fbUserId) return { ok: false, reason: 'not connected' };
    const k = this.key(tenantId, uk);
    const s = this.session(tenantId, uk);
    s.S.lastSeen = Date.now();
    if (s.isOpen()) return { ok: true, ready: true };
    // in the background: making room for a new Chrome can take a moment on a busy server
    void this.makeRoom(k)
      .then(() => s.warm())
      .catch(() => undefined);
    return { ok: true, starting: true };
  }

  /**
   * Connect Facebook: Chrome starts (or is reused), then the login page loads and the picture stream starts at the
   * same time — no picture of an empty page first. A live view opening at the same moment shares the same start.
   */
  async connect(tenantId: string, u: AuthUser) {
    const { s } = await this.live(tenantId, u);
    s.viewWanted();
    return this.wrap(s.connect());
  }

  async disconnect(tenantId: string, u: AuthUser) {
    const { uk } = await this.ctx(tenantId, u);
    const s = this.session(tenantId, uk);
    if (!s.idle()) throw new BadRequestException('A task is running. Press Stop first.');
    await s.close();
    s.log('Browser closed. Your login is kept: "Connect Facebook" opens it again.');
    return { ok: true };
  }

  async switchAccount(tenantId: string, u: AuthUser) {
    const { s, account } = await this.live(tenantId, u);
    await this.wrap(s.viewStart());
    await this.wrap(s.switchAccount());
    await this.prisma.fbAccount.update({
      where: { id: account.id },
      data: { fbUserId: '', fbName: '', connectedAt: null, actingAs: {}, pages: [], groups: [] },
    });
    return { ok: true };
  }

  /** log out for good and delete the saved login from the server */
  /**
   * Disconnect / "Remove this Facebook login": closes the browser, deletes this user's saved Chrome profile
   * (storage/facebook/profiles/<dealership>/<user>; the dealership folder too once no other team member's login is
   * in it) and clears the saved session fields. Only the signed-in user's own login is ever touched.
   */
  async forget(tenantId: string, u: AuthUser) {
    const { uk, account } = await this.ctx(tenantId, u);
    const k = this.key(tenantId, uk);
    const s = this.session(tenantId, uk);
    await this.wrap(s.forget());
    await this.cancelJobs(tenantId, uk, 'Facebook login removed. Connect Facebook, then post again.');
    const tenantDir = join(PROFILES, safe(tenantId));
    rmSync(join(tenantDir, safe(uk)), { recursive: true, force: true });
    try {
      if (!readdirSync(tenantDir).length) rmSync(tenantDir, { recursive: true, force: true });
    } catch {
      /* already gone */
    }
    this.sessions.delete(k);
    this.proxies.delete(k);
    await this.prisma.fbAccount.update({
      where: { id: account.id },
      data: { fbUserId: '', fbName: '', connectedAt: null, lastActiveAt: null, actingAs: {}, pages: [], groups: [] },
    });
    return { ok: true };
  }

  async setProxy(tenantId: string, u: AuthUser, raw: string) {
    const { uk, account } = await this.ctx(tenantId, u);
    const v = String(raw || '').trim();
    if (v && !parseProxy(v)) throw new BadRequestException('Use the form host:port or http://user:password@host:port');
    await this.prisma.fbAccount.update({ where: { id: account.id }, data: { proxy: v } });
    this.proxies.set(this.key(tenantId, uk), v);
    const s = this.session(tenantId, uk);
    if (s.isOpen() && s.idle()) await s.close(); // the next start uses the new proxy
    return { ok: true, restarted: true };
  }

  async viewStart(tenantId: string, u: AuthUser) {
    const { s } = await this.live(tenantId, u);
    await this.wrap(s.viewStart());
    return { ok: true, width: VIEW_W, height: VIEW_H };
  }

  async viewStop(tenantId: string, u: AuthUser) {
    const { uk } = await this.ctx(tenantId, u);
    await this.session(tenantId, uk).viewStop();
    return { ok: true };
  }

  /**
   * Live view over a WebSocket: start (or share the start of) Chrome and the picture stream, and push every new
   * picture to `push` (null = the browser was closed). The returned close() stops Chrome's picture-making at once
   * when this was the last viewer.
   */
  async openViewer(tenantId: string, u: AuthUser, push: (frame: Buffer | null) => void) {
    const { s } = await this.live(tenantId, u);
    s.S.lastSeen = Date.now();
    s.S.lastFrame = Date.now();
    const off: () => number = s.onFrame(push);
    try {
      await this.wrap(s.viewStart());
    } catch (e) {
      if (off() === 0) await s.viewStop().catch(() => undefined);
      throw e;
    }
    const cur = s.currentFrame() as { data: Buffer } | null;
    if (cur) push(cur.data);
    let closed = false;
    return {
      input: (ev: Record<string, unknown>) => this.wrap(s.input(ev) as Promise<unknown>),
      /** the viewer is still there (keeps the stream and the browser from being closed as unwatched) */
      seen: () => {
        s.S.lastSeen = Date.now();
        s.S.lastFrame = Date.now();
      },
      close: async () => {
        if (closed) return;
        closed = true;
        if (off() === 0) await s.viewStop().catch(() => undefined);
      },
    };
  }

  /** the next screen picture (long-poll) */
  async frame(tenantId: string, u: AuthUser, after: number) {
    const uk = userKey(u);
    const s = this.sessions.get(this.key(tenantId, uk));
    if (!s) return null;
    return s.frame(after, 8000);
  }

  async input(tenantId: string, u: AuthUser, ev: Record<string, unknown>) {
    const s = this.sessions.get(this.key(tenantId, userKey(u)));
    if (!s) throw new BadRequestException('The browser is not open. Click "Connect Facebook".');
    await this.wrap(s.input(ev));
    return { ok: true };
  }

  async nav(tenantId: string, u: AuthUser, action: string, url?: string) {
    const { s } = await this.live(tenantId, u);
    await this.wrap(s.nav(action, url));
    return { ok: true };
  }

  async debugFile(tenantId: string, u: AuthUser, file: string) {
    await this.ctx(tenantId, u); // FB Poster switched on for this dealership, signed-in user
    if (!/^[\w-]+\.png$/.test(file)) throw new NotFoundException();
    const p = join(DEBUG, safe(tenantId), file);
    if (!existsSync(p)) throw new NotFoundException('Screenshot not found (screenshots are kept until the server is cleaned up).');
    return readFileSync(p);
  }

  // ───────────────────────── Pages, groups, collections ─────────────────────────

  async loadPages(tenantId: string, u: AuthUser) {
    const { s, account } = await this.live(tenantId, u);
    const pages = cleanItems(await this.wrap(s.loadPages()));
    await this.prisma.fbAccount.update({ where: { id: account.id }, data: { pages } });
    return { pages };
  }

  async loadGroups(tenantId: string, u: AuthUser) {
    const { s, account } = await this.live(tenantId, u);
    const groups = cleanItems(await this.wrap(s.loadGroups()), 2000);
    await this.prisma.fbAccount.update({ where: { id: account.id }, data: { groups } });
    return { groups };
  }

  async switchToPage(tenantId: string, u: AuthUser, b: { url?: string; name?: string }) {
    const { s, account } = await this.live(tenantId, u);
    const url = String(b.url || '').trim();
    const r = await this.wrap(s.switchToPage(url, String(b.name || '')));
    await this.prisma.fbAccount.update({ where: { id: account.id }, data: { actingAs: { url, name: r.name || b.name || url, verified: !!r.verified } } });
    return r;
  }

  /** "Post as my personal profile again" just forgets the Page here (switch back in the browser view if needed) */
  async clearActingAs(tenantId: string, u: AuthUser) {
    const { account } = await this.ctx(tenantId, u);
    await this.prisma.fbAccount.update({ where: { id: account.id }, data: { actingAs: {} } });
    return { ok: true };
  }

  /** add / remove Pages and groups by hand (links pasted by the dealer) */
  async saveTargets(tenantId: string, u: AuthUser, b: { pages?: unknown; groups?: unknown }) {
    const { account } = await this.ctx(tenantId, u);
    const data: { pages?: Item[]; groups?: Item[] } = {};
    if (b.pages !== undefined) data.pages = cleanItems(b.pages);
    if (b.groups !== undefined) data.groups = cleanItems(b.groups, 2000);
    const a = await this.prisma.fbAccount.update({ where: { id: account.id }, data });
    return { pages: a.pages, groups: a.groups };
  }

  async collections(tenantId: string, u: AuthUser) {
    const { uk } = await this.ctx(tenantId, u);
    const list = await this.prisma.fbCollection.findMany({ where: { tenantId, userKey: uk }, orderBy: { updatedAt: 'desc' } });
    return { collections: list };
  }

  async saveCollection(tenantId: string, u: AuthUser, id: string | null, b: Record<string, unknown>) {
    const { uk } = await this.ctx(tenantId, u);
    const name = String(b.name || '').trim().slice(0, 80);
    if (!name) throw new BadRequestException('Give the collection a name.');
    const items = cleanItems(b.items);
    if (!items.length) throw new BadRequestException('Add at least one group.');
    const data = { name, items, page: cleanPage(b.page), includePage: b.includePage !== false };
    if (!id) return this.prisma.fbCollection.create({ data: { tenantId, userKey: uk, ...data } });
    const c = await this.prisma.fbCollection.findFirst({ where: { id, tenantId, userKey: uk } });
    if (!c) throw new NotFoundException('Collection not found');
    return this.prisma.fbCollection.update({ where: { id }, data });
  }

  async deleteCollection(tenantId: string, u: AuthUser, id: string) {
    const { uk } = await this.ctx(tenantId, u);
    await this.prisma.fbCollection.deleteMany({ where: { id, tenantId, userKey: uk } });
    return { ok: true };
  }

  async getQuickConfig(tenantId: string, u: AuthUser) {
    const { account, uk } = await this.ctx(tenantId, u);
    const live = this.sessions.get(this.key(tenantId, uk));
    const ts = await this.prisma.tenantSettings.findUnique({ where: { tenantId } });
    const s = (ts?.fbSettings && typeof ts.fbSettings === 'object' ? ts.fbSettings : {}) as Record<string, unknown>;
    const quick = (s.quickPost && typeof s.quickPost === 'object' ? s.quickPost : {}) as Record<string, unknown>;
    return {
      quickPost: quick,
      account: this.accountView(account),
      // for the "Post to Facebook" popup: is there a saved Facebook login? (Chrome may be asleep — it starts by itself)
      connection: { connected: !!account.fbUserId && !live?.S.loginLost, loginLost: !!live?.S.loginLost, fbName: account.fbName },
    };
  }

  async saveQuickConfig(tenantId: string, u: AuthUser, b: Record<string, unknown>) {
    await this.ctx(tenantId, u);
    const ts = await this.prisma.tenantSettings.findUnique({ where: { tenantId } });
    const cur = (ts?.fbSettings && typeof ts.fbSettings === 'object' ? ts.fbSettings : {}) as Record<string, unknown>;
    const next = { ...cur, quickPost: b };
    await this.prisma.tenantSettings.upsert({
      where: { tenantId },
      create: { tenantId, fbSettings: next as Prisma.InputJsonValue },
      update: { fbSettings: next as Prisma.InputJsonValue },
    });
    return { ok: true, quickPost: b };
  }

  // ───────────────────────── posting to groups / Pages ─────────────────────────

  /** a vehicle photo URL → a file on disk (+ whether it is a temp copy) */
  private async photoFile(tenantId: string, url: string): Promise<{ path: string; temp: boolean } | null> {
    if (url.startsWith('/uploads/')) {
      const p = normalize(join(UPLOAD_ROOT, decodeURIComponent(url.slice('/uploads/'.length).split(/[?#]/)[0])));
      if (!p.startsWith(join(UPLOAD_ROOT, tenantId)) || !existsSync(p)) return null;
      return { path: p, temp: false };
    }
    if (/^https?:\/\//i.test(url)) {
      const { data, mime } = await this.branding.source(tenantId, url);
      const ext = mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : mime === 'image/gif' ? '.gif' : '.jpg';
      const p = join(FB_TMP, `${Date.now()}_${randomBytes(4).toString('hex')}${ext}`);
      writeFileSync(p, data);
      return { path: p, temp: true };
    }
    return null;
  }

  /**
   * Start posting. `order` lists the media in posting order (first = featured):
   *   "f:<n>" = the n-th uploaded file, "v:<url>" = a vehicle photo.
   */
  async post(tenantId: string, u: AuthUser, b: Record<string, string>, files: { path: string }[]) {
    // uploaded files and downloaded vehicle photos: deleted here on error, by the job when it finishes
    const tempFiles: string[] = files.map((f) => f.path);
    let started = false;
    try {
      // safety first, before Chrome is started: no posting while paused, and at most 5 Page posts per day
      const pre = await this.ctx(tenantId, u);
      const known = this.sessions.get(this.key(tenantId, pre.uk));
      this.assertNotPaused(pre.account, known);
      const pageUsed = budgetOf(pre.account).page + (known ? known.pendingPagePosts() : 0);
      const { s, uk, account } = await this.live(tenantId, u);
      const parse = <T>(v: string | undefined, d: T): T => {
        try {
          return v ? (JSON.parse(v) as T) : d;
        } catch {
          return d;
        }
      };
      // your Pages (and your own profile only when asked: profile=1)
      const wantProfile = b.profile === '1';
      const pages = parse<{ url?: string; name?: string }[]>(b.pages, [])
        .map((p) => ({ url: String(p?.url || '').trim(), name: String(p?.name || '').trim() }))
        .filter((p) => FB_URL.test(p.url) && !/facebook\.com\/groups\//i.test(p.url))
        .slice(0, 20);
      const targets = [...new Set([...(wantProfile ? [PROFILE_URL] : []), ...pages.map((p) => p.url)])];
      const names: Record<string, string> = { [PROFILE_URL]: account.fbName ? `${account.fbName} · your profile` : 'Your Facebook profile' };
      for (const p of pages) names[p.url] = p.name ? `${p.name} · Page` : p.url;
      if (!targets.length) throw new BadRequestException('Tick at least one Page.');
      const left = Math.max(0, PAGE_DAILY_MAX - pageUsed);
      if (targets.length > left) {
        throw new BadRequestException(
          left
            ? `Daily safety limit: only ${left} of ${PAGE_DAILY_MAX} Page posts left today. Tick ${left === 1 ? 'one Page' : `${left} Pages`} or post the rest tomorrow.`
            : `Daily safety limit reached: ${PAGE_DAILY_MAX} of ${PAGE_DAILY_MAX} Page posts used today. Posting opens again tomorrow.`,
        );
      }
      const tags = cleanTags(b.hashtags || '');
      const caption = [String(b.caption || '').trim(), tags].filter(Boolean).join('\n\n').slice(0, 60000);

      const order = parse<string[]>(b.order, files.map((_, i) => `f:${i}`)).slice(0, MAX_MEDIA);
      const mediaPaths: string[] = [];
      const usedHashes = new Set<string>();
      for (const o of order) {
        if (o.startsWith('f:')) {
          const f = files[Number(o.slice(2))];
          if (f) mediaPaths.push(f.path);
        } else if (o.startsWith('v:')) {
          if (isPlaceholderUrl(o.slice(2))) continue;
          const got = await this.photoFile(tenantId, o.slice(2)).catch(() => null);
          if (got) {
            // a fresh copy with a new file hash for this post (the stored photo is not changed)
            const copy = await uniquePhotoCopy(got.path, FB_TMP, usedHashes).catch(() => null);
            if (got.temp) unlink(got.path, () => undefined);
            if (copy) {
              mediaPaths.push(copy.path);
              tempFiles.push(copy.path);
            }
          }
        }
      }
      if (!caption.trim() && !mediaPaths.length) throw new BadRequestException('Add a photo/video, a description or hashtags.');

      // spacing between posts: the engine's human safety spacing (5 minutes ±20 %, also across vehicles and Marketplace)
      const delayMin = SAFETY.GAP_SECONDS * 800;
      const delayMax = SAFETY.GAP_SECONDS * 1200;

      const run = await this.prisma.fbPostRun.create({
        data: {
          tenantId, userKey: uk, caption: caption.slice(0, 4000), media: mediaPaths.length,
          results: targets.map((url) => ({ url, name: names[url] || url, status: 'waiting' })),
        },
      });
      const job = await this.wrap(s.startPost({
          targets, names, mediaPaths, tempFiles, caption, delayMin, delayMax, runId: run.id,
          actAs: {}, // always as the personal profile
          // the vehicle's name for the progress bar ("Posting 2021 Honda Civic…"); a post started while another runs waits its turn
          label: String(b.vehicle || '').slice(0, 120),
        })).catch(async (e) => {
        await this.prisma.fbPostRun.delete({ where: { id: run.id } }).catch(() => undefined);
        throw e;
      });
      started = true;
      return { ok: true, runId: run.id, count: targets.length, media: mediaPaths.length, job };
    } finally {
      if (!started) for (const p of tempFiles) unlink(p, () => undefined);
    }
  }

  async stopPosting(tenantId: string, u: AuthUser) {
    const s = this.sessions.get(this.key(tenantId, userKey(u)));
    s?.stopPosting();
    return { ok: true };
  }

  async history(tenantId: string, u: AuthUser) {
    const { uk } = await this.ctx(tenantId, u);
    const runs = await this.prisma.fbPostRun.findMany({ where: { tenantId, userKey: uk }, orderBy: { startedAt: 'desc' }, take: 25 });
    return { runs };
  }

  // ───────────────────────── Platform Admin: the dealership's writing style ─────────────────────────

  /** the 10 styles written out for a sample vehicle with this dealership's name, phone and address */
  async copyTemplates(tenantId: string) {
    const t = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { fbCopyTemplate: true, settings: true } });
    if (!t) throw new NotFoundException('Dealership not found');
    const ts = t.settings;
    const dealer = { dealerName: ts?.name || '', phone: ts?.phone || '', address: ts?.street || '', city: [ts?.city, ts?.state].filter(Boolean).join(', ') };
    return { current: t.fbCopyTemplate || 'auto_rotate', templates: templateSamples(dealer) };
  }

  async setCopyTemplate(tenantId: string, id: string) {
    if (!COPY_TEMPLATE_IDS.includes(id)) throw new BadRequestException('Unknown template');
    await this.prisma.tenant.update({ where: { id: tenantId }, data: { fbCopyTemplate: id } });
    this.settingsCache.delete(tenantId);
    return this.copyTemplates(tenantId);
  }

  // ───────────────────────── Marketplace settings ─────────────────────────

  private async mpSettings(tenantId: string): Promise<MpSettings & { business: Record<string, string> }> {
    const ts = await this.prisma.tenantSettings.findUnique({ where: { tenantId } });
    const own = (ts?.fbSettings && typeof ts.fbSettings === 'object' ? ts.fbSettings : {}) as Partial<MpSettings>;
    const s = { ...DEFAULT_SETTINGS, ...own };
    // the writing style is the platform owner's choice for this dealership (Platform Admin), never the dealer's
    const t = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { fbCopyTemplate: true } });
    s.copyTemplate = t?.fbCopyTemplate && COPY_TEMPLATE_IDS.includes(t.fbCopyTemplate) ? t.fbCopyTemplate : 'auto_rotate';
    // safety ceilings (also for settings saved before they existed): at most 5 per day, at least 5 minutes apart
    s.dailyLimit = Math.max(1, Math.min(MP_DAILY_MAX, Number(s.dailyLimit) || MP_DAILY_MAX));
    s.gapSeconds = Math.max(SAFETY.GAP_SECONDS, Math.min(900, Number(s.gapSeconds) || SAFETY.GAP_SECONDS));
    // dealer details come from Business details (not typed twice)
    const business = {
      dealerName: ts?.name || '',
      phone: ts?.phone || '',
      address: ts?.street || '',
      city: [ts?.city, ts?.state].filter(Boolean).join(', '),
      website: ts?.siteUrl || '',
    };
    const full = { ...s, ...business, business };
    this.settingsCache.set(tenantId, full);
    return full;
  }

  async getSettings(tenantId: string, u: AuthUser) {
    await this.ctx(tenantId, u);
    const s = await this.mpSettings(tenantId);
    return { settings: { ...s, aiKey: s.aiKey ? '••••' + s.aiKey.slice(-4) : '' } };
  }

  async saveSettings(tenantId: string, u: AuthUser, b: Record<string, unknown>) {
    await this.ctx(tenantId, u);
    const cur = await this.mpSettings(tenantId);
    const next: Record<string, unknown> = {};
    for (const k of Object.keys(DEFAULT_SETTINGS) as (keyof MpSettings)[]) {
      if (['dealerName', 'phone', 'address', 'city', 'website', 'copyTemplate'].includes(k)) continue;
      const v = b[k] === undefined ? cur[k] : b[k];
      if (k === 'aiKey') next.aiKey = b.aiKey === undefined || String(b.aiKey).startsWith('••••') ? cur.aiKey : String(b.aiKey).trim();
      else if (k === 'dailyLimit') next.dailyLimit = Math.max(1, Math.min(MP_DAILY_MAX, num(v) || MP_DAILY_MAX));
      else if (k === 'gapSeconds') next.gapSeconds = Math.max(SAFETY.GAP_SECONDS, Math.min(900, num(v) || SAFETY.GAP_SECONDS));
      else if (k === 'autoPublish') next.autoPublish = v === 'off' ? 'off' : 'on';
      else next[k] = String(v ?? '').slice(0, 6000);
    }
    if (!['none', 'openai', 'anthropic'].includes(String(next.aiProvider))) next.aiProvider = 'none';
    await this.prisma.tenantSettings.upsert({
      where: { tenantId },
      create: { tenantId, fbSettings: next as Prisma.InputJsonValue },
      update: { fbSettings: next as Prisma.InputJsonValue },
    });
    return this.getSettings(tenantId, u);
  }

  // ───────────────────────── Marketplace vehicles ─────────────────────────

  private emptyListing() {
    return {
      status: 'none', url: '', fbId: '', postedPrice: null as number | null, error: '', publishedAt: null as Date | null, checkedAt: null as Date | null, retryAfter: null as Date | null,
      postedBy: '', title: '', description: '', hashtags: '', copySource: '', fbCondition: '', cleanTitle: true, history: [] as unknown[],
    };
  }

  /** inventory vehicle → the old marketplace.js vehicle shape */
  private toMp(v: {
    id: string; year: number | null; make: string; model: string; trim: string; price: unknown; mileage: number | null; condition: string; certified: boolean;
    bodyStyle: string; vehicleType: string; exteriorColor: string; interiorColor: string; transmission: string; fuelType: string; drivetrain: string;
    engine: string; features: string[]; vin: string; stockNumber: string; images: string[];
    horsepower?: string; mpg?: string; doors?: string; seats?: string; owners?: string; accidents?: string; description?: string; safetyFeatures?: string[];
  }, l: ReturnType<FacebookService['emptyListing']> | null) {
    const listing = l || this.emptyListing();
    const cond = /new/i.test(v.condition) ? 'new' : v.certified || /cert|cpo/i.test(v.condition) ? 'cpo' : 'used';
    let fee = 0;
    const ex = (v as unknown as { extra?: Record<string, unknown> }).extra;
    if (ex && typeof ex === 'object' && !Array.isArray(ex)) {
      for (const [k, val] of Object.entries(ex)) {
        if (['processingfee', 'processing_fee', 'profee', 'docfee', 'documentationfee', 'dealerfee', 'adminfee'].includes(k.toLowerCase().replace(/[^a-z0-9]/g, ''))) {
          const num = parseFloat(String(val || '').replace(/[^0-9.]/g, ''));
          if (!isNaN(num) && num > 0) { fee = num; break; }
        }
      }
    }
    return {
      id: v.id, stock: v.stockNumber, vin: v.vin, year: v.year, make: v.make, model: v.model, trim: v.trim,
      price: v.price === null || v.price === undefined ? null : Math.round(Number(v.price)), mileage: v.mileage, condition: cond,
      processingFee: fee > 0 ? fee : null,
      fbCondition: listing.fbCondition, cleanTitle: listing.cleanTitle, bodyStyle: v.bodyStyle || v.vehicleType,
      exteriorColor: v.exteriorColor, interiorColor: v.interiorColor, transmission: v.transmission, fuelType: v.fuelType,
      drivetrain: v.drivetrain, engine: v.engine, features: v.features,
      // details Facebook's form has no box for: they go into the description
      horsepower: v.horsepower || '', mpg: v.mpg || '', doors: v.doors || '', seats: v.seats || '', owners: v.owners || '', accidents: v.accidents ?? '',
      comments: v.description || '', safetyFeatures: v.safetyFeatures || [], certified: !!v.certified, conditionText: v.condition || '',
      title: listing.title, description: listing.description, hashtags: listing.hashtags, copySource: listing.copySource,
      photos: v.images,
    };
  }

  async mpVehicles(tenantId: string, u: AuthUser) {
    const { uk, account } = await this.ctx(tenantId, u);
    const settings = await this.mpSettings(tenantId);
    const rows = await this.prisma.vehicle.findMany({
      where: { tenantId },
      orderBy: { updatedAt: 'desc' },
      include: { fbListing: true },
      take: 2000,
    });
    const s = this.sessions.get(this.key(tenantId, uk));
    const st = s ? await s.state(Number.MAX_SAFE_INTEGER) : null;
    // the queue is in the database: waiting vehicles and their place in line (#1 = next to start)
    const q = await this.queueView(tenantId, uk, s, account.nextSlotAt);
    const queued = new Set([...q.queue.map((x) => x.id), ...(q.batch?.items.filter((x) => x.status === 'running').map((x) => x.id) || [])]);
    const queuePos = q.positions;
    const vinUntil = await this.vinLocks(tenantId);
    const vehicles = rows.map((r) => {
      const l = r.fbListing as unknown as ReturnType<FacebookService['emptyListing']> | null;
      const mp = this.toMp(r, l);
      return {
        id: r.id,
        status: r.status,
        title: r.title || [r.year, r.make, r.model, r.trim].filter(Boolean).join(' '),
        year: r.year, make: r.make, model: r.model, trim: r.trim, stock: r.stockNumber, vin: r.vin,
        price: mp.price, mileage: r.mileage, photo: r.images[0] || '', photos: r.images.length,
        missing: [...validate(mp), ...(r.images.length ? [] : ['photos'])],
        copy: { title: mp.title, description: mp.description, hashtags: mp.hashtags, copySource: mp.copySource, fbCondition: mp.fbCondition, cleanTitle: mp.cleanTitle },
        listing: l
          ? {
              status: l.status, url: l.url, fbId: l.fbId, postedPrice: l.postedPrice === null ? null : Number(l.postedPrice), error: l.error,
              publishedAt: l.publishedAt, checkedAt: l.checkedAt, postedBy: l.postedBy, mine: !l.postedBy || l.postedBy === uk, history: l.history,
              retryAfter: l.retryAfter && new Date(l.retryAfter).getTime() > Date.now() ? l.retryAfter : null,
            }
          : { status: 'none', url: '', fbId: '', postedPrice: null, error: '', publishedAt: null, checkedAt: null, postedBy: '', mine: true, history: [], retryAfter: null },
        queued: queued.has(r.id),
        queuePosition: queuePos.get(r.id) || 0,
        /** 48 h VIN guard: this dealership posted this VIN recently (only shown while the car is not on Facebook) */
        vinLockedUntil: (() => {
          const until = r.vin ? vinUntil.get(normVin(r.vin)) : undefined;
          const st2 = (l?.status as string) || 'none';
          return until && !['published', 'in_review', 'queued', 'publishing', 'awaiting_publish'].includes(st2) ? until.toISOString() : null;
        })(),
        /** off in the vehicle editor: website only, not listed on Facebook */
        facebookOn: r.syndicateFacebook !== false,
      };
    });
    const safety = this.safetyOf(account, s, q);
    return {
      vehicles,
      // today's budget: started + queued (both hold a place), out of the 5 per day
      publishedToday: safety.marketplaceUsedToday + safety.marketplaceQueued,
      dailyLimit: MP_DAILY_MAX,
      safety,
      autoPublish: settings.autoPublish,
      active: st?.mp.active || null,
      queue: q.queue,
      report: st?.mp.report || null,
    };
  }

  private async vehicleWithListing(tenantId: string, id: string) {
    const v = await this.prisma.vehicle.findFirst({ where: { id, tenantId }, include: { fbListing: true } });
    if (!v) throw new NotFoundException('Vehicle not found');
    return v;
  }

  private async upsertListing(tenantId: string, vehicleId: string, data: Record<string, unknown>) {
    return this.prisma.fbListing.upsert({
      where: { vehicleId },
      create: { tenantId, vehicleId, ...data },
      update: data,
    });
  }

  async saveCopy(tenantId: string, u: AuthUser, id: string, b: Record<string, unknown>) {
    await this.ctx(tenantId, u);
    await this.vehicleWithListing(tenantId, id);
    const data: Record<string, unknown> = {};
    if (b.title !== undefined) data.title = String(b.title).replace(/\s+/g, ' ').trim().slice(0, 100);
    if (b.description !== undefined) data.description = String(b.description).slice(0, 8000).trim();
    if (b.hashtags !== undefined) data.hashtags = cleanTags(String(b.hashtags));
    if (b.title !== undefined || b.description !== undefined || b.hashtags !== undefined) data.copySource = 'manual';
    if (b.fbCondition !== undefined) data.fbCondition = ['', 'Excellent', 'Very good', 'Good', 'Fair', 'Poor'].includes(String(b.fbCondition)) ? String(b.fbCondition) : '';
    if (b.cleanTitle !== undefined) data.cleanTitle = !!b.cleanTitle;
    await this.upsertListing(tenantId, id, data);
    return { ok: true };
  }

  private async makeCopy(tenantId: string, id: string, ai: boolean, save = true) {
    const s = await this.mpSettings(tenantId);
    const v = await this.vehicleWithListing(tenantId, id);
    const mp = this.toMp(v, v.fbListing as never);
    if (ai && (s.aiProvider === 'none' || !s.aiKey)) throw new BadRequestException('AI is not set up. Add an OpenAI or Anthropic key in Marketplace settings, or use "Template".');
    const c = ai ? await aiCopy(mp, s) : templateCopy(mp, s);
    if (save) await this.upsertListing(tenantId, id, { title: c.title, description: c.description, hashtags: c.hashtags, copySource: c.source });
    return c;
  }

  /** save=false: only return the text (FB Poster › "Start from a vehicle") */
  async generate(tenantId: string, u: AuthUser, id: string, ai: boolean, save = true) {
    await this.ctx(tenantId, u);
    const c = await this.wrap(this.makeCopy(tenantId, id, ai, save));
    const s = await this.mpSettings(tenantId);
    const v = await this.prisma.vehicle.findFirst({ where: { id, tenantId }, select: { images: true } });
    return { ok: true, copy: c, text: fbDescription(c, s), photos: v?.images || [] };
  }

  async generateBulk(tenantId: string, u: AuthUser, ids: string[], ai: boolean) {
    await this.ctx(tenantId, u);
    let ok = 0;
    const errors: string[] = [];
    for (const id of ids.slice(0, 500)) {
      try {
        await this.makeCopy(tenantId, String(id), ai);
        ok++;
      } catch (e) {
        errors.push((e as Error).message);
        if (/not set up/.test((e as Error).message)) break;
      }
    }
    return { ok: true, generated: ok, errors };
  }

  /** the text that will go into Facebook's Description box (preview) */
  async preview(tenantId: string, u: AuthUser, id: string) {
    await this.ctx(tenantId, u);
    const s = await this.mpSettings(tenantId);
    const v = await this.vehicleWithListing(tenantId, id);
    const mp = this.toMp(v, v.fbListing as never);
    return { text: fbDescription(mp, s) };
  }

  /** what the engine gets for one task: photo files, Facebook text, ids of other listings */
  private async engineVehicle(tenantId: string, id: string, action = 'publish') {
    const v = await this.prisma.vehicle.findFirst({ where: { id, tenantId }, include: { fbListing: true } });
    if (!v) return null;
    const s = await this.mpSettings(tenantId);
    const mp = this.toMp(v, v.fbListing as never);
    const files: string[] = [];
    const temps: string[] = [];
    if (action === 'publish') {
      // fresh copies with a new file hash for this publish (the stored photos are not changed); placeholders skipped
      const used = new Set<string>();
      for (const url of (v.images as string[]).filter((u: string) => !isPlaceholderUrl(u)).slice(0, 20)) {
        const got = await this.photoFile(tenantId, url).catch(() => null);
        if (!got) continue;
        try {
          if (isRealPhotoFile(got.path)) {
            const copy = await uniquePhotoCopy(got.path, FB_TMP, used);
            files.push(copy.path);
            temps.push(copy.path);
          }
        } catch {
          /* unreadable photo: left out */
        } finally {
          if (got.temp) unlink(got.path, () => undefined);
        }
      }
      if (!files.length) {
        this.tempPhotos.set(id, temps);
        throw new Error('This vehicle has no real photos (none, or only a placeholder picture). Add photos in Inventory, then post it again.');
      }
    }
    this.tempPhotos.set(id, temps);
    const others = await this.prisma.fbListing.findMany({ where: { tenantId, fbId: { not: '' }, vehicleId: { not: id } }, select: { fbId: true } });
    const l = v.fbListing;
    return {
      ...mp,
      photos: files,
      fbText: fbDescription(mp, s),
      knownIds: others.map((o) => o.fbId),
      listing: l
        ? { status: l.status, url: l.url, fbId: l.fbId, postedPrice: l.postedPrice === null ? null : Number(l.postedPrice), error: l.error }
        : { status: 'none', url: '', fbId: '', postedPrice: null, error: '' },
    };
  }

  private releasePhotos(id: string) {
    for (const p of this.tempPhotos.get(id) || []) unlink(p, () => undefined);
    this.tempPhotos.delete(id);
  }

  /** listing updates from the engine are written one after another (keeps them in order) */
  private queueListingWrite(tenantId: string, vehicleId: string, patch: Partial<Listing>, note?: string) {
    this.writes = this.writes
      .then(() => this.writeListing(tenantId, vehicleId, patch, note))
      .catch((e) => console.error('FB listing save failed:', (e as Error).message));
  }

  private async writeListing(tenantId: string, vehicleId: string, patch: Partial<Listing>, note?: string) {
    const cur = await this.prisma.fbListing.findUnique({ where: { vehicleId } });
    const data: Record<string, unknown> = {};
    for (const k of ['status', 'url', 'fbId', 'error', 'postedBy'] as const) if (patch[k] !== undefined) data[k] = String(patch[k] ?? '');
    if (patch.postedPrice !== undefined) data.postedPrice = patch.postedPrice === null ? null : Number(patch.postedPrice);
    if (patch.publishedAt !== undefined) data.publishedAt = isoOrNull(patch.publishedAt);
    if (patch.checkedAt !== undefined) data.checkedAt = isoOrNull(patch.checkedAt);
    if (patch.retryAfter !== undefined) data.retryAfter = isoOrNull(patch.retryAfter);
    if (note) data.history = [{ at: nowIso(), note }, ...((cur?.history as { at: string; note: string }[]) || [])].slice(0, 30);
    const exists = await this.prisma.vehicle.findFirst({ where: { id: vehicleId, tenantId }, select: { id: true, vin: true } });
    if (!exists) return;
    await this.upsertListing(tenantId, vehicleId, data);
    // published, submitted or flagged on Facebook: this VIN is guarded for 48 h for this dealership
    if (patch.status && ['published', 'in_review', 'needs_attention'].includes(patch.status) && patch.status !== cur?.status && exists.vin) {
      await this.logVin(tenantId, vehicleId, exists.vin, patch.status);
    }
  }

  async publish(tenantId: string, u: AuthUser, ids: string[], confirmVinOwnership = false) {
    // safety first, before Chrome is started
    const pre = await this.ctx(tenantId, u);
    const known = this.sessions.get(this.key(tenantId, pre.uk));
    this.assertNotPaused(pre.account, known);
    const uk = pre.uk;
    // today's budget: listings started today (database) + the ones already waiting in the queue (database)
    let used = budgetOf(pre.account).mp + (await this.prisma.fbQueueJob.count({ where: { tenantId, userKey: uk, action: 'publish', status: { in: ['PENDING', 'PROCESSING'] } } }));
    await this.mpSettings(tenantId); // fresh settings (writing style, auto publish, spacing)
    // 48 h VIN guard (this dealership only): VINs it published, submitted or had flagged recently
    const vinUntil = await this.vinLocks(tenantId);
    // vehicles (and VINs) Facebook flagged in the last 48 hours are not posted again yet
    const locked = await this.prisma.fbListing.findMany({
      where: { tenantId, retryAfter: { gt: new Date() } },
      select: { vehicleId: true, retryAfter: true, vehicle: { select: { vin: true } } },
    });
    type Lock = { vehicleId: string; retryAfter: Date | null; vehicle: { vin: string } | null };
    const lockedVin = new Map<string, Date>();
    const lockedId = new Map<string, Date>();
    for (const l of locked as Lock[]) {
      if (!l.retryAfter) continue;
      lockedId.set(l.vehicleId, l.retryAfter);
      const vin = (l.vehicle?.vin || '').trim().toUpperCase();
      if (vin) lockedVin.set(vin, l.retryAfter);
    }
    const when = (d: Date) => d.toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const accepted: { id: string; action: string; name: string }[] = [];
    const rejected: { id: string; error: string; code?: string }[] = [];
    /** vehicles that need the "it is at my lot" confirmation (VIN in stock at another dealership) */
    const crossDealer: { id: string; label: string; vin: string }[] = [];
    for (const id of ids.map(String).slice(0, 200)) {
      const v = await this.prisma.vehicle.findFirst({ where: { id, tenantId }, include: { fbListing: true } });
      if (!v) {
        rejected.push({ id, error: 'not found' });
        continue;
      }
      const mp = this.toMp(v, v.fbListing as never);
      const label = `${v.year || ''} ${v.make || ''} ${v.model || ''}`.trim();
      const errs = validate(mp);
      if (errs.length) {
        rejected.push({ id, error: `${label}: missing ${errs.join(', ')} (fix it in Inventory)` });
        continue;
      }
      if (!(await this.realPhotoCount(tenantId, v.images))) {
        rejected.push({ id, error: `${label}: this vehicle has no real photos (none, or only a placeholder picture). Add photos in Inventory first.` });
        continue;
      }
      if (v.syndicateFacebook === false) {
        rejected.push({ id, error: `${label}: Facebook is switched off for this vehicle (website only). Turn Facebook on in the vehicle editor to list it.` });
        continue;
      }
      const st = v.fbListing?.status || 'none';
      if (['published', 'in_review', 'awaiting_publish', 'publishing', 'queued'].includes(st)) {
        rejected.push({ id, error: `${label}: already ${st.replace('_', ' ')}` });
        continue;
      }
      const vinLock = v.vin ? vinUntil.get(normVin(v.vin)) : undefined;
      if (vinLock) {
        rejected.push({ id, error: `${label}: This VIN was already posted by your dealership within the last 48 hours. Wait until ${when(vinLock)} to repost to avoid Facebook duplicate flags.` });
        continue;
      }
      if (await this.jobOpen(tenantId, id, 'publish')) {
        rejected.push({ id, error: `${label}: already waiting in the queue` });
        continue;
      }
      // layer 2: the same VIN is in stock (not sold) at another dealership on the platform
      const vinKey = normVin(v.vin);
      if (vinKey.length >= 11) {
        const elsewhere = await this.prisma.vehicle.findFirst({
          where: { tenantId: { not: tenantId }, status: { not: 'SOLD' }, vin: { equals: vinKey, mode: 'insensitive' } },
          select: { id: true },
        });
        if (elsewhere && !confirmVinOwnership) {
          rejected.push({ id, code: CROSS_DEALER_ACTIVE_VIN, error: `${label}: ${CROSS_DEALER_TEXT}` });
          crossDealer.push({ id, label, vin: vinKey });
          continue;
        }
        if (elsewhere) this.queueListingWrite(tenantId, id, {}, `VIN ${vinKey} is also in stock at another dealership: ${u.login} confirmed the car is at this lot`);
      }
      const lock = lockedId.get(id) || (v.vin ? lockedVin.get(v.vin.trim().toUpperCase()) : undefined);
      if (lock) {
        rejected.push({ id, error: `${label}: Facebook flagged this car as similar to an existing listing. To protect the account it can be posted again after ${when(lock)}.` });
        continue;
      }
      if (used >= MP_DAILY_MAX) {
        rejected.push({ id, error: `${label}: daily safety limit reached (${MP_DAILY_MAX} of ${MP_DAILY_MAX} Marketplace listings today). Post it tomorrow.` });
        continue;
      }
      // no listing text yet: write it from the template (same as pressing "Template")
      // no text yet, or text made by the template earlier: write it again from the vehicle as it is now
      // (text the dealer edited or the AI wrote is kept)
      if ((!mp.title && !mp.description) || mp.copySource === 'template' || !mp.copySource) await this.makeCopy(tenantId, id, false);
      used++;
      await this.upsertListing(tenantId, id, { status: 'queued', error: '', postedBy: uk });
      this.queueListingWrite(tenantId, id, {}, 'Queued for publishing');
      accepted.push({ id, action: 'publish', name: [v.year, v.make, v.model, v.trim].filter(Boolean).join(' ') });
    }
    await this.enqueue(tenantId, uk, accepted.map((a) => ({ vehicleId: a.id, action: 'publish', name: a.name })));
    return {
      ok: true,
      queued: accepted.length,
      rejected,
      // the portal asks "is this car at your lot?" and sends these again with confirmVinOwnership: true
      ...(crossDealer.length ? { code: CROSS_DEALER_ACTIVE_VIN, message: CROSS_DEALER_TEXT, crossDealer } : {}),
    };
  }

  /** VIN → until when this dealership may not post it again (published / in review / flagged in the last 48 h) */
  private async vinLocks(tenantId: string) {
    const since = new Date(Date.now() - VIN_LOCK_MS);
    const rows = (await this.prisma.fbVinPost.findMany({ where: { tenantId, postedAt: { gt: since } }, select: { vin: true, postedAt: true } })) as { vin: string; postedAt: Date }[];
    const out = new Map<string, Date>();
    for (const r of rows) {
      const until = new Date(r.postedAt.getTime() + VIN_LOCK_MS);
      const cur = out.get(r.vin);
      if (!cur || cur < until) out.set(r.vin, until);
    }
    return out;
  }

  /** remembers that this dealership's VIN went to Marketplace (kept after the vehicle or listing is deleted) */
  private async logVin(tenantId: string, vehicleId: string, vin: string, status: string) {
    const v = normVin(vin);
    if (v.length < 11) return; // no real VIN, nothing to guard
    await this.prisma.fbVinPost.create({ data: { tenantId, vin: v, vehicleId, status } }).catch(() => undefined);
  }

  /** real vehicle photos: not a placeholder picture, and (stored on this server) a real file of a real size */
  private async realPhotoCount(tenantId: string, images: string[]) {
    let n = 0;
    for (const url of images) {
      if (isPlaceholderUrl(url)) continue;
      if (url.startsWith('/uploads/')) {
        const p = normalize(join(UPLOAD_ROOT, decodeURIComponent(url.slice('/uploads/'.length).split(/[?#]/)[0])));
        if (!p.startsWith(join(UPLOAD_ROOT, tenantId)) || !isRealPhotoFile(p)) continue;
      } else if (!/^https?:\/\//i.test(url)) continue;
      n++;
    }
    return n;
  }

  private async ownListing(tenantId: string, uk: string, id: string, needUrl: boolean) {
    const v = await this.vehicleWithListing(tenantId, id);
    const l = v.fbListing;
    if (!l || (needUrl ? !l.url : !l.fbId)) throw new BadRequestException(needUrl ? 'No Facebook link saved for this vehicle.' : 'No Facebook listing saved for this vehicle. Paste the listing link first.');
    if (l.postedBy && l.postedBy !== uk) throw new BadRequestException('This listing was posted with another team member\'s Facebook login. Only that login can change it on Facebook.');
    return { v, l };
  }

  async updateListing(tenantId: string, u: AuthUser, id: string, b: { price?: unknown }) {
    await this.pausedCheck(tenantId, u);
    const { uk } = await this.ctx(tenantId, u);
    const { v } = await this.ownListing(tenantId, uk, id, false);
    const price = num(b.price) || (v.price === null ? null : Math.round(Number(v.price)));
    if (!price) throw new BadRequestException('Enter a price.');
    if (await this.jobOpen(tenantId, id)) throw new BadRequestException('This vehicle is already waiting in the queue.');
    await this.enqueue(tenantId, uk, [{ vehicleId: id, action: 'update', name: [v.year, v.make, v.model, v.trim].filter(Boolean).join(' '), opts: { price } }]);
    return { ok: true, queued: true };
  }

  async removeListing(tenantId: string, u: AuthUser, id: string, mode: string) {
    await this.pausedCheck(tenantId, u);
    const { uk } = await this.ctx(tenantId, u);
    const { v } = await this.ownListing(tenantId, uk, id, true);
    if (await this.jobOpen(tenantId, id)) throw new BadRequestException('This vehicle is already waiting in the queue.');
    await this.enqueue(tenantId, uk, [{ vehicleId: id, action: mode === 'sold' ? 'sold' : 'delete', name: [v.year, v.make, v.model, v.trim].filter(Boolean).join(' ') }]);
    return { ok: true, queued: true };
  }

  async verifyListing(tenantId: string, u: AuthUser, id: string) {
    await this.pausedCheck(tenantId, u);
    const { uk } = await this.ctx(tenantId, u);
    const v = await this.vehicleWithListing(tenantId, id);
    if (!v.fbListing?.url) throw new BadRequestException('No Facebook link saved for this vehicle.');
    if (await this.jobOpen(tenantId, id)) throw new BadRequestException('This vehicle is already waiting in the queue.');
    await this.enqueue(tenantId, uk, [{ vehicleId: id, action: 'verify', name: [v.year, v.make, v.model, v.trim].filter(Boolean).join(' ') }]);
    return { ok: true, queued: true };
  }

  /** manual corrections (always recorded as "entered by you", never as detected) */
  async manualListing(tenantId: string, u: AuthUser, id: string, b: { action?: string; url?: string }) {
    const { uk } = await this.ctx(tenantId, u);
    const v = await this.vehicleWithListing(tenantId, id);
    const l = v.fbListing;
    const hist = (note: string) => [{ at: nowIso(), note }, ...((l?.history as unknown[]) || [])].slice(0, 30);
    if (b.action === 'set_url') {
      const m = String(b.url || '').match(/^https:\/\/(?:www\.|m\.|web\.)?facebook\.com\/marketplace\/item\/(\d+)/i);
      if (!m) throw new BadRequestException('Paste a Marketplace listing link like https://www.facebook.com/marketplace/item/1234567890/');
      await this.upsertListing(tenantId, id, {
        status: 'published', url: `https://www.facebook.com/marketplace/item/${m[1]}/`, fbId: m[1],
        postedPrice: l?.postedPrice ?? (v.price === null ? null : Number(v.price)), error: '',
        publishedAt: l?.publishedAt || new Date(), postedBy: l?.postedBy || uk, history: hist('Listing link entered by you'),
      });
      if (l?.status !== 'published' && v.vin) await this.logVin(tenantId, id, v.vin, 'published');
    } else if (b.action === 'mark_removed') {
      await this.upsertListing(tenantId, id, { status: 'removed', error: '', history: hist('Marked removed by you') });
    } else if (b.action === 'mark_sold') {
      await this.upsertListing(tenantId, id, { status: 'sold', error: '', history: hist('Marked sold by you') });
    } else if (b.action === 'reset') {
      if (['queued', 'publishing', 'awaiting_publish'].includes(l?.status || '') || (await this.jobOpen(tenantId, id))) throw new BadRequestException('This vehicle is being posted right now. Press Stop first.');
      await this.upsertListing(tenantId, id, {
        status: 'none', url: '', fbId: '', postedPrice: null, error: '', publishedAt: null, checkedAt: null, postedBy: '', history: hist('Listing record cleared by you'),
      });
    } else throw new BadRequestException('Unknown action.');
    return { ok: true };
  }

  private async pausedCheck(tenantId: string, u: AuthUser) {
    const { uk, account } = await this.ctx(tenantId, u);
    this.assertNotPaused(account, this.sessions.get(this.key(tenantId, uk)));
  }

  async mpStop(tenantId: string, u: AuthUser) {
    const { uk } = await this.ctx(tenantId, u);
    await this.cancelJobs(tenantId, uk);
    this.sessions.get(this.key(tenantId, uk))?.mpStop();
    return { ok: true };
  }

}

/** multer: uploaded post media goes to storage/facebook/tmp and is deleted after posting */
export function fbUploadName(original: string) {
  const ext = extname(original).toLowerCase().replace(/[^a-z0-9.]/g, '').slice(0, 6) || '.bin';
  return `${Date.now()}_${randomBytes(5).toString('hex')}${ext}`;
}

export function cleanupStaleTemp() {
  try {
    rmSync(FB_TMP, { recursive: true, force: true });
    mkdirSync(FB_TMP, { recursive: true });
  } catch {
    /* ignore */
  }
}


/**
 * After a crash or a hard restart, Chrome processes of the old run can still be alive and hold the profile locks:
 * end them (Linux / macOS: only Chromes started with our profiles folder) and remove the lock files.
 */
async function cleanupStaleChrome() {
  if (process.platform !== 'win32') {
    await new Promise<void>((r) => execFile('pkill', ['-f', `user-data-dir=${PROFILES}`], () => r()));
  }
  const walk = (dir: string, depth: number) => {
    let list: string[] = [];
    try {
      list = readdirSync(dir);
    } catch {
      return;
    }
    for (const f of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) if (list.includes(f)) rmSync(join(dir, f), { force: true });
    if (depth < 2) for (const d of list) if (!d.startsWith('Singleton')) walk(join(dir, d), depth + 1);
  };
  walk(PROFILES, 0);
}
