import 'dotenv/config';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { AuditService } from '../src/audit/audit.service.js';
import { PlatformSettingsService } from '../src/platform-settings/platform-settings.service.js';
import { TenantsService } from '../src/tenants/tenants.service.js';
import { FeedsService } from '../src/feeds/feeds.service.js';
import { CargurusService } from '../src/cargurus/cargurus.service.js';
import * as cg from '../src/cargurus/ingestion.js';

/**
 * Rebuilds the CarGurus CSV exactly as it is uploaded (CargurusService.liveFeed — the same file the SFTP job,
 * Re-send, the private CSV link and the dry run use), saves it, and proves every vehicle is on ONE line:
 * lines = header + vehicles, no line break inside any value, no \r. Nothing in the database changes.
 *
 * Run from the backend folder after deploying (npm run build):
 *   npx tsx scripts/cargurus-feed-check.ts --tenant peerless
 *   npx tsx scripts/cargurus-feed-check.ts --tenant peerless --vin 1GBHC44KX9F179272 --vin 5TETU62N09Z632961
 *   npx tsx scripts/cargurus-feed-check.ts --tenant peerless --send      # …then upload the clean file to CarGurus
 *   npx tsx scripts/cargurus-feed-check.ts                               # every dealership with an approved feed
 * --tenant takes the dealership id (slug) or part of its name ("Peerless").
 * The file is written to storage/cargurus/<dealer>-cargurus-oneline-<date>.csv. --send only uploads a file that passed.
 */
function args() {
  const a = process.argv.slice(2);
  const out = { tenant: '', send: false, vins: [] as string[] };
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--send') out.send = true;
    else if (a[i] === '--tenant') out.tenant = String(a[++i] || '');
    else if (a[i] === '--vin') out.vins.push(String(a[++i] || '').toUpperCase());
    else throw new Error(`Unknown option ${a[i]}`);
  }
  return out;
}

async function main() {
  const opt = args();
  const prisma = new PrismaService();
  const audit = new AuditService(prisma);
  const platform = new PlatformSettingsService(prisma);
  const tenants = new TenantsService(prisma, platform, audit);
  const feeds = new FeedsService(prisma, tenants);
  const cargurus = new CargurusService(prisma, audit, feeds, tenants, platform);
  let failed = 0;
  try {
    let ids: string[];
    if (opt.tenant) {
      const t = await prisma.tenant.findMany({
        where: { OR: [{ id: opt.tenant }, { name: { contains: opt.tenant, mode: 'insensitive' } }] },
        select: { id: true, name: true },
      });
      if (!t.length) throw new Error(`No dealership matches "${opt.tenant}"`);
      ids = t.map((x) => x.id);
    } else {
      const subs = await prisma.cargurusSubmission.findMany({ where: { status: 'APPROVED' }, select: { tenantId: true }, distinct: ['tenantId'] });
      ids = subs.map((s) => s.tenantId);
    }
    const dir = join(process.cwd(), 'storage', 'cargurus');
    await mkdir(dir, { recursive: true });
    const day = new Date().toISOString().slice(0, 10);

    for (const tenantId of ids) {
      const csv = await cargurus.liveFeed(tenantId);
      if (!csv) {
        console.log(`\n${tenantId}: no approved CarGurus feed (or CarGurus is switched off)`);
        continue;
      }
      const file = join(dir, `${tenantId}-cargurus-oneline-${day}.csv`);
      await writeFile(file, csv, 'utf8');
      const lc = cg.lineCheck(csv);
      const check = cg.validateFeedPayload(csv);
      console.log(`\n${tenantId}: ${file}`);
      console.log(`  vehicles: ${lc.vehicles} · physical lines: ${lc.lines} · expected (header + vehicles): ${lc.expectedLines}`);
      console.log(`  values with line breaks: ${lc.multiLine.length}${lc.multiLine.length ? ' → ' + lc.multiLine.slice(0, 10).join(', ') : ''} · \\r characters: ${lc.carriageReturns}`);
      console.log(`  one line per vehicle: ${lc.ok ? 'PASS' : 'FAIL'} · CarGurus checks: ${check.errors.length ? 'FAIL — ' + check.errors.join(' | ') : 'PASS'}`);
      if (!lc.ok) failed++;

      // the vehicles to inspect: their full line, as CarGurus reads it
      const lines = csv.split('\n');
      for (const vin of opt.vins) {
        const hit = lines.filter((l) => l.toUpperCase().includes(vin));
        console.log(`\n  VIN ${vin}: ${hit.length === 1 ? 'on exactly 1 line' : hit.length ? `on ${hit.length} lines` : 'not in this feed'}`);
        for (const l of hit) console.log('  ' + l);
      }

      if (opt.send) {
        if (!lc.ok) {
          console.log('  NOT sent: the file did not pass the one-line check.');
          continue;
        }
        const r = await cargurus.dispatch(tenantId, 'oneline-resend');
        console.log(`  upload: ${r.status}${r.reason ? ' — ' + r.reason : ''}`);
      }
    }
  } finally {
    await prisma.$disconnect();
  }
  if (failed) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
