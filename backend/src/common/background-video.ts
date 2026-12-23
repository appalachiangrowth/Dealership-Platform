import { spawn, type ChildProcess } from 'node:child_process';

/**
 * Heavy video work that nobody is waiting for (360° frames, the website video) — kept out of the way of the live API and
 * the Facebook browsers:
 *   - lowest useful CPU priority ("nice", Linux) and at most 2 threads per FFmpeg
 *   - paused (SIGSTOP) while a dealer waits for an AI walkaround reading, continued (SIGCONT) afterwards
 * The callers run one job after the other; nothing here starts two programs at the same time.
 */
export const VIDEO_THREADS = '2';
const NICE = '15';

let foreground = 0;
const running = new Set<ChildProcess>();
let waiters: (() => void)[] = [];

const signal = (p: ChildProcess, s: NodeJS.Signals) => {
  try {
    p.kill(s);
  } catch {
    /* not supported on this system (Windows): it simply keeps running */
  }
};

/** work a dealer is waiting for: background video work stands still until it is finished */
export async function inForeground<T>(work: () => Promise<T>): Promise<T> {
  foreground++;
  for (const p of running) signal(p, 'SIGSTOP');
  try {
    return await work();
  } finally {
    if (--foreground === 0) {
      for (const p of running) signal(p, 'SIGCONT');
      waiters.splice(0).forEach((go) => go());
    }
  }
}

const quiet = () => (foreground ? new Promise<void>((go) => waiters.push(go)) : Promise.resolve());

/** server shutdown: nothing is left behind (a paused program would stay for ever) */
export function stopBackgroundVideo() {
  for (const p of running) signal(p, 'SIGKILL');
}

/** like run() of ai.walkaround.media.ts, in the background; the time limit does not count while it is paused */
export async function runInBackground(cmd: string, args: string[], opts: { timeoutMs?: number; onData?: (b: Buffer) => void } = {}): Promise<Buffer> {
  while (foreground) await quiet();
  return new Promise((resolve, reject) => {
    const linux = process.platform === 'linux';
    const p = linux ? spawn('nice', ['-n', NICE, cmd, ...args], { stdio: ['ignore', 'pipe', 'pipe'] }) : spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    running.add(p);
    const out: Buffer[] = [];
    let err = '';
    let left = opts.timeoutMs ?? 300_000;
    const clock = setInterval(() => {
      if (!foreground && (left -= 1000) <= 0) signal(p, 'SIGKILL');
    }, 1000);
    const end = () => {
      clearInterval(clock);
      running.delete(p);
    };
    p.stdout.on('data', (b: Buffer) => (opts.onData ? opts.onData(b) : out.push(b)));
    p.stderr.on('data', (b: Buffer) => {
      err = (err + b.toString()).slice(-4000);
    });
    p.on('error', (e) => {
      end();
      reject(new Error(`${cmd}: ${e.message}`));
    });
    p.on('close', (code) => {
      end();
      if (code === 0) resolve(Buffer.concat(out));
      else reject(new Error(`${cmd} failed (${code}): ${err.trim().split('\n').slice(-3).join(' | ')}`));
    });
  });
}
