import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { mkdir, readFile, writeFile } from 'fs/promises';
import { join } from 'path';
import { aiAllowed, aiConfig, claudeCall, claudeText, extractJson, oaiCall } from '../ai/ai.provider.js';
import { VehiclePhotoEnhancerService } from './photo-enhancer.service.js';
import type { VehicleBox } from './own-studio.service.js';

/**
 * EXTERIOR OR NOT: the AI already set up for this server (ai.provider.ts, Gemini by default) looks at small copies of
 * the photos. Several photos go in one request, and the answer is kept per photo (by its bytes, in memory and in
 * storage/ai-cache/photos, which is git-ignored), so no photo is paid for twice. Anything the AI is not sure of counts as
 * non_exterior. An open door photographed from outside, with the ground around it, counts as exterior (view open_door).
 */
export type PhotoKind = { type: 'exterior' | 'non_exterior'; view: string; box: VehicleBox | null; others?: VehicleBox[] };

const VERSION = 'v5'; // change it with the prompt: old answers are not used anymore
const DIR = join(process.cwd(), 'storage', 'ai-cache', 'photos');
/** an open door needs at least this much ground in the picture, in % (seats seen through a door opening have almost none) */
const DOOR_GROUND = 10;
const PER_REQUEST = 8;
const PARALLEL = 3;
const MAX_PER_HOUR = 200; // requests per dealership
const MEM_MAX = 3000;

const VIEWS = ['exterior', 'open_door', 'interior', 'dashboard', 'seats', 'steering_wheel', 'odometer', 'engine', 'trunk', 'wheel', 'door_panel', 'sticker', 'detail', 'other'];
const PROMPT = `You sort the photos of a used-car listing. For EACH numbered photo decide what it mainly shows.

"exterior": the vehicle seen from OUTSIDE, with its body as the subject: front, rear, side or 3/4 view, all of it or at least about half of it in the picture. An open door, hood or tailgate does not matter as long as the whole vehicle is the subject.
"open_door": an OPEN DOOR of the vehicle photographed from outside: the opened door itself, with its inner side (armrest, handle, pocket), is the MAIN subject, it swings out over the ground, and a large area of the ground or parking lot OUTSIDE the vehicle is visible beside and below it. A part of a seat or the floor mat may be visible at the side.
NOT open_door: a view through the door opening into the cabin, where a seat, the footwell or the dashboard fills most of the picture. That is "seats" or "interior", even when the door frame, the sill, the edge of a door or the inner side of the door on the OTHER side of the car is visible.
Every other photo is neither of the two:
"interior", "dashboard", "seats" (also when they are photographed through a door opening), "steering_wheel", "odometer" (gauges, screen, radio), "engine" (engine bay under an open hood, also when some fender is visible), "trunk" (open trunk, cargo area or truck bed), "wheel" (close-up of a wheel or tire), "door_panel" (close-up of a door's inner side without the ground outside), "sticker" (VIN plate, window sticker, papers), "detail" (close-up of a badge, light, scratch or other part), "other" (no vehicle, a logo, a screenshot).
If you are not sure that it is an exterior or open_door photo, do not call it that.

For "exterior" photos (not for open_door) also give "box": [ymin, xmin, ymax, xmax] around the ONE vehicle that is for sale (the main one, not cars parked behind it), tight, with mirrors, wheels and antenna inside, in 0-1000 of the picture's height and width.
For "exterior" photos also give "others": the OTHER vehicles that touch the main vehicle's outline in the picture, or that are partly hidden behind it (a roof or hood showing above its bed, hood or trunk, a car right beside it). One box each, in the same form, around ONLY the part of that other vehicle that is visible: the box ends where the main vehicle begins. Look carefully in dark photos, where both have almost the same color. A sign, a shop window or another part of a building seen directly above the main vehicle's cab, bed or hood belongs to "others" too. Parts of the main vehicle itself (mirrors, bed cap, roof rack, spoiler, load) are never "others". Leave out vehicles that stand clear of it. [] when there are none.
For "open_door" photos also give "ground": how much of the whole picture is ground or pavement outside the vehicle, in percent (0-100). Only count what you really see.

Reply with ONLY this JSON: {"photos":[{"n":1,"view":"exterior","box":[120,80,910,960],"others":[[150,20,240,190]]},{"n":2,"view":"dashboard"},{"n":3,"view":"open_door","ground":30}]}`;

@Injectable()
export class PhotoClassifierService {
  private readonly log = new Logger('PhotoClassifier');
  private readonly mem = new Map<string, PhotoKind>();

  constructor(private readonly enhancer: VehiclePhotoEnhancerService) {}

