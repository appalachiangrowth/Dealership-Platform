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
import { extname, join, basename } from 'path';
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, unlink } from 'fs';
import { readFile, writeFile } from 'fs/promises';
import { freemem, totalmem } from 'os';
import { execFile } from 'child_process';
import { randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { TenantsService } from '../tenants/tenants.service.js';
import { AuditService } from '../audit/audit.service.js';
import { assertSecretKey, decryptSecret, encryptSecret } from '../common/secret-box.js';
import { MailService } from '../mail/mail.service.js';
import { BrandingService } from '../branding/branding.service.js';
import { UPLOAD_ROOT } from '../media/media.service.js';
import type { AuthUser } from '../common/auth.types.js';
import type { Prisma } from '../generated/prisma/client.js';
import { createFbSession, parseProxy, privateDir, IDENTITY_CLASH_TEXT, LOGIN_LOST_TEXT, PAUSED_NOTE, SAFETY, VIEW_H, VIEW_W } from './fb-session.js';
import { isFacebookUrl } from './fb-net-guard.js';
import { invalidateDashboard } from '../dashboard/dashboard.cache.js';
import { COPY_TEMPLATE_IDS, DEFAULT_SETTINGS, aiCopy, cleanTags, fbDescription, templateCopy, templateSamples, validate } from './fb-copy.js';
import { isPlaceholderUrl, isRealPhotoFile, photoToolsReady, tenantUploadPath, uniquePhotoCopy } from './fb-photos.js';

/** Everything the poster keeps on disk: Chrome profiles (= Facebook logins), problem screenshots, temp media. */
export const FB_STORAGE = process.env.FB_STORAGE_DIR || join(process.cwd(), 'storage', 'facebook');
const PROFILES = join(FB_STORAGE, 'profiles');
const DEBUG = join(FB_STORAGE, 'debug');
export const FB_TMP = join(FB_STORAGE, 'tmp');
/** media of Page posts waiting in the database queue (kept through a restart; deleted when the post is done) */
const QUEUE_MEDIA = join(FB_STORAGE, 'queue');
mkdirSync(FB_TMP, { recursive: true });
privateDir(FB_STORAGE);
privateDir(PROFILES);
privateDir(FB_TMP);
privateDir(QUEUE_MEDIA);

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
/** the same rule as vehicle.fields.ts normVin: trimmed, upper case, no spaces or dashes (how VINs are stored) */
const normVin = (v: unknown) => String(v ?? '').trim().toUpperCase().replace(/[\s-]/g, '');
/**
 * VIN guard layer 2 — HARD BLOCK: the VIN is for sale (PUBLISHED) at ANOTHER dealership on the platform. The car is
 * never queued and there is no override: the dealer sees that dealership's name and contact details and asks them to
 * mark the car sold or remove it.
 */
export const CROSS_DEALER_ACTIVE_VIN = 'CROSS_DEALER_ACTIVE_VIN';
const CROSS_DEALER_TEXT = 'This VIN is currently listed as active by another dealership. Please contact them to mark this vehicle as SOLD or remove it before you can publish it on Facebook Marketplace.';
/** the dealership that has the VIN for sale (name and contact from its Business details) */
type CrossDealerContact = { name: string; phone: string; email: string };
type CrossDealerBlock = { id: string; label: string; vin: string; year: number | null; make: string; model: string; dealer: CrossDealerContact };
/** the 48 h VIN guard: a VIN the dealership sent to Marketplace is not posted again within this time */
const VIN_LOCK_MS = 48 * 3600_000;
/** an idle Chrome older than this is restarted (Chrome grows over the hours; a fresh one is lighter) */
const RECYCLE_HOURS = Math.max(1, Number(process.env.FB_RECYCLE_HOURS) || 6);
/** the live-view picture stream stops when nobody has asked for a picture for this long */
const VIEW_IDLE_MS = 60_000;

const FB_URL = /^https:\/\/(www\.|m\.|web\.)?facebook\.com\/.+/i;
/**
 * Safety budget per Facebook login — a hard ceiling, not a setting: 5 Marketplace listing attempts (published,
 * flagged and failed ones all count, so a failure never buys an extra try) and 5 Page / profile posts in any rolling
 * 24 hours (FbPostAttempt rows, checked and written in one locked transaction: no burst of 5 before and 5 after
 * midnight, and two posts can never take the last slot). Kept in the database, so a restart never resets it.
 */
export const MP_DAILY_MAX = 5;
export const PAGE_DAILY_MAX = 5;
/** refreshes / relists of existing listings per Facebook account in any 24 hours (FB_DAILY_REFRESH_LIMIT, default 5) */
export const REFRESH_DAILY_MAX = (() => {
  const n = Math.floor(Number(process.env.FB_DAILY_REFRESH_LIMIT));
  return Number.isFinite(n) && n >= 1 ? n : 5;
})();
const WINDOW_MS = 24 * 3600_000;
/** a job still running after this is failed by the watchdog (Page posts: + 7 minutes per extra Page, they are spaced) */
const JOB_TIMEOUT_MS = 20 * 60_000;
const PAGE_TARGET_MS = 7 * 60_000;
const deadlineFor = (action: string, opts: unknown) => {
  const targets = action === 'page_post' ? Math.max(1, ((opts as { targets?: unknown[] })?.targets || []).length) : 1;
  return new Date(Date.now() + JOB_TIMEOUT_MS + (targets - 1) * PAGE_TARGET_MS);
};
/** used in the rolling 24 h: started posts (database) — `resetAt` = when the oldest of them leaves the window */
type Usage = { mp: number; page: number; mpResetAt: Date | null; pageResetAt: Date | null };
/** the queue job of a Page post (not a vehicle: its vehicleId is "page:<run id>") */
const PAGE_JOB = 'page_post';
type PagePostOpts = { runId: string; targets: string[]; names: Record<string, string>; caption: string; media: string[]; label: string };
type SafetyAccount = {
  cooldownUntil: Date | null; cooldownReason: string; consecutiveErrors: number;
  nextSlotAt?: Date | null; warmupPosts?: number;
};
/** one row of the database queue (FbQueueJob) */
type JobRow = {
  id: string; tenantId: string; userKey: string; vehicleId: string; action: string; opts: unknown; name: string; status: string; error: string;
  createdAt: Date; startedAt: Date | null; finishedAt: Date | null;
};
type JobRef = Pick<JobRow, 'id' | 'tenantId' | 'vehicleId' | 'action'>;
/** the worker's view of one Facebook login: its next waiting job (no opts) + the login's pause and spacing */
type HeadRow = SafetyAccount & { id: string; tenantId: string; userKey: string; action: string; createdAt: Date; proxy: string; flaggedStreak: number; warmupPosts: number; fbUserId: string };
/** the Marketplace queue of one Facebook login, from the database (what the portal's progress bar shows) */
type QueueView = Awaited<ReturnType<FacebookService['queueView']>>;
/**
 * H1 — proxy enforcement. FB_REQUIRE_PROXY=true (production, once every dealer has a proxy): a Facebook login without a
 * proxy cannot start Chrome or post. Off (default, local testing): a login without a proxy may run on the server's
 * address. Either way a proxy that IS saved but cannot be read, is invalid, or is used by another dealership stops
 * Chrome — never a silent fallback to the server's own IP.
 */
const REQUIRE_PROXY = /^(1|true|yes|on)$/i.test(String(process.env.FB_REQUIRE_PROXY || ''));
/** host:port of a proxy ("" when not a valid proxy) — how two dealerships' proxies are compared */
const proxyHostKey = (plain: string) => {
  const p = parseProxy(plain);
  return p ? p.server.replace(/^\w+:\/\//, '').toLowerCase() : '';
};
/** M2: the engine's lost-login error (fb-session LOGIN_LOST_TEXT): the rest of this login's queue is cleared */
const LOGIN_LOST_RE = /^Not logged in|asked for login/i;
/** H3: one Facebook account on two portal logins — that login's queue is cleared too */
const IDENTITY_CLASH_RE = /already connected to another FB Poster login/i;
/** M4: early "Resume posting" warm-up — first post after 10 minutes, the next WARMUP_POSTS spaced at least 15 minutes */
const WARMUP_FIRST_MS = 10 * 60_000;
const WARMUP_POSTS = 3;
const WARMUP_GAP_SECONDS = 15 * 60;
/** L4: problem screenshots older than this are deleted by the hourly sweep */
const DEBUG_KEEP_MS = 7 * 86400_000;

/** post refresh: a post is due this many days after its last check (else its post date) */
export const REFRESH_DAYS = 4;
/** nothing is queued for a login that never connected Facebook: the engine would take it for a lost login (24 h pause) */
const NOT_CONNECTED_TEXT = 'Facebook is not connected. Open FB Poster, press "Connect Facebook" and log in, then try again.';
/** listing statuses that mean "on Marketplace now" */
const LIVE_LISTING = ['published', 'in_review'];
/** a new post of a car (or a new link) starts without the previous post's report / delete marks */
const FRESH_POST = {
  postStatus: 'ACTIVE', deletedAt: null, reportedAt: null, reportReason: null,
  refreshEligible: false, refreshActionType: null, lastRefreshCheckedAt: null, lastRefreshedAt: null, fbIssue: '', fbIssueText: '', refreshError: '',
};
/** a listing that is no longer on Facebook has nothing to refresh */
const NOT_LISTED = { refreshEligible: false, refreshActionType: null, fbIssue: '', fbIssueText: '', refreshError: '' };
/** queue jobs of the refresh through Facebook's own buttons: one vehicle, and the check of "Your listings" */
const REFRESH_JOB = 'refresh';
const SCAN_JOB = 'refresh_scan';
/** the four actions Facebook offers itself; the last two replace the listing, so the dealer approves each one */
const NATIVE_ACTIONS = ['renew', 'renew_again', 'delete_and_relist', 'relist'];
const NEEDS_APPROVAL = ['delete_and_relist', 'relist'];
const isNativeAction = (a: string | null | undefined): a is string => !!a && NATIVE_ACTIONS.includes(a);
/** listing statuses with a listing on Facebook (the Refresh button takes the place of Post) */
export const POSTED_LISTING = ['published', 'in_review', 'needs_attention', 'unconfirmed'];
/** "Check now" by hand: once per this time */
const MANUAL_SCAN_COOLDOWN_MS = 45 * 60_000;
const minutesFromNow = (min: number, max: number) => new Date(Date.now() + (min + Math.random() * (max - min)) * 60_000);
/** the next background check: 12–24 hours from now, shifted by another 15–45 minutes either way (never under 12 h) */
const nextScanAt = () => {
  const shift = (15 + Math.random() * 30) * (Math.random() < 0.5 ? -1 : 1);
  return new Date(Date.now() + Math.max(12 * 60, (12 + Math.random() * 12) * 60 + shift) * 60_000);
};

const pausedUntil = (a: SafetyAccount) => (a.cooldownUntil && a.cooldownUntil.getTime() > Date.now() ? a.cooldownUntil : null);
/** "Post to my profile": your own timeline */
const PROFILE_URL = 'https://www.facebook.com/me';
const MAX_MEDIA = 20;
const VIDEO_RE = /\.(mp4|mov|m4v|webm|avi|mkv|3gp|wmv|mpg|mpeg|flv|ogv)$/i;

type Session = ReturnType<typeof createFbSession>;
type Item = { name: string; url: string };
type MpSettings = typeof DEFAULT_SETTINGS;
type Listing = {
  status: string; url: string; fbId: string; postedPrice: number | null; error: string;
  publishedAt: string | null; checkedAt: string | null; retryAfter: string | null; postedBy: string; history: { at: string; note: string }[];
  refreshEligible: boolean; refreshActionType: string | null; lastRefreshCheckedAt: string | null; lastRefreshedAt: string | null;
  fbIssue: string; fbIssueText: string; refreshError: string;
};
/** what the engine read in "Your listings" (checked: false = that listing's menu did not open) */
type RefreshScan = { results: { fbId: string; checked: boolean; action: string | null; issue: string; issueText: string }[]; complete: boolean; wanted: string[] };

type VehicleName = { year: number | null; make: string; model: string; trim: string };
type RefreshRow = {
  id: string; vehicleId: string; title: string; url: string; fbId: string; postedPrice: Prisma.Decimal | null; postedBy: string;
  publishedAt: Date | null; checkedAt: Date | null; createdAt: Date; postStatus: string; reportedAt: Date | null; reportReason: string | null;
  vehicle: VehicleName & { title: string; stockNumber: string; vin: string; images: string[] };
};
type RefreshRowNow = {
  vehicleId: string; status: string; postStatus: string; fbId: string; postedBy: string; retryAfter: Date | null;
  refreshEligible: boolean; refreshActionType: string | null; vehicle: VehicleName & { status: string };
};
type LivePost = { id: string; vehicleId: string; status: string; url: string; postedBy: string; history: Listing['history'] | null; vehicle: VehicleName };
const vehicleName = (v: VehicleName) => [v.year, v.make, v.model, v.trim].filter(Boolean).join(' ');

const safe = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
/** H3: one advisory lock per Facebook account (c_user) once it is known, else per portal login */
const budgetLock = (tenantId: string, uk: string, fbId: string) => (fbId ? `fb-budget:fb:${fbId}` : `fb-budget:${tenantId}:${uk}`);
/** H3: attempts that count against a login — its own, and every attempt of the same Facebook account (any login) */
const whoPosted = (tenantId: string, uk: string, fbId: string) => [{ tenantId, userKey: uk }, ...(fbId ? [{ fbUserId: fbId }] : [])];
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
  /** H1: why this login may not start Chrome ('' = fine): unreadable / invalid / shared proxy, or none while required */
  private proxyErrors = new Map<string, string>();
  /** host:port → dealerships whose logins use it (refreshed every minute; never holds passwords) */
  private proxyIndex: { at: number; map: Map<string, Set<string>> } = { at: 0, map: new Map() };
  /** M4: posts left in the warm-up after an early "Resume posting" (also saved in FbAccount.warmupPosts) */
  private warmup = new Map<string, number>();
  private settingsCache = new Map<string, MpSettings>();
  private nameFetched = new Set<string>();
  /** temp copies of web photos per vehicle task */
  private tempPhotos = new Map<string, string[]>();
  private writes: Promise<unknown> = Promise.resolve();
  private reaper?: NodeJS.Timeout;
  /** a Chrome start being made room for, per user: the live view and "Connect Facebook" arriving together share it */
  private rooming = new Map<string, Promise<void>>();
  private lastHealth = 0;
  /** Publish / Post requests of one Facebook login run one after another (a double click cannot pass the limit twice) */
  private requestLocks = new Map<string, Promise<unknown>>();
  /** the dealership's "facebook" feature, cached for a few seconds (live view and the queue worker ask often) */
  private featureCache = new Map<string, { at: number; on: boolean }>();
  private lastSweep = 0;
  private lastRelease = 0;
  /** database queue worker: timer, running flag, and when each Facebook login last had a turn (round robin) */
  private queueTimer?: NodeJS.Timeout;
  private ticking = false;
  private lastServed = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenants: TenantsService,
    private readonly branding: BrandingService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
  ) {}

  async onModuleInit() {
    assertSecretKey(); // L5: production without APP_ENCRYPTION_KEY stops here with a clear message
    if (!REQUIRE_PROXY) console.warn('FB Poster: FB_REQUIRE_PROXY is off — Facebook logins without a proxy run on this server\'s own address. Set FB_REQUIRE_PROXY=true in production once every dealer has a proxy.');
    cleanupStaleTemp(); // media left from a run that was cut off by a restart
    await cleanupStaleChrome(); // Chromes / profile locks left by a crash or a hard restart
    // A job that was running when the server stopped cannot still be in progress (it may or may not have been
    // published: never posted again automatically, the dealer checks it). Waiting jobs simply carry on.
    const RESTART = 'The server was restarted while this listing was being posted. If it was published, paste the link; otherwise post again.';
    // (A Marketplace listing cut off this way keeps its 48 h VIN lock — it may be on Facebook. A Page post cut off
    // this way is not repeated either; its photos are deleted.)
    const cut = (await this.prisma.fbQueueJob.findMany({ where: { status: 'PROCESSING' }, select: { id: true, tenantId: true, vehicleId: true, action: true, opts: true } }).catch(() => [])) as (JobRef & { opts: unknown })[];
    if (cut.length) {
      await this.prisma.fbQueueJob.updateMany({ where: { id: { in: cut.map((j) => j.id) } }, data: { status: 'FAILED', error: RESTART, finishedAt: new Date() } }).catch(() => undefined);
      for (const j of cut) {
        if (j.action === REFRESH_JOB) this.refreshCutOff(j, 'The server was restarted during this refresh. Check the listing on Facebook.');
        if (j.action !== PAGE_JOB) continue;
        this.removeJobMedia(j.id);
        const runId = String((j.opts as PagePostOpts)?.runId || '');
        if (runId) await this.prisma.fbPostRun.update({ where: { id: runId }, data: { finishedAt: new Date(), cancelled: true } }).catch(() => undefined);
      }
    }
    // a Page post whose queueing was cut off half-way (status CREATING): never started, removed
    const half = (await this.prisma.fbQueueJob.findMany({ where: { status: 'CREATING' }, select: { id: true } }).catch(() => [])) as { id: string }[];
    if (half.length) {
      await this.prisma.fbQueueJob.deleteMany({ where: { id: { in: half.map((j) => j.id) } } }).catch(() => undefined);
      for (const j of half) this.removeJobMedia(j.id);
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

  // ───────────────────────── proxy, identity, alerts (security hardening) ─────────────────────────

  /** host:port → dealerships using it (decrypted in memory only; cached 60 s) */
  private async proxyOwners(fresh = false) {
    if (!fresh && Date.now() - this.proxyIndex.at < 60_000) return this.proxyIndex.map;
    const rows = (await this.prisma.fbAccount.findMany({ where: { proxy: { not: '' } }, select: { tenantId: true, proxy: true } })) as { tenantId: string; proxy: string }[];
    const map = new Map<string, Set<string>>();
    for (const r of rows) {
      const hk = proxyHostKey(decryptSecret(r.proxy));
      if (!hk) continue;
      (map.get(hk) || map.set(hk, new Set()).get(hk)!).add(r.tenantId);
    }
    this.proxyIndex = { at: Date.now(), map };
    return map;
  }

  /**
   * H1: the proxy this login's Chrome must use, from its stored (encrypted) value. Returns the reason Chrome may NOT
   * start ('' = fine) and keeps both for the engine (hooks.proxy / hooks.proxyError).
   */
  private async loadProxy(tenantId: string, uk: string, stored: string): Promise<string> {
    const k = this.key(tenantId, uk);
    const saved = String(stored || '').trim();
    const plain = decryptSecret(saved).trim();
    let error = '';
    if (saved && !plain) {
      error = 'The proxy saved for this Facebook login cannot be read (the server\'s encryption key changed). Enter the proxy again in FB Poster. Chrome was not started, so the server\'s own address was not used.';
    } else if (plain && !parseProxy(plain)) {
      error = 'The proxy saved for this Facebook login is not valid (use host:port or http://user:password@host:port). Chrome was not started, so the server\'s own address was not used.';
    } else if (!plain && REQUIRE_PROXY) {
      error = 'This Facebook login has no proxy yet. A proxy is required for posting (FB_REQUIRE_PROXY): ask the platform team to set one, then post again.';
    } else if (plain) {
      const owners = (await this.proxyOwners().catch(() => new Map<string, Set<string>>())).get(proxyHostKey(plain));
      if (owners && [...owners].some((t) => t !== tenantId)) {
        error = 'The proxy of this Facebook login (host:port) is also used by another dealership. Each dealership needs its own proxy: set a different one, then post again.';
      }
    }
    this.proxies.set(k, error ? '' : plain);
    this.proxyErrors.set(k, error);
    return error;
  }

  /**
   * H3: may this login post with the Facebook account `fbId` (c_user)? Not when another portal login on the platform
   * has it connected. Binds it to this login when it is new (also when the dealer switched accounts in the browser).
   */
  private async checkIdentity(tenantId: string, uk: string, fbId: string) {
    if (!fbId) throw new Error(LOGIN_LOST_TEXT);
    const acc = (await this.prisma.fbAccount.findUnique({ where: { tenantId_userKey: { tenantId, userKey: uk } }, select: { id: true, fbUserId: true } })) as { id: string; fbUserId: string } | null;
    if (!acc) throw new Error(LOGIN_LOST_TEXT);
    if (acc.fbUserId === fbId) {
      const clash = await this.prisma.fbAccount.findFirst({ where: { fbUserId: fbId, NOT: { id: acc.id } }, select: { id: true } });
      if (clash) throw new Error(IDENTITY_CLASH_TEXT);
      return true;
    }
    const bound = await this.bindIdentity(tenantId, uk, acc.id, fbId);
    if (!bound) throw new Error(IDENTITY_CLASH_TEXT);
    return true;
  }

  /**
   * H3: connect Facebook account `fbId` to this login — refused (null) when another login on the platform has it
   * (checked here and by the partial unique index FbAccount_fbUserId_uniq). The account's safety state carries over
   * from a login that had it before (lastFbUserId): an open 24 h pause, the spacing and the flagged-car counter — so
   * disconnecting and reconnecting elsewhere never resets the limits.
   */
  private async bindIdentity(tenantId: string, uk: string, accountId: string, fbId: string) {
    const clash = (await this.prisma.fbAccount.findFirst({ where: { fbUserId: fbId, NOT: { id: accountId } }, select: { tenantId: true } })) as { tenantId: string } | null;
    const s = this.sessions.get(this.key(tenantId, uk));
    if (clash) {
      s?.log(IDENTITY_CLASH_TEXT);
      return null;
    }
    const before = (await this.prisma.fbAccount.findMany({
      where: { lastFbUserId: fbId, NOT: { id: accountId } },
      select: { cooldownUntil: true, cooldownReason: true, nextSlotAt: true, flaggedStreak: true },
    })) as { cooldownUntil: Date | null; cooldownReason: string; nextSlotAt: Date | null; flaggedStreak: number }[];
    const now = Date.now();
    const pause = before.filter((b) => b.cooldownUntil && b.cooldownUntil.getTime() > now).sort((x, y) => y.cooldownUntil!.getTime() - x.cooldownUntil!.getTime())[0];
    const slot = before.map((b) => b.nextSlotAt?.getTime() || 0).reduce((m, t) => Math.max(m, t), 0);
    const flags = before.reduce((m, b) => Math.max(m, b.flaggedStreak || 0), 0);
    try {
      const a = await this.prisma.fbAccount.update({
        where: { id: accountId },
        data: {
          fbUserId: fbId, lastFbUserId: fbId, fbName: '', connectedAt: new Date(), actingAs: {}, pages: [], groups: [],
          ...(pause ? { cooldownUntil: pause.cooldownUntil, cooldownReason: pause.cooldownReason } : {}),
          ...(slot > now ? { nextSlotAt: new Date(slot) } : {}),
          ...(flags ? { flaggedStreak: flags } : {}),
        },
      });
      if (pause) s?.setCooldown(pause.cooldownUntil!.getTime(), pause.cooldownReason, 0, flags);
      if (slot > now) s?.setNextSlot(slot);
      return a;
    } catch (e) {
      // the unique index: another login connected the same account at the same moment
      if ((e as { code?: string }).code === 'P2002') {
        s?.log(IDENTITY_CLASH_TEXT);
        return null;
      }
      throw e;
    }
  }

  /** M7: a safety write that must not be lost — retried 4 times (0.5 / 2 / 5 s), then logged loudly */
  private async saveWithRetry(what: string, fn: () => Promise<unknown>) {
    const waits = [500, 2000, 5000];
    for (let i = 0; ; i++) {
      try {
        await fn();
        return true;
      } catch (e) {
        if (i >= waits.length) {
          console.error(`FB Poster: the ${what} could NOT be saved after ${i + 1} tries: ${(e as Error).message}`);
          return false;
        }
        await new Promise((r) => setTimeout(r, waits[i]));
      }
    }
  }

  /**
   * M3: a Category A pause (checkpoint, block, lost login, 2 failures) or the Category B breaker (3 flagged cars) just
   * started: logged, written to the audit log, and e-mailed to the dealership (Business details e-mail) and, when set,
   * to FB_ALERT_EMAIL (the platform team). Never throws.
   */
  private async safetyAlert(tenantId: string, uk: string, until: Date, reason: string) {
    try {
      console.warn(`FB Poster safety pause: dealership ${tenantId}, login ${uk}, until ${until.toISOString()}: ${reason}`);
      await this.audit.record('facebook.safety_pause', { tenantId, actor: 'system', detail: { userKey: uk, until: until.toISOString(), reason } });
      const t = (await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true, settings: { select: { name: true, email: true } } } })) as
        | { name: string; settings: { name: string; email: string } | null }
        | null;
      const dealer = t?.settings?.name || t?.name || 'your dealership';
      const when = until.toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
      const text =
        `FB Poster paused automatic Facebook posting for ${dealer} until ${when}.\n\n` +
        `Reason: ${reason}\n\n` +
        'Your Facebook account is not locked by us: posting takes a break to keep the account safe and starts again by itself afterwards. ' +
        'If Facebook asks for something (a code, "Was this you?", your password), open FB Poster › Live Browser, finish it, then press "Resume posting".';
      const to = [t?.settings?.email || '', process.env.FB_ALERT_EMAIL || ''].map((x) => x.trim()).filter((x) => /@/.test(x));
      for (const addr of [...new Set(to)]) {
        await this.mail.send({ tenantId, to: addr, subject: `FB Poster paused for ${dealer}`, text }).catch(() => undefined);
      }
    } catch (e) {
      console.error('FB Poster: safety alert failed:', (e as Error).message);
    }
  }

  private session(tenantId: string, uk: string) {
    const k = this.key(tenantId, uk);
    let s = this.sessions.get(k);
    if (s) return s;
    const made = createFbSession({
      profileDir: join(PROFILES, safe(tenantId), safe(uk)),
      // L4: problem screenshots per portal user (never a folder the whole dealership shares)
      debugDir: join(DEBUG, safe(tenantId), safe(uk)),
      hooks: {
        proxy: () => this.proxies.get(k) || '',
        proxyError: () => this.proxyErrors.get(k) || '',
        autoPublish: () => (this.settingsCache.get(tenantId) || DEFAULT_SETTINGS).autoPublish,
        // M4: during the warm-up after an early resume every gap is at least 15 minutes
        gapSeconds: () => {
          const g = (this.settingsCache.get(tenantId) || DEFAULT_SETTINGS).gapSeconds;
          return (this.warmup.get(k) || 0) > 0 ? Math.max(Number(g) || 0, WARMUP_GAP_SECONDS) : g;
        },
        // H3: the Facebook account in this browser may post here (not connected to another portal login)
        warmingUp: () => (this.warmup.get(k) || 0) > 0,
        checkIdentity: (fbId: string) => this.checkIdentity(tenantId, uk, fbId),
        // a refresh check is not about one vehicle: it gets the listings to look for
        getVehicle: async (id: string, action?: string) =>
          action === SCAN_JOB
            ? { id, name: 'Refresh check', targets: await this.prisma.fbListing.findMany({ where: this.refreshable(tenantId, uk), select: { fbId: true }, orderBy: { lastRefreshCheckedAt: 'asc' } }) }
            : this.engineVehicle(tenantId, id, action),
        onRefreshScan: (r: RefreshScan) => this.saveScan(tenantId, uk, r),
        setListing: (id: string, patch: Partial<Listing>, note?: string) => this.queueListingWrite(tenantId, id, patch, note),
        releaseVehicle: (id: string) => this.releasePhotos(id),
        // safety: rolling 24 h budget (true = allowed and counted; throws when the check fails → nothing is posted),
        // the 24 h pause, the error streak — all in the database
        attempt: (kind: 'mp' | 'page', ref?: string, fbId?: string) => this.useBudget(tenantId, uk, kind, ref || '', fbId || ''),
        // the daily refresh limit, counted right before Facebook's button is pressed (its own count, not the 5 new listings)
        refreshAttempt: (ref?: string, fbId?: string) => this.useBudget(tenantId, uk, 'refresh', ref || '', fbId || ''),
        // a Marketplace listing starts: its VIN is locked for 48 h right now (kept if the post is cut off)
        onTaskStart: (task: { jobId?: string; id: string; action: string }) => {
          if (task.action === 'publish') void this.lockVinOnStart(tenantId, task.id).catch(() => undefined);
        },
        // M3/M7: the 24 h pause is written to the database (retried; the engine awaits it), the waiting jobs are paused,
        // and the dealership + platform are alerted
        onCooldown: async (until: Date, reason: string) => {
          await this.saveWithRetry('safety pause', () =>
            this.prisma.fbAccount.update({
              where: { tenantId_userKey: { tenantId, userKey: uk } },
              data: { cooldownUntil: until, cooldownReason: reason.slice(0, 300), consecutiveErrors: 0, flaggedStreak: 0, warmupPosts: 0 },
            }),
          );
          this.warmup.delete(k);
          await this.pauseJobs(tenantId, uk).catch((e: unknown) => console.error('FB: waiting jobs not paused:', (e as Error).message));
          void this.safetyAlert(tenantId, uk, until, reason);
        },
        // M7: the Category B counter (3 flagged cars in a row → pause), saved so a restart does not reset it
        onFlags: (n: number) => {
          void this.saveWithRetry('flagged-car counter', () =>
            this.prisma.fbAccount.update({ where: { tenantId_userKey: { tenantId, userKey: uk } }, data: { flaggedStreak: n } }),
          );
        },
        // the 5-minute spacing, kept in the database (a restart does not shorten it); a real post counts down the warm-up
        onSlot: (at: Date, light?: boolean) => {
          const left = this.warmup.get(k) || 0;
          const warm = !light && left > 0 ? { warmupPosts: left - 1 } : {};
          if (!light && left > 0) this.warmup.set(k, left - 1);
          void this.prisma.fbAccount.update({ where: { tenantId_userKey: { tenantId, userKey: uk } }, data: { nextSlotAt: at, ...warm } }).catch(() => undefined);
        },
        onTaskDone: (task: { jobId?: string; id: string; action: string }, r: { status: string; outcome: string; error: string; paused?: boolean }) =>
          void this.finishJob(tenantId, uk, task, r),
        onErrors: (n: number) => {
          void this.prisma.fbAccount.update({ where: { tenantId_userKey: { tenantId, userKey: uk } }, data: { consecutiveErrors: n } }).catch(() => undefined);
        },
        onJobDone: (job: { runId?: string; jobId?: string; results: { status: string }[]; ok: number; failed: number; cancelled: boolean }) => {
          if (job.runId) {
            void this.prisma.fbPostRun
              .update({
                where: { id: job.runId },
                data: { results: job.results as Prisma.InputJsonValue, ok: job.ok, failed: job.failed, cancelled: job.cancelled, finishedAt: new Date() },
              })
              .catch(() => undefined);
          }
          // a Page post from the database queue: its job is finished and its media deleted
          if (job.jobId) void this.finishPagePost(tenantId, uk, job.jobId, job).catch(() => undefined);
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
    void this.sweep().catch(() => undefined);
    void this.scheduleScans().catch((e: unknown) => console.error('FB refresh checks not scheduled:', (e as Error).message));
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
        // a new team member's login starts with the dealership's proxy (Platform Admin › dealership › Settings)
        create: { tenantId, userKey: uk, proxy: await this.tenantProxy(tenantId) },
        update: {},
      }));
    await this.loadProxy(tenantId, uk, account.proxy);
    this.warmup.set(this.key(tenantId, uk), account.warmupPosts || 0);
    // a pause saved in the database (another request, or before a restart) holds in the running session too
    const known = this.sessions.get(this.key(tenantId, uk));
    known?.setCooldown(account.cooldownUntil ? account.cooldownUntil.getTime() : 0, account.cooldownReason, account.consecutiveErrors, account.flaggedStreak);
    if (account.nextSlotAt) known?.setNextSlot(account.nextSlotAt.getTime());
    return { uk, account };
  }

  // ───────────────────────── safety (circuit breaker + daily budget) ─────────────────────────

  /**
   * One more post of the rolling 24-hour budget: true = allowed and counted, false = the 5 are used.
   * Checked and recorded in ONE transaction holding a PostgreSQL advisory lock for this Facebook login, so two posts
   * (two requests, two workers, two servers) can never both take the last slot. A database error is NOT swallowed:
   * it reaches the engine, which then posts nothing (fail closed).
   */
  private async useBudget(tenantId: string, uk: string, kind: 'mp' | 'page' | 'refresh', ref = '', fbId = ''): Promise<boolean> {
    const limit = kind === 'mp' ? MP_DAILY_MAX : kind === 'refresh' ? REFRESH_DAILY_MAX : PAGE_DAILY_MAX;
    const since = new Date(Date.now() - WINDOW_MS);
    return this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${budgetLock(tenantId, uk, fbId)}))`;
      // H3: what this portal login started + what this Facebook account started from any login (c_user)
      const used = await tx.fbPostAttempt.count({ where: { kind, createdAt: { gt: since }, OR: whoPosted(tenantId, uk, fbId) } });
      if (used >= limit) return false;
      await tx.fbPostAttempt.create({ data: { tenantId, userKey: uk, kind, ref: String(ref).slice(0, 80), fbUserId: fbId } });
      return true;
    });
  }

  /** used in the rolling 24 hours, per kind (one query), and when the oldest one leaves the window */
  private async usage(tenantId: string, uk: string, fbId = ''): Promise<Usage> {
    const since = new Date(Date.now() - WINDOW_MS);
    // cast: Prisma 7's groupBy overloads do not type-check this call (orderBy / _min combination)
    const g = (await (this.prisma.fbPostAttempt.groupBy as any)({
      by: ['kind'],
      where: { createdAt: { gt: since }, OR: whoPosted(tenantId, uk, fbId) },
      _count: { _all: true },
      _min: { createdAt: true },
      // Prisma 7: groupBy's TypeScript overload needs an orderBy
      orderBy: { kind: 'asc' },
    })) as { kind: string; _count: { _all: number }; _min: { createdAt: Date | null } }[];
    const of = (k: string) => g.find((x) => x.kind === k);
    const reset = (k: string) => {
      const d = of(k)?._min.createdAt;
      return d ? new Date(d.getTime() + WINDOW_MS) : null;
    };
    return { mp: of('mp')?._count._all || 0, page: of('page')?._count._all || 0, mpResetAt: reset('mp'), pageResetAt: reset('page') };
  }

  /** Publish / Post of one login, one after another (the limit check and the queueing happen together) */
  private serial<T>(k: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.requestLocks.get(k) || Promise.resolve()).catch(() => undefined).then(fn);
    const tail = run.catch(() => undefined);
    this.requestLocks.set(k, tail);
    void tail.then(() => {
      if (this.requestLocks.get(k) === tail) this.requestLocks.delete(k);
    });
    return run;
  }

  /** is FB Poster still switched on for this dealership? (Platform Admin › Feature flags; cached 15 s) */
  private async facebookOn(tenantId: string): Promise<boolean> {
    const hit = this.featureCache.get(tenantId);
    if (hit && Date.now() - hit.at < 15_000) return hit.on;
    const t = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { features: true } });
    const on = !!t && !!(await this.tenants.features(t)).facebook;
    this.featureCache.set(tenantId, { at: Date.now(), on });
    return on;
  }

  /** new posts are refused while the account is paused — before Chrome is even started */
  private assertConnected(a: { fbUserId: string }) {
    if (!a.fbUserId) throw new BadRequestException(NOT_CONNECTED_TEXT);
  }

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
  private safetyOf(a: SafetyAccount, s: Session | null | undefined, q: QueueView | null | undefined, used: Usage) {
    const sv = s?.safetyView() ?? null;
    const until = pausedUntil(a)?.toISOString() || sv?.cooldownUntil || null;
    const mpPending = q ? q.pendingPublishes : sv?.mpPublishesPending || 0;
    // Page posts not started yet: the targets of waiting queue jobs + the running post's targets still to go
    const pagePending = (q?.pagePending || 0) + (sv?.pagePostsPending || 0);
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
      /** after an early "Resume posting": about 15 minutes between posts and refreshes */
      warmingUp: (a.warmupPosts || 0) > 0,
      queuePosition: b && !b.finishedAt ? Math.min(b.total, b.total - b.queued - b.running + 1) : 0,
      totalQueued: b && !b.finishedAt ? b.total : 0,
      /** started in the last 24 hours (kept in the database) — the field names stay for the portal */
      marketplaceUsedToday: used.mp,
      /** when one more becomes free again (the oldest of the 24 hours leaves the window) */
      marketplaceResetAt: used.mp >= MP_DAILY_MAX && used.mpResetAt ? used.mpResetAt.toISOString() : null,
      /** queued, not started yet (they already hold a place in today's budget) */
      marketplaceQueued: mpPending,
      marketplaceLimit: MP_DAILY_MAX,
      pagePostsUsedToday: used.page,
      pageResetAt: used.page >= PAGE_DAILY_MAX && used.pageResetAt ? used.pageResetAt.toISOString() : null,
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
    try {
      await this.prisma.fbQueueJob.createMany({
        data: jobs.map((j) => ({ tenantId, userKey: uk, vehicleId: j.vehicleId, action: j.action, name: String(j.name || '').slice(0, 160), opts: (j.opts || {}) as Prisma.InputJsonValue })),
      });
    } catch (e) {
      // partial unique index: one open job per vehicle (two clicks at the same moment)
      if ((e as { code?: string }).code === 'P2002') throw new BadRequestException('This vehicle is already waiting in the queue.');
      throw e;
    }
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
   * The worker (every 3 s), kept light:
   *  1. watchdog — jobs still PROCESSING after their deadline (20 min; Page posts + 7 min per extra Page) are failed,
   *     which frees that login's queue without a restart;
   *  2. ended cooldowns put their waiting jobs back in line;
   *  3. ONE row per Facebook login: its next PENDING job (id / action / time only, DISTINCT ON in PostgreSQL) with the
   *     login's pause and spacing joined in — never thousands of full rows with their JSON;
   *  4. round robin: the login that waited longest first. A job starts when the dealership still has FB Poster on,
   *     the login is not paused, its 5-minute spacing has passed and nothing else runs on its browser. The full job
   *     (opts) is loaded only for the one being claimed. A full server makes the job wait (no "server busy" error).
   */
  private async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.watchdog();
      // cooldowns that have ended: the cars that were waiting go back in line by themselves
      const ended = (await this.prisma.fbAccount.findMany({
        where: { cooldownUntil: { lte: new Date() } },
        select: { tenantId: true, userKey: true, cooldownUntil: true },
      })) as { tenantId: string; userKey: string; cooldownUntil: Date | null }[];
      for (const a of ended) await this.endCooldown(a.tenantId, a.userKey, a.cooldownUntil);
      await this.releaseAllHeld();

      const heads = await this.prisma.$queryRaw<HeadRow[]>`
        SELECT DISTINCT ON (j."tenantId", j."userKey")
               j."id", j."tenantId", j."userKey", j."action", j."createdAt",
               a."cooldownUntil", a."cooldownReason", a."consecutiveErrors", a."nextSlotAt", a."proxy",
               a."flaggedStreak", a."warmupPosts", a."fbUserId"
          FROM "FbQueueJob" j
          JOIN "FbAccount" a ON a."tenantId" = j."tenantId" AND a."userKey" = j."userKey"
         WHERE j."status" = 'PENDING'
           -- only logins that may start something now: not paused, and past their spacing (listing checks are spaced
           -- too, with a shorter 60–120 s gap — L2)
           AND (a."cooldownUntil" IS NULL OR a."cooldownUntil" <= NOW())
           AND (a."nextSlotAt" IS NULL OR a."nextSlotAt" <= NOW())
         ORDER BY j."tenantId", j."userKey", j."createdAt" ASC`;
      if (!heads.length) return;
      const running = (await this.prisma.fbQueueJob.findMany({ where: { status: 'PROCESSING' }, select: { tenantId: true, userKey: true } })) as { tenantId: string; userKey: string }[];
      const busy = new Set(running.map((r) => this.key(r.tenantId, r.userKey)));
      // round robin: the login that had its turn longest ago goes first
      const order = heads
        .map((h: HeadRow): [string, HeadRow] => [this.key(h.tenantId, h.userKey), h])
        .sort((a: [string, HeadRow], b: [string, HeadRow]) => (this.lastServed.get(a[0]) || 0) - (this.lastServed.get(b[0]) || 0) || new Date(a[1].createdAt).getTime() - new Date(b[1].createdAt).getTime());
      let roomLeft = true;
      for (const [k, head] of order) {
        if (busy.has(k)) continue;
        // FB Poster switched off for the dealership (Platform Admin): its waiting jobs stop here
        if (!(await this.facebookOn(head.tenantId))) {
          await this.pauseJobs(head.tenantId, head.userKey, 'FB Poster was switched off for this dealership by the platform. Post it again once it is back on.');
          continue;
        }
        // not connected (never, disconnected, or switching accounts): its waiting jobs are cancelled, not failed as a
        // lost login — that would start the 24 h pause
        if (!head.fbUserId) {
          await this.cancelJobs(head.tenantId, head.userKey, NOT_CONNECTED_TEXT);
          continue;
        }
        // a refresh may have waited for hours or days: sold / removed / not offered any more → cancelled before Chrome starts
        if (head.action === REFRESH_JOB) {
          const j = (await this.prisma.fbQueueJob.findUnique({ where: { id: head.id }, select: { id: true, tenantId: true, vehicleId: true, opts: true } })) as { id: string; tenantId: string; vehicleId: string; opts: unknown } | null;
          const why = j ? await this.refreshOutdated(j, head.userKey, head.fbUserId) : '';
          if (j && why) {
            await this.cancelRefresh(j, why, 'PENDING');
            continue;
          }
        }
        const s = this.sessions.get(k);
        if (pausedUntil(head) || s?.safetyView().cooldownUntil) {
          await this.pauseJobs(head.tenantId, head.userKey);
          continue;
        }
        const slot = Math.max(head.nextSlotAt ? new Date(head.nextSlotAt).getTime() : 0, s ? s.nextSlot() : 0);
        if (slot > Date.now()) continue;
        if (s && (s.mpBusy() || !s.idle())) continue; // a Page post or a load runs on this browser: next tick
        if (!s?.isOpen()) {
          if (!roomLeft) continue;
          if (!(await this.tryRoom(k))) {
            roomLeft = false; // every browser is busy posting: the others wait for their turn too
            continue;
          }
        }
        // H1: an unreadable / invalid / shared proxy (or none while FB_REQUIRE_PROXY is on): Chrome is never started
        // on the server's own address — this login's waiting jobs are paused with the reason
        const proxyError = await this.loadProxy(head.tenantId, head.userKey, head.proxy);
        if (proxyError) {
          await this.pauseJobs(head.tenantId, head.userKey, proxyError);
          continue;
        }
        this.warmup.set(k, head.warmupPosts || 0);
        // fresh settings for the engine BEFORE the claim: an error here leaves the job PENDING, never orphaned
        await this.mpSettings(head.tenantId);
        // claim it (only one worker ever starts a job), then load the whole job
        const claimed = await this.prisma.fbQueueJob.updateMany({ where: { id: head.id, status: 'PENDING' }, data: { status: 'PROCESSING', startedAt: new Date() } });
        if (claimed.count !== 1) continue;
        const job = (await this.prisma.fbQueueJob.findUnique({ where: { id: head.id } })) as JobRow | null;
        if (!job) continue;
        await this.prisma.fbQueueJob.update({ where: { id: job.id }, data: { deadlineAt: deadlineFor(job.action, job.opts) } }).catch(() => undefined);
        const sess = this.session(job.tenantId, job.userKey);
        sess.setCooldown(head.cooldownUntil ? new Date(head.cooldownUntil).getTime() : 0, head.cooldownReason, head.consecutiveErrors, head.flaggedStreak);
        if (head.nextSlotAt) sess.setNextSlot(new Date(head.nextSlotAt).getTime());
        this.lastServed.set(k, Date.now());
        if (job.action === PAGE_JOB) await this.startPagePost(sess, job);
        else sess.mpEnqueue([{ id: job.vehicleId, action: job.action, name: job.name, opts: job.opts, jobId: job.id }]);
      }
    } catch (e) {
      console.error('FB queue worker:', (e as Error).message);
    } finally {
      this.ticking = false;
    }
  }

  /**
   * Jobs PROCESSING past their deadline: failed with a clear message (the login's queue moves on). If its browser is
   * still stuck on it, the browser is closed (the login stays saved). A Marketplace listing cut off this way keeps its
   * 48 h VIN lock: it may have reached Facebook.
   */
  private async watchdog() {
    const now = new Date();
    const stuck = (await this.prisma.fbQueueJob.findMany({
      where: { status: 'PROCESSING', OR: [{ deadlineAt: { lt: now } }, { deadlineAt: null, startedAt: { lt: new Date(now.getTime() - JOB_TIMEOUT_MS) } }] },
      select: { id: true, tenantId: true, userKey: true, vehicleId: true, action: true, opts: true },
    })) as (JobRef & { userKey: string; opts: unknown })[];
    for (const j of stuck) {
      const msg =
        j.action === PAGE_JOB
          ? 'Timed out: this Facebook post did not finish in time. Check your Page; post again if it is not there.'
          : 'Timed out: Facebook did not finish in time. Check Marketplace — if the listing is there, paste its link; otherwise post again.';
      const done = await this.prisma.fbQueueJob.updateMany({ where: { id: j.id, status: 'PROCESSING' }, data: { status: 'FAILED', error: msg, finishedAt: now } });
      if (!done.count) continue;
      console.warn(`FB queue watchdog: job ${j.id} (${j.action}) of ${j.tenantId} timed out`);
      if (j.action === 'publish') this.queueListingWrite(j.tenantId, j.vehicleId, { status: 'failed', error: msg }, msg);
      if (j.action === REFRESH_JOB) this.refreshCutOff(j, 'This refresh did not finish in time. Check the listing on Facebook.');
      if (j.action === PAGE_JOB) {
        const runId = String((j.opts as PagePostOpts)?.runId || '');
        if (runId) await this.prisma.fbPostRun.update({ where: { id: runId }, data: { finishedAt: now, cancelled: true } }).catch(() => undefined);
        this.removeJobMedia(j.id);
      }
      const s = this.sessions.get(this.key(j.tenantId, j.userKey));
      if (s && !s.idle()) {
        s.log('A post took far too long and was stopped; the browser restarts by itself for the next one.');
        s.mpStop();
        s.stopPosting();
        await s.close().catch(() => undefined);
      }
    }
  }

  /** a refresh that was cut off half-way: an approved relist is not offered again before a new check */
  private refreshCutOff(j: JobRef & { opts: unknown }, error: string) {
    const relist = !!(j.opts as { approved?: string } | null)?.approved;
    this.queueListingWrite(j.tenantId, j.vehicleId, { refreshError: error, ...(relist ? { refreshEligible: false, refreshActionType: null } : {}) }, error);
  }

  /** a Page post job from the database queue starts in the engine (its media files were kept for it) */
  private async startPagePost(sess: Session, job: JobRow) {
    const o = job.opts as PagePostOpts;
    const dir = join(QUEUE_MEDIA, safe(job.id));
    const mediaPaths = (o.media || []).map((f) => join(dir, basename(f))).filter((p) => existsSync(p));
    const fail = async (error: string) => {
      await this.prisma.fbQueueJob.updateMany({ where: { id: job.id, status: 'PROCESSING' }, data: { status: 'FAILED', error: error.slice(0, 500), finishedAt: new Date() } });
      await this.prisma.fbPostRun.update({ where: { id: o.runId }, data: { finishedAt: new Date(), cancelled: true } }).catch(() => undefined);
      this.removeJobMedia(job.id);
    };
    if ((o.media || []).length && !mediaPaths.length) return fail('The photos of this post are no longer on the server. Post it again.');
    try {
      await sess.startPost({
        targets: o.targets, names: o.names, mediaPaths, tempFiles: mediaPaths, caption: o.caption,
        delayMin: SAFETY.GAP_SECONDS * 800, delayMax: SAFETY.GAP_SECONDS * 1200,
        runId: o.runId, jobId: job.id, actAs: {}, label: o.label,
      });
    } catch (e) {
      const msg = (e as Error).message || 'Facebook could not be started.';
      await fail(msg);
      // M2 / H3: a lost login (24 h pause already started by the engine) or a Facebook account connected elsewhere —
      // nothing else of this login's queue can be posted
      if (LOGIN_LOST_RE.test(msg) || IDENTITY_CLASH_RE.test(msg)) await this.clearQueue(job.tenantId, job.userKey, msg);
    }
  }

  /** the engine finished a Page post run: its queue job gets the result, its media folder goes */
  private async finishPagePost(tenantId: string, uk: string, jobId: string, run: { results: { status: string }[]; ok: number; failed: number; cancelled: boolean }) {
    const paused = run.results.some((r) => r.status === 'cancelled') && !!this.sessions.get(this.key(tenantId, uk))?.safetyView().cooldownUntil;
    const status = paused ? 'PAUSED' : run.cancelled ? 'CANCELLED' : run.ok === 0 && run.failed > 0 ? 'FAILED' : 'DONE';
    const error = status === 'DONE' && run.failed ? `${run.failed} of ${run.ok + run.failed} not posted` : status === 'FAILED' ? 'Not posted (see the post history).' : '';
    // finishedAt + startedAt set: a PAUSED Page post that had started is not sent again after the cooldown
    await this.prisma.fbQueueJob.updateMany({ where: { id: jobId, tenantId, status: 'PROCESSING' }, data: { status, error, finishedAt: new Date() } });
    this.removeJobMedia(jobId);
    setTimeout(() => void this.tick(), 300);
  }

  /** media folder of a Page post job (storage/facebook/queue/<job id>) */
  private removeJobMedia(jobId: string) {
    try {
      rmSync(join(QUEUE_MEDIA, safe(jobId)), { recursive: true, force: true });
    } catch {
      /* already gone */
    }
  }

  /**
   * Hourly: media folders of Page posts that will never run (job finished, cancelled, or paused for over 3 days) are
   * deleted; paused Page posts older than 3 days are cancelled; attempt rows older than 7 days are dropped.
   */
  private async sweep() {
    if (Date.now() - this.lastSweep < 3600_000) return;
    this.lastSweep = Date.now();
    const old = new Date(Date.now() - 3 * 86400_000);
    await this.prisma.fbQueueJob
      .updateMany({ where: { action: PAGE_JOB, status: 'PAUSED', finishedAt: { lt: old } }, data: { status: 'CANCELLED', error: 'Canceled: it waited more than 3 days.' } })
      .catch(() => undefined);
    let dirs: string[] = [];
    try {
      dirs = readdirSync(QUEUE_MEDIA);
    } catch {
      return;
    }
    if (dirs.length) {
      const live = (await this.prisma.fbQueueJob.findMany({
        where: { id: { in: dirs }, status: { in: ['PENDING', 'PROCESSING', 'PAUSED'] } },
        select: { id: true },
      })) as { id: string }[];
      const keep = new Set(live.map((j) => j.id));
      for (const d of dirs) if (!keep.has(d)) this.removeJobMedia(d);
    }
    await this.prisma.fbPostAttempt.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 7 * 86400_000) } } }).catch(() => undefined);
    cleanupDebug(DEBUG, Date.now() - DEBUG_KEEP_MS); // L4: problem screenshots older than 7 days
  }

  /**
   * 48 h VIN guard, layer 1: the lock is taken the moment a listing STARTS (status "posting") — so a post cut off by
   * a crash, a restart or the watchdog still guards its VIN (it may already be on Facebook). It is released again only
   * when the post clearly did not reach Facebook (failed before / without publishing, or stopped).
   */
  private async lockVinOnStart(tenantId: string, vehicleId: string) {
    const v = await this.prisma.vehicle.findFirst({ where: { id: vehicleId, tenantId }, select: { vin: true } });
    if (v?.vin) await this.logVin(tenantId, vehicleId, v.vin, 'posting');
  }

  private async releaseVinLock(tenantId: string, vehicleId: string, since: Date | null) {
    await this.prisma.fbVinPost
      .deleteMany({ where: { tenantId, vehicleId, status: 'posting', ...(since ? { postedAt: { gte: new Date(since.getTime() - 60_000) } } : {}) } })
      .catch(() => undefined);
  }

  /** the engine finished a job: its result goes to the database, and the next job can be started */
  private async finishJob(tenantId: string, uk: string, task: { jobId?: string; id: string; action: string }, r: { status: string; outcome: string; error: string; paused?: boolean }) {
    if (!task.jobId) return;
    // the daily refresh limit was reached before the click: nothing was pressed, the job waits for the next free place
    if (task.action === REFRESH_JOB && /^Refresh held:/.test(r.error || '') && !r.paused) {
      await this.prisma.fbQueueJob.update({ where: { id: task.jobId }, data: { status: 'HELD', error: '', startedAt: null, deadlineAt: null } }).catch(() => undefined);
      setTimeout(() => void this.tick(), 300);
      return;
    }
    // M2: Facebook ended the login (Category A: the 24 h pause is already saved) · H3: account connected elsewhere —
    // this job failed before reaching Facebook, and the rest of the queue is cleared (not paused for later)
    const ended = LOGIN_LOST_RE.test(r.error || '') || IDENTITY_CLASH_RE.test(r.error || '');
    const status = ended
      ? 'FAILED'
      : r.paused && r.status !== 'done'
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
    const row = (await this.prisma.fbQueueJob.findUnique({ where: { id: task.jobId }, select: { startedAt: true } }).catch(() => null)) as { startedAt: Date | null } | null;
    await this.prisma.fbQueueJob
      .update({ where: { id: task.jobId }, data: { status, error: String(r.error || '').slice(0, 500), finishedAt: new Date() } })
      .catch(() => undefined);
    // the listing clearly never reached Facebook (failed / stopped): its VIN may be posted again
    // (published, in review, needs attention, unconfirmed or cut off by a pause: the 48 h lock stays)
    if (task.action === 'publish' && (status === 'FAILED' || status === 'CANCELLED')) await this.releaseVinLock(tenantId, task.id, row?.startedAt ?? null);
    if (status === 'PAUSED') await this.pauseJobs(tenantId, uk);
    // Facebook logged out / account connected elsewhere: the rest of this login's queue cannot go on
    if (ended) await this.clearQueue(tenantId, uk, r.error);
    setTimeout(() => void this.tick(), 300);
  }

  /**
   * M2 / H3: every waiting AND cooldown-paused job of this login is cancelled (they would only fail again): the
   * dealer reconnects Facebook and posts them again.
   */
  private async clearQueue(tenantId: string, uk: string, reason: string) {
    const note = LOGIN_LOST_RE.test(reason) ? LOGIN_LOST_TEXT : IDENTITY_CLASH_RE.test(reason) ? IDENTITY_CLASH_TEXT : reason;
    await this.cancelJobs(tenantId, uk, note);
    const paused = (await this.prisma.fbQueueJob.findMany({ where: { tenantId, userKey: uk, status: 'PAUSED', startedAt: null }, select: { id: true, vehicleId: true, action: true } })) as Omit<JobRef, 'tenantId'>[];
    if (!paused.length) return;
    await this.prisma.fbQueueJob.updateMany({ where: { id: { in: paused.map((j) => j.id) }, status: 'PAUSED' }, data: { status: 'CANCELLED', error: note, finishedAt: new Date() } });
    for (const j of paused) {
      if (j.action === 'publish') this.queueListingWrite(tenantId, j.vehicleId, { status: 'none', error: note }, 'Removed from queue: ' + note);
      if (j.action === PAGE_JOB) this.removeJobMedia(j.id);
    }
  }

  /** safety pause (or FB Poster switched off): every waiting job of this login stops */
  private async pauseJobs(tenantId: string, uk: string, note = PAUSED_NOTE) {
    const jobs = (await this.prisma.fbQueueJob.findMany({ where: { tenantId, userKey: uk, status: 'PENDING' }, select: { id: true, vehicleId: true, action: true } })) as Omit<JobRef, 'tenantId'>[];
    if (!jobs.length) return;
    await this.prisma.fbQueueJob.updateMany({ where: { id: { in: jobs.map((j) => j.id) }, status: 'PENDING' }, data: { status: 'PAUSED', error: note, finishedAt: new Date() } });
    for (const j of jobs) if (j.action === 'publish') this.queueListingWrite(tenantId, j.vehicleId, { status: 'paused', error: note }, `Paused: ${note}`);
  }

  /**
   * The cooldown is over (24 h passed, or the dealer resumed early): the pause is cleared and the jobs that were
   * WAITING when it started go back in line (same order, the 24 h limit and the 5-minute spacing still apply).
   * The car / post that was running at that moment is not re-sent (it may already be on Facebook).
   */
  private async endCooldown(tenantId: string, uk: string, until: Date | null) {
    await this.prisma.fbAccount.update({ where: { tenantId_userKey: { tenantId, userKey: uk } }, data: { cooldownUntil: null, cooldownReason: '', consecutiveErrors: 0 } }).catch(() => undefined);
    const since = new Date((until ? until.getTime() : Date.now()) - SAFETY.COOLDOWN_MS - 10 * 60_000);
    const jobs = (await this.prisma.fbQueueJob.findMany({
      where: { tenantId, userKey: uk, status: 'PAUSED', startedAt: null, finishedAt: { gte: since }, error: PAUSED_NOTE },
      select: { id: true, vehicleId: true, action: true },
    })) as Omit<JobRef, 'tenantId'>[];
    for (const j of jobs) {
      // one by one: a car that already has an open job again stays out (partial unique index on open jobs)
      const back = await this.prisma.fbQueueJob
        .updateMany({ where: { id: j.id, status: 'PAUSED' }, data: { status: 'PENDING', error: '', finishedAt: null } })
        .catch(() => ({ count: 0 }));
      if (back.count && j.action === 'publish') this.queueListingWrite(tenantId, j.vehicleId, { status: 'queued', error: '' }, 'Back in the queue: the cooldown period ended');
    }
  }

  /**
   * Stop / logout: waiting jobs of this login are taken out of the queue — Marketplace jobs (mpStop), Page posts
   * (stopPosting, also the paused ones), or all (logged out).
   */
  private async cancelJobs(tenantId: string, uk: string, reason = 'Removed from the queue (stopped).', which: 'all' | 'mp' | 'page' | 'refresh' = 'all') {
    const action = which === 'mp' ? { not: PAGE_JOB } : which === 'page' ? PAGE_JOB : which === 'refresh' ? REFRESH_JOB : undefined;
    // (HELD: refreshes waiting for a later day)
    const statuses = which === 'page' ? ['PENDING', 'PAUSED'] : which === 'refresh' ? ['PENDING', 'PAUSED', 'HELD'] : ['PENDING', 'HELD'];
    const jobs = (await this.prisma.fbQueueJob.findMany({
      where: { tenantId, userKey: uk, status: { in: statuses }, ...(action ? { action } : {}) },
      select: { id: true, vehicleId: true, action: true, opts: true },
    })) as (Omit<JobRef, 'tenantId'> & { opts: unknown })[];
    if (!jobs.length) return;
    await this.prisma.fbQueueJob.updateMany({ where: { id: { in: jobs.map((j) => j.id) }, status: { in: statuses } }, data: { status: 'CANCELLED', error: reason, finishedAt: new Date() } });
    for (const j of jobs) {
      if (j.action === 'publish') this.queueListingWrite(tenantId, j.vehicleId, { status: 'none', error: '' }, 'Removed from queue');
      if (j.action === PAGE_JOB) {
        this.removeJobMedia(j.id);
        const runId = String((j.opts as PagePostOpts)?.runId || '');
        if (runId) await this.prisma.fbPostRun.update({ where: { id: runId }, data: { finishedAt: new Date(), cancelled: true } }).catch(() => undefined);
      }
    }
  }

  /**
   * The queue of one login as the portal shows it: the waiting list and the current batch (every job queued since
   * the queue was last empty; a finished batch stays visible for 15 minutes).
   */
  private async queueView(tenantId: string, uk: string, s?: Session | null, slotAt?: Date | null) {
    const now = Date.now();
    // the Marketplace jobs (Page posts are listed apart below); no opts JSON — the portal does not need it
    const jobs = (await this.prisma.fbQueueJob.findMany({
      where: { tenantId, userKey: uk, action: { notIn: [PAGE_JOB, SCAN_JOB] }, status: { not: 'HELD' }, createdAt: { gte: new Date(now - 24 * 3600_000) } },
      orderBy: { createdAt: 'asc' },
      take: 300,
      select: { id: true, tenantId: true, userKey: true, vehicleId: true, action: true, name: true, status: true, error: true, createdAt: true, startedAt: true, finishedAt: true },
    })) as Omit<JobRow, 'opts'>[];
    // Page posts waiting in the database queue: what the activity bar lists as "waiting", and their Pages
    const pageJobs = (await this.prisma.fbQueueJob.findMany({
      where: { tenantId, userKey: uk, action: PAGE_JOB, status: 'PENDING' },
      orderBy: { createdAt: 'asc' },
      take: 50,
      select: { opts: true, name: true },
    })) as { opts: unknown; name: string }[];
    const pageQueue = pageJobs.map((j) => {
      const o = (j.opts || {}) as Partial<PagePostOpts>;
      return { runId: String(o.runId || ''), label: j.name || o.label || '', total: (o.targets || []).length };
    });
    const pagePending = pageQueue.reduce((n, q) => n + q.total, 0);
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
      pageQueue,
      pagePending,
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
        id: j.vehicleId, action: j.action, verb: j.action === 'publish' ? 'Listing' : j.action === 'update' ? 'Updating the price of' : j.action === 'verify' ? 'Checking' : j.action === REFRESH_JOB ? 'Refreshing' : j.action === 'sold' ? 'Marking as sold' : 'Deleting the listing of',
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
    const [q, used] = await Promise.all([this.queueView(tenantId, uk, s, account.nextSlotAt), this.usage(tenantId, uk, account.fbUserId)]);
    return this.safetyOf(account, s, q, used);
  }

  /**
   * POST /dealer/facebook/resume — the dealer fixed the problem in the live browser. Refused while the open Facebook
   * tab still shows a checkpoint / block / logout. The daily budget and the 5-minute spacing stay as they are.
   */
  async resume(tenantId: string, u: AuthUser) {
    const { uk, account } = await this.ctx(tenantId, u);
    const s = this.sessions.get(this.key(tenantId, uk));
    const until = pausedUntil(account);
    // the pause can only be lifted early from an OPEN, logged-in Facebook page that shows no problem: a closed
    // browser (nothing checked) must never end the 24 hours
    if (until || s?.safetyView().cooldownUntil) {
      const st = s ? await s.riskStatus().catch(() => null) : null;
      if (!st || !st.open) {
        throw new BadRequestException('Open Live Browser first: Facebook has to be open so we can check your account. Otherwise posting starts again by itself when the 24-hour cooldown ends.');
      }
      if (st.risk) {
        throw new BadRequestException(`Facebook still shows a problem: ${st.risk}. Open Live Browser, finish what Facebook asks (code, "Was this you?", password), then press Resume again.`);
      }
      if (!st.onFacebook || !st.loggedIn) {
        throw new BadRequestException('Open your Facebook home page in Live Browser and make sure you are logged in, then press Resume again.');
      }
    }
    s?.clearCooldown();
    // M4: an EARLY resume (the dealer just cleared a checkpoint) starts with a warm-up instead of the whole queue at
    // once: the first post waits 10 minutes, the next WARMUP_POSTS are spaced at least 15 minutes (one at a time)
    const early = !!(until || s?.safetyView().cooldownUntil);
    if (early) {
      const first = new Date(Math.max(Date.now() + WARMUP_FIRST_MS, account.nextSlotAt ? account.nextSlotAt.getTime() : 0));
      await this.saveWithRetry('warm-up', () =>
        this.prisma.fbAccount.update({ where: { id: account.id }, data: { warmupPosts: WARMUP_POSTS, nextSlotAt: first } }),
      );
      this.warmup.set(this.key(tenantId, uk), WARMUP_POSTS);
      s?.setNextSlot(first.getTime());
      account.nextSlotAt = first;
    }
    await this.endCooldown(tenantId, uk, account.cooldownUntil);
    setTimeout(() => void this.tick(), 300);
    const [q, used] = await Promise.all([this.queueView(tenantId, uk, s, account.nextSlotAt), this.usage(tenantId, uk, account.fbUserId)]);
    return { ok: true, warmup: early, safety: this.safetyOf({ ...account, cooldownUntil: null, cooldownReason: '', consecutiveErrors: 0, ...(early ? { warmupPosts: WARMUP_POSTS } : {}) }, s, q, used) };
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
    const p = parseProxy(decryptSecret(a.proxy));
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
        // H3: connected only when no other portal login on the platform has this Facebook account
        const bound = await this.bindIdentity(tenantId, uk, a.id, id).catch(() => null);
        if (bound) a = bound;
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
    const [q, used] = await Promise.all([this.queueView(tenantId, uk, s, a.nextSlotAt), this.usage(tenantId, uk, a.fbUserId)]);
    // (the background refresh check is not a vehicle job: it does not show up as a running post)
    const scanning = s.mpRunning()?.action === SCAN_JOB;
    const mp = { ...st.mp, queue: q.queue, running: (st.mp.running && !scanning) || q.processing > 0 || q.pending > 0, batch: q.batch };
    // Page posts wait in the database queue now (the engine only holds the one running)
    const postQueue = [...(st.postQueue || []), ...q.pageQueue];
    return { ...st, mp, postQueue, safety: this.safetyOf(a, s, q, used), account: this.accountView(a), screen: { width: VIEW_W, height: VIEW_H } };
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
    const { s, account, uk } = await this.live(tenantId, u);
    // between two queued posts the browser looks free, but logging out there would fail the next one and pause the account
    const waiting = await this.prisma.fbQueueJob.count({ where: { tenantId, userKey: uk, action: { not: 'refresh_scan' }, status: { in: ['PENDING', 'PROCESSING'] } } });
    if (waiting) throw new BadRequestException('Posting is not finished yet. Wait until it is complete or press Stop, then switch the account.');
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

  /** the stored (encrypted) proxy of a dealership's logins, '' = none */
  private async tenantProxy(tenantId: string): Promise<string> {
    const row = (await this.prisma.fbAccount.findFirst({ where: { tenantId, proxy: { not: '' } }, orderBy: { updatedAt: 'desc' }, select: { proxy: true } })) as { proxy: string } | null;
    return row?.proxy || '';
  }

  /** a proxy as typed → trimmed and checked ('' = no proxy) */
  private async checkedProxy(tenantId: string, raw: string): Promise<string> {
    const v = String(raw || '').trim();
    if (!v) return '';
    const p = parseProxy(v);
    if (!p) throw new BadRequestException('Use the form host:port or http://user:password@host:port');
    if (/^socks/i.test(p.server) && p.username) throw new BadRequestException('Chrome cannot log in to a SOCKS proxy. Use the HTTP address of this proxy: http://user:password@host:port');
    // H1: one proxy (host:port) belongs to one dealership — two dealerships on the same address get linked by Facebook
    const owners = (await this.proxyOwners(true)).get(proxyHostKey(v));
    if (owners && [...owners].some((t) => t !== tenantId)) {
      throw new BadRequestException('This proxy (host:port) is already used by another dealership on the platform. Each dealership needs its own proxy.');
    }
    return v;
  }

  /** Platform Admin: the proxy of a dealership, without its login. state: none | ok | unreadable | mixed */
  async dealerProxy(tenantId: string) {
    const rows = (await this.prisma.fbAccount.findMany({ where: { tenantId }, select: { proxy: true } })) as { proxy: string }[];
    const plain = rows.map((r) => ({ saved: !!r.proxy, value: decryptSecret(r.proxy) }));
    const parsed = parseProxy(plain.find((p) => p.value)?.value || '');
    const state = !plain.some((p) => p.saved)
      ? 'none'
      : plain.some((p) => p.saved && !parseProxy(p.value))
        ? 'unreadable'
        : new Set(plain.map((p) => p.value)).size > 1
          ? 'mixed'
          : 'ok';
    return { state, proxy: parsed ? parsed.server.replace(/^\w+:\/\//, '') : '', withLogin: !!parsed?.username, logins: rows.length, required: REQUIRE_PROXY };
  }

  /**
   * Platform Admin: one proxy for the whole dealership — every login it has now, and (ctx / tenantProxy) every login
   * added later. '' removes it. Refused while one of its browsers is working: that browser would go on with the old one.
   */
  async setDealerProxy(tenantId: string, raw: string, actor: string) {
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true } });
    if (!tenant) throw new NotFoundException('Dealership not found');
    const v = await this.checkedProxy(tenantId, raw);
    const mine = [...this.sessions.values()].filter((s) => s.tenantId === tenantId);
    const running = await this.prisma.fbQueueJob.findFirst({ where: { tenantId, status: 'PROCESSING' }, select: { id: true } });
    if (running || mine.some((s) => s.isOpen() && !s.idle())) throw new ConflictException('This dealership is posting to Facebook right now. Change the proxy when it has finished.');

    const proxy = encryptSecret(v);
    const users = (await this.prisma.dealerUser.findMany({ where: { tenantId }, select: { id: true } })) as { id: string }[];
    await this.prisma.$transaction([
      this.prisma.fbAccount.updateMany({ where: { tenantId }, data: { proxy } }),
      this.prisma.fbAccount.createMany({ data: users.map((x) => ({ tenantId, userKey: x.id, proxy })), skipDuplicates: true }),
    ]);
    this.proxyIndex.at = 0; // rebuilt on the next check
    for (const s of mine) {
      await this.loadProxy(tenantId, s.userKey, proxy);
      if (s.isOpen()) await s.close().catch(() => undefined); // the next start uses the new proxy
    }
    const out = await this.dealerProxy(tenantId);
    await this.audit.record('facebook.proxy_set', { tenantId, actor, detail: { proxy: out.proxy || 'removed', logins: out.logins } });
    return out;
  }

  async setProxy(tenantId: string, u: AuthUser, raw: string) {
    const { uk, account } = await this.ctx(tenantId, u);
    const v = await this.checkedProxy(tenantId, raw);
    // stored encrypted (it can hold a proxy password); older plain-text values are still read
    await this.prisma.fbAccount.update({ where: { id: account.id }, data: { proxy: encryptSecret(v) } });
    this.proxyIndex.at = 0; // rebuilt on the next check
    await this.loadProxy(tenantId, uk, encryptSecret(v));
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
    if (!(await this.facebookOn(tenantId))) throw new ForbiddenException('FB Poster is not switched on for this dealership. Ask the platform owner.');
    const uk = userKey(u);
    const s = this.sessions.get(this.key(tenantId, uk));
    if (!s) return null;
    return s.frame(after, 8000);
  }

  async input(tenantId: string, u: AuthUser, ev: Record<string, unknown>) {
    if (!(await this.facebookOn(tenantId))) throw new ForbiddenException('FB Poster is not switched on for this dealership. Ask the platform owner.');
    const s = this.sessions.get(this.key(tenantId, userKey(u)));
    if (!s) throw new BadRequestException('The browser is not open. Click "Connect Facebook".');
    await this.wrap(s.input(ev));
    return { ok: true };
  }

  async nav(tenantId: string, u: AuthUser, action: string, url?: string) {
    if (action === 'url' && !isFacebookUrl(String(url || ''))) throw new BadRequestException('Only Facebook links can be opened in this browser.');
    const { s } = await this.live(tenantId, u);
    await this.wrap(s.nav(action, url));
    return { ok: true };
  }

  async debugFile(tenantId: string, u: AuthUser, file: string) {
    // FB Poster switched on for this dealership, signed-in user (checked by ctx below)
    if (!/^[\w-]+\.png$/.test(file)) throw new NotFoundException();
    const { uk } = await this.ctx(tenantId, u);
    const p = join(DEBUG, safe(tenantId), safe(uk), file); // L4: only this user's own screenshots
    return readFile(p).catch(() => {
      throw new NotFoundException('Screenshot not found (screenshots are kept for 7 days).');
    });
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
      const p = tenantUploadPath(tenantId, url, UPLOAD_ROOT);
      if (!p || !existsSync(p)) return null;
      return { path: p, temp: false };
    }
    if (/^https?:\/\//i.test(url)) {
      const { data, mime } = await this.branding.source(tenantId, url);
      const ext = mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : mime === 'image/gif' ? '.gif' : '.jpg';
      const p = join(FB_TMP, `${Date.now()}_${randomBytes(4).toString('hex')}${ext}`);
      await writeFile(p, data);
      return { path: p, temp: true };
    }
    return null;
  }

  /**
   * Start posting. `order` lists the media in posting order (first = featured):
   *   "f:<n>" = the n-th uploaded file, "v:<url>" = a vehicle photo.
   */
  /**
   * Post to your profile / Pages. The post waits in the DATABASE queue (FbQueueJob, action page_post) like the
   * Marketplace listings: it survives a restart, keeps the 5-minute ±20 % spacing (the worker starts it when the
   * login's slot is free) and counts against the rolling 24-hour limit of 5 Page posts. Its photos are moved to
   * storage/facebook/queue/<job id>/ (private) and deleted when the post is done.
   */
  async post(tenantId: string, u: AuthUser, b: Record<string, string>, files: { path: string }[]) {
    // uploaded files and photo copies: deleted here unless they were handed to the queue
    const tempFiles: string[] = files.map((f) => f.path);
    try {
      // safety first, before anything is prepared: no posting while paused
      const pre = await this.ctx(tenantId, u);
      const known = this.sessions.get(this.key(tenantId, pre.uk));
      this.assertNotPaused(pre.account, known);
      this.assertConnected(pre.account);
      const { uk, account } = pre;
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
        .filter((p) => FB_URL.test(p.url) && isFacebookUrl(p.url) && !/facebook\.com\/groups\//i.test(p.url))
        .slice(0, 20);
      const targets = [...new Set([...(wantProfile ? [PROFILE_URL] : []), ...pages.map((p) => p.url)])];
      const names: Record<string, string> = { [PROFILE_URL]: account.fbName ? `${account.fbName} · your profile` : 'Your Facebook profile' };
      for (const p of pages) names[p.url] = p.name ? `${p.name} · Page` : p.url;
      if (!targets.length) throw new BadRequestException('Tick at least one Page.');
      const tags = cleanTags(b.hashtags || '');
      const caption = [String(b.caption || '').trim(), tags].filter(Boolean).join('\n\n').slice(0, 60000);
      const label = String(b.vehicle || '').slice(0, 120);

      return await this.serial(this.key(tenantId, uk), async () => {
        // rolling 24 h: posts started + the Pages of posts already waiting / running
        const [used, q] = await Promise.all([this.usage(tenantId, uk, account.fbUserId), this.queueView(tenantId, uk, known, account.nextSlotAt)]);
        const pageUsed = used.page + q.pagePending + (known ? known.pendingPagePosts() : 0);
        const left = Math.max(0, PAGE_DAILY_MAX - pageUsed);
        if (targets.length > left) {
          const when = used.pageResetAt ? ` More open from ${used.pageResetAt.toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}.` : '';
          throw new BadRequestException(
            left
              ? `Safety limit: only ${left} of ${PAGE_DAILY_MAX} Page posts left in the last 24 hours. Tick ${left === 1 ? 'one Page' : `${left} Pages`} or post the rest later.${when}`
              : `Safety limit reached: ${PAGE_DAILY_MAX} of ${PAGE_DAILY_MAX} Page posts in the last 24 hours.${when}`,
          );
        }

        const order = parse<string[]>(b.order, files.map((_, i) => `f:${i}`)).slice(0, MAX_MEDIA);
        const mediaPaths: string[] = [];
        const usedHashes = new Set<string>();
        for (const o of order) {
          if (o.startsWith('f:')) {
            const f = files[Number(o.slice(2))];
            if (f) {
              // an uploaded photo gets a fresh copy too (1440 px, new file hash): the same file posted twice is never
              // byte-identical; the original upload is deleted with the other temp files
              const copy = await uniquePhotoCopy(f.path, FB_TMP, usedHashes).catch(() => null);
              if (copy) {
                mediaPaths.push(copy.path);
                tempFiles.push(copy.path);
              } else if (VIDEO_RE.test(f.path)) mediaPaths.push(f.path); // videos are posted as uploaded
              // M5: a photo that could not be prepared is left out — never uploaded raw (GPS / camera data)
            }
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
        if (!caption.trim() && !mediaPaths.length) throw new BadRequestException('Add a photo, a description or hashtags.');

        const run = await this.prisma.fbPostRun.create({
          data: {
            tenantId, userKey: uk, caption: caption.slice(0, 4000), media: mediaPaths.length,
            results: targets.map((url) => ({ url, name: names[url] || url, status: 'waiting' })),
          },
        });
        const job = await this.prisma.fbQueueJob.create({
          data: { tenantId, userKey: uk, vehicleId: `page:${run.id}`, action: PAGE_JOB, name: label, status: 'CREATING', opts: {} },
        });
        // the photos move into the job's own private folder (kept through a restart)
        const dir = join(QUEUE_MEDIA, safe(job.id));
        privateDir(dir);
        const media: string[] = [];
        try {
          mediaPaths.forEach((src, i) => {
            const name = `${String(i).padStart(2, '0')}${extname(src).toLowerCase().replace(/[^a-z0-9.]/g, '').slice(0, 6) || '.jpg'}`;
            const dst = join(dir, name);
            try {
              renameSync(src, dst);
            } catch {
              copyFileSync(src, dst); // another disk: copy (the temp original is deleted below)
            }
            media.push(name);
          });
        } catch (e) {
          await this.prisma.fbQueueJob.delete({ where: { id: job.id } }).catch(() => undefined);
          await this.prisma.fbPostRun.delete({ where: { id: run.id } }).catch(() => undefined);
          this.removeJobMedia(job.id);
          throw new ServiceUnavailableException(`The photos could not be saved for the queue (${(e as Error).message}).`);
        }
        const opts: PagePostOpts = { runId: run.id, targets, names, caption, media, label };
        await this.prisma.fbQueueJob.update({ where: { id: job.id }, data: { status: 'PENDING', opts: opts as unknown as Prisma.InputJsonValue } });
        setTimeout(() => void this.tick(), 200);
        return {
          ok: true,
          queued: true,
          runId: run.id,
          count: targets.length,
          media: media.length,
          // what the activity bar shows until the worker starts it
          job: {
            runId: run.id, label, status: 'queued', total: targets.length, ok: 0, failed: 0, cancelled: false, startedAt: Date.now(), finishedAt: null, nextAt: null,
            results: targets.map((url) => ({ url, name: names[url] || url, status: 'waiting', note: '', error: '' })),
          },
        };
      });
    } finally {
      // moved files are gone from their temp place; anything else (error before the queue) is deleted
      for (const p of tempFiles) unlink(p, () => undefined);
    }
  }

  async stopPosting(tenantId: string, u: AuthUser) {
    const uk = userKey(u);
    const s = this.sessions.get(this.key(tenantId, uk));
    s?.stopPosting();
    await this.cancelJobs(tenantId, uk, 'Stopped by you.', 'page');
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
    s.aiKey = decryptSecret(own.aiKey); // stored encrypted; older plain-text keys are still read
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
    next.aiKey = encryptSecret(String(next.aiKey || ''));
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
      refreshEligible: false, refreshActionType: null as string | null, lastRefreshCheckedAt: null as Date | null, lastRefreshedAt: null as Date | null, fbIssue: '', fbIssueText: '', refreshError: '',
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
    const refreshing = new Set([...q.queue, ...(q.batch?.items.filter((x) => x.status === 'running') || [])].filter((x) => x.action === REFRESH_JOB).map((x) => x.id));
    // refreshes waiting for a later day's limit
    const held = new Set(((await this.prisma.fbQueueJob.findMany({ where: { tenantId, action: REFRESH_JOB, status: 'HELD' }, select: { vehicleId: true } })) as { vehicleId: string }[]).map((j) => j.vehicleId));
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
              refreshEligible: l.refreshEligible && r.status !== 'SOLD', refreshActionType: l.refreshActionType, lastRefreshCheckedAt: l.lastRefreshCheckedAt, lastRefreshedAt: l.lastRefreshedAt,
              fbIssue: l.fbIssue, fbIssueText: l.fbIssueText, refreshError: l.refreshError,
            }
          : { status: 'none', url: '', fbId: '', postedPrice: null, error: '', publishedAt: null, checkedAt: null, postedBy: '', mine: true, history: [], retryAfter: null, refreshEligible: false, refreshActionType: null, lastRefreshCheckedAt: null, lastRefreshedAt: null, fbIssue: '', fbIssueText: '', refreshError: '' },
        queued: queued.has(r.id),
        /** the job in the queue is a refresh of the listing, not a new post */
        refreshing: refreshing.has(r.id),
        /** its refresh waits for a later day (daily refresh limit) */
        refreshHeld: held.has(r.id),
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
    const safety = this.safetyOf(account, s, q, await this.usage(tenantId, uk, account.fbUserId));
    return {
      vehicles,
      // the rolling 24 h budget: started + queued (both hold a place), out of 5
      publishedToday: safety.marketplaceUsedToday + safety.marketplaceQueued,
      dailyLimit: MP_DAILY_MAX,
      safety,
      autoPublish: settings.autoPublish,
      active: st?.mp.active || null,
      queue: q.queue,
      report: st?.mp.report || null,
      refresh: { ...(await this.refreshView(tenantId, uk, account)), ...(await this.refreshPace(tenantId, uk, account.fbUserId)) },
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

  /** salt: a new value makes the template pick fresh wording (a repost / retry is not a word-for-word copy) */
  private async makeCopy(tenantId: string, id: string, ai: boolean, save = true, salt = '') {
    const s = await this.mpSettings(tenantId);
    const v = await this.vehicleWithListing(tenantId, id);
    const mp = Object.assign(this.toMp(v, v.fbListing as never), salt ? { copySalt: salt } : {});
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
      // M5: no image converter = no photos (an original file is never uploaded as it is: GPS / camera data)
      if (!(await photoToolsReady())) {
        this.tempPhotos.set(id, []);
        throw new Error('The photos could not be prepared safely: the image converter (sharp) is not available on the server. Run "npm install" in the backend folder, restart it, then post again.');
      }
      // fresh copies with a new file hash and a slightly different look for this publish (the stored photos are not
      // changed); placeholders skipped; a photo the converter cannot read is left out
      const used = new Set<string>();
      for (const url of (v.images as string[]).filter((u: string) => !isPlaceholderUrl(u)).slice(0, 20)) {
        const got = await this.photoFile(tenantId, url).catch(() => null);
        if (!got) continue;
        try {
          if (await isRealPhotoFile(got.path)) {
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
    for (const k of ['status', 'url', 'fbId', 'error', 'postedBy', 'fbIssue', 'fbIssueText', 'refreshError'] as const) if (patch[k] !== undefined) data[k] = String(patch[k] ?? '');
    if (patch.postedPrice !== undefined) data.postedPrice = patch.postedPrice === null ? null : Number(patch.postedPrice);
    if (patch.publishedAt !== undefined) data.publishedAt = isoOrNull(patch.publishedAt);
    if (patch.checkedAt !== undefined) data.checkedAt = isoOrNull(patch.checkedAt);
    if (patch.retryAfter !== undefined) data.retryAfter = isoOrNull(patch.retryAfter);
    if (patch.refreshEligible !== undefined) data.refreshEligible = patch.refreshEligible;
    if (patch.refreshActionType !== undefined) data.refreshActionType = patch.refreshActionType;
    if (patch.lastRefreshCheckedAt !== undefined) data.lastRefreshCheckedAt = isoOrNull(patch.lastRefreshCheckedAt);
    if (patch.lastRefreshedAt !== undefined) data.lastRefreshedAt = isoOrNull(patch.lastRefreshedAt);
    // sold / removed: nothing left to refresh or to warn about
    if (patch.status === 'sold' || patch.status === 'removed') Object.assign(data, NOT_LISTED);
    if (note) data.history = [{ at: nowIso(), note }, ...((cur?.history as { at: string; note: string }[]) || [])].slice(0, 30);
    const exists = await this.prisma.vehicle.findFirst({ where: { id: vehicleId, tenantId }, select: { id: true, vin: true } });
    if (!exists) return;
    await this.upsertListing(tenantId, vehicleId, data);
    if (data.refreshEligible !== undefined) invalidateDashboard(tenantId); // the "can be refreshed" note on the Overview
    // published, submitted or flagged on Facebook: this VIN is guarded for 48 h for this dealership
    if (patch.status && ['published', 'in_review', 'needs_attention'].includes(patch.status) && patch.status !== cur?.status && exists.vin) {
      await this.logVin(tenantId, vehicleId, exists.vin, patch.status);
    }
  }

  async publish(tenantId: string, u: AuthUser, ids: string[]) {
    // safety first, before Chrome is started
    const pre = await this.ctx(tenantId, u);
    const known = this.sessions.get(this.key(tenantId, pre.uk));
    this.assertNotPaused(pre.account, known);
    this.assertConnected(pre.account);
    const uk = pre.uk;
    // H1: never queue cars for a login whose Chrome may not start (proxy unreadable / invalid / shared / missing)
    const proxyError = this.proxyErrors.get(this.key(tenantId, uk));
    if (proxyError) throw new BadRequestException(proxyError);
    // one Publish of this login at a time in this process (a double click); the transaction below also holds a
    // database lock, so even two servers could not both take the last places
    return this.serial(this.key(tenantId, uk), () => this.publishNow(tenantId, u, uk, ids, pre.account.fbUserId || ''));
  }

  /**
   * Marketplace publish of a batch:
   *  1. everything is loaded in bulk (vehicles with listings, open queue jobs, 48 h VIN locks, flagged locks, VINs for
   *     sale at other dealerships) — no query per vehicle;
   *  2. each vehicle is checked (details, photos, already listed / queued, 48 h VIN lock, same VIN twice in the batch,
   *     cross-dealer VIN = HARD BLOCK, flagged by Facebook);
   *  3. the safety limit, the "already in the queue" check, the listing rows and the queue jobs are written in ONE
   *     transaction under the login's advisory lock (plus the partial unique index on open jobs per vehicle).
   */
  private async publishNow(tenantId: string, u: AuthUser, uk: string, ids: string[], fbId = '') {
    await this.mpSettings(tenantId); // fresh settings (writing style, auto publish, spacing)
    const want = [...new Set(ids.map(String))].slice(0, 200);
    const [rows, openJobs, vinUntil, locked] = await Promise.all([
      this.prisma.vehicle.findMany({ where: { id: { in: want }, tenantId }, include: { fbListing: true } }),
      this.prisma.fbQueueJob.findMany({ where: { tenantId, vehicleId: { in: want }, status: { in: ['PENDING', 'PROCESSING'] } }, select: { vehicleId: true } }),
      // 48 h VIN guard (this dealership only): VINs it started, published, submitted or had flagged recently
      this.vinLocks(tenantId),
      // vehicles (and VINs) Facebook flagged in the last 48 hours are not posted again yet
      this.prisma.fbListing.findMany({ where: { tenantId, retryAfter: { gt: new Date() } }, select: { vehicleId: true, retryAfter: true, vehicle: { select: { vin: true } } } }),
    ]);
    type VRow = (typeof rows)[number];
    const byId = new Map<string, VRow>(rows.map((r: VRow): [string, VRow] => [r.id, r]));
    const queuedIds = new Set((openJobs as { vehicleId: string }[]).map((j) => j.vehicleId));
    type Lock = { vehicleId: string; retryAfter: Date | null; vehicle: { vin: string } | null };
    const lockedVin = new Map<string, Date>();
    const lockedId = new Map<string, Date>();
    for (const l of locked as Lock[]) {
      if (!l.retryAfter) continue;
      lockedId.set(l.vehicleId, l.retryAfter);
      const vin = normVin(l.vehicle?.vin);
      if (vin) lockedVin.set(vin, l.retryAfter);
    }
    // cross-dealer VIN guard in ONE indexed query: VINs of this request for sale (PUBLISHED) at another dealership
    const vins = [...new Set(rows.map((r: VRow) => normVin(r.vin)).filter((v: string) => v.length >= 11))];
    const elsewhere = new Map<string, CrossDealerContact>();
    if (vins.length) {
      const others = (await this.prisma.vehicle.findMany({
        where: { tenantId: { not: tenantId }, status: 'PUBLISHED', vin: { in: vins } },
        orderBy: { updatedAt: 'desc' },
        select: { vin: true, tenant: { select: { name: true, settings: { select: { name: true, phone: true, email: true } } } } },
      })) as { vin: string; tenant: { name: string; settings: { name: string; phone: string; email: string } | null } | null }[];
      for (const o of others) {
        const key = normVin(o.vin);
        if (elsewhere.has(key)) continue;
        elsewhere.set(key, {
          name: o.tenant?.settings?.name || o.tenant?.name || 'Another dealership',
          phone: o.tenant?.settings?.phone || '',
          email: o.tenant?.settings?.email || '',
        });
      }
    }
    const when = (d: Date) => d.toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const rejected: { id: string; error: string; code?: string }[] = [];
    /** VIN for sale at another dealership: never queued, no override — the dealer contacts that dealership */
    const crossDealer: CrossDealerBlock[] = [];
    const candidates: { id: string; name: string; vin: string; copy: boolean; label: string }[] = [];
    /** VINs already taken by this request: one batch never queues the same VIN twice */
    const batchVins = new Set<string>();

    for (const id of want) {
      const v = byId.get(id);
      if (!v) {
        rejected.push({ id, error: 'not found' });
        continue;
      }
      const mp = this.toMp(v, v.fbListing as never);
      const label = `${v.year || ''} ${v.make || ''} ${v.model || ''}`.trim();
      const vinKey = normVin(v.vin);
      // the hard block comes first: whatever else is missing, this car cannot be listed here
      const other = vinKey.length >= 11 ? elsewhere.get(vinKey) : undefined;
      if (other) {
        const contact = [other.phone, other.email].filter(Boolean).join(' / ');
        rejected.push({
          id,
          code: CROSS_DEALER_ACTIVE_VIN,
          error: `${label}: This VIN is currently listed as active by ${other.name}${contact ? ` — ${contact}` : ''}. Please contact them to mark this vehicle as SOLD or remove it before you can publish it on Facebook Marketplace.`,
        });
        crossDealer.push({ id, label, vin: vinKey, year: v.year ?? null, make: v.make || '', model: v.model || '', dealer: other });
        this.queueListingWrite(tenantId, id, {}, `Not published: VIN ${vinKey} is for sale at ${other.name} (blocked until they mark it sold or remove it)`);
        await this.audit.record('facebook.vin_blocked_cross_dealer', { tenantId, actor: u.login, detail: { userId: u.id, vehicleId: id, vin: vinKey, otherDealer: other.name } });
        continue;
      }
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
      const vinLock = vinKey ? vinUntil.get(vinKey) : undefined;
      if (vinLock) {
        rejected.push({ id, error: `${label}: This VIN was already posted by your dealership within the last 48 hours. Wait until ${when(vinLock)} to repost to avoid Facebook duplicate flags.` });
        continue;
      }
      if (vinKey.length >= 11 && batchVins.has(vinKey)) {
        rejected.push({ id, error: `${label}: another vehicle with the same VIN (${vinKey}) is already in this batch.` });
        continue;
      }
      if (queuedIds.has(id)) {
        rejected.push({ id, error: `${label}: already waiting in the queue` });
        continue;
      }
      const lock = lockedId.get(id) || (vinKey ? lockedVin.get(vinKey) : undefined);
      if (lock) {
        rejected.push({ id, error: `${label}: Facebook flagged this car as similar to an existing listing. To protect the account it can be posted again after ${when(lock)}.` });
        continue;
      }
      if (vinKey.length >= 11) batchVins.add(vinKey);
      // template text (or none yet) is written again from the vehicle; text the dealer edited or the AI wrote is kept
      const copy = (!mp.title && !mp.description) || mp.copySource === 'template' || !mp.copySource;
      candidates.push({ id, name: [v.year, v.make, v.model, v.trim].filter(Boolean).join(' '), vin: vinKey, copy, label });
    }

    // the limit, the queue check and the writes: one transaction, one lock per Facebook login
    const since = new Date(Date.now() - WINDOW_MS);
    let accepted: typeof candidates = [];
    if (candidates.length) {
      try {
        accepted = await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${budgetLock(tenantId, uk, fbId)}))`;
          // used = listings started in the last 24 h (this login + this Facebook account anywhere) + open publish jobs not counted yet
          const open = (await tx.fbQueueJob.findMany({
            where: { tenantId, userKey: uk, action: 'publish', status: { in: ['PENDING', 'PROCESSING'] } },
            select: { id: true },
          })) as { id: string }[];
          const [started, counted, stillOpen] = await Promise.all([
            tx.fbPostAttempt.count({ where: { kind: 'mp', createdAt: { gt: since }, OR: whoPosted(tenantId, uk, fbId) } }),
            open.length ? tx.fbPostAttempt.count({ where: { kind: 'mp', ref: { in: open.map((j) => j.id) }, createdAt: { gt: since }, OR: whoPosted(tenantId, uk, fbId) } }) : Promise.resolve(0),
            // a job created for one of these cars since the bulk read (another tab / request)
            tx.fbQueueJob.findMany({ where: { tenantId, vehicleId: { in: candidates.map((c) => c.id) }, status: { in: ['PENDING', 'PROCESSING'] } }, select: { vehicleId: true } }),
          ]);
          const busy = new Set((stillOpen as { vehicleId: string }[]).map((j) => j.vehicleId));
          let used = started + open.length - counted;
          const take: typeof candidates = [];
          for (const c of candidates) {
            if (busy.has(c.id)) {
              rejected.push({ id: c.id, error: `${c.label}: already waiting in the queue` });
              continue;
            }
            if (used >= MP_DAILY_MAX) {
              rejected.push({ id: c.id, error: `${c.label}: safety limit reached (${MP_DAILY_MAX} of ${MP_DAILY_MAX} Marketplace listings in the last 24 hours). It can be posted again later.` });
              continue;
            }
            used++;
            take.push(c);
          }
          if (!take.length) return take;
          const takeIds = take.map((c) => c.id);
          // a car posted again by hand replaces its job paused by a cooldown (never two jobs for one car)
          await tx.fbQueueJob.updateMany({ where: { tenantId, userKey: uk, status: 'PAUSED', vehicleId: { in: takeIds } }, data: { status: 'CANCELLED', error: 'Replaced by a new post of this car.' } });
          for (const c of take) {
            await tx.fbListing.upsert({ where: { vehicleId: c.id }, create: { tenantId, vehicleId: c.id, status: 'queued', error: '', postedBy: uk }, update: { status: 'queued', error: '', postedBy: uk, ...FRESH_POST } });
          }
          await tx.fbQueueJob.createMany({ data: take.map((c) => ({ tenantId, userKey: uk, vehicleId: c.id, action: 'publish', name: c.name.slice(0, 160), opts: {} })) });
          return take;
        });
      } catch (e) {
        // the partial unique index on open jobs per vehicle: another request queued one of these cars at the same moment
        if ((e as { code?: string }).code === 'P2002') {
          for (const c of candidates) if (!rejected.some((r) => r.id === c.id)) rejected.push({ id: c.id, error: `${c.label}: already waiting in the queue` });
          accepted = [];
        } else throw e;
      }
    }
    // fresh listing text for the queued cars (outside the transaction: it can take a moment). A new salt each time:
    // a car posted again after 48 h or a retry gets new wording instead of a word-for-word copy
    for (const c of accepted) {
      if (c.copy) await this.makeCopy(tenantId, c.id, false, true, `${Date.now()}-${randomBytes(3).toString('hex')}`).catch(() => undefined);
      this.queueListingWrite(tenantId, c.id, {}, 'Queued for publishing');
    }
    if (accepted.length) setTimeout(() => void this.tick(), 200);
    return {
      ok: true,
      queued: accepted.length,
      rejected,
      // the portal shows "Vehicle Active at Another Dealership" with each blocked car and that dealership's contact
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
        const p = tenantUploadPath(tenantId, url, UPLOAD_ROOT);
        if (!p || !(await isRealPhotoFile(p))) continue;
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
        ...(l?.fbId !== m[1] || l?.postStatus === 'DELETED' ? FRESH_POST : {}),
      });
      if (l?.status !== 'published' && v.vin) await this.logVin(tenantId, id, v.vin, 'published');
    } else if (b.action === 'mark_removed') {
      await this.upsertListing(tenantId, id, { status: 'removed', error: '', ...NOT_LISTED, history: hist('Marked removed by you') });
    } else if (b.action === 'mark_sold') {
      await this.upsertListing(tenantId, id, { status: 'sold', error: '', ...NOT_LISTED, history: hist('Marked sold by you') });
    } else if (b.action === 'reset') {
      if (['queued', 'publishing', 'awaiting_publish'].includes(l?.status || '') || (await this.jobOpen(tenantId, id))) throw new BadRequestException('This vehicle is being posted right now. Press Stop first.');
      await this.upsertListing(tenantId, id, {
        status: 'none', url: '', fbId: '', postedPrice: null, error: '', publishedAt: null, checkedAt: null, postedBy: '', history: hist('Listing record cleared by you'),
        ...FRESH_POST,
      });
    } else throw new BadRequestException('Unknown action.');
    return { ok: true };
  }

  // ───────────────────────── 4-day post refresh ─────────────────────────

  /** posts on Marketplace last checked (else posted, else created) `days` or more ago, oldest first */
  async refreshCandidates(tenantId: string, u: AuthUser, days = REFRESH_DAYS) {
    const { uk } = await this.ctx(tenantId, u);
    const now = Date.now();
    const old = { lte: new Date(now - days * 86400_000) };
    const rows = (await this.prisma.fbListing.findMany({
      where: {
        tenantId,
        status: { in: LIVE_LISTING },
        postStatus: { not: 'DELETED' },
        // COALESCE(checkedAt, publishedAt, createdAt) <= cutoff
        OR: [{ checkedAt: old }, { checkedAt: null, publishedAt: old }, { checkedAt: null, publishedAt: null, createdAt: old }],
      },
      select: {
        id: true, vehicleId: true, title: true, url: true, fbId: true, postedPrice: true, postedBy: true, publishedAt: true, checkedAt: true, createdAt: true,
        postStatus: true, reportedAt: true, reportReason: true,
        vehicle: { select: { title: true, year: true, make: true, model: true, trim: true, stockNumber: true, vin: true, images: true } },
      },
    })) as unknown as RefreshRow[];
    const items = rows
      .map((l) => ({ l, since: (l.checkedAt ?? l.publishedAt ?? l.createdAt).getTime() }))
      .sort((a, b) => a.since - b.since)
      .map(({ l, since }) => ({
        id: l.id,
        vehicleId: l.vehicleId,
        title: vehicleName(l.vehicle) || l.vehicle.title || l.title,
        stock: l.vehicle.stockNumber,
        vin: l.vehicle.vin,
        photo: l.vehicle.images[0] || '',
        price: l.postedPrice === null ? null : Number(l.postedPrice),
        url: l.url,
        fbPostId: l.fbId,
        postedAt: l.publishedAt ?? l.createdAt,
        lastCheckedAt: l.checkedAt,
        ageDays: Math.floor((now - since) / 86400_000),
        status: l.postStatus,
        reportedAt: l.reportedAt,
        reportReason: l.reportReason,
        /** false: posted with another team member's Facebook login, which is the only one that can delete it there */
        mine: !l.postedBy || l.postedBy === uk,
        isRefreshDue: true,
      }));
    return { days, count: items.length, items };
  }

  /** a post of this dealership that is on Marketplace now and not deleted here */
  private async livePost(tenantId: string, id: string) {
    const l = (await this.prisma.fbListing.findFirst({
      where: { id, tenantId, postStatus: { not: 'DELETED' } },
      select: { id: true, vehicleId: true, status: true, url: true, postedBy: true, history: true, vehicle: { select: { year: true, make: true, model: true, trim: true } } },
    })) as unknown as LivePost | null;
    if (!l) throw new NotFoundException('This post was not found, or it was already deleted.');
    if (!LIVE_LISTING.includes(l.status)) throw new BadRequestException('This vehicle is not on Marketplace right now.');
    return l;
  }

  /**
   * Delete from the refresh list: the record is soft-deleted, then the normal "delete" job goes into this login's queue
   * (one job at a time per login, spacing and cooldown as for every other job). `status` stays "published" until that
   * job has seen the listing gone: the publish guard must not allow a second copy while the first is still online.
   * No job is queued when it could not work (or would trip the lost-login pause) — the answer says why.
   */
  async deleteListing(tenantId: string, u: AuthUser, id: string) {
    const { uk, account } = await this.ctx(tenantId, u);
    const l = await this.livePost(tenantId, id);
    if (await this.jobOpen(tenantId, l.vehicleId)) throw new ConflictException('This vehicle is waiting or being worked on in the Facebook queue. Try again when it is finished.');

    const now = new Date();
    const history = [{ at: now.toISOString(), note: 'Post deleted by you (post refresh)' }, ...(l.history || [])].slice(0, 30);
    const done = await this.prisma.fbListing.updateMany({
      where: { id, tenantId, postStatus: { not: 'DELETED' } },
      data: { postStatus: 'DELETED', deletedAt: now, history: history as Prisma.InputJsonValue },
    });
    if (!done.count) throw new NotFoundException('This post was not found, or it was already deleted.');

    let reason = '';
    if (!l.url) reason = 'no Facebook link is saved for it';
    else if (l.postedBy && l.postedBy !== uk) reason = 'it was posted with another team member\'s Facebook login';
    else if (!account.fbUserId) reason = 'Facebook is not connected';
    else reason = this.proxyErrors.get(this.key(tenantId, uk)) || '';
    if (!reason) {
      try {
        this.assertNotPaused(account, this.sessions.get(this.key(tenantId, uk)));
        await this.enqueue(tenantId, uk, [{ vehicleId: l.vehicleId, action: 'delete', name: vehicleName(l.vehicle) }]);
      } catch (e) {
        reason = (e as Error).message;
      }
    }
    await this.audit.record('facebook.listing_deleted', { tenantId, actor: u.login, detail: { userId: u.id, listingId: id, vehicleId: l.vehicleId, facebookQueued: !reason, reason } });
    return { ok: true, id, status: 'DELETED', deletedAt: now, facebook: { queued: !reason, reason } };
  }

  /** flags a post for the dealership (reason optional); the post, its history and the account's safety state stay as they are */
  async reportListing(tenantId: string, u: AuthUser, id: string, reasonRaw?: string) {
    await this.ctx(tenantId, u);
    const l = await this.livePost(tenantId, id);
    const now = new Date();
    const reason = String(reasonRaw || '').trim() || null;
    const history = [{ at: now.toISOString(), note: `Reported by you${reason ? `: ${reason}` : ''}` }, ...(l.history || [])].slice(0, 30);
    const done = await this.prisma.fbListing.updateMany({
      where: { id, tenantId, postStatus: { not: 'DELETED' } },
      data: { postStatus: 'REPORTED', reportedAt: now, reportReason: reason, history: history as Prisma.InputJsonValue },
    });
    if (!done.count) throw new NotFoundException('This post was not found, or it was already deleted.');
    await this.audit.record('facebook.listing_reported', { tenantId, actor: u.login, detail: { userId: u.id, listingId: id, vehicleId: l.vehicleId, reason } });
    return { ok: true, id, status: 'REPORTED', reportedAt: now, reportReason: reason };
  }

  // ───────────────────────── refresh through Facebook's own buttons ─────────────────────────

