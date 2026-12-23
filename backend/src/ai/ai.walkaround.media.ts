import { spawn } from 'node:child_process';

/**
 * Walkaround videos on the server: everything a frame goes through is done by FFmpeg, so the same video file always
 * gives the same pictures (no browser decoding, no device differences).
 *
 * FFmpeg / ffprobe come from FFMPEG_PATH / FFPROBE_PATH, else from the PATH (Ubuntu: sudo apt install ffmpeg).
 * FFmpeg applies a video's rotation tag by itself (autorotate), so a phone video filmed upright with a rotation tag
 * comes out upright. A video whose PICTURE is sideways (phone turned while the screen rotation was locked) has no tag:
 * its turn is decided from the picture (see ai.walkaround.service.ts) and applied here with `turn`.
 */
export const FFMPEG = () => String(process.env.FFMPEG_PATH || '').trim() || 'ffmpeg';
export const FFPROBE = () => String(process.env.FFPROBE_PATH || '').trim() || 'ffprobe';

/** runs a program; resolves with stdout (Buffer) or rejects with the end of stderr */
export function run(cmd: string, args: string[], opts: { timeoutMs?: number; onData?: (b: Buffer) => void } = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    let err = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), opts.timeoutMs ?? 300_000);
    p.stdout.on('data', (b: Buffer) => (opts.onData ? opts.onData(b) : out.push(b)));
    p.stderr.on('data', (b: Buffer) => {
      err = (err + b.toString()).slice(-4000);
    });
    p.on('error', (e) => {
      clearTimeout(timer);
      reject(new Error(`${cmd}: ${e.message}`));
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(out));
      else reject(new Error(`${cmd} failed (${code}): ${err.trim().split('\n').slice(-3).join(' | ')}`));
    });
  });
}

/** null = FFmpeg is installed; otherwise what to tell the admin */
export async function ffmpegMissing(): Promise<string | null> {
  try {
    await run(FFMPEG(), ['-hide_banner', '-version'], { timeoutMs: 10_000 });
    await run(FFPROBE(), ['-hide_banner', '-version'], { timeoutMs: 10_000 });
    return null;
  } catch {
    return 'FFmpeg is not installed on the server (sudo apt install ffmpeg, then pm2 restart).';
  }
}

export type Probe = { dur: number; w: number; h: number; hasAudio: boolean };

/** duration and the picture size as FFmpeg will decode it (rotation tag applied) */
export async function probe(file: string): Promise<Probe> {
  const out = await run(FFPROBE(), ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file], { timeoutMs: 30_000 });
  const j = JSON.parse(out.toString() || '{}');
  const streams: any[] = Array.isArray(j.streams) ? j.streams : [];
  const v = streams.find((s) => s.codec_type === 'video');
  if (!v) throw new Error('This file has no video picture.');
  let rot = 0;
  for (const sd of Array.isArray(v.side_data_list) ? v.side_data_list : []) if (sd && sd.rotation != null) rot = Number(sd.rotation) || 0;
  if (!rot && v.tags?.rotate) rot = Number(v.tags.rotate) || 0;
  const turned = Math.abs(rot) % 180 === 90;
  const w = Number(v.width) || 0;
  const h = Number(v.height) || 0;
  const dur = Number(j.format?.duration) || Number(v.duration) || 0;
  return { dur, w: turned ? h : w, h: turned ? w : h, hasAudio: streams.some((s) => s.codec_type === 'audio') };
}

/* ---------- picture maths (pure) ---------- */
export const SIG_W = 24;
export const SIG_H = 14;
/** edges: mean brightness of the outer 20 % band at the top, right, bottom and left (the sky test, skyEdge) */
export type Stats = { sharp: number; luma: number; sig: number[]; edges: [number, number, number, number] };

/**
 * On a grey picture (w × h): sharp = Laplacian variance of the centre divided by its contrast (motion blur and focus
 * misses score low; a calm interior is not mistaken for a blurry one), luma = mean brightness, sig = a tiny
 * brightness-normalised copy (SIG_W × SIG_H) to compare pictures with each other.
 */
