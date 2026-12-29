/**
 * THE STAGES of Our Studio (own-studio.service.ts): the dealer's own background pictures with a stage in them
 * (assets/studio-stages), and where a vehicle stands on it.
 *
 * All numbers are pixels of the picture file. A vehicle photographed from higher up shows more of the ground between its
 * front and rear tyres. The stage is then shown from higher up too (tilt > 1: its top gets deeper, its side keeps its
 * height), so every tyre stands on it. The vehicle itself is never bent.
 */
export type StageId = 'hall' | 'stage';
export type Stage = {
  file: string;
  W: number;
  H: number;
  /** middle of the vehicle */
  cx: number;
  /** height of the line through the stage's left and right end; the top goes back(x) up and front(x) down from it */
  cy: number;
  front(x: number): number;
  back(x: number): number;
  /** the floor starts here; the picture above it is only moved */
  wall: number;
  /** height of the stage's side */
  side: number;
  maxTilt: number;
  /** how far the stage goes up per 1 of tilt, so its lower edge stays in the picture */
  lift: number;
  maxW: number;
  maxH: number;
  /** the lowest tyre is this part of front(cx) below cy: seen from the side / from the corner */
  deep: [number, number];
  shadow: { strength: number; colour: [number, number, number] };
  reflection: number;
  /** light lines in the top: they shine through shadow and reflection */
  lights: boolean;
  /** the vehicle in the shiny floor in front of the stage */
  floor: number;
};

const round = (x: number, cx: number, a: number, b: number) => b * Math.sqrt(Math.max(0, 1 - ((x - cx) / a) ** 2));
const line = (x: number, left: number, tip: number, right: number, h: number) => h * Math.max(0, x < tip ? (x - left) / (tip - left) : (right - x) / (right - tip));

export const STAGES: Record<StageId, Stage> = {
  hall: {
    file: 'bright-hall.jpg',
    W: 1672,
    H: 941,
    cx: 880,
    cy: 710,
    front: (x) => round(x, 905, 738, 42),
    back: (x) => round(x, 905, 738, 42),
    wall: 652,
    side: 45,
    maxTilt: 3.8,
    lift: 14,
    maxW: 0.66,
    maxH: 0.53,
    deep: [0.4, 0.8],
    shadow: { strength: 0.92, colour: [14, 22, 34] },
    reflection: 0.4,
    lights: false,
    floor: 0.36,
  },
  stage: {
    file: 'blue-stage.jpg',
    W: 1543,
    H: 1019,
    cx: 775,
    cy: 586,
    front: (x) => line(x, 14, 772, 1531, 216),
    back: (x) => line(x, 14, 800, 1531, 118),
    wall: 440,
    side: 122,
    maxTilt: 1.5,
    lift: 130,
    maxW: 0.7,
    maxH: 0.51,
    deep: [0.3, 0.46],
    shadow: { strength: 0.95, colour: [4, 14, 44] },
    reflection: 0.38,
    lights: true,
    floor: 0,
  },
};

/** the vehicle's outline: w / h, and the line its tyres stand on (0 … 1 of its width and height) */
export type Stand = { ratio: number; line: { x: number; y: number }[] };
export type Plan = { tilt: number; cy: number; left: number; top: number; w: number; h: number };

/** the least tilt with which the vehicle stands on the stage */
export function planStage(s: Stage, v: Stand): Plan {
  let plan: Plan | null = null;
  const ys = v.line.map((p) => p.y);
  const low = Math.max(...ys);
  const rise = low - Math.min(...ys);
  for (const size of [1, 0.93, 0.86, 0.8]) {
    const w = Math.min(s.W * s.maxW, s.H * s.maxH * v.ratio) * size;
    const h = w / v.ratio;
    const left = s.cx - w / 2;
    const corner = Math.min(1, (rise * h) / (s.H * 0.055));
    for (let tilt = 1; tilt <= s.maxTilt + 0.001; tilt += 0.05) {
      const cy = s.cy - s.lift * (tilt - 1);
      let top = cy + s.front(s.cx) * tilt * (s.deep[0] + (s.deep[1] - s.deep[0]) * corner) - low * h;
      let over = 0;
      for (const p of v.line) over = Math.max(over, top + p.y * h - (cy + s.front(left + p.x * w) * tilt * 0.88));
      top -= over;
      plan = { tilt, cy, left, top, w, h };
      // the far side of the vehicle needs room behind the tyres that are seen
      if (v.line.every((p) => top + p.y * h > cy - s.back(left + p.x * w) * tilt + rise * h * 0.15)) return plan;
    }
  }
  return plan!;
}

/** the stage's front edge in the finished picture */
export const stageEdge = (s: Stage, p: Plan, x: number) => p.cy + s.front(x) * p.tilt;
/** where shadow and reflection have faded out: just inside that edge */
export const stageTop = (s: Stage, p: Plan, x: number) => stageEdge(s, p, x) - 4;

const ease = (v: number) => (v <= 0 ? 0 : v >= 1 ? 1 : v * v * (3 - 2 * v));

/** the background with the plan's tilt; rgb = the picture enlarged k times (w × h) */
export function tiltStage(s: Stage, p: Plan, rgb: Buffer, w: number, h: number, k: number): Buffer {
  if (p.tilt <= 1.001) return rgb;
  const out = Buffer.alloc(rgb.length);
  const wall = p.cy - (s.cy - s.wall) * p.tilt;
  // the floor in front of the stage moves with its edge, and evenly in the whole width at the bottom of the picture
  const most = p.cy - s.cy + s.front(s.cx) * (p.tilt - 1);
  for (let x = 0; x < w; x++) {
    const front = s.front(x / k);
    const edge = p.cy + front * p.tilt;
    const move = edge - (s.cy + front);
    const even = most * (0.35 + 0.65 * Math.sin((Math.PI * x) / w) ** 2);
    const below = edge + s.side * 1.15;
    for (let y = 0; y < h; y++) {
      const t = y / k;
      // moved, stretched, moved: per column, so the stage's outline stays an outline
      const from = t < wall ? s.wall + (t - wall) : t < edge ? s.cy + (t - p.cy) / p.tilt : t - move - (even - move) * ease((t - below) / (s.H - below));
      const f = Math.max(0, Math.min(h - 1, from * k));
      const y1 = Math.floor(f);
      const a = f - y1;
      const i0 = (Math.max(0, y1 - 1) * w + x) * 3;
      const i1 = (y1 * w + x) * 3;
      const i2 = (Math.min(h - 1, y1 + 1) * w + x) * 3;
      const i3 = (Math.min(h - 1, y1 + 2) * w + x) * 3;
      const o = (y * w + x) * 3;
      for (let c = 0; c < 3; c++) {
        const [q0, q1, q2, q3] = [rgb[i0 + c], rgb[i1 + c], rgb[i2 + c], rgb[i3 + c]];
        const v = q1 + 0.5 * a * (q2 - q0 + a * (2 * q0 - 5 * q1 + 4 * q2 - q3 + a * (3 * (q1 - q2) + q3 - q0)));
        out[o + c] = v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
      }
    }
  }
  return out;
}
