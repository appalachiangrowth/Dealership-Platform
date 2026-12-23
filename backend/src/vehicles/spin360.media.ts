import { FFMPEG, FFPROBE, scan, type Moment, type Probe } from '../ai/ai.walkaround.media.js';
import { EXTERIOR } from '../ai/ai.walkaround.select.js';
import { runInBackground, VIDEO_THREADS } from '../common/background-video.js';

/** FFmpeg recipes of the 360° frames and the website video (all at low priority, at most 2 threads) */

export type Turn = 0 | 90 | 180 | 270;
/** where the outside round is in the video (parts to show one after the other) and how the picture must be turned */
export type SpinPlan = { ranges: [number, number][]; turn: Turn };

export const SPIN360_MIN_FRAMES = 24;
export const SPIN360_MAX_FRAMES = 36;
/** long side of a 360° frame, never enlarged */
const FRAME_LONG = 1440;
/** a video darker than this on average (0-255) gets its mid-tones lifted a little */
const DIM_LUMA = 85;
const TURN_VF: Record<Turn, string> = { 0: '', 90: 'transpose=clock', 180: 'transpose=clock,transpose=clock', 270: 'transpose=cclock' };

const ffmpeg = (args: string[], timeoutMs: number) => runInBackground(FFMPEG(), ['-v', 'error', '-nostdin', '-threads', VIDEO_THREADS, '-filter_threads', VIDEO_THREADS, ...args], { timeoutMs });

/** more frames for a longer round: about two per second, 24–36 */
export const frameCountFor = (sec: number) => Math.min(SPIN360_MAX_FRAMES, Math.max(SPIN360_MIN_FRAMES, Math.round(sec * 2)));
export const planSeconds = (p: SpinPlan) => p.ranges.reduce((a, [from, to]) => a + to - from, 0);

/** the sharpness of every moment, 5 per second */
export const scanMoments = (file: string, p: Probe): Promise<Moment[]> => scan(file, p, runInBackground, ['-threads', VIDEO_THREADS]);

/**
 * The moments of the frames: evenly spaced over the round (the last one is not the first view again). Around each point
 * the sharpest moment within a quarter step is taken, so the spin stays even and motion blur is avoided.
 */
export function spinMoments(all: Pick<Moment, 't' | 'sharp'>[], plan: SpinPlan, dur: number, count: number): number[] {
  const step = planSeconds(plan) / count;
  const last = Math.max(0, dur - 0.15);
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    let at = (i + 0.25) * step;
    let range = plan.ranges[plan.ranges.length - 1];
    for (const r of plan.ranges) {
      if (at <= r[1] - r[0]) {
        range = r;
        break;
      }
      at -= r[1] - r[0];
    }
    const t = Math.min(last, range[0] + at);
    const near = all.filter((m) => Math.abs(m.t - t) <= step / 4 && m.t <= last && m.t >= range[0] && m.t <= range[1]);
    out.push(near.length ? near.reduce((a, b) => (b.sharp > a.sharp ? b : a)).t : t);
  }
  return out;
}

/** one checked frame of an AI walkaround (frames.json of ai.walkaround.service.ts) */
export type WalkSeen = { t: number; snap?: boolean; turn?: number; angle?: string | null };

/**
 * The round around the OUTSIDE of the car in an AI walkaround (those videos go inside the car too): the longest run of
 * outside pictures. Wheel and detail close-ups in it are left out, and it ends where the first view comes back.
 * `whole` = the front, the rear and the sides were all seen, so it can be turned like a 360° view.
 */