export function grayStats(g: Uint8Array, w: number, h: number): Stats {
  const x0 = Math.max(1, Math.floor(w * 0.12));
  const x1 = Math.min(w - 1, Math.ceil(w * 0.88));
  const y0 = Math.max(1, Math.floor(h * 0.12));
  const y1 = Math.min(h - 1, Math.ceil(h * 0.88));
  let s = 0;
  let s2 = 0;
  let p = 0;
  let p2 = 0;
  let k = 0;
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const i = y * w + x;
      const l = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w];
      s += l;
      s2 += l * l;
      p += g[i];
      p2 += g[i] * g[i];
      k++;
    }
  let sum = 0;
  for (let i = 0; i < w * h; i++) sum += g[i];
  const sig: number[] = new Array(SIG_W * SIG_H).fill(0);
  for (let sy = 0; sy < SIG_H; sy++)
    for (let sx = 0; sx < SIG_W; sx++) {
      const ax = Math.floor((sx * w) / SIG_W);
      const bx = Math.max(ax + 1, Math.floor(((sx + 1) * w) / SIG_W));
      const ay = Math.floor((sy * h) / SIG_H);
      const by = Math.max(ay + 1, Math.floor(((sy + 1) * h) / SIG_H));
      let t = 0;
      let c = 0;
      for (let y = ay; y < by && y < h; y++)
        for (let x = ax; x < bx && x < w; x++) {
          t += g[y * w + x];
          c++;
        }
      sig[sy * SIG_W + sx] = c ? t / c : 0;
    }
  const m = sig.reduce((a, b) => a + b, 0) / sig.length;
  for (let i = 0; i < sig.length; i++) sig[i] = Math.round((sig[i] - m) * 10) / 10;
  const band = (fn: (x: number, y: number) => boolean) => {
    let t = 0;
    let c = 0;
    for (let y = 0; y < h; y += 2)
      for (let x = 0; x < w; x += 2)
        if (fn(x, y)) {
          t += g[y * w + x];
          c++;
        }
    return c ? Math.round(t / c) : 0;
  };
  const edges: [number, number, number, number] = [band((_x, y) => y < h * 0.2), band((x) => x >= w * 0.8), band((_x, y) => y >= h * 0.8), band((x) => x < w * 0.2)];
  const lap = k ? s2 / k - (s / k) ** 2 : 0;
  const contrast = k ? p2 / k - (p / k) ** 2 : 0;
  return { sharp: lap / (contrast + 25), luma: sum / (w * h || 1), sig, edges };
}

/** mean difference of two signatures (0 = the same picture; same frame at another size ≈ 0-2; other moments ≫ 10) */
export function sigDiff(a: number[], b: number[]) {
  let d = 0;
  const n = Math.min(a.length, b.length) || 1;
  for (let i = 0; i < n; i++) d += Math.abs(a[i] - b[i]);
  return d / n;
}

export type Moment = Stats & { t: number };
/** samples per second in the scan */
export const SCAN_FPS = 5;

/**
 * Every moment of the video, SCAN_FPS times a second, as small grey pictures (long side 192 px) streamed out of FFmpeg:
 * sharpness, brightness and signature of each. Deterministic: FFmpeg decodes the same frames every time.
 * `runner` / `before`: the same scan as background work (vehicles/spin360.media.ts).
 */
export async function scan(file: string, p: Probe, runner: typeof run = run, before: string[] = []): Promise<Moment[]> {
  const long = 192;
  const sc = long / Math.max(p.w, p.h, 1);
  const w = Math.max(16, Math.round((p.w * sc) / 2) * 2);
  const h = Math.max(16, Math.round((p.h * sc) / 2) * 2);
  const size = w * h;
  const out: Moment[] = [];
  let buf: Buffer = Buffer.alloc(0);
  await runner(FFMPEG(), ['-v', 'error', ...before, '-i', file, '-an', '-vf', `fps=${SCAN_FPS},scale=${w}:${h}:flags=area,format=gray`, '-f', 'rawvideo', '-'], {
    timeoutMs: 600_000,
    onData: (b) => {
      buf = buf.length ? Buffer.concat([buf, b]) : b;
      while (buf.length >= size) {
        const g = new Uint8Array(buf.subarray(0, size));
        buf = buf.subarray(size);
        out.push({ t: Math.round((out.length / SCAN_FPS) * 1000) / 1000, ...grayStats(g, w, h) });
      }
    },
  });
  return out;
}

/** a moment this dark is never a candidate (lens covered, phone in a pocket) */
export const DARK_LUMA = 22;
/** two candidates closer than this (signature) show the same view: the sharper one is kept */
export const DUP_SIG = 6;

/**
 * The candidate moments (pure, deterministic): the video is cut into equal windows (about one per 1.5 s, 24-48) and the
 * sharpest bright-enough moment of each window is taken, so every part of the walkaround is covered. Repeats of the
 * same view (signature closer than DUP_SIG to the previous candidate) are dropped, keeping the sharper one.
 */
