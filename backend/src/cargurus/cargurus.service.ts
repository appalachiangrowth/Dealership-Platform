import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createHash } from 'crypto';
import { Client as FtpClient } from 'basic-ftp';
import { Readable } from 'stream';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { FeedsService } from '../feeds/feeds.service.js';
import { TenantsService } from '../tenants/tenants.service.js';
import { PlatformSettingsService } from '../platform-settings/platform-settings.service.js';
import * as cg from './ingestion.js';
import { cleanMl } from '../common/util.js';
import { isCargurusHost, resolveCargurusTarget, SftpError, testSftpConnection, uploadViaSftp, type SftpTestResult } from './sftp.util.js';
import type { AuthUser } from '../common/auth.types.js';
import type { CargurusSubmission } from '../generated/prisma/client.js';

/** CarGurus column → field of the vehicle editor in the Dealership Portal (for "Fix" links). */
export const CG_FORM_FIELD: Record<string, string> = {
  vin: 'vin', make: 'make', model: 'model', year: 'year', trim: 'trim', price: 'price', mileage: 'mileage', images: 'images',
  ext: 'exteriorColor', comments: 'description', stock: 'stockNumber', trans: 'transmission', options: 'features',
};

export type CgIssue = { field: string; column: string; label: string; msg: string };

/** One vehicle's CarGurus problems in plain words (empty = CarGurus ready). */
export function issuesOf(r: cg.CgRecord): CgIssue[] {
  const out: CgIssue[] = [];
  for (const [k, msgs] of Object.entries(r._issues || {})) for (const m of msgs || []) out.push({ field: CG_FORM_FIELD[k] || k, column: k, label: cg.label(k as cg.ColumnKey), msg: m });
  return out;
}

/** every cell of a CarGurus CSV on one line, quoted when needed (cg.csvCell — the shared CarGurus rule) */
const csvCell = cg.csvCell;
const keyOf = (vin: string, stock: string) => {
  const v = String(vin || '').toUpperCase().replace(/[\s-]+/g, '');
  if (v) return 'vin:' + v;
  const st = String(stock || '').trim().toLowerCase();
  return st ? 'stock:' + st : '';
};

/**
 * CarGurus ingestion, verification & dispatch pipeline (same flow as the old platform, v2.1).
 * Nothing reaches CarGurus without Platform Admin approval:
 *   every inventory save → the vehicles for sale are checked and, when they changed, staged automatically as a
 *   PENDING submission (afterInventoryChange) · vehicles sold / deleted / hidden leave the LIVE feed at once
 *   Platform Admin audits it → Approve & Sync (writes the live feed and uploads by FTP) or Reject with feedback.
 * The dealer sees a read-only monitor (Dealership Portal › CarGurus feed); vehicles are added and fixed in Inventory.
 */
