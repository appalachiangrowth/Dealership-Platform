import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { mkdir, unlink, writeFile } from 'fs/promises';
import { join, normalize, sep } from 'path';
import { readFile } from 'fs/promises';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { randomHex } from '../common/util.js';
import type { AuthUser } from '../common/auth.types.js';
import { VehiclePhotoEnhancerService } from './photo-enhancer.service.js';
import { JpegError, isoBrand, readyJpeg, toJpeg } from './jpeg.js';
import { downloadPublicImage } from './safe-download.js';

export const UPLOAD_ROOT = join(process.cwd(), 'uploads');

/** Detects the real image type from the first bytes (the file name and browser type are not trusted). */
export function sniffImage(buf: Buffer): { ext: string; mime: string; width?: number; height?: number } | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg', ...jpegSize(buf) };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return { ext: 'png', mime: 'image/png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf.subarray(0, 6).toString('ascii') === 'GIF87a' || buf.subarray(0, 6).toString('ascii') === 'GIF89a')
    return { ext: 'gif', mime: 'image/gif', width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
  // formats browsers / feeds do not all show: accepted, but always stored as JPEG
  const brand = isoBrand(buf);
  if (brand === 'avif' || brand === 'avis') return { ext: 'avif', mime: 'image/avif' };
  if (brand) return { ext: 'heic', mime: 'image/heic' };
  if (buf[0] === 0x42 && buf[1] === 0x4d) return { ext: 'bmp', mime: 'image/bmp' };
  if ((buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a) || (buf[0] === 0x4d && buf[1] === 0x4d && buf[3] === 0x2a)) return { ext: 'tiff', mime: 'image/tiff' };
  return null;
}

/** what the website / logo folder keeps as it is (transparent logos stay PNG); everything else becomes JPEG */
const KEEP_IN_SITE = ['jpg', 'png', 'gif', 'webp'];
/** favicons (folder "favicon") may also be .ico or .svg files */
const KEEP_AS_FAVICON = [...KEEP_IN_SITE, 'ico', 'svg'];
const FAVICON_MAX = 1024 * 1024;

/** upload size limit per dealer (Business settings), kept for a minute: a batch of 20 photos asks the database once */
const LIMIT_TTL = 60_000;

/**
 * .ico and .svg, accepted only as favicons. An SVG must be a plain drawing: no scripts, event handlers, external
 * links or embedded documents (the /uploads/ folder is also served with "Content-Security-Policy: default-src 'none'").
 */
export function sniffFavicon(buf: Buffer): { ext: string; mime: string; width?: number; height?: number } | null {
  if (buf.length >= 6 && buf[0] === 0 && buf[1] === 0 && buf[2] === 1 && buf[3] === 0 && buf.readUInt16LE(4) > 0) {
    return { ext: 'ico', mime: 'image/x-icon', width: buf[6] || 256, height: buf[7] || 256 };
  }
  const head = buf.subarray(0, 2048).toString('utf8').replace(/^\uFEFF/, '').trimStart();
  if (!/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head)) return null;
  const text = buf.toString('utf8');
  if (/<script|<foreignObject|<iframe|<embed|<object|<!ENTITY|\bon[a-z]+\s*=|javascript:|data:text\/html|(?:xlink:)?href\s*=\s*["']\s*(?!#)/i.test(text)) {
    throw new BadRequestException('This SVG contains scripts or links. Please upload a plain SVG drawing, a PNG or an ICO file.');
  }
  return { ext: 'svg', mime: 'image/svg+xml' };
}

