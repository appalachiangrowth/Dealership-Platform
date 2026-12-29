import { Injectable, Logger } from '@nestjs/common';
import { spawn } from 'child_process';
import { existsSync } from 'fs';
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { createInterface } from 'readline';
import { VehiclePhotoEnhancerService } from './photo-enhancer.service.js';

/**
 * THE FINE CUT-OUT: BiRefNet-lite (MIT), much newer than ISNet: round tyres, clean roof lines, and it mostly leaves out
 * cars parked behind by itself. Runs in its own process (scripts/cutout-worker.mjs). Used by Our Studio.
 *
 * models/birefnet-lite.onnx (224 MB) and models/birefnet-lite-graph.onnx come from `npm run photo-model`. The second file
 * (in the repo under assets/photo-models) is the same network with its deformable convolutions written in another way: the
 * result is the same, but it needs ~2.5 GB instead of more than 8. It reads its weights out of the first file.
 */
const GRAPH = join(process.cwd(), 'models', 'birefnet-lite-graph.onnx');
const WEIGHTS = join(process.cwd(), 'models', 'birefnet-lite.onnx');
const WORKER = join(process.cwd(), 'scripts', 'cutout-worker.mjs');
const SIDE = 1024;
const NEEDS_MB = 3000;
const START_MS = 40_000;
const RUN_MS = 60_000;

export type FineCutout = { mask(rgb: Buffer, w: number, h: number): Promise<Buffer>; close(): Promise<void> };

@Injectable()
export class FineCutoutService {
  private readonly log = new Logger('FineCutout');

  constructor(private readonly enhancer: VehiclePhotoEnhancerService) {}

  /** null = not on this server, or not enough free memory now. Always close() it. */
  async open(): Promise<FineCutout | null> {
    if (![GRAPH, WEIGHTS, WORKER].every((f) => existsSync(f))) {
      this.log.warn('the BiRefNet model is not downloaded (run: npm run photo-model): the older, less exact cut-out is used');
      return null;
    }
    const free = await freeMb();
    if (free < NEEDS_MB) {
      this.log.warn(`only ${free} MB of memory free, ${NEEDS_MB} needed: the older, less exact cut-out is used`);
      return null;
    }
    const sharp = await this.enhancer.loadSharp();
    if (!sharp) return null;
    const dir = await mkdtemp(join(tmpdir(), 'cutout-'));
    // no secrets of the API in there: only what node needs
    const child = spawn(process.execPath, [WORKER, GRAPH, String(this.enhancer.threads), dir], { env: { PATH: process.env.PATH, HOME: process.env.HOME, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH }, stdio: ['pipe', 'pipe', 'ignore'] });
    child.stdin.on('error', () => undefined); // it may be gone already
    const lines: string[] = [];
    let gone = '';
    let wake: () => void = () => undefined;
    createInterface({ input: child.stdout }).on('line', (l) => {
      lines.push(l);
      wake();
    });
    const end = (why: string) => {
      gone ||= why;
      wake();
    };
    child.on('error', (e) => end(e.message));
    child.on('exit', (code, signal) => end(signal === 'SIGKILL' ? 'ended by the system (out of memory)' : `ended (${code ?? signal})`));
    const answer = async (ms: number): Promise<string> => {
      const until = Date.now() + ms;
      while (!lines.length) {
        if (gone) throw new Error(`the cut-out process was ${gone}`);
        const left = until - Date.now();
        if (left <= 0) throw new Error('the cut-out took too long');
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, left);
          wake = () => {
            clearTimeout(t);
            resolve();
          };
        });
      }
      return lines.shift()!;
    };
    const close = async () => {
      child.kill('SIGKILL');
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    };
    try {
      const hello = await answer(START_MS);
      if (hello !== 'ready') throw new Error(hello);
    } catch (e) {
      this.log.warn(`not used: ${(e as Error).message}`);
      await close();
      return null;
    }
    let n = 0;
    return {
      close,
      mask: async (rgb, w, h) => {
        const from = join(dir, `${++n}.in`);
        const to = join(dir, `${n}.out`);
        await writeFile(from, await sharp(rgb, { raw: { width: w, height: h, channels: 3 } }).resize(SIDE, SIDE, { fit: 'fill', kernel: 'cubic' }).raw().toBuffer());
        child.stdin.write(`${from}\t${to}\n`);
        const a = await answer(RUN_MS);
        if (a !== 'ok') throw new Error(a.replace(/^error /, ''));
        const m = await sharp(await readFile(to), { raw: { width: SIDE, height: SIDE, channels: 1 } }).resize(w, h, { fit: 'fill', kernel: 'cubic' }).toColourspace('b-w').raw().toBuffer();
        if (m.length !== w * h) throw new Error('unexpected mask size');
        return m;
      },
    };
  }
}

/** memory a new process can use without swapping; not on Linux = no limit known */
async function freeMb(): Promise<number> {
  try {
    const kb = /MemAvailable:\s+(\d+)/.exec(await readFile('/proc/meminfo', 'utf8'))?.[1];
    return kb ? Math.round(Number(kb) / 1024) : Infinity;
  } catch {
    return Infinity;
  }
}