@Injectable()
export class CargurusService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('CarGurus');
  private timer?: NodeJS.Timeout;
  private lastCronDay = '';

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly feeds: FeedsService,
    private readonly tenants: TenantsService,
    private readonly platform: PlatformSettingsService,
  ) {}

  // ───────── helpers ─────────

  private async meta(tenantId: string) {
    const { t, s, site } = await this.feeds.context(tenantId);
    return this.feeds.dealerMeta(t, s, site);
  }

  private summaryOf(sub: CargurusSubmission) {
    const sum = sub.summary as ReturnType<typeof cg.audit>;
    return {
      id: sub.id,
      tenantId: sub.tenantId,
      status: sub.status,
      source: sub.source,
      fileName: sub.fileName,
      createdBy: sub.createdBy,
      createdAt: sub.createdAt,
      reviewedBy: sub.reviewedBy,
      reviewNote: sub.reviewNote,
      reviewedAt: sub.reviewedAt,
      dispatchedAt: sub.dispatchedAt,
      dispatchResult: sub.dispatchResult,
      total: sum?.total ?? 0,
      valid: sum?.valid ?? 0,
      invalid: sum?.invalid ?? 0,
      issues: sum?.issues ?? 0,
      ready: !!sum?.ready,
    };
  }

  /**
   * Columns 21-26 (Engine, Fuel Type, Horsepower, Body Style, Drivetrain, Doors) from the Vehicle records, matched by
   * VIN, then stock number, for every value the batch does not have (batches saved before the 26-column file,
   * uploaded files without those columns). Values already in the batch win. Nothing else is added.
   */
  private async withDetails(tenantId: string, records: cg.CgRecord[]): Promise<cg.CgRecord[]> {
    if (!records.some((r) => cg.DETAIL_KEYS.some((k) => !r[k]))) return records;
    const vehicles = await this.prisma.vehicle.findMany({
      where: { tenantId },
      select: { vin: true, stockNumber: true, engine: true, fuelType: true, horsepower: true, bodyStyle: true, drivetrain: true, doors: true },
    });
    const detail = (v: (typeof vehicles)[number]): Record<cg.DetailKey, string> => ({
      engine: v.engine || '',
      fuel_type: v.fuelType || '',
      horsepower: v.horsepower || '',
      body_style: v.bodyStyle || '',
      drivetrain: v.drivetrain || '',
      doors: v.doors || '',
    });
    const byVin = new Map<string, Record<cg.DetailKey, string>>();
    const byStock = new Map<string, Record<cg.DetailKey, string>>();
    for (const v of vehicles) {
      if (v.vin) byVin.set(v.vin.toUpperCase(), detail(v));
      if (v.stockNumber) byStock.set(v.stockNumber.toLowerCase(), detail(v));
    }
    return records.map((r) => {
      const d = (r.vin && byVin.get(r.vin.toUpperCase())) || (r.stock && byStock.get(r.stock.toLowerCase())) || undefined;
      if (!d) return r;
      const out = { ...r };
      for (const k of cg.DETAIL_KEYS) if (!out[k]) out[k] = d[k];
      return out;
    });
  }

  /**
   * A stored feed from before the 26-column file (20 columns): rebuilt to the 26 columns with the 6 detail columns
   * filled in from the Vehicle records (VIN, then stock number) — the approved vehicles and their other values stay
   * exactly as approved. Any other header is returned unchanged (the dry run then shows why it is wrong).
   */
  private async upgradeFeed(tenantId: string, csv: string | null): Promise<string | null> {
    if (!csv) return csv;
    const [h, rows] = cg.parse(csv);
    if (h.join('|') !== cg.LEGACY_HEADER.join('|')) return csv;
    const iv = h.indexOf('VIN');
    const is = h.indexOf('Stock Number');
    const stub = rows.map((r) => ({ vin: String(r[iv] ?? ''), stock: String(r[is] ?? '') }) as cg.CgRecord);
    const filled = await this.withDetails(tenantId, stub);
    const out = [cg.headerRow(), ...rows.map((r, i) => [...r.slice(0, 20), ...cg.DETAIL_KEYS.map((k) => String(filled[i][k] ?? ''))])];
    return out.map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
  }

  private async log2(tenantId: string, event: string, detail: unknown) {
    await this.prisma.cargurusLog.create({ data: { tenantId, event, detail: detail as never } });
  }

  private async create(tenantId: string, records: cg.CgRecord[], source: string, fileName: string, rawText: string, by: string) {
    const meta = await this.meta(tenantId);
    const summary = cg.audit(records, meta);
    await this.prisma.cargurusSubmission.updateMany({ where: { tenantId, status: 'PENDING' }, data: { status: 'REPLACED' } });
    const sub = await this.prisma.cargurusSubmission.create({
      data: { tenantId, source, fileName, records: records as never, summary: summary as never, rawText: rawText.slice(0, 5_000_000), createdBy: by },
    });
    await this.log2(tenantId, 'submission.create', { id: sub.id, source, total: summary.total, invalid: summary.invalid });
    return { submission: this.summaryOf(sub), summary, issues: cg.issueList(records), warnings: cg.warningList(records) };
  }

  // ───────── SFTP Connection Test & Pre-Flight Dry Run ─────────

  /** Saved transport settings of a dealership, resolved the same way the real upload resolves them. */
  private async transport(tenantId: string) {
    const s = await this.prisma.tenantSettings.findUnique({ where: { tenantId } });
    const target = resolveCargurusTarget(s || {});
    const missing: string[] = [];
    if (!s?.cargurusFtpUser) missing.push('username');
    if (!s?.cargurusFtpPass) missing.push('password');
    return { s, target, configured: missing.length === 0, missing };
  }

  /**
   * Real login to the CarGurus server (SFTP 2122, or FTP for a non-CarGurus host) + folder checks.
   * Fields left empty use the saved dealership settings; credentialsSource says which were tested, because
   * the real upload ALWAYS uses the saved settings.
   */
  async testConnection(
    tenantId?: string,
    body?: { host?: string; port?: number; username?: string; password?: string; passphrase?: string; privateKey?: string; remoteDir?: string; checkWrite?: boolean },
  ) {
    const s = tenantId ? await this.prisma.tenantSettings.findUnique({ where: { tenantId } }) : null;
    const saved = resolveCargurusTarget(s || {});
    const custom = !!(
      (body?.host && body.host.trim() && body.host.trim() !== saved.host) ||
      (body?.port && Number(body.port) !== saved.port && !(isCargurusHost(body?.host || saved.host) && Number(body.port) === 21)) ||
      (body?.username && body.username !== (s?.cargurusFtpUser || '')) ||
      (body?.password && body.password !== (s?.cargurusFtpPass || '')) ||
      body?.privateKey ||
      (body?.remoteDir !== undefined && body.remoteDir.replace(/\/+$/, '') !== saved.remoteDir)
    );
    const target = resolveCargurusTarget({
      cargurusFtpHost: body?.host || s?.cargurusFtpHost,
      cargurusFtpPort: Number(body?.port) || s?.cargurusFtpPort,
      cargurusRemoteDir: body?.remoteDir !== undefined ? body.remoteDir : s?.cargurusRemoteDir,
      cargurusRemoteName: s?.cargurusRemoteName,
    });
    const username = body?.username || s?.cargurusFtpUser || '';
    const password = body?.password || s?.cargurusFtpPass || '';
    const base = {
      host: target.host,
      port: target.port,
      protocol: target.protocol,
      username,
      remotePath: target.remotePath,
      warnings: target.warnings,
      credentialsSource: custom ? ('custom' as const) : ('saved' as const),
      savedConfigured: !!(s?.cargurusFtpUser && s?.cargurusFtpPass),
      testedAt: new Date().toISOString(),
    };
    if (!username) return { ...base, success: false, stage: 'config', reason: 'The SFTP username is missing (dealership settings › CarGurus).' };

    let res: SftpTestResult;
    if (target.protocol === 'sftp') {
      res = await testSftpConnection({
        host: target.host,
        port: target.port,
        username,
        password,
        passphrase: body?.passphrase || '',
        privateKey: body?.privateKey || '',
        remoteDir: target.remoteDir,
        checkWrite: !!body?.checkWrite,
        timeout: 15000,
      });
    } else {
      const start = Date.now();
      const client = new FtpClient(15_000);
      try {
        await client.access({ host: target.host, port: target.port, user: username, password, secure: !!s?.cargurusFtpSsl });
        if (target.remoteDir) await client.cd(target.remoteDir);
        const list = await client.list();
        res = { success: true, latencyMs: Date.now() - start, filesCount: list.length, message: `FTP login to ${target.host}:${target.port} succeeded (${list.length} items in the folder)` };
      } catch (e) {
        res = { success: false, reason: `FTP: ${(e as Error).message}`, latencyMs: Date.now() - start };
      } finally {
        client.close();
      }
    }

    if (tenantId) {
      await this.log2(tenantId, res.success ? 'sftp.test_connection.ok' : 'sftp.test_connection.failed', {
        host: target.host,
        port: target.port,
        protocol: target.protocol,
        username,
        credentialsSource: base.credentialsSource,
        success: res.success,
        reason: res.reason,
        stage: res.stage,
        latencyMs: res.latencyMs,
        hostFingerprint: res.hostFingerprint,
        directory: res.directory,
        write: res.write,
      });
    }
    return { ...res, ...base };
  }

  /**
   * Dry run: builds EXACTLY the file that Approve (pending batch) or Re-send / the daily job (live feed) would upload,
   * re-reads it like CarGurus would and checks it, and shows where it would go. Nothing is uploaded or saved.
   */
  async dryRun(tenantId: string, submissionId?: string, opts: { includeInvalid?: boolean } = {}) {
    let sub = submissionId
      ? await this.prisma.cargurusSubmission.findFirst({ where: { id: submissionId, tenantId } })
      : await this.prisma.cargurusSubmission.findFirst({ where: { tenantId, status: 'PENDING' }, orderBy: { createdAt: 'desc' } });
    if (!sub) sub = await this.prisma.cargurusSubmission.findFirst({ where: { tenantId }, orderBy: { createdAt: 'desc' } });
    if (!sub) throw new NotFoundException('No CarGurus inventory submission found for this dealership');

    const meta = await this.meta(tenantId);
    const records = await this.withDetails(tenantId, (sub.records || []) as unknown as cg.CgRecord[]);
    const profile = cg.profile(meta);
    const live = await this.liveSub(tenantId);
    const isLive = sub.status === 'APPROVED' && live?.id === sub.id;
    const includeInvalid = !!opts.includeInvalid;

    let payload = '';
    let csvGenerationError: string | null = null;
    try {
      // the very same call as approve() / liveFeed(): this is the file CarGurus would receive
      payload = isLive ? (await this.liveFeed(tenantId)) || '' : cg.csv(records, meta);
    } catch (e: any) {
      csvGenerationError = e?.message || 'CSV generation failed';
    }

    const flaggedList: { row: number; vin: string; stock: string; name: string; reasons: string[] }[] = [];
    let validCount = 0;
    for (const r of records) {
      const reasons = Object.values(r._issues || {}).flat() as string[];
      if (!reasons.length) {
        validCount++;
        continue;
      }
      const carName = [r.year || '', r.make || '', r.model || '', r.trim || ''].join(' ').replace(/\s+/g, ' ').trim();
      flaggedList.push({ row: r._row, vin: r.vin || '', stock: r.stock || '', name: carName || `Car #${r._row}`, reasons });
    }
    const blockedCount = records.length - validCount;

    const check = csvGenerationError ? null : cg.validateFeedPayload(payload);
    const { target, configured, missing } = await this.transport(tenantId);
    const sizeBytes = Buffer.byteLength(payload, 'utf8');
    const on = await this.cargurusOn(tenantId);
    void includeInvalid;
    const blockers = [
      !on ? 'CarGurus is switched off for this dealership (Business details): its inventory is not sent to CarGurus.' : '',
      csvGenerationError ? `The file could not be generated: ${csvGenerationError}` : '',
      !profile.complete ? 'The dealership profile is incomplete (Dealer ID, name, address, ZIP or CRM email).' : '',
      !configured ? `CarGurus SFTP is not set up for this dealership (missing ${missing.join(' and ')}).` : '',
      check && check.dataRows === 0 ? 'The file has no vehicles: uploading it would remove every listing from CarGurus.' : '',
      ...(check?.errors || []),
    ].filter(Boolean);
    const status: 'READY_TO_SYNC' | 'ACTION_REQUIRED' = blockers.length ? 'ACTION_REQUIRED' : 'READY_TO_SYNC';

    const report = {
      status,
      blockers,
      mode: isLive ? 'live-feed' : 'pending-batch',
      submission: { id: sub.id, status: sub.status, createdAt: sub.createdAt },
      summary: {
        totalEvaluated: records.length,
        validCount,
        blockedCount,
        /** vehicles with problems are left out of the file unless "include vehicles with problems" is chosen */
        // every vehicle is in the file (missing details = empty columns); `blockedCount` only counts vehicles to complete
        excludedFromFile: 0,
        allPassed: blockedCount === 0,
        dealershipProfileComplete: profile.complete,
        profileIssues: profile.missing.map((m) => m.issue),
      },
      fileGeneration: {
        success: !csvGenerationError,
        error: csvGenerationError,
        format: `CarGurus CSV · ${cg.headerRow().length} columns · UTF-8 · comma-separated · RFC 4180 quoting`,
        estimatedSizeBytes: sizeBytes,
        rowsCount: check?.dataRows ?? 0,
        sha256: createHash('sha256').update(payload).digest('hex'),
        header: check?.header || [],
        checks: check?.checks || [],
        warnings: check?.warnings || [],
        preview: payload.split('\n').slice(0, 6).map((l) => (l.length > 600 ? l.slice(0, 600) + '…' : l)),
      },
      sftpStaging: {
        protocol: target.protocol,
        targetHost: target.host,
        targetPort: target.port,
        targetFileName: target.remoteName,
        targetDirectory: target.remoteDir || '(login home folder)',
        remotePath: target.remotePath,
        simulatedPayloadSizeBytes: sizeBytes,
        configured,
        missing,
        warnings: target.warnings,
      },
      flaggedList,
      timestamp: new Date().toISOString(),
    };

    await this.log2(tenantId, 'sftp.dry_run', { submissionId: sub.id, mode: report.mode, status, rows: report.fileGeneration.rowsCount, blockedCount, sizeBytes, sha256: report.fileGeneration.sha256, blockers });
    return report;
  }

  // ───────── Dealership Portal: readiness, automatic staging, live feed ─────────

  async cargurusOn(tenantId: string) {
    const t = await this.tenants.get(tenantId);
    if (!(await this.tenants.features(t)).cargurus) return false;
    const s = await this.prisma.tenantSettings.findUnique({ where: { tenantId }, select: { feedOperation: true } });
    const op = s?.feedOperation;
    if (op && typeof op === 'string') {
      const activePlatforms = op.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
      return activePlatforms.includes('cargurus');
    }
    return true;
  }

  /**
   * Business details › "Where your vehicles are sent": which syndication channels are switched on.
   * A channel counts only when the platform also has its feature on for this dealership.
   * Not set yet = both (the default); "website" = neither. Used by the inventory import to decide which checks apply.
   */
  async channels(tenantId: string): Promise<{ cargurus: boolean; marketplace: boolean; websiteOnly: boolean }> {
    const t = await this.tenants.get(tenantId);
    const f = await this.tenants.features(t);
    const s = await this.prisma.tenantSettings.findUnique({ where: { tenantId }, select: { feedOperation: true } });
    const op = String(s?.feedOperation || '').trim().toLowerCase();
    const list = op ? op.split(',').map((x) => x.trim()).filter(Boolean) : ['cargurus', 'marketplace'];
    const cargurus = !!f.cargurus && list.includes('cargurus');
    const marketplace = !!f.facebook && list.includes('marketplace');
    return { cargurus, marketplace, websiteOnly: !cargurus && !marketplace };
  }

  private async liveSub(tenantId: string) {
    return this.prisma.cargurusSubmission.findFirst({ where: { tenantId, status: 'APPROVED' }, orderBy: { reviewedAt: 'desc' } });
  }

  /** VIN / stock keys and row count of a feed CSV. */
  private feedKeys(csvText: string | null | undefined) {
    const vins = new Set<string>();
    if (!csvText) return { vins, rows: 0 };
    const [h, rows] = cg.parse(csvText);
    const iv = h.indexOf('VIN');
    for (const r of rows) if (iv > -1 && r[iv]) vins.add(r[iv].toUpperCase());
    return { vins, rows: rows.length };
  }

  /** Every vehicle for sale checked against the CarGurus rules: vehicle id → issues ([] = ready). */
  async readiness(tenantId: string) {
    const { records, vehicles } = await this.feeds.cargurusFromInventory(tenantId);
    const map = new Map<string, CgIssue[]>();
    records.forEach((r, i) => map.set(vehicles[i].id, issuesOf(r)));
    return map;
  }

  /** Dealership Portal › CarGurus feed (read only): ready / needs attention / live / last feed sent. */
  async monitor(tenantId: string) {
    if (!(await this.cargurusOn(tenantId))) {
      throw new ForbiddenException({ message: 'CarGurus is not switched on for your dealership. Contact the platform team.', code: 'cargurus_off' });
    }
    const { records, vehicles, meta } = await this.feeds.cargurusFromInventory(tenantId);
    const { site } = await this.feeds.context(tenantId);
    const live = await this.liveSub(tenantId);
    const lk = this.feedKeys(live?.feedCsv);
    const ready: unknown[] = [];
    const attention: unknown[] = [];
    records.forEach((r, i) => {
      const v = vehicles[i];
      const base = {
        id: v.id,
        name: [r.year || '', r.make, r.model, r.trim].join(' ').replace(/\s+/g, ' ').trim(),
        vin: r.vin,
        stock: r.stock,
        price: r.price !== null && r.price !== undefined ? Number(r.price) : (v.price !== null ? Number(v.price) : null),
        mileage: v.mileage,
        photos: v.images.length,
        image: v.images[0] || '',
      };
      const iss = issuesOf(r);
      if (!iss.length) ready.push({ ...base, live: !!r.vin && lk.vins.has(r.vin.toUpperCase()) });
      else attention.push({ ...base, issues: iss });
    });
    const pending = await this.prisma.cargurusSubmission.findFirst({ where: { tenantId, status: 'PENDING' }, orderBy: { createdAt: 'desc' } });
    const pr = cg.profile(meta);
    return {
      ready,
      attention,
      liveCount: lk.rows,
      approved: live ? { at: live.reviewedAt, vehicles: lk.rows, by: live.reviewedBy } : null,
      lastSync: live?.dispatchResult ?? null,
      pending: pending ? { id: pending.id, at: pending.createdAt, vehicles: (pending.summary as { total?: number })?.total ?? 0 } : null,
      dealer: meta,
      dealerWarnings: pr.missing.map((m) => m.issue),
      xmlUrl: `${site}/inventory.xml`,
    };
  }

  /**
   * After every inventory change (add / edit / publish / sold / delete / import), like the old inventory.php:
   *  1. vehicles that are no longer for sale leave the LIVE feed at once (only removing, never adding)
   *  2. when the vehicles for sale changed, they are staged automatically for Platform Admin verification.
   * Never throws: a CarGurus problem must not block saving a vehicle.
   */
  async afterInventoryChange(tenantId: string, by: string) {
    try {
      await this.pruneLive(tenantId);
      if (await this.cargurusOn(tenantId)) await this.autosubmit(tenantId, by);
    } catch (e) {
      this.log.warn(`after inventory change ${tenantId}: ${(e as Error).message}`);
    }
  }

  /** pa_cg_autosubmit */
  async autosubmit(tenantId: string, by: string) {
    const { records, meta } = await this.feeds.cargurusFromInventory(tenantId);
    const last = await this.prisma.cargurusLog.findFirst({ where: { tenantId, event: 'auto.hash' }, orderBy: { createdAt: 'desc' } });
    const lastHash = (last?.detail as { hash?: string } | null)?.hash ?? null;
    if (!records.length) {
      // nothing for sale any more: withdraw the waiting batch
      await this.prisma.cargurusSubmission.updateMany({
        where: { tenantId, status: 'PENDING' },
        data: { status: 'REPLACED', reviewedBy: 'system', reviewNote: 'No vehicles for sale any more.', reviewedAt: new Date() },
      });
      if (lastHash) await this.log2(tenantId, 'auto.hash', { hash: '' });
      return null;
    }
    // every vehicle for sale: adding, editing or deleting a car refreshes the waiting batch
    // only what CarGurus receives (the 26 columns) counts as a change
    const hash = createHash('md5').update(cg.csv(records, meta, false)).digest('hex');
    if (hash === lastHash) return null;
    const res = await this.create(tenantId, records, 'website', 'Website inventory (automatic)', '', by);
    await this.log2(tenantId, 'auto.hash', { hash, id: res.submission.id });
    return res;
  }

  /** pa_cg_prune_live: vehicles deleted, sold, hidden or switched off for CarGurus leave the live CarGurus feed straight away. */
  async pruneLive(tenantId: string) {
    const live = await this.liveSub(tenantId);
    if (!live?.feedCsv) return 0;
    const forSale = await this.prisma.vehicle.findMany({ where: { tenantId, status: 'PUBLISHED' }, select: { vin: true, stockNumber: true } });
    const keys = new Set<string>();
    for (const v of forSale) for (const k of [keyOf(v.vin, ''), keyOf('', v.stockNumber)]) if (k) keys.add(k);
    const [h, rows] = cg.parse(live.feedCsv);
    const iv = h.indexOf('VIN');
    const is = h.indexOf('Stock Number');
    const keep = rows.filter((r) => {
      const kv = keyOf(iv > -1 ? r[iv] : '', '');
      const ks = keyOf('', is > -1 ? r[is] : '');
      return (kv !== '' && keys.has(kv)) || (ks !== '' && keys.has(ks));
    });
    const gone = rows.length - keep.length;
    if (!gone) return 0;
    const feedCsv = [h, ...keep].map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
    await this.prisma.cargurusSubmission.update({ where: { id: live.id }, data: { feedCsv } });
    await this.log2(tenantId, 'live_pruned', { removed: gone, left: keep.length });
    await this.audit.record('cargurus.live_pruned', { tenantId, actor: 'system', detail: { removed: gone, left: keep.length } });
    await this.dispatch(tenantId, 'vehicles removed from inventory'); // tell CarGurus now, not at the next scheduled upload
    return gone;
  }

  // ───────── dealer (file upload — kept for the API, the portal now stages the inventory automatically) ─────────

  template() {
    return cg.vehicleTemplate().join(',') + '\n';
  }

  async upload(tenantId: string, text: string, fileName: string, user: AuthUser) {
    const [headers, rows] = cg.parse(text);
    if (!headers.length) throw new BadRequestException('The file is empty');
    if (rows.length > cg.MAX_ROWS) throw new BadRequestException(`The file has more than ${cg.MAX_ROWS} vehicles`);
    const { map, missing, found } = cg.mapHeaders(headers);
    if (missing.length) {
      throw new BadRequestException({ message: `The file is missing these required columns: ${missing.join(', ')}. Nothing was saved.`, missing, found });
    }
    const records = cg.ingestRows(headers, rows, map);
    // additional columns of the file (not a CarGurus vehicle column, not a dealer column) go to the master CSV
    const used = new Set(Object.values(map));
    const extraCols = headers.map((h, i) => [h, i] as const).filter(([h, i]) => h.trim() && !used.has(i) && !cg.DEALER_COLUMN_NORMS.has(cg.norm(h)));
    if (extraCols.length) for (const r of records) r._extra = Object.fromEntries(extraCols.map(([h, i]) => [h, rows[r._row - 2]?.[i] ?? '']));
    const res = await this.create(tenantId, records, 'upload', fileName.slice(0, 200), text, user.login);
    await this.audit.record('cargurus.upload', { tenantId, actor: user.login, detail: { total: records.length } });
    return { ...res, found };
  }

  async submitInventory(tenantId: string, user: AuthUser) {
    const { records } = await this.feeds.cargurusFromInventory(tenantId);
    if (!records.length) throw new BadRequestException('There are no published vehicles to send');
    const res = await this.create(tenantId, records, 'inventory', 'Website inventory', '', user.login);
    await this.audit.record('cargurus.submit_inventory', { tenantId, actor: user.login, detail: { total: records.length } });
    return res;
  }

  async listForDealer(tenantId: string) {
    const subs = await this.prisma.cargurusSubmission.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' }, take: 50 });
    const live = subs.find((s) => s.status === 'APPROVED');
    return {
      submissions: subs.map((s) => this.summaryOf(s)),
      live: live ? this.summaryOf(live) : null,
      profile: cg.profile(await this.meta(tenantId)),
      columns: cg.columnsInfo(),
    };
  }

  async getForDealer(tenantId: string, id: string) {
    const sub = await this.prisma.cargurusSubmission.findFirst({ where: { id, tenantId } });
    if (!sub) throw new NotFoundException('Submission not found');
    const records = sub.records as unknown as cg.CgRecord[];
    return { submission: this.summaryOf(sub), summary: sub.summary, issues: cg.issueList(records), warnings: cg.warningList(records) };
  }

  // ───────── Platform Admin ─────────

  /** dealerships whose Business details have CarGurus on (and the platform feature) */
  async enabledTenantIds(): Promise<string[]> {
    const tenants = await this.prisma.tenant.findMany({ select: { id: true } });
    const out: string[] = [];
    for (const t of tenants) if (await this.cargurusOn(t.id).catch(() => false)) out.push(t.id);
    return out;
  }

  private lastStage = 0;

  /**
   * Cars Audit (Platform Admin › CarGurus): only dealerships with CarGurus ON in Business details. Their whole
   * inventory for sale is staged first (a dealership that has just switched CarGurus on appears straight away;
   * unchanged inventory is not staged twice), at most once a minute.
   */
  async listAll(status?: string) {
    const st = (status || '').toUpperCase();
    const on = await this.enabledTenantIds();
    if (Date.now() - this.lastStage > 60_000) {
      this.lastStage = Date.now();
      for (const id of on) await this.autosubmit(id, 'system').catch((e: Error) => this.log.warn(`stage ${id}: ${e.message}`));
    }
    const subs = await this.prisma.cargurusSubmission.findMany({
      where: {
        tenantId: { in: on },
        ...(['PENDING', 'APPROVED', 'REJECTED', 'REPLACED'].includes(st) ? { status: st as never } : { status: { not: 'REPLACED' as never } }),
      },
      orderBy: { createdAt: 'desc' },
      take: 300,
      include: { tenant: { select: { name: true, dealerCode: true } } },
    });
    return subs.map((s) => ({ ...this.summaryOf(s), tenantName: s.tenant.name, dealerCode: s.tenant.dealerCode }));
  }

  private async requireOn(tenantId: string) {
    if (!(await this.cargurusOn(tenantId))) {
      throw new BadRequestException({ message: 'CarGurus is switched off for this dealership in Business details, so its inventory is not sent to CarGurus.', code: 'cargurus_off' });
    }
  }

  async audit_(tenantId: string, id: string) {
    await this.requireOn(tenantId);
    const sub = await this.prisma.cargurusSubmission.findFirst({ where: { id, tenantId }, include: { tenant: { select: { name: true, dealerCode: true } } } });
    if (!sub) throw new NotFoundException('Submission not found');
    const meta = await this.meta(tenantId);
    const records = await this.withDetails(tenantId, sub.records as unknown as cg.CgRecord[]);
    const dealerIssues = cg.dealerIssues(meta);
    const s = await this.prisma.tenantSettings.findUnique({ where: { tenantId } });
    return {
      submission: { ...this.summaryOf(sub), tenantName: sub.tenant.name, dealerCode: sub.tenant.dealerCode },
      summary: cg.audit(records, meta),
      /** exactly the 26 CarGurus columns — the dealer's additional columns are never shown or sent */
      columns: cg.columnsInfo(),
      extraColumns: [] as string[],
      dealer: meta,
      dealerIssues,
      sftpSettings: (() => {
        const t = resolveCargurusTarget(s || {});
        return {
          protocol: t.protocol,
          host: t.host,
          port: t.port,
          username: s?.cargurusFtpUser || '',
          hasPassword: !!s?.cargurusFtpPass,
          remoteDir: t.remoteDir,
          remoteName: t.remoteName,
          remotePath: t.remotePath,
          warnings: t.warnings,
          configured: !!(s?.cargurusFtpUser && s?.cargurusFtpPass),
        };
      })(),
      rows: records.map((r) => ({
        row: r._row,
        valid: cg.recordValid(r),
        values: cg.exportValues(r, meta),
        extra: [] as string[],
        raw: r._raw,
        issues: { ...r._issues, ...dealerIssues },
        warnings: r._warn,
      })),
    };
  }

  async masterCsv(tenantId: string, id: string) {
    const sub = await this.prisma.cargurusSubmission.findFirst({ where: { id, tenantId } });
    if (!sub) throw new NotFoundException('Submission not found');
    // exactly the 26 CarGurus columns (the dealer's additional columns are never included)
    return cg.csv(await this.withDetails(tenantId, sub.records as unknown as cg.CgRecord[]), await this.meta(tenantId), false);
  }

  async approve(tenantId: string, id: string, b: { includeInvalid?: boolean; note?: string }, user: AuthUser) {
    const sub = await this.prisma.cargurusSubmission.findFirst({ where: { id, tenantId } });
    if (!sub) throw new NotFoundException('Submission not found');
    if (sub.status !== 'PENDING') throw new BadRequestException('Only pending uploads can be approved');
    await this.requireOn(tenantId);
    const meta = await this.meta(tenantId);
    const pr = cg.profile(meta);
    if (!pr.complete) throw new BadRequestException({ message: 'The dealership profile is incomplete', missing: pr.missing });
    const records = await this.withDetails(tenantId, sub.records as unknown as cg.CgRecord[]);
    // every vehicle for sale is sent; missing details are empty columns
    const feedCsv = cg.csv(records, meta);
    const sent = records.length;
    await this.prisma.cargurusSubmission.update({
      where: { id },
      data: { status: 'APPROVED', reviewedBy: user.login, reviewNote: cleanMl(b.note, 1000), reviewedAt: new Date(), feedCsv },
    });
    await this.audit.record('cargurus.approve_sync', { tenantId, actor: user.login, detail: { id, vehicles: sent } });
    await this.log2(tenantId, 'approve', { id, by: user.login, vehicles: sent });
    const dispatch = await this.dispatch(tenantId, 'approve');
    return { ok: true, vehicles: sent, dispatch };
  }

  async reject(tenantId: string, id: string, b: { note?: string }, user: AuthUser) {
    const sub = await this.prisma.cargurusSubmission.findFirst({ where: { id, tenantId } });
    if (!sub) throw new NotFoundException('Submission not found');
    if (sub.status !== 'PENDING') throw new BadRequestException('Only pending uploads can be rejected');
    const note = cleanMl(b.note, 2000);
    if (!note) throw new BadRequestException('Tell the dealer what to fix');
    await this.prisma.cargurusSubmission.update({ where: { id }, data: { status: 'REJECTED', reviewedBy: user.login, reviewNote: note, reviewedAt: new Date() } });
    await this.audit.record('cargurus.reject', { tenantId, actor: user.login, detail: { id } });
    await this.log2(tenantId, 'reject', { id, by: user.login, note });
    return { ok: true };
  }

  /** The approved feed that is sent / served to CarGurus. */
  async liveFeed(tenantId: string) {
    // CarGurus switched off in Business details: nothing is served or uploaded
    if (!(await this.cargurusOn(tenantId))) return null;
    const sub = await this.prisma.cargurusSubmission.findFirst({ where: { tenantId, status: 'APPROVED' }, orderBy: { reviewedAt: 'desc' } });
    if (!sub?.feedCsv) return null;
    // feeds approved before these changes: original prices + clean descriptions on the way out (fixLiveCsv)
    const csv = await this.upgradeFeed(tenantId, sub.feedCsv);
    // every vehicle on ONE line (no line breaks inside descriptions — CarGurus' parser rejects them); this is the
    // file of every upload (manual, Re-send, daily job, inventory change), the private CSV link and the dry run
    return csv ? cg.oneLineCsv(this.fixLiveCsv(csv, (sub.records || []) as unknown as cg.CgRecord[], await this.meta(tenantId))) : csv;
  }

  /**
   * An approved feed brought up to the current rules, changing only two columns of each row:
   *  - Price: the vehicle's ORIGINAL listing price. Feeds approved before had the processing fee added: a row whose
   *    price is the batch's fee-added price gets the price the dealer entered (record._raw.price), matched by VIN,
   *    then stock number. `current` (refreshLiveFeed): the vehicles' own prices from the inventory are used instead.
   *  - Dealer comments: the dealership description (cg.commentsFor) built from the row's own columns, the approved
   *    batch's processing fee (else the Default processing fee) and the corrected price.
   * Idempotent: running it on its own output changes nothing. Rows, photos and every other column stay as approved.
   */
  fixLiveCsv(csv: string, approved: cg.CgRecord[], meta: cg.DealerMeta, current?: Map<string, number>): string {
    const [h, rows] = cg.parse(csv);
    if (h.join('|') !== cg.headerRow().join('|')) return csv;
    const col = (name: string) => h.indexOf(name);
    const iVin = col('VIN'), iStock = col('Stock Number'), iPrice = col('Price'), iCom = col('Dealer comments on vehicle');
    // approved row price with the fee added → the price the dealer entered
    const entered = new Map<string, { withFee: number; price: number }>();
    // each vehicle's own processing fee (for the "We have a $… processing fee." sentence)
    const fees = new Map<string, string>();
    for (const r of approved || []) {
      if (!r) continue;
      const fee = r._raw ? String(r._raw.processing_fee ?? '').trim() : '';
      if (fee) {
        const fv = keyOf(r.vin, '');
        const fs = keyOf('', r.stock);
        if (fv) fees.set(fv, fee);
        if (fs && !fees.has(fs)) fees.set(fs, fee);
      }
      const p = cg.originalPrice(r);
      const withFee = Number(r.price) || 0;
      if (!(p > 0) || Math.abs(withFee - p) < 0.005) continue;
      const kv = keyOf(r.vin, '');
      const ks = keyOf('', r.stock);
      if (kv) entered.set(kv, { withFee, price: p });
      if (ks && !entered.has(ks)) entered.set(ks, { withFee, price: p });
    }
    const fmt = (p: number) => (Number.isInteger(p) ? String(p) : p.toFixed(2));
    const cell = (r: string[], name: string) => String(r[col(name)] ?? '');
    const out = rows.map((row) => {
      const r = [...row];
      const kv = keyOf(r[iVin], '');
      const ks = keyOf('', r[iStock]);
      const cur = current ? ((kv && current.get(kv)) || (ks && current.get(ks)) || 0) : 0;
      if (cur > 0) r[iPrice] = fmt(cur);
      else {
        const e = (kv && entered.get(kv)) || (ks && entered.get(ks)) || null;
        if (e && Math.abs((Number(r[iPrice]) || 0) - e.withFee) < 0.005) r[iPrice] = fmt(e.price);
      }
      const pseudo = {
        _row: 0,
        vin: cell(r, 'VIN'),
        make: cell(r, 'Make'),
        model: cell(r, 'Model'),
        year: Number(cell(r, 'Year')) || 0,
        trim: cell(r, 'Trim'),
        price: Number(r[iPrice]) || 0,
        mileage: Number(cell(r, 'Mileage')) || 0,
        images: [],
        ext: cell(r, 'Exterior Color'),
        comments: String(r[iCom] ?? ''),
        stock: cell(r, 'Stock Number'),
        trans: cell(r, 'Transmission Type'),
        options: cell(r, 'Installed Options'),
        engine: cell(r, 'Engine'),
        fuel_type: cell(r, 'Fuel Type'),
        horsepower: cell(r, 'Horsepower'),
        body_style: cell(r, 'Body Style'),
        drivetrain: cell(r, 'Drivetrain'),
        doors: cell(r, 'Doors'),
        _raw: { mileage: cell(r, 'Mileage'), price: String(r[iPrice] ?? ''), processing_fee: (kv && fees.get(kv)) || (ks && fees.get(ks)) || '' },
        _issues: {},
        _warn: {},
      } as cg.CgRecord;
      r[iCom] = cg.commentsFor(pseudo, meta);
      return r;
    });
    return [h, ...out].map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
  }

  /**
   * Rewrites the stored live feed with fixLiveCsv (original prices, clean descriptions) and checks it the way CarGurus
   * reads it. Used once after the update (scripts/cargurus-refresh-live.ts); nothing is uploaded here.
   */
  async refreshLiveFeed(tenantId: string) {
    const sub = await this.liveSub(tenantId);
    if (!sub?.feedCsv) return { tenantId, changed: false, rows: 0, csv: null as string | null, check: null as ReturnType<typeof cg.validateFeedPayload> | null };
    // the vehicles' own prices (Inventory › price, never with the fee) for the rows of vehicles still in the inventory
    const vehicles = await this.prisma.vehicle.findMany({ where: { tenantId }, select: { vin: true, stockNumber: true, price: true } });
    const current = new Map<string, number>();
    for (const v of vehicles) {
      const p = v.price !== null && v.price !== undefined ? Number(v.price) : 0;
      if (!(p > 0)) continue;
      const kv = keyOf(v.vin, '');
      const ks = keyOf('', v.stockNumber);
      if (kv) current.set(kv, p);
      if (ks && !current.has(ks)) current.set(ks, p);
    }
    const upgraded = (await this.upgradeFeed(tenantId, sub.feedCsv)) || sub.feedCsv;
    const csv = cg.oneLineCsv(this.fixLiveCsv(upgraded, (sub.records || []) as unknown as cg.CgRecord[], await this.meta(tenantId), current));
    const changed = csv !== sub.feedCsv;
    if (changed) {
      await this.prisma.cargurusSubmission.update({ where: { id: sub.id }, data: { feedCsv: csv } });
      await this.log2(tenantId, 'live_refreshed', { id: sub.id, rows: cg.parse(csv)[1].length, reason: 'original prices (no processing fee) + clean descriptions' });
    }
    return { tenantId, changed, rows: cg.parse(csv)[1].length, csv, check: cg.validateFeedPayload(csv) };
  }

  /**
   * Vehicles whose saved price still has the processing fee in it (the CSV import used to add the fee to the price):
   * the fee is set on the vehicle AND its description names a dollar amount equal to price − fee (and not the price).
   * apply = true puts price − fee back as the vehicle's price. Used by scripts/cargurus-refresh-live.ts.
   */
  async feeInPrice(tenantId: string, apply = false) {
    const vehicles = await this.prisma.vehicle.findMany({ where: { tenantId }, select: { id: true, vin: true, year: true, make: true, model: true, price: true, extra: true, description: true } });
    const out: { id: string; vin: string; name: string; price: number; fee: number; original: number }[] = [];
    for (const v of vehicles) {
      const price = v.price !== null && v.price !== undefined ? Number(v.price) : 0;
      let ex: unknown = v.extra;
      if (typeof ex === 'string') {
        try {
          ex = JSON.parse(ex);
        } catch {
          ex = null;
        }
      }
      const fee = ex && typeof ex === 'object' && !Array.isArray(ex) ? Number((ex as Record<string, unknown>).processingFee) || 0 : 0;
      if (!(price > 0) || !(fee > 0) || price - fee <= 0) continue;
      const amounts = [...String(v.description || '').matchAll(/\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?/g)].map((m) => Number(m[1].replace(/,/g, '')));
      const original = Math.round((price - fee) * 100) / 100;
      if (!amounts.some((a) => Math.abs(a - original) < 0.5) || amounts.some((a) => Math.abs(a - price) < 0.5)) continue;
      out.push({ id: v.id, vin: v.vin, name: [v.year || '', v.make, v.model].join(' ').trim(), price, fee, original });
    }
    if (apply)
      for (const x of out) {
        await this.prisma.vehicle.update({ where: { id: x.id }, data: { price: x.original } });
        await this.audit.record('vehicle.price_fee_removed', { tenantId, actor: 'system', detail: { id: x.id, from: x.price, to: x.original, fee: x.fee } });
      }
    return out;
  }

  /** one upload at a time per dealership (an inventory change and the daily job must never write the file together) */
  private readonly dispatchLocks = new Map<string, Promise<unknown>>();

  /** Uploads the live feed to the dealer's CarGurus server. Used by Approve, Re-send, inventory removals and the daily job. */
  async dispatch(tenantId: string, trigger: string) {
    const prev = this.dispatchLocks.get(tenantId) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(() => this.dispatchNow(tenantId, trigger));
    this.dispatchLocks.set(tenantId, run);
    try {
      return await run;
    } finally {
      if (this.dispatchLocks.get(tenantId) === run) this.dispatchLocks.delete(tenantId);
    }
  }

  private async dispatchNow(tenantId: string, trigger: string): Promise<Record<string, unknown>> {
    const live = await this.liveSub(tenantId);
    const csv = await this.liveFeed(tenantId);
    if (!live || !csv) return { sent: false, status: 'no_feed', reason: 'No approved feed yet', at: new Date().toISOString(), trigger };
    // last line of defence before the file leaves: refuse to send a file with a vehicle spanning several lines
    const lines = cg.lineCheck(csv);
    if (!lines.ok) {
      const r = { sent: false, status: 'failed', stage: 'validate', reason: `Feed not sent: ${lines.multiLine.length} vehicle(s) span several lines (${lines.lines} lines for ${lines.vehicles} vehicles + header)`, rows: lines.vehicles, at: new Date().toISOString(), trigger };
      await this.log2(tenantId, 'dispatch.failed', r);
      return r;
    }
    const { s, target, configured, missing } = await this.transport(tenantId);
    const rows = Math.max(0, cg.parse(csv)[1].length);
    const bytes = Buffer.byteLength(csv, 'utf8');
    const sha256 = createHash('sha256').update(csv).digest('hex');
    const base = {
      trigger,
      submissionId: live.id,
      protocol: target.protocol,
      host: target.host,
      port: target.port,
      fileName: target.remoteName,
      remotePath: target.remotePath,
      rows,
      bytes,
      sha256,
      warnings: target.warnings,
    };
    const save = async (r: Record<string, unknown>, ok: boolean) => {
      // only the live batch carries the result of the upload (older approved batches keep their own history)
      await this.prisma.cargurusSubmission.update({ where: { id: live.id }, data: ok ? { dispatchedAt: new Date(), dispatchResult: r as never } : { dispatchResult: r as never } });
      await this.log2(tenantId, ok ? 'dispatch.ok' : r.status === 'not_configured' ? 'dispatch.skipped' : 'dispatch.failed', r);
    };

    if (!configured || !s) {
      const r = { ...base, sent: false, status: 'not_configured', reason: `CarGurus SFTP is not set up for this dealership (missing ${missing.join(' and ')}); the approved feed is waiting.`, at: new Date().toISOString() };
      await save(r, false);
      return r;
    }

    const started = Date.now();
    if (target.protocol === 'sftp') {
      try {
        const up = await uploadViaSftp({ host: target.host, port: target.port, username: s.cargurusFtpUser, password: s.cargurusFtpPass, timeout: 20000 }, target.remoteName, csv, target.remoteDir || undefined, 3);
        const r = { ...base, sent: true, status: 'uploaded', at: new Date().toISOString(), bytes: up.bytes, attempts: up.attempts, durationMs: up.durationMs, verified: up.verified, verifyNote: up.verifyNote, hostFingerprint: up.hostFingerprint };
        await save(r, true);
        return r;
      } catch (e) {
        const err = e as SftpError & { attempts?: number };
        const r = { ...base, sent: false, status: 'failed', reason: err.message, stage: err.stage || 'unknown', code: err.code, attempts: err.attempts ?? 1, durationMs: Date.now() - started, error: String(err.stack || err.message).split('\n').slice(0, 6).join('\n'), at: new Date().toISOString() };
        await save(r, false);
        this.log.warn(`dispatch SFTP ${tenantId} ${target.host}:${target.port} failed at ${r.stage}: ${r.reason}`);
        return r;
      }
    }

    const client = new FtpClient(30_000);
    try {
      await client.access({ host: target.host, port: target.port, user: s.cargurusFtpUser, password: s.cargurusFtpPass, secure: s.cargurusFtpSsl });
      if (target.remoteDir) await client.ensureDir(target.remoteDir);
      await client.uploadFrom(Readable.from([Buffer.from(csv, 'utf8')]), target.remoteName);
      let verified = false;
      try {
        verified = (await client.size(target.remoteName)) === bytes;
      } catch {
        /* some servers do not support SIZE */
      }
      const r = { ...base, sent: true, status: 'uploaded', at: new Date().toISOString(), attempts: 1, durationMs: Date.now() - started, verified };
      await save(r, true);
      return r;
    } catch (e) {
      const err = e as Error;
      const r = { ...base, sent: false, status: 'failed', reason: err.message, stage: 'ftp', attempts: 1, durationMs: Date.now() - started, error: String(err.stack || err.message).split('\n').slice(0, 6).join('\n'), at: new Date().toISOString() };
      await save(r, false);
      this.log.warn(`dispatch FTP ${tenantId} failed: ${r.reason}`);
      return r;
    } finally {
      client.close();
    }
  }

  async resend(tenantId: string, user: AuthUser) {
    const r = await this.dispatch(tenantId, 'resend');
    await this.audit.record('cargurus.resend', { tenantId, actor: user.login, detail: r });
    return r;
  }

  logs(tenantId: string) {
    return this.prisma.cargurusLog.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' }, take: 100 });
  }

  // ───────── daily upload job (replaces cron/cargurus-upload.php) ─────────

  onModuleInit() {
    const hour = process.env.CARGURUS_CRON_HOUR;
    if (hour === undefined || hour === '') return;
    this.timer = setInterval(() => void this.tick(Number(hour)), 5 * 60_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick(hour: number) {
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    if (now.getHours() !== hour || this.lastCronDay === day) return;
    this.lastCronDay = day;
    await this.runAll();
  }

  async runAll() {
    if (!(await this.platform.get('feeds', 'cargurusCron', true))) return { skipped: 'paused in Platform settings' };
    const tenants = await this.prisma.tenant.findMany({
      where: { status: 'ACTIVE', settings: { cargurusFtpUser: { not: '' } }, cargurusSubmission: { some: { status: 'APPROVED' } } },
    });
    const results: Record<string, unknown> = {};
    for (const t of tenants) {
      if (!(await this.cargurusOn(t.id))) continue;
      results[t.id] = await this.dispatch(t.id, 'cron');
    }
    return results;
  }
}