// ───────────────────────── the daily refresh limit ─────────────────────────

  /**
   * Refreshes still free for this Facebook account in the rolling 24 hours: pressed ones (counted by the engine right
   * before the click) + the ones already released to the queue. `resetAt` = when the next one becomes free.
   */
  private async refreshBudget(tenantId: string, uk: string, fbId: string) {
    const since = new Date(Date.now() - WINDOW_MS);
    const mine = { kind: 'refresh', createdAt: { gt: since }, OR: whoPosted(tenantId, uk, fbId) };
    const [pressed, open] = await Promise.all([
      this.prisma.fbPostAttempt.findMany({ where: mine, orderBy: { createdAt: 'asc' }, select: { ref: true, createdAt: true } }) as Promise<{ ref: string; createdAt: Date }[]>,
      this.prisma.fbQueueJob.findMany({ where: { tenantId, userKey: uk, action: REFRESH_JOB, status: { in: ['PENDING', 'PROCESSING'] } }, select: { id: true } }) as Promise<{ id: string }[]>,
    ]);
    const counted = new Set(pressed.map((a) => a.ref));
    const left = Math.max(0, REFRESH_DAILY_MAX - pressed.length - open.filter((j) => !counted.has(j.id)).length);
    const next = pressed[pressed.length - REFRESH_DAILY_MAX];
    return { left, resetAt: next ? new Date(next.createdAt.getTime() + WINDOW_MS) : null };
  }

  /** '' = this waiting refresh may still run; otherwise why it is cancelled (sold, removed, not offered any more …) */
  private async refreshOutdated(j: { tenantId: string; vehicleId: string; opts: unknown }, uk: string, fbId: string): Promise<string> {
    const o = (j.opts || {}) as { approved?: string; fbUserId?: string };
    if (o.fbUserId && o.fbUserId !== fbId) return 'another Facebook account is connected now.';
    const l = (await this.prisma.fbListing.findFirst({
      where: { tenantId: j.tenantId, vehicleId: j.vehicleId },
      select: { status: true, postStatus: true, fbId: true, postedBy: true, retryAfter: true, refreshEligible: true, refreshActionType: true, vehicle: { select: { status: true, syndicateFacebook: true } } },
    })) as unknown as (Omit<RefreshRowNow, 'vehicleId' | 'vehicle'> & { vehicle: { status: string; syndicateFacebook: boolean } }) | null;
    if (!l?.vehicle) return 'the vehicle was deleted.';
    if (l.vehicle.status === 'SOLD') return 'the vehicle is sold.';
    if (l.vehicle.syndicateFacebook === false) return 'Facebook is switched off for this vehicle.';
    if (!l.fbId || !POSTED_LISTING.includes(l.status) || l.postStatus === 'DELETED') return 'the listing is no longer on Marketplace.';
    if (l.postedBy && l.postedBy !== uk) return 'it was posted with another Facebook login.';
    if (!l.refreshEligible || !isNativeAction(l.refreshActionType)) return 'Facebook no longer offers a refresh for this listing.';
    if (NEEDS_APPROVAL.includes(l.refreshActionType)) {
      if (o.approved !== l.refreshActionType) return 'Facebook now offers a relist, which needs your approval. Press Refresh again to approve it.';
      if (l.retryAfter && l.retryAfter.getTime() > Date.now()) return 'Facebook flagged this car (48-hour wait).';
    }
    return '';
  }

  /**
   * Moves waiting refreshes (HELD) of one login into the normal queue, oldest first, as many as the 24-hour limit
   * allows. HELD jobs are outside the queue on purpose: they never block posts, price updates, "sold" or the checks.
   */
  private async releaseHeld(tenantId: string, uk: string) {
    const a = await this.prisma.fbAccount.findFirst({ where: { tenantId, userKey: uk, tenant: { status: 'ACTIVE' } }, select: { fbUserId: true, cooldownUntil: true } });
    if (!a || (a.cooldownUntil && a.cooldownUntil.getTime() > Date.now())) return;
    if (!a.fbUserId) return this.cancelJobs(tenantId, uk, NOT_CONNECTED_TEXT, 'refresh');
    if (!(await this.facebookOn(tenantId))) return;
    let { left } = await this.refreshBudget(tenantId, uk, a.fbUserId);
    if (left <= 0) return;
    const held = (await this.prisma.fbQueueJob.findMany({
      where: { tenantId, userKey: uk, action: REFRESH_JOB, status: 'HELD' },
      orderBy: { createdAt: 'asc' },
      select: { id: true, tenantId: true, vehicleId: true, opts: true },
    })) as { id: string; tenantId: string; vehicleId: string; opts: unknown }[];
    const now = Date.now();
    let n = 0;
    for (const j of held) {
      if (left <= 0) break;
      const why = await this.refreshOutdated(j, uk, a.fbUserId);
      if (why) {
        await this.cancelRefresh(j, why, 'HELD');
        continue;
      }
      // it joins the end of today's queue. The unique index refuses a car with another open job: it waits for the next round
      const ok = await this.prisma.fbQueueJob.updateMany({ where: { id: j.id, status: 'HELD' }, data: { status: 'PENDING', createdAt: new Date(now + n) } }).catch(() => ({ count: 0 }));
      if (ok.count) {
        left--;
        n++;
      }
    }
  }

  /** a refresh that is no longer wanted: cancelled with the reason in the vehicle's history (not an error) */
  private async cancelRefresh(j: { id: string; tenantId: string; vehicleId: string }, why: string, from: 'HELD' | 'PENDING') {
    const r = await this.prisma.fbQueueJob.updateMany({ where: { id: j.id, status: from }, data: { status: 'CANCELLED', error: `Refresh skipped: ${why}`, finishedAt: new Date() } });
    if (r.count) this.queueListingWrite(j.tenantId, j.vehicleId, {}, `Refresh skipped: ${why}`);
  }

  /** every 20 s, from the queue worker: the next refreshes of every login whose limit has room again */
  private async releaseAllHeld() {
    if (Date.now() - this.lastRelease < 20_000) return;
    this.lastRelease = Date.now();
    const logins = (await this.prisma.fbQueueJob.findMany({ where: { status: 'HELD', action: REFRESH_JOB }, distinct: ['tenantId', 'userKey'], select: { tenantId: true, userKey: true } })) as { tenantId: string; userKey: string }[];
    for (const l of logins) {
      await this.serial(this.key(l.tenantId, l.userKey), () => this.releaseHeld(l.tenantId, l.userKey)).catch((e: unknown) => console.error('FB: waiting refreshes not released:', (e as Error).message));
    }
  }

  /** POST mp/refresh/cancel — takes every refresh that has not started yet out of the queue (today's and later days') */
  async cancelRefreshes(tenantId: string, u: AuthUser) {
    const { uk } = await this.ctx(tenantId, u);
    await this.serial(this.key(tenantId, uk), () => this.cancelJobs(tenantId, uk, 'Refresh canceled by you.', 'refresh'));
    return { ok: true };
  }

  /** listings of this login the refresh check looks for: on Facebook, with a saved listing id */
  private refreshable(tenantId: string, uk: string) {
    return { tenantId, status: { in: POSTED_LISTING }, postStatus: { not: 'DELETED' }, fbId: { not: '' }, postedBy: { in: ['', uk] }, vehicle: { status: { not: 'SOLD' as const } } };
  }

  /**
   * Every minute: logins whose refresh check is due get one "refresh_scan" job. It runs through the normal queue
   * worker, so it uses the login's own proxy, identity check, pause and spacing. A login that is posting (or whose
   * browser is in use) is left alone and looked at again a little later.
   */
  private async scheduleScans() {
    const now = new Date();
    const due = (await this.prisma.fbAccount.findMany({
      where: {
        fbUserId: { not: '' },
        tenant: { status: 'ACTIVE' },
        AND: [{ OR: [{ nextRefreshScanAt: null }, { nextRefreshScanAt: { lte: now } }] }, { OR: [{ cooldownUntil: null }, { cooldownUntil: { lte: now } }] }],
      },
      orderBy: { nextRefreshScanAt: 'asc' },
      take: 50,
      select: { id: true, tenantId: true, userKey: true, nextRefreshScanAt: true },
    })) as { id: string; tenantId: string; userKey: string; nextRefreshScanAt: Date | null }[];
    for (const a of due) {
      const s = this.sessions.get(this.key(a.tenantId, a.userKey));
      let next = nextScanAt();
      let run = false;
      if (!a.nextRefreshScanAt) next = minutesFromNow(10, 90); // first check: spread out, never every dealer at once
      else if (await this.queueBusy(a.tenantId, a.userKey) || (s && (!s.idle() || s.viewOn()))) next = minutesFromNow(20, 40);
      else run = (await this.facebookOn(a.tenantId)) && (await this.prisma.fbListing.count({ where: this.refreshable(a.tenantId, a.userKey) })) > 0;
      // the next date is written first: one check per due date, also with two servers or a failing job
      const mine = await this.prisma.fbAccount.updateMany({ where: { id: a.id, nextRefreshScanAt: a.nextRefreshScanAt }, data: { nextRefreshScanAt: next } });
      if (run && mine.count) await this.enqueueScan(a.tenantId, a.userKey).catch(() => undefined);
    }
  }

  /** is any job of this login waiting or running? */
  private async queueBusy(tenantId: string, uk: string) {
    return !!(await this.prisma.fbQueueJob.findFirst({ where: { tenantId, userKey: uk, status: { in: ['PENDING', 'PROCESSING'] } }, select: { id: true } }));
  }

  private enqueueScan(tenantId: string, uk: string) {
    return this.enqueue(tenantId, uk, [{ vehicleId: `scan:${uk}`, action: SCAN_JOB, name: 'Refresh check' }]);
  }

  /** the daily pace for the Marketplace page: limit, places left today, refreshes waiting for later days */
  private async refreshPace(tenantId: string, uk: string, fbId: string) {
    const [b, waiting] = await Promise.all([
      this.refreshBudget(tenantId, uk, fbId),
      this.prisma.fbQueueJob.count({ where: { tenantId, userKey: uk, action: REFRESH_JOB, status: 'HELD' } }),
    ]);
    // waiting ones are first in line for the free places
    return { dailyLimit: REFRESH_DAILY_MAX, leftToday: Math.max(0, b.left - waiting), waiting, nextAt: waiting && !b.left ? b.resetAt : null };
  }

  /** GET mp/refresh — state of the refresh check, for the Marketplace page */
  async refreshStatus(tenantId: string, u: AuthUser) {
    const { uk, account } = await this.ctx(tenantId, u);
    return this.refreshView(tenantId, uk, account);
  }

  private async refreshView(tenantId: string, uk: string, a: { lastRefreshScanAt: Date | null }) {
    const last = (await this.prisma.fbQueueJob.findFirst({
      where: { tenantId, userKey: uk, action: SCAN_JOB },
      orderBy: { createdAt: 'desc' },
      select: { status: true, error: true },
    })) as { status: string; error: string } | null;
    return {
      scanning: !!last && ['PENDING', 'PROCESSING'].includes(last.status),
      lastScanAt: a.lastRefreshScanAt,
      /** why the last check did not finish ('' = fine) */
      scanError: last?.status === 'FAILED' ? last.error : '',
    };
  }

  /** Platform Admin › dealership › Facebook proxy: the refresh check of every connected Facebook login */
  async adminRefreshChecks(tenantId: string) {
    const rows = await this.prisma.fbAccount.findMany({
      where: { tenantId, fbUserId: { not: '' } },
      orderBy: { createdAt: 'asc' },
      select: { userKey: true, fbName: true, cooldownUntil: true, lastRefreshScanAt: true, manualRefreshScanAt: true },
    });
    const users = await this.prisma.dealerUser.findMany({ where: { tenantId, id: { in: rows.map((r) => r.userKey) } }, select: { id: true, name: true, login: true } });
    const logins = await Promise.all(
      rows.map(async (r) => {
        const user = users.find((x) => x.id === r.userKey);
        const manualAt = r.manualRefreshScanAt ? r.manualRefreshScanAt.getTime() + MANUAL_SCAN_COOLDOWN_MS : 0;
        return {
          login: r.userKey,
          name: user ? user.name || user.login : 'Platform support',
          fbName: r.fbName,
          ...(await this.refreshView(tenantId, r.userKey, r)),
          /** 45 minutes after the last check by hand (null = may be started now) */
          nextManualScanAt: manualAt > Date.now() ? new Date(manualAt) : null,
          /** the 24 h safety pause of this login */
          pausedUntil: r.cooldownUntil && r.cooldownUntil.getTime() > Date.now() ? r.cooldownUntil : null,
        };
      }),
    );
    return { serverTime: new Date(), logins };
  }

  /** "Check now" in Platform Admin: once per 45 minutes per login, and never while something is being posted */
  async adminRefreshScan(tenantId: string, uk: string, actor: string) {
    const account = await this.prisma.fbAccount.findUnique({ where: { tenantId_userKey: { tenantId, userKey: uk } } });
    if (!account) throw new NotFoundException('This Facebook login was not found.');
    if (!(await this.facebookOn(tenantId))) throw new ForbiddenException('FB Poster is switched off for this dealership.');
    if (!account.fbUserId) throw new BadRequestException('Facebook is not connected on this login. The dealer connects it in FB Poster.');
    this.assertNotPaused(account, this.sessions.get(this.key(tenantId, uk)));
    const proxyError = await this.loadProxy(tenantId, uk, account.proxy);
    if (proxyError) throw new ConflictException(proxyError);
    if (await this.queueBusy(tenantId, uk)) throw new ConflictException('This login is busy with its Facebook queue right now. Check again when it is finished.');
    if (!(await this.prisma.fbListing.count({ where: this.refreshable(tenantId, uk) }))) throw new BadRequestException('No vehicle of this login is listed on Marketplace with a saved link yet.');
    const now = new Date();
    const free = await this.prisma.fbAccount.updateMany({
      where: { id: account.id, OR: [{ manualRefreshScanAt: null }, { manualRefreshScanAt: { lte: new Date(now.getTime() - MANUAL_SCAN_COOLDOWN_MS) } }] },
      data: { manualRefreshScanAt: now, nextRefreshScanAt: nextScanAt() },
    });
    if (!free.count) {
      const at = (account.manualRefreshScanAt ?? now).getTime() + MANUAL_SCAN_COOLDOWN_MS;
      throw new ConflictException(`This login was checked a short time ago. It can be checked again in ${Math.max(1, Math.ceil((at - now.getTime()) / 60_000))} minutes.`);
    }
    await this.enqueueScan(tenantId, uk);
    await this.audit.record('facebook.refresh_check', { tenantId, actor, detail: { login: uk } });
    return this.adminRefreshChecks(tenantId);
  }

  /** what a check found, matched by Facebook listing id only */
  private async saveScan(tenantId: string, uk: string, r: RefreshScan) {
    const now = new Date();
    const mine = this.refreshable(tenantId, uk);
    for (const x of r.results) {
      const action = x.checked && isNativeAction(x.action) ? x.action : null;
      await this.prisma.fbListing.updateMany({
        where: { ...mine, fbId: x.fbId },
        data: {
          fbIssue: x.issue, fbIssueText: x.issueText.slice(0, 200),
          ...(x.checked ? { refreshEligible: !!action, refreshActionType: action, lastRefreshCheckedAt: now, refreshError: '' } : {}),
        },
      });
    }
    if (r.complete) {
      // not among "Your listings" in a full check: not offered (the listing itself is left as it is)
      const seen = new Set(r.results.map((x) => x.fbId));
      const gone = r.wanted.filter((id) => !seen.has(id));
      if (gone.length) await this.prisma.fbListing.updateMany({ where: { ...mine, fbId: { in: gone } }, data: { refreshEligible: false, refreshActionType: null, fbIssue: '', fbIssueText: '' } });
    }
    await this.prisma.fbAccount.update({ where: { tenantId_userKey: { tenantId, userKey: uk } }, data: { lastRefreshScanAt: now } });
    invalidateDashboard(tenantId);
  }

  /**
   * POST mp/refresh { ids, approved? } — the row's Refresh button and Refresh All. Renew / Renew Again are queued at
   * once; Delete & Relist / Relist only when `approved` names this vehicle with exactly the action Facebook offers.
   * Uses Facebook's own buttons on existing listings, so nothing here counts toward the 5 new listings a day.
   * Every accepted car is queued. REFRESH_DAILY_MAX of them run per 24 hours; the rest waits (HELD) and runs by itself
   * on the following days, each one checked again first.
   */
  async refreshListings(tenantId: string, u: AuthUser, ids: string[], approved: { id: string; action: string }[] = []) {
    const { uk, account } = await this.ctx(tenantId, u);
    this.assertConnected(account);
    this.assertNotPaused(account, this.sessions.get(this.key(tenantId, uk)));
    // one request at a time per login: a double click never queues a car twice
    return this.serial(this.key(tenantId, uk), () => this.queueRefreshes(tenantId, uk, account.fbUserId, u, ids, approved));
  }

  private async queueRefreshes(tenantId: string, uk: string, fbUserId: string, u: AuthUser, ids: string[], approved: { id: string; action: string }[]) {
    const want = [...new Set(ids)];
    const rows = (await this.prisma.fbListing.findMany({
      where: { tenantId, vehicleId: { in: want } },
      select: { vehicleId: true, status: true, postStatus: true, fbId: true, postedBy: true, retryAfter: true, refreshEligible: true, refreshActionType: true, vehicle: { select: { year: true, make: true, model: true, trim: true, status: true } } },
    })) as unknown as RefreshRowNow[];
    const openJobs = (await this.prisma.fbQueueJob.findMany({ where: { tenantId, vehicleId: { in: want }, status: { in: ['PENDING', 'PROCESSING', 'HELD'] } }, select: { vehicleId: true } })) as { vehicleId: string }[];
    const waiting = new Set(openJobs.map((j) => j.vehicleId));
    const ok = new Map(approved.map((a) => [a.id, a.action]));
    const rejected: { id: string; error: string; needsApproval?: string }[] = [];
    const jobs: { vehicleId: string; action: string; name: string; opts: { actionType: string; approved: string; fbUserId: string } }[] = [];
    for (const id of want) {
      const l = rows.find((r) => r.vehicleId === id);
      const name = l ? vehicleName(l.vehicle) : 'Vehicle';
      const no = (error: string, needsApproval?: string) => rejected.push({ id, error: `${name}: ${error}`, ...(needsApproval ? { needsApproval } : {}) });
      const action = l?.refreshActionType;
      if (!l || !l.fbId || !POSTED_LISTING.includes(l.status) || l.postStatus === 'DELETED') no('not listed on Marketplace.');
      else if (l.postedBy && l.postedBy !== uk) no('posted with another team member\'s Facebook login. Only that login can refresh it.');
      else if (l.vehicle.status === 'SOLD') no('marked as sold in your inventory.');
      else if (waiting.has(id)) no('already waiting in the queue.');
      else if (!l.refreshEligible || !isNativeAction(action)) no('Facebook does not offer a refresh for this listing right now.');
      else if (NEEDS_APPROVAL.includes(action) && l.retryAfter && l.retryAfter.getTime() > Date.now()) no('Facebook flagged this car. It can be relisted when the 48-hour wait is over.');
      else if (NEEDS_APPROVAL.includes(action) && ok.get(id) !== action) no('needs your approval first.', action);
      else jobs.push({ vehicleId: id, action: REFRESH_JOB, name, opts: { actionType: action, approved: NEEDS_APPROVAL.includes(action) ? action : '', fbUserId } });
    }
    if (jobs.length) {
      const at = Date.now();
      await this.prisma.fbQueueJob.updateMany({ where: { tenantId, userKey: uk, action: REFRESH_JOB, status: 'PAUSED', vehicleId: { in: jobs.map((j) => j.vehicleId) } }, data: { status: 'CANCELLED', error: 'Replaced by a new refresh of this car.' } });
      // all of them wait first (same order as asked); today's share is released to the queue right away
      await this.prisma.fbQueueJob.createMany({ data: jobs.map((j, i) => ({ tenantId, userKey: uk, vehicleId: j.vehicleId, action: j.action, name: j.name.slice(0, 160), status: 'HELD', opts: j.opts as Prisma.InputJsonValue, createdAt: new Date(at + i) })) });
      await this.releaseHeld(tenantId, uk);
      setTimeout(() => void this.tick(), 200);
    }
    const relists = jobs.filter((j) => j.opts.approved);
    if (relists.length) {
      await this.audit.record('facebook.relist_approved', { tenantId, actor: u.login, detail: { userId: u.id, vehicles: relists.map((j) => ({ id: j.vehicleId, action: j.opts.approved })) } });
    }
    const later = jobs.length ? await this.prisma.fbQueueJob.count({ where: { tenantId, userKey: uk, action: REFRESH_JOB, status: 'HELD', vehicleId: { in: jobs.map((j) => j.vehicleId) } } }) : 0;
    return { ok: true, queued: jobs.length, today: jobs.length - later, later, dailyLimit: REFRESH_DAILY_MAX, rejected };
  }

  private async pausedCheck(tenantId: string, u: AuthUser) {
    const { uk, account } = await this.ctx(tenantId, u);
    this.assertNotPaused(account, this.sessions.get(this.key(tenantId, uk)));
    this.assertConnected(account);
  }

  async mpStop(tenantId: string, u: AuthUser) {
    const { uk } = await this.ctx(tenantId, u);
    await this.cancelJobs(tenantId, uk, 'Removed from the queue (stopped).', 'mp');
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

/** L4: delete problem screenshots older than `before` (ms) under the debug folder (dealership / user folders, old flat files) */
export function cleanupDebug(root: string, before: number, depth = 0) {
  let list: string[] = [];
  try {
    list = readdirSync(root);
  } catch {
    return;
  }
  for (const name of list) {
    const p = join(root, name);
    try {
      const st = statSync(p);
      if (st.isDirectory()) {
        if (depth < 2) cleanupDebug(p, before, depth + 1);
      } else if (/\.png$/i.test(name) && st.mtimeMs < before) rmSync(p, { force: true });
    } catch {
      /* gone meanwhile */
    }
  }
}