export function chooseMoments(m: Moment[], dur: number): Moment[] {
  if (!m.length) return [];
  const n = Math.max(24, Math.min(48, Math.round(dur / 1.5)));
  const span = Math.max(dur, m[m.length - 1].t + 1 / SCAN_FPS) / n;
  const picks: Moment[] = [];
  for (let k = 0; k < n; k++) {
    const inWin = m.filter((x) => x.t >= k * span && x.t < (k + 1) * span && x.luma >= DARK_LUMA);
    if (!inWin.length) continue;
    const best = inWin.reduce((a, b) => (b.sharp > a.sharp ? b : a));
    const prev = picks[picks.length - 1];
    if (prev && sigDiff(prev.sig, best.sig) < DUP_SIG) {
      if (best.sharp > prev.sharp) picks[picks.length - 1] = best;
      continue;
    }
    picks.push(best);
  }
  return picks;
}

/** clockwise turn that brings a frame upright, from where its true bottom is now */
export type Edge = 'bottom' | 'left' | 'top' | 'right';
export const EDGE_TURN: Record<Edge, 0 | 90 | 180 | 270> = { bottom: 0, right: 90, top: 180, left: 270 };
const TURN_VF: Record<number, string> = { 0: '', 90: 'transpose=clock', 180: 'transpose=clock,transpose=clock', 270: 'transpose=cclock' };

/**
 * One frame of the video as a JPEG: exact moment `t` (FFmpeg decodes up to it), turned clockwise by `turn`, long side at
 * most `long` px. `q` = JPEG quality scale (2 = best).
 */
export async function frameJpeg(file: string, t: number, turn: 0 | 90 | 180 | 270, long: number, q = 2): Promise<Buffer> {
  const vf = [TURN_VF[turn], `scale='if(gt(iw,ih),min(${long},iw),-2)':'if(gt(iw,ih),-2,min(${long},ih))':flags=lanczos`].filter(Boolean).join(',');
  return run(FFMPEG(), ['-v', 'error', '-ss', t.toFixed(3), '-i', file, '-frames:v', '1', '-an', '-vf', vf, '-q:v', String(q), '-f', 'image2', '-c:v', 'mjpeg', '-'], { timeoutMs: 60_000 });
}

/** a picture file (a dealer's shutter photo) turned and sized the same way */
export async function imageJpeg(file: string, turn: 0 | 90 | 180 | 270, long: number, q = 2): Promise<Buffer> {
  const vf = [TURN_VF[turn], `scale='if(gt(iw,ih),min(${long},iw),-2)':'if(gt(iw,ih),-2,min(${long},ih))':flags=lanczos`].filter(Boolean).join(',');
  return run(FFMPEG(), ['-v', 'error', '-i', file, '-frames:v', '1', '-vf', vf, '-q:v', String(q), '-f', 'image2', '-c:v', 'mjpeg', '-'], { timeoutMs: 60_000 });
}

/** the sound as 16 kHz mono WAV (first `maxSec` seconds), or null when the video has none */
export async function audioWav(file: string, maxSec: number): Promise<Buffer | null> {
  try {
    const b = await run(FFMPEG(), ['-v', 'error', '-i', file, '-vn', '-t', String(maxSec), '-ac', '1', '-ar', '16000', '-f', 'wav', '-'], { timeoutMs: 120_000 });
    return b.length > 1000 ? b : null;
  } catch {
    return null;
  }
}

/**
 * The sky test, for OUTSIDE frames only (in the cabin the windows fool it): the sky is the brightest edge of an outdoor
 * picture and the ground the opposite one. Measured on three real walkarounds it named the true bottom of 62 of 64
 * outside frames. Returns the guessed bottom edge and how clear the test was (brightest edge minus the runner-up).
 */
export function skyEdge(edges: [number, number, number, number]): { edge: Edge; strength: number } {
  const names: Edge[] = ['top', 'right', 'bottom', 'left'];
  const order = [0, 1, 2, 3].sort((a, b) => edges[b] - edges[a]);
  const opposite: Record<Edge, Edge> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
  return { edge: opposite[names[order[0]]], strength: edges[order[0]] - edges[order[1]] };
}

/* ---------- listing-photo enhancement (the chosen photos only) ---------- */
export type EnhanceOpts = {
  /** a dim frame (cabin, shade): brighter mid-tones and a little more denoise */
  dim?: boolean;
  /** photo #1: a touch more contrast, colour and crispness */
  cover?: boolean;
};
/** listing photos are at least this long on the long side (phone videos sent over WhatsApp are often 480 p) */
export const PHOTO_MIN_LONG = 1600;
export const PHOTO_MAX_LONG = 1920;
/** JPEG quality of the stored listing photos */
export const PHOTO_JPEG_QUALITY = 92;

