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
 * One-time update of the LIVE CarGurus feed (the approved CSV, e.g. Peerless Auto Sales' 54 vehicles) to the new rules:
 *   - Price = the vehicle's original listing price: its price in Inventory (feeds approved before had the processing
 *     fee added). Vehicles no longer in the inventory get the price entered in the approved batch.
 *   - Dealer comments = the dealership description format:
 *       "2014 TOYOTA COROLLA LE PLUS <notes> Come check it out before it's gone. We have a $199 processing fee."
 *       (blank line) "197k miles White $6500 2T1BURHE3EC110183"  (price = original price, never with the fee)
 * Only those two columns change; vehicles, photos and every other column stay exactly as approved.
 * The new feed is saved in the database (the file CarGurus downloads / receives from now on), written to
 * storage/cargurus/<dealer>-cargurus-<date>.csv, and checked the way CarGurus reads it.
 *
 * Run from the backend folder AFTER deploying the update (npm run build):
 *   npx tsx scripts/cargurus-refresh-live.ts                    # every dealership with an approved feed
 *   npx tsx scripts/cargurus-refresh-live.ts --tenant <id>      # one dealership
 *   npx tsx scripts/cargurus-refresh-live.ts --send             # …and upload it to CarGurus right away (SFTP)
 *   npx tsx scripts/cargurus-refresh-live.ts --fix-fee-in-price # also correct vehicles whose saved price has the fee in it
 *
 * Vehicles imported from a CSV before this update may have the fee inside their saved price (the import added it).
 * The script lists those it can prove (the description names price − fee, e.g. "$5850" for a $6,049 price with a $199
 * fee); --fix-fee-in-price puts their original price back in Inventory before the feed is rebuilt.
 * Without --send the corrected file goes out with the next upload (daily job, Re-send, or an inventory change).
 */
function args() {
  const a = process.argv.slice(2);
  const out = { tenant: '', send: false, fixFee: false };
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--send') out.send = true;
    else if (a[i] === '--fix-fee-in-price') out.fixFee = true;
    else if (a[i] === '--tenant') out.tenant = String(a[++i] || '');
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
  try {
    const subs = await prisma.cargurusSubmission.findMany({
      where: { status: 'APPROVED', ...(opt.tenant ? { tenantId: opt.tenant } : {}) },
      select: { tenantId: true },
      distinct: ['tenantId'],
    });
    if (!subs.length) console.log('No approved CarGurus feed found.');
    const dir = join(process.cwd(), 'storage', 'cargurus');
    await mkdir(dir, { recursive: true });
    const day = new Date().toISOString().slice(0, 10);
    for (const { tenantId } of subs) {
      const sus = await cargurus.feeInPrice(tenantId, opt.fixFee);
      if (sus.length) {
        console.log(`\n${tenantId}: ${sus.length} vehicle(s) with the processing fee inside the saved price${opt.fixFee ? ' — CORRECTED' : ' (run with --fix-fee-in-price to correct)'}:`);
        for (const x of sus) console.log(`   ${x.vin || x.id}  ${x.name}: $${x.price} = $${x.original} + $${x.fee} fee → $${x.original}`);
      }
      const r = await cargurus.refreshLiveFeed(tenantId);
      if (!r.csv) {
        console.log(`${tenantId}: no live feed`);
        continue;
      }
      const file = join(dir, `${tenantId}-cargurus-${day}.csv`);
      await writeFile(file, r.csv, 'utf8');
      const [h, rows] = cg.parse(r.csv);
      const priced = rows.filter((x) => Number(x[h.indexOf('Price')]) > 0).length;
      console.log(`\n${tenantId}: ${r.rows} vehicles · ${r.changed ? 'UPDATED in the database' : 'already up to date'} · saved ${file}`);
      console.log(`  prices: ${priced} with a price (original price, no processing fee) · comments: dealership description format on ${rows.length} rows`);
      console.log(`  CarGurus check: ${r.check!.errors.length ? 'ERRORS ' + r.check!.errors.join(' | ') : 'OK'}${r.check!.warnings.length ? ` · warnings: ${r.check!.warnings.length}` : ''}`);
      for (const w of r.check!.warnings) console.log(`   - ${w}`);
      if (opt.send) {
        const d = await cargurus.dispatch(tenantId, 'refresh (original prices + clean descriptions)');
        console.log(`  upload: ${d.status}${d.reason ? ' - ' + d.reason : ''}`);
      }
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
