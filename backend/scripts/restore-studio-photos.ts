import 'dotenv/config';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';

/**
 * Put vehicles' photos back to the originals from before Photo Studio replaced their background.
 *
 * How the originals can be found (see src/media/studio.controller.ts and media.service.ts):
 *  - Photo Studio "Apply" (the modal, "Replace original"): the edited photo is a NEW file whose MediaFile.originalName
 *    is "<original file name>-<background>.jpeg" (e.g. "3f9a…c1-cyclorama.jpeg"). The original file is never deleted,
 *    so it can be put back.
 *  - "Studio background on upload" (the switch under the photos, on by default): only the edited photo is written;
 *    the original upload is NOT kept anywhere on the server. Those slots must be uploaded again from the source.
 *  - Slot 1 (cover) may be a branded copy: TenantSettings.brandMap[<branded url>].src is the photo it was made from,
 *    so that photo is traced instead. After the restore the portal redoes the branding on the restored cover.
 *
 * DRY RUN by default (prints the plan, changes nothing). Run from the backend folder:
 *   npx tsx scripts/restore-studio-photos.ts                      # Peerless: Chevrolet Colorado + Toyota Prius
 *   npx tsx scripts/restore-studio-photos.ts --apply              # write the restored galleries
 * Options:
 *   --domain peerlessautosales1.com   find the dealership by its website domain (default)
 *   --tenant <tenantId>               …or by its id
 *   --vehicle <vehicleId>             restore these vehicles (repeatable) instead of the Colorado / Prius search
 *   --apply                           write the changes (a JSON backup of the old photo lists is saved first)
 */

const BACKGROUNDS = ['showroom', 'cyclorama', 'boutique', 'dark-studio', 'outdoor-lot', 'mountain', 'urban-plaza', 'gray-studio', 'transparent-clean', 'transparent', 'custom'];
const STUDIO_NAME = new RegExp(`^(.+)-(${BACKGROUNDS.join('|')})\\.(jpe?g|png|webp)$`, 'i');
/** the two vehicles in the screenshots (photo count used only to pick one when several match) */
const TARGETS = [
  { make: 'Chevrolet', model: 'Colorado', photos: 20 },
  { make: 'Toyota', model: 'Prius', photos: 17 },
];
const UPLOAD_ROOT = join(process.cwd(), 'uploads');

function args() {
  const a = process.argv.slice(2);
  const out = { domain: 'peerlessautosales1.com', tenant: '', vehicles: [] as string[], apply: false };
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--apply') out.apply = true;
    else if (a[i] === '--domain') out.domain = String(a[++i] || '').toLowerCase().replace(/^www\./, '');
    else if (a[i] === '--tenant') out.tenant = String(a[++i] || '');
    else if (a[i] === '--vehicle') out.vehicles.push(String(a[++i] || ''));
    else throw new Error(`Unknown option ${a[i]}`);
  }
  return out;
}

type Slot = { i: number; url: string; status: 'restore' | 'no-backup' | 'missing-original' | 'link' | 'unknown'; to?: string; note: string };