  /** one answer per photo, in the same order; null = could not be checked (reason in error). Never throws. */
  async classify(tenantId: string, photos: (Buffer | null)[]): Promise<{ kinds: (PhotoKind | null)[]; error: string }> {
    const kinds: (PhotoKind | null)[] = photos.map(() => null);
    let error = '';
    const ask: { i: number; key: string; photo: Buffer }[] = [];
    for (let i = 0; i < photos.length; i++) {
      const photo = photos[i];
      if (!photo) {
        error ||= 'a photo could not be read';
        continue;
      }
      const key = createHash('sha256').update(VERSION).update(photo).digest('hex');
      kinds[i] = await this.known(key);
      if (!kinds[i]) ask.push({ i, key, photo });
    }
    const groups: (typeof ask)[] = [];
    for (let k = 0; k < ask.length; k += PER_REQUEST) groups.push(ask.slice(k, k + PER_REQUEST));
    let next = 0;
    const worker = async () => {
      while (next < groups.length) {
        const g = groups[next++];
        try {
          const got = await this.request(tenantId, g.map((x) => x.photo));
          for (let k = 0; k < g.length; k++) {
            const kind = got[k];
            if (!kind) error ||= 'the AI left out a photo';
            else {
              kinds[g[k].i] = kind;
              await this.remember(g[k].key, kind);
            }
          }
        } catch (e) {
          error ||= (e as Error).message;
          this.log.warn(`${tenantId}: ${g.length} photos not checked: ${(e as Error).message}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, groups.length) }, worker));
    return { kinds, error: kinds.every(Boolean) ? '' : error };
  }

  private async request(tenantId: string, photos: Buffer[]): Promise<(PhotoKind | null)[]> {
    const c = aiConfig();
    if (!c.key) throw new Error(`AI is not set up yet: add ${c.keyEnv} to the backend .env file`);
    if (!aiAllowed(`${tenantId}|photo-kinds`, MAX_PER_HOUR)) throw new Error('The hourly limit of photo checks has been reached. Try again later');
    const sharp = await this.enhancer.loadSharp();
    if (!sharp) throw new Error('the "sharp" package is not installed on the server');
    const small = await Promise.all(photos.map(async (p) => (await sharp(p, { failOn: 'none' }).rotate().resize(640, 640, { fit: 'inside', withoutEnlargement: true }).removeAlpha().jpeg({ quality: 78 }).toBuffer()).toString('base64')));
    const maxTokens = 200 + 160 * photos.length;
    let text: string;
    if (c.oai) {
      const parts = small.flatMap((data, i) => [
        { type: 'text', text: `Photo ${i + 1}` },
        { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${data}` } },
      ]) as unknown[];
      parts.push({ type: 'text', text: PROMPT });
      text = (await oaiCall([{ role: 'user', content: parts }], maxTokens, true, { deterministic: true, tag: `photo-kinds (${photos.length} photos)` })).text;
    } else {
      const parts = small.flatMap((data, i) => [
        { type: 'text', text: `Photo ${i + 1}` },
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } },
      ]) as unknown[];
      parts.push({ type: 'text', text: PROMPT });
      text = claudeText(await claudeCall({ max_tokens: maxTokens, messages: [{ role: 'user', content: parts }] }));
    }
    return readAnswer(extractJson(text), photos.length);
  }

  private async known(key: string): Promise<PhotoKind | null> {
    const hit = this.mem.get(key);
    if (hit) return hit;
    try {
      const k = JSON.parse(await readFile(join(DIR, `${key}.json`), 'utf8')) as PhotoKind;
      this.keep(key, k);
      return k;
    } catch {
      return null;
    }
  }

  private keep(key: string, k: PhotoKind) {
    this.mem.set(key, k);
    while (this.mem.size > MEM_MAX) this.mem.delete(this.mem.keys().next().value as string);
  }

  private async remember(key: string, k: PhotoKind) {
    this.keep(key, k);
    try {
      await mkdir(DIR, { recursive: true });
      await writeFile(join(DIR, `${key}.json`), JSON.stringify(k), 'utf8');
    } catch {
      /* the copy in memory works until the next restart */
    }
  }
}

/** the AI's JSON → one entry per photo; a view it made up counts as non_exterior, a photo it left out is null */
export function readAnswer(raw: unknown, count: number): (PhotoKind | null)[] {
  const out: (PhotoKind | null)[] = Array.from({ length: count }, () => null);
  const list = (raw as { photos?: unknown })?.photos;
  for (const x of Array.isArray(list) ? (list as { n?: unknown; view?: unknown; box?: unknown; ground?: unknown; others?: unknown }[]) : []) {
    const n = Math.trunc(Number(x?.n));
    if (!(n >= 1 && n <= count)) continue;
    const v = String(x.view ?? '').trim().toLowerCase();
    let view = VIEWS.includes(v) ? v : 'other';
    if (view === 'open_door' && !(Number(x.ground) >= DOOR_GROUND)) view = 'interior';
    out[n - 1] = { type: view === 'exterior' || view === 'open_door' ? 'exterior' : 'non_exterior', view, box: view === 'exterior' ? readBox(x.box) : null, others: view === 'exterior' ? readOthers(x.others) : [] };
  }
  return out;
}

function readOthers(list: unknown): VehicleBox[] {
  return (Array.isArray(list) ? list : []).slice(0, 6).flatMap((b) => readBox(b, 0.015, 0.015) || []);
}

function readBox(b: unknown, minW = 0.15, minH = 0.1): VehicleBox | null {
  if (!Array.isArray(b) || b.length !== 4) return null;
  const [y0, x0, y1, x1] = b.map((v) => Math.max(0, Math.min(1, Number(v) / 1000)));
  return [y0, x0, y1, x1].every(Number.isFinite) && x1 - x0 > minW && y1 - y0 > minH ? { x0, y0, x1, y1 } : null;
}
