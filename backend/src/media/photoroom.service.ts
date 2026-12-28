import { Injectable, Logger } from '@nestjs/common';
import { sniffImage } from './media.service.js';

/**
 * PHOTOROOM (photoroom.com): the background of a vehicle photo is replaced on Photoroom's servers. Nothing is computed
 * here: the photo is sent, the finished JPEG comes back.
 *
 * Only for the dealerships below, and only when PHOTOROOM_API_KEY is set. Everyone else: enabled() is false and
 * nothing in the photo flow changes.
 *
 * Settings (backend .env):
 *  PHOTOROOM_API_KEY=…      a key that starts with "sandbox_" is free, but its pictures carry a watermark
 *  PHOTOROOM_MODE=studio    studio = AI showroom + soft shadow (Plus plan) | plain = white background (Basic plan)
 */

/** exact tenant ids: "blue-motors" = Blue Motors (AGS-1001) */
const PHOTOROOM_TENANTS: ReadonlySet<string> = new Set(['blue-motors']);

const TIMEOUT_MS = 20_000;
/** Photoroom's own limit */
const MAX_INPUT_BYTES = 30 * 1024 * 1024;
const STUDIO_PROMPT = 'clean modern automotive dealership showroom studio, neutral light grey floor, soft overhead studio lighting, realistic reflections';

export type PhotoroomMode = 'studio' | 'plain';
export type PhotoroomResult = { ok: true; buffer: Buffer; ext: 'jpeg'; mime: 'image/jpeg'; width?: number; height?: number } | { ok: false; reason: string; /** key, plan, credits or rate limit: the next photo would fail too */ fatal?: boolean };

const apiKey = () => (process.env.PHOTOROOM_API_KEY || '').trim();

@Injectable()
export class PhotoroomService {
  private readonly log = new Logger('Photoroom');

  /** one of the dealerships above (with or without a key) */
  allowed(tenantId: string): boolean {
    return PHOTOROOM_TENANTS.has(tenantId);
  }

  /** the key is set AND this is one of the dealerships above */
  enabled(tenantId: string): boolean {
    return this.allowed(tenantId) && !!apiKey();
  }

  /** a test key: its pictures have a watermark, so they must never go on a website */
  sandbox(): boolean {
    return apiKey().startsWith('sandbox_');
  }

  defaultMode(): PhotoroomMode {
    return (process.env.PHOTOROOM_MODE || '').trim().toLowerCase() === 'plain' ? 'plain' : 'studio';
  }

  /** Never throws: any problem (time-out, no credits, bad answer) comes back as { ok: false, reason }. */
  async replaceBackground(tenantId: string, photo: Buffer, mode: PhotoroomMode = this.defaultMode()): Promise<PhotoroomResult> {
    if (!this.enabled(tenantId)) return { ok: false, reason: 'Photoroom is not switched on for this dealership' };
    if (photo.length > MAX_INPUT_BYTES) return { ok: false, reason: 'The photo is larger than 30 MB' };
    const started = Date.now();
    try {
      const { url, form } = this.request(photo, mode);
      const res = await fetch(url, { method: 'POST', headers: { 'x-api-key': apiKey() }, body: form, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) {
        const detail = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300);
        this.log.warn(`${tenantId}: ${mode} answered ${res.status}: ${detail}`);
        return { ok: false, reason: res.status === 402 ? 'The Photoroom account has no credits left, or its plan does not include this' : `Photoroom answered with an error (${res.status})`, fatal: [401, 402, 403, 429].includes(res.status) };
      }
      const buffer = Buffer.from(await res.arrayBuffer());
      const kind = sniffImage(buffer);
      if (kind?.ext !== 'jpg') {
        this.log.warn(`${tenantId}: ${mode} did not answer with a JPEG (${buffer.length} bytes)`);
        return { ok: false, reason: 'Photoroom did not send a usable picture' };
      }
      this.log.log(`${tenantId}: ${mode} done in ${Date.now() - started} ms`);
      return { ok: true, buffer, ext: 'jpeg', mime: 'image/jpeg', width: kind.width, height: kind.height };
    } catch (e) {
      const timeout = (e as Error).name === 'TimeoutError';
      this.log.warn(`${tenantId}: ${mode} failed: ${timeout ? `no answer in ${TIMEOUT_MS / 1000} s` : (e as Error).message}`);
      return { ok: false, reason: timeout ? 'Photoroom took too long to answer' : 'Photoroom could not be reached' };
    }
  }

  private request(photo: Buffer, mode: PhotoroomMode): { url: string; form: FormData } {
    const file = new Blob([new Uint8Array(photo)], { type: sniffImage(photo)?.mime || 'image/jpeg' });
    const form = new FormData();
    if (mode === 'plain') {
      form.set('image_file', file, 'vehicle.jpg');
      // JPEG has no transparency (and the CarGurus / Facebook feeds need JPEG): white behind the vehicle
      form.set('format', 'jpg');
      form.set('bg_color', '#FFFFFF');
      return { url: 'https://sdk.photoroom.com/v1/segment', form };
    }
    form.set('imageFile', file, 'vehicle.jpg');
    form.set('background.prompt', STUDIO_PROMPT);
    form.set('shadow.mode', 'ai.soft');
    form.set('padding', '0.08');
    // the size of the photo stays the same (Photoroom's default); its default format is PNG
    form.set('export.format', 'jpeg');
    return { url: 'https://image-api.photoroom.com/v2/edit', form };
  }
}