async function main() {
  const opt = args();
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  try {
    // ---- the dealership
    let tenantId = opt.tenant;
    if (!tenantId) {
      const d = await prisma.tenantDomain.findFirst({ where: { domain: { in: [opt.domain, `www.${opt.domain}`] } } });
      if (!d) throw new Error(`No dealership has the domain ${opt.domain}. Use --tenant <id>.`);
      tenantId = d.tenantId;
    }
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) throw new Error(`Tenant ${tenantId} not found`);
    console.log(`Dealership: ${tenant.name} (${tenant.id})${opt.apply ? '' : '   [DRY RUN — nothing is changed; add --apply to write]'}\n`);

    // ---- the vehicles
    const select = { id: true, year: true, make: true, model: true, trim: true, title: true, vin: true, stockNumber: true, exteriorColor: true, status: true, images: true, updatedAt: true } as const;
    let vehicles: Awaited<ReturnType<typeof prisma.vehicle.findMany<{ select: typeof select }>>> = [];
    if (opt.vehicles.length) {
      vehicles = await prisma.vehicle.findMany({ where: { tenantId, id: { in: opt.vehicles } }, select });
      const missing = opt.vehicles.filter((id) => !vehicles.some((v) => v.id === id));
      if (missing.length) throw new Error(`Not found in this dealership: ${missing.join(', ')}`);
    } else {
      for (const t of TARGETS) {
        const found = await prisma.vehicle.findMany({
          where: { tenantId, make: { equals: t.make, mode: 'insensitive' }, model: { contains: t.model, mode: 'insensitive' }, status: { not: 'SOLD' } },
          select,
          orderBy: { updatedAt: 'desc' },
        });
        const exact = found.filter((v) => v.images.length === t.photos);
        const pick = found.length === 1 ? found : exact.length === 1 ? exact : [];
        if (!pick.length) {
          console.log(`${t.make} ${t.model}: ${found.length ? `${found.length} matches — run again with --vehicle <id> for the right one:` : 'no match'}`);
          for (const v of found) console.log(`   ${v.id}  ${v.year ?? ''} ${v.make} ${v.model} ${v.trim}  ${v.exteriorColor}  VIN ${v.vin || '-'}  stock ${v.stockNumber || '-'}  ${v.images.length} photos  ${v.status}`);
          console.log('');
          continue;
        }
        vehicles.push(pick[0]);
      }
    }
    if (!vehicles.length) return;

    const settings = await prisma.tenantSettings.findUnique({ where: { tenantId } });
    const brandMap = (settings?.brandMap && typeof settings.brandMap === 'object' && !Array.isArray(settings.brandMap) ? settings.brandMap : {}) as Record<string, { src?: string; orig?: string }>;
    const onDisk = (path: string) => existsSync(join(UPLOAD_ROOT, path));

    /** follows "<name>-<background>.jpeg" back to the file it was made from (more than once if a studio photo was re-done) */
    async function trace(url: string): Promise<{ to?: string; studio: boolean; note: string }> {
      let cur = url;
      let studio = false;
      for (let depth = 0; depth < 5; depth++) {
        const mf = await prisma.mediaFile.findFirst({ where: { tenantId, url: cur } });
        if (!mf) return depth ? { to: cur, studio, note: 'original found (no media record for it, but it is a photo URL)' } : { studio: false, note: 'no media record for this photo' };
        const m = STUDIO_NAME.exec(mf.originalName);
        if (!m) {
          if (!depth) return { studio: false, note: `saved as uploaded ("${mf.originalName}", ${mf.width ?? '?'}×${mf.height ?? '?'}, ${mf.createdAt.toISOString().slice(0, 10)})` };
          return onDisk(mf.path) ? { to: cur, studio, note: `original "${mf.originalName}" from ${mf.createdAt.toISOString().slice(0, 10)}` } : { studio, note: `original record ${mf.url} exists but its file is missing on disk` };
        }
        studio = true;
        const stem = m[1];
        const cands = await prisma.mediaFile.findMany({ where: { tenantId, path: { contains: `/${stem}.` }, createdAt: { lte: mf.createdAt } }, orderBy: { createdAt: 'desc' } });
        const src = cands.find((c) => (c.path.split('/').pop() || '').replace(/\.[a-z0-9]+$/i, '') === stem);
        if (!src) return { studio, note: `Photo Studio output (${m[2]}) but the original "${stem}.*" was not found` };
        cur = src.url;
      }
      return { studio, note: 'gave up after 5 Photo Studio generations' };
    }

    const backups: unknown[] = [];
    const backupDir = join(process.cwd(), 'storage', 'photo-restore-backups');
    const backupFile = join(backupDir, `${tenantId}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    for (const v of vehicles) {
      console.log(`=== ${v.year ?? ''} ${v.make} ${v.model} ${v.trim}  (${v.id})  ${v.exteriorColor}  VIN ${v.vin || '-'}  ${v.images.length} photos`);
      const slots: Slot[] = [];
      for (let i = 0; i < v.images.length; i++) {
        const url = v.images[i];
        if (/^https?:\/\//i.test(url)) {
          slots.push({ i, url, status: 'link', note: 'web link, left as it is' });
          continue;
        }
        // the cover may be a branded copy: trace the photo it was branded from
        const brand = i === 0 ? brandMap[url] : undefined;
        const start = brand?.src && brand.src.startsWith('/uploads/') ? brand.src : url;
        const r = await trace(start);
        const branded = start !== url ? ' [cover branding is redone on the restored photo]' : '';
        if (r.to && r.to !== url) slots.push({ i, url, status: 'restore', to: r.to, note: r.note + branded });
        else if (r.studio) slots.push({ i, url, status: 'missing-original', note: r.note });
        else slots.push({ i, url, status: r.note.startsWith('no media') ? 'unknown' : 'no-backup', note: r.note + (start !== url ? ` — branded from ${start}` : '') });
      }
      for (const s of slots) {
        const tag = { restore: 'RESTORE  ', 'no-backup': 'AS UPLOAD', 'missing-original': 'LOST     ', link: 'LINK     ', unknown: 'UNKNOWN  ' }[s.status];
        console.log(`  slot ${String(s.i + 1).padStart(2)}  ${tag}  ${s.url}${s.to ? `\n                      → ${s.to}` : ''}\n                      ${s.note}`);
      }
      const restorable = slots.filter((s) => s.status === 'restore').length;
      const asUploaded = slots.filter((s) => s.status === 'no-backup').map((s) => s.i + 1);
      const lost = slots.filter((s) => s.status === 'missing-original').map((s) => s.i + 1);
      console.log(`  → ${restorable} slot(s) can be restored.`);
      if (asUploaded.length)
        console.log(`    Slots ${asUploaded.join(', ')} are stored exactly as uploaded: either the untouched photo, or a photo edited by "Studio background on upload" (which keeps no original). Re-upload only those that still show a studio background.`);
      if (lost.length) console.log(`    Slots ${lost.join(', ')} are Photo Studio edits whose original file is gone: re-upload them.`);
      console.log('');

      if (opt.apply && restorable) {
        const seen = new Set<string>();
        const next = slots.map((s) => s.to || s.url).filter((u) => (seen.has(u) ? false : (seen.add(u), true)));
        backups.push({ vehicleId: v.id, title: `${v.year ?? ''} ${v.make} ${v.model}`, before: v.images, after: next, at: new Date().toISOString() });
        await mkdir(backupDir, { recursive: true });
        await writeFile(backupFile, JSON.stringify(backups, null, 2)); // saved BEFORE the vehicle is changed
        // compare-and-set: only if nobody changed the photos since they were read
        const res = await prisma.vehicle.updateMany({ where: { id: v.id, tenantId, updatedAt: v.updatedAt }, data: { images: next } });
        console.log(res.count ? `  ✓ photos restored on ${v.id}\n` : `  ✗ ${v.id} changed while this ran — nothing written, run again\n`);
      }
    }

    if (backups.length) {
      console.log(`Backup of the previous photo lists: ${backupFile}`);
      console.log('Next: open each vehicle in the dealer portal and click Save once, so the website, CarGurus and Facebook feeds pick up the restored photos and the cover branding is redone.');
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error((e as Error).message || e);
  process.exit(1);
});