function jpegSize(buf: Buffer): { width?: number; height?: number } {
  let i = 2;
  while (i < buf.length - 9) {
    if (buf[i] !== 0xff) return {};
    const marker = buf[i + 1];
    const len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return {};
}

@Injectable()
export class MediaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly enhancer: VehiclePhotoEnhancerService,
  ) {}

  private limits = new Map<string, { mb: number; at: number }>();
  private async maxUploadMb(tenantId: string) {
    const hit = this.limits.get(tenantId);
    if (hit && Date.now() - hit.at < LIMIT_TTL) return hit.mb;
    const s = await this.prisma.tenantSettings.findUnique({ where: { tenantId }, select: { maxUploadMb: true } });
    const mb = s?.maxUploadMb || 12;
    if (this.limits.size > 2000) this.limits.clear();
    this.limits.set(tenantId, { mb, at: Date.now() });
    return mb;
  }

  /**
   * Saves one photo. opts.enhance (vehicle photos with "Auto White Studio Background" on): the vehicle is put on a
   * white studio background first; when that is not possible the original photo is saved exactly as before.
   * The answer carries enhanced (true / false) and, when it was asked for but not done, enhanceNote (why).
   *
   * JPEG: every vehicle photo (any folder except 'site') is converted to a .jpeg file — EXIF rotation applied,
   * transparency flattened on white, quality 90 (see jpeg.ts) — whether the white background is on or off.
   * Fast path: a JPEG that is already small and clean (< 500 KB, ≤ 1600 px, no Exif / GPS block — what the portals
   * send after resizing in the browser) is stored as it is, without decoding and re-encoding it (readyJpeg in jpeg.ts).
   * WebP, PNG, HEIC, … and bigger JPEGs are converted as before (CarGurus / Facebook feeds expect .jpeg files).
   * Saving a photo has no other side effects (no feed or website rebuild): those run when the vehicle is saved.
   * Logo / website images ('site') keep JPG / PNG / GIF / WebP as they are; other formats there become JPEG too.
   */
  async save(
    tenantId: string,
    file: { buffer: Buffer; originalname: string; size: number },
    user: AuthUser,
    folder = '',
    opts: { enhance?: boolean; priority?: 'high' | 'low'; skipSizeCheck?: boolean; background?: string; custom?: Buffer | null } = {},
  ) {
    if (!file?.buffer?.length) throw new BadRequestException('No file received');
    if (!opts.skipSizeCheck) {
      const maxMb = await this.maxUploadMb(tenantId);
      if (file.size > maxMb * 1024 * 1024) throw new BadRequestException(`The photo is larger than ${maxMb} MB`);
    }
    const favicon = folder === 'favicon';
    if (favicon && file.size > FAVICON_MAX) throw new BadRequestException('A favicon must be smaller than 1 MB (32 × 32 or 64 × 64 pixels is enough).');
    let kind = (favicon ? sniffFavicon(file.buffer) : null) ?? sniffImage(file.buffer);
    if (!kind) {
      throw new BadRequestException(favicon ? 'A favicon must be an ICO, PNG, SVG, WebP, JPG or GIF file' : 'Only photos can be uploaded (JPG, PNG, WebP, AVIF, HEIC, GIF or BMP)');
    }
    let buffer = file.buffer;
    let enhanced = false;
    let enhanceNote = '';
    // favicons are stored with the logo and website images
    const site = folder === 'site' || favicon;
    if (favicon) folder = 'site';
    if (!site || !(favicon ? KEEP_AS_FAVICON : KEEP_IN_SITE).includes(kind.ext)) {
      let jpg: Awaited<ReturnType<typeof toJpeg>>;
      const ready = !site && kind.ext === 'jpg' ? readyJpeg(buffer) : null;
      try {
        jpg = ready ? { buffer, ...ready } : await toJpeg(buffer);
      } catch (e) {
        throw new BadRequestException(e instanceof JpegError ? `The photo could not be converted: ${e.message}` : 'The photo could not be converted to JPEG');
      }
      if (jpg) {
        buffer = jpg.buffer;
        kind = { ext: 'jpeg', mime: 'image/jpeg', width: jpg.width, height: jpg.height };
      } else if (!KEEP_IN_SITE.includes(kind.ext)) {
        // sharp missing on the server: only formats every browser shows may be stored unconverted
        throw new BadRequestException('This photo format needs the image converter on the server (npm install in backend/)');
      }
    }
    if (opts.enhance && !site) {
      // the white studio background works on the JPEG (so HEIC / AVIF / transparent PNG work too)
      const r = await this.enhancer.enhance(buffer, { priority: opts.priority ?? 'high', background: opts.background, custom: opts.custom });
      if (r.enhanced) {
        buffer = r.buffer;
        kind = { ext: r.ext, mime: r.mime, width: r.width, height: r.height };
        enhanced = true;
      } else enhanceNote = r.reason;
    }
    const m = await this.store(tenantId, buffer, kind, file.originalname, user, folder === 'site');
    return opts.enhance ? { ...m, enhanced, ...(enhanceNote ? { enhanceNote } : {}) } : m;
  }

  /** writes a finished file to the dealer's photos (uploads/<dealer>/[site/]<year>/<month>/) and records it */
  async store(tenantId: string, buffer: Buffer, kind: { ext: string; mime: string; width?: number; height?: number }, originalName: string, user: AuthUser, site = false) {
    const d = new Date();
    const sub = [tenantId, site ? 'site' : '', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0')].filter(Boolean).join('/');
    const name = `${randomHex(8)}.${kind.ext}`;
    await mkdir(join(UPLOAD_ROOT, sub), { recursive: true });
    await writeFile(join(UPLOAD_ROOT, sub, name), buffer);
    const rel = `${sub}/${name}`;
    return this.prisma.mediaFile.create({
      data: {
        tenantId,
        url: `/uploads/${rel}`,
        path: rel,
        mime: kind.mime,
        size: buffer.length,
        width: kind.width ?? null,
        height: kind.height ?? null,
        originalName: (originalName || '').slice(0, 200),
        uploadedBy: user.login,
      },
    });
  }

  /**
   * The bytes of a photo the dealer points at: one of their own uploads ("/uploads/<dealer>/…" or a full link to it,
   * read from disk) or a public web link (downloaded, ≤ 15 MB). Other dealers' files are never read.
   */
  async readSource(tenantId: string, src: string): Promise<Buffer> {
    const s = String(src || '').trim();
    const mark = `/uploads/${tenantId}/`;
    const at = s.indexOf(mark);
    if (at >= 0) {
      const rel = decodeURIComponent(s.slice(at + '/uploads/'.length).split(/[?#]/)[0]);
      const full = normalize(join(UPLOAD_ROOT, rel));
      if (!full.startsWith(normalize(join(UPLOAD_ROOT, tenantId)) + sep)) throw new BadRequestException('That photo is not one of yours');
      try {
        return await readFile(full);
      } catch {
        throw new NotFoundException('The photo file was not found');
      }
    }
    if (/^https?:\/\//i.test(s)) {
      try {
        return await downloadPublicImage(s);
      } catch (e) {
        throw new BadRequestException(`The photo could not be downloaded: ${(e as Error).message}`);
      }
    }
    throw new BadRequestException('Choose a photo first');
  }

  /**
   * A photo from a web link (pasted link, import): downloaded (public internet only, ≤ 15 MB) and saved like an
   * upload — so it becomes one of the dealer's own .jpeg files.
   */
  async saveFromUrl(tenantId: string, url: string, user: AuthUser, opts: { enhance?: boolean; priority?: 'high' | 'low'; background?: string } = {}) {
    let buf: Buffer;
    try {
      buf = await downloadPublicImage(String(url || '').trim());
    } catch (e) {
      throw new BadRequestException(`The photo could not be downloaded: ${(e as Error).message}`);
    }
    const name = (String(url).split(/[?#]/)[0].split('/').pop() || 'photo').slice(0, 150);
    return this.save(tenantId, { buffer: buf, originalname: name, size: buf.length }, user, '', { ...opts, skipSizeCheck: true });
  }

  list(tenantId: string) {
    return this.prisma.mediaFile.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' }, take: 500 });
  }

  async remove(tenantId: string, id: string, user: AuthUser) {
    const m = await this.prisma.mediaFile.findFirst({ where: { id, tenantId } });
    if (!m) throw new NotFoundException('File not found');
    await this.prisma.mediaFile.delete({ where: { id } });
    await unlink(join(UPLOAD_ROOT, m.path)).catch(() => undefined);
    await this.audit.record('media.delete', { tenantId, actor: user.login, detail: { url: m.url } });
    return { ok: true };
  }
}