export function outsideRound(seen: WalkSeen[], dur: number): { plan: SpinPlan; whole: boolean; turn: Turn } {
  const f = seen.filter((x) => !x.snap && Number.isFinite(x.t)).sort((a, b) => a.t - b.t);
  const major = (list: WalkSeen[]): Turn => {
    const n = new Map<number, number>();
    for (const x of list) n.set(x.turn || 0, (n.get(x.turn || 0) || 0) + 1);
    const best = [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
    return (best === 90 || best === 180 || best === 270 ? best : 0) as Turn;
  };
  const car = (x?: WalkSeen) => !!x?.angle && EXTERIOR.has(x.angle);
  const near = (x?: WalkSeen) => car(x) || x?.angle === 'wheel' || x?.angle === 'exterior_detail';
  let best: number[] = [];
  for (let i = 0; i < f.length; i++) {
    if (!car(f[i])) continue;
    const run: number[] = [];
    let end = i;
    // one picture in between that could not be read does not end the round
    for (let k = i; k < f.length && (near(f[k]) || near(f[k + 1])); k++) {
      if (car(f[k])) run.push(k);
      end = k;
    }
    if (run.length > best.length) best = run;
    i = end;
  }
  const at = best.map((k) => f[k]);
  const has = (re: RegExp, list: WalkSeen[]) => list.some((x) => re.test(x.angle || ''));
  const complete = (list: WalkSeen[]) =>
    has(/^front/, list) && has(/^rear/, list) && ((has(/left/, list) && has(/right/, list)) || list.filter((x) => /side|three_quarter/.test(x.angle || '')).length >= 4);
  // the first view again after a whole round: the rest would be shown twice
  let stop = at.length;
  let left = false;
  for (let k = 1; k < at.length; k++) {
    if (at[k].angle !== at[0].angle) left = true;
    else if (left && complete(at.slice(0, k))) {
      stop = k;
      break;
    }
  }
  const used = best.slice(0, stop);
  const ranges: [number, number][] = [];
  for (const k of used) {
    const from = k ? (f[k - 1].t + f[k].t) / 2 : Math.max(0, f[k].t - 0.7);
    const to = k + 1 < f.length ? (f[k].t + f[k + 1].t) / 2 : Math.min(dur, f[k].t + 0.7);
    const prev = ranges[ranges.length - 1];
    if (prev && from - prev[1] < 0.01) prev[1] = to;
    else ranges.push([from, to]);
  }
  const picked = used.map((k) => f[k]);
  return { plan: { ranges, turn: major(picked) }, whole: complete(picked), turn: major(f) };
}

/** a phone's HDR video (HLG / PQ) shown on a normal screen: without this the car's colours look grey and washed out */
export async function isHdr(file: string): Promise<boolean> {
  const out = await runInBackground(FFPROBE(), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=color_transfer', '-of', 'csv=p=0', file], { timeoutMs: 30_000 }).catch(() => Buffer.alloc(0));
  return /arib-std-b67|smpte2084/.test(out.toString());
}

export type Look = { hdr: boolean; dim: boolean };
export const lookOf = (hdr: boolean, m: Pick<Moment, 'luma'>[]): Look => ({ hdr, dim: m.length > 0 && m.reduce((a, x) => a + x.luma, 0) / m.length < DIM_LUMA });

const SDR = 'zscale=t=linear:npl=203,format=gbrpf32le,zscale=p=bt709,tonemap=mobius:desat=0,zscale=t=bt709:m=bt709:r=tv';
/** the same for the whole video, so neighbouring frames never flicker: a touch of contrast and colour, no auto-levels */
const tone = (l: Look) => `eq=contrast=1.03:saturation=1.03${l.dim ? ':gamma=1.10' : ''}`;

const chain = (parts: string[]) => parts.filter(Boolean).join(',');

/** one 360° frame as a lossless PNG (turned, sized, toned); sharpened and saved as WebP by the service */
export async function framePng(file: string, t: number, turn: Turn, l: Look): Promise<Buffer> {
  const vf = chain([TURN_VF[turn], `scale='if(gt(iw,ih),min(${FRAME_LONG},iw),-2)':'if(gt(iw,ih),-2,min(${FRAME_LONG},ih))':flags=lanczos`, l.hdr ? SDR : '', 'format=yuv444p', tone(l)]);
  return ffmpeg(['-ss', t.toFixed(3), '-i', file, '-frames:v', '1', '-an', '-vf', vf, '-f', 'image2', '-c:v', 'png', '-compression_level', '1', '-'], 90_000);
}

/** background music: every track is brought to the same loudness first, then this share of it is heard */
const MUSIC_LEVEL = 0.2;
const FADE_IN = 0.8;
const FADE_OUT = 1.5;
const VOICE = 'highpass=f=80,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000,aformat=channel_layouts=stereo';

/**
 * The sound with music under it, for exactly `dur` seconds: [0:a] = the video's own sound (if any), [1:a] = the looped
 * track. While somebody speaks the music steps back a little (sidechain); the limiter keeps the sum from clipping.
 */
export function musicMix(dur: number, hasAudio: boolean): string {
  const d = dur.toFixed(3);
  const music = `[1:a:0]atrim=0:${d},asetpts=PTS-STARTPTS,loudnorm=I=-12:TP=-1:LRA=11,aresample=48000,aformat=channel_layouts=stereo,volume=${MUSIC_LEVEL},afade=t=in:d=${FADE_IN},afade=t=out:st=${Math.max(0, dur - FADE_OUT).toFixed(3)}:d=${FADE_OUT}`;
  if (!hasAudio) return `${music}[a]`;
  return [
    // a sound that ends before the picture goes on as silence, so the music does not stop with it
    `[0:a:0]${VOICE},apad=whole_dur=${d},atrim=0:${d},asplit=2[voice][key]`,
    `${music}[music]`,
    '[music][key]sidechaincompress=threshold=0.03:ratio=5:attack=20:release=700[under]',
    '[voice][under]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.89:level=0[a]',
  ].join(';');
}

/**
 * The website video: H.264 MP4 that starts playing at once (faststart), at most 1080p and 30 pictures a second, light
 * clean-up, sound evened out, with background music when a track is given (musicMix). Location and phone details (metadata) are left out.
 */
export async function webVideo(file: string, out: string, p: Probe, turn: Turn, l: Look, music?: string | null): Promise<void> {
  const [w, h] = turn % 180 === 90 ? [p.h, p.w] : [p.w, p.h];
  const s = Math.min(1, 1920 / Math.max(w, h, 1), 1080 / Math.max(1, Math.min(w, h)));
  const even = (n: number) => Math.max(2, Math.round((n * s) / 2) * 2);
  const vf = chain([
    TURN_VF[turn],
    "fps='min(30,source_fps)'",
    `scale=${even(w)}:${even(h)}:flags=lanczos:out_range=tv`,
    l.hdr ? SDR : '',
    'format=yuv420p',
    'hqdn3d=1:1:2:2',
    tone(l),
    'unsharp=5:5:0.35:5:5:0',
  ]);
  // prettier-ignore
  await ffmpeg([
    '-y', '-i', file, ...(music ? ['-stream_loop', '-1', '-i', music, '-filter_complex', musicMix(p.dur, p.hasAudio)] : []), '-map', '0:v:0', '-map', music ? '[a]' : '0:a:0?', '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1',
    '-vf', vf, '-c:v', 'libx264', '-preset', p.dur > 150 ? 'veryfast' : 'fast', '-crf', '23', '-maxrate', '6M', '-bufsize', '12M', '-profile:v', 'high', '-g', '60', '-threads', VIDEO_THREADS,
    '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-ar', '48000', ...(music ? ['-shortest'] : ['-af', 'highpass=f=80,loudnorm=I=-16:TP=-1.5:LRA=11']),
    '-movflags', '+faststart', '-f', 'mp4', out,
  ], 60 * 60_000);
}