/**
 * The enhancement of a chosen listing photo, as FFmpeg filters (after the turn): upscaled with Lanczos to at least
 * 1600 px on the long side (never past 1920), light spatial denoise, gentle auto-levels (black / white point), a mild
 * shadow lift (harsh sun shadows on tyres, dim cockpits), a little colour and contrast, then an unsharp mask (stronger
 * after an upscale). The cover gets a slightly richer tone. Classic image processing, not a neural upscaler: it makes
 * soft or flat frames look clean, it can't invent detail the video never had.
 */
export function enhanceChain(srcLong: number, o: EnhanceOpts): string {
  const long = Math.min(PHOTO_MAX_LONG, Math.max(PHOTO_MIN_LONG, srcLong));
  const upscaled = long > srcLong * 1.05;
  const f: string[] = [
    `scale='if(gte(iw,ih),${long},-2)':'if(gte(iw,ih),-2,${long})':flags=lanczos`,
    o.dim ? 'hqdn3d=2.5:2.5:0:0' : 'hqdn3d=1.5:1.5:0:0',
    // dim frames (cockpits): no auto-levels (it greys and tints the dark plastic); mid-tones lifted, black stays black
    ...(o.dim ? [] : ['normalize=blackpt=black:whitept=white:smoothing=0:independence=0:strength=0.3']),
    o.dim ? "curves=all='0/0 0.15/0.155 0.4/0.46 0.75/0.8 1/1'" : "curves=all='0/0 0.2/0.23 0.5/0.52 0.8/0.81 1/1'",
    o.cover ? 'eq=contrast=1.05:saturation=1.1' : o.dim ? 'eq=contrast=1.06:saturation=1.04' : 'eq=contrast=1.03:saturation=1.06',
    `unsharp=5:5:${o.cover ? 0.85 : upscaled ? 0.8 : 0.6}:5:5:0`,
  ];
  return f.join(',');
}

/** PNG (lossless) → JPEG at PHOTO_JPEG_QUALITY with sharp (mozjpeg, full colour); FFmpeg's best JPEG if sharp is missing */
async function toJpeg92(png: Buffer): Promise<Buffer> {
  try {
    const mod: any = await import('sharp');
    const sharp = mod.default || mod;
    return await sharp(png).jpeg({ quality: PHOTO_JPEG_QUALITY, mozjpeg: true, chromaSubsampling: '4:4:4' }).toBuffer();
  } catch {
    return pngToJpeg(png);
  }
}
async function pngToJpeg(png: Buffer): Promise<Buffer> {
  const { writeFile, unlink } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const tmp = join(tmpdir(), `walk-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.png`);
  await writeFile(tmp, png);
  try {
    return await run(FFMPEG(), ['-v', 'error', '-i', tmp, '-q:v', '2', '-f', 'image2', '-c:v', 'mjpeg', '-'], { timeoutMs: 60_000 });
  } finally {
    await unlink(tmp).catch(() => null);
  }
}

/** a chosen video frame as the final listing photo: exact moment, turned upright, enhanced, JPEG quality 92 */
export async function photoJpeg(file: string, t: number, turn: 0 | 90 | 180 | 270, srcLong: number, o: EnhanceOpts): Promise<Buffer> {
  const vf = [TURN_VF[turn], enhanceChain(srcLong, o)].filter(Boolean).join(',');
  const png = await run(FFMPEG(), ['-v', 'error', '-ss', t.toFixed(3), '-i', file, '-frames:v', '1', '-an', '-vf', vf, '-f', 'image2', '-c:v', 'png', '-'], { timeoutMs: 120_000 });
  return toJpeg92(png);
}
/** a dealer's shutter photo as the final listing photo, the same way */
export async function snapPhotoJpeg(file: string, turn: 0 | 90 | 180 | 270, srcLong: number, o: EnhanceOpts): Promise<Buffer> {
  const vf = [TURN_VF[turn], enhanceChain(srcLong, o)].filter(Boolean).join(',');
  const png = await run(FFMPEG(), ['-v', 'error', '-i', file, '-frames:v', '1', '-vf', vf, '-f', 'image2', '-c:v', 'png', '-'], { timeoutMs: 120_000 });
  return toJpeg92(png);
}
