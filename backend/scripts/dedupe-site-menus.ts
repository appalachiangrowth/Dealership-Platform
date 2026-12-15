import 'dotenv/config';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { PrismaPg } from '@prisma/adapter-pg';
import { cleanMenu } from '../src/site-pages/site-pages.service.js';

/**
 * One-time clean-up: removes repeated entries from every saved header menu (Pages & SEO › Header menu), e.g. the same
 * page several times in a row in the menu or inside a dropdown such as "Cars ▾". The first entry of each repeat
 * stays. Menus are cleaned the same way on every save and when the website loads them, so this only tidies what is
 * stored. Safe to run more than once.
 *
 * Usage (backend folder):
 *   npx tsx scripts/dedupe-site-menus.ts            → shows what would change
 *   npx tsx scripts/dedupe-site-menus.ts --apply    → saves the cleaned menus
 */
const count = (items: unknown): number =>
  Array.isArray(items) ? items.reduce((n: number, it: any) => n + 1 + (Array.isArray(it?.children) ? it.children.length : 0), 0) : 0;

async function main() {
  const apply = process.argv.includes('--apply');
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  try {
    const rows = await prisma.siteMenu.findMany({ select: { id: true, tenantId: true, items: true } });
    let changed = 0;
    for (const r of rows) {
      let clean;
      try {
        clean = cleanMenu(r.items);
      } catch (e) {
        console.warn(`! menu ${r.id} (${r.tenantId ?? 'all dealerships'}) skipped: ${(e as Error).message}`);
        continue;
      }
      const before = count(r.items);
      const after = count(clean);
      if (after === before) continue;
      changed++;
      console.log(`${apply ? 'cleaned' : 'would clean'}: ${r.tenantId ?? 'all dealerships'} — ${before} → ${after} entries`);
      if (apply) await prisma.siteMenu.update({ where: { id: r.id }, data: { items: clean as object[], updatedBy: 'dedupe-script' } });
    }
    console.log(`${rows.length} menu(s) checked, ${changed} with repeated entries${apply ? ' cleaned' : ' (run with --apply to save)'}.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
