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
  /** least and most tilt */
  minTilt: number;
  maxTilt: number;
  /** the stage is shown this much lower than in the file */
  drop: number;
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
  /** a plain part of the stage's top: the floor of close-up photos (open doors) */
  close: { x: number; y: number; w: number; h: number };
};

const round = (x: number, cx: number, a: number, b: number) => b * Math.sqrt(Math.max(0, 1 - ((x - cx) / a) ** 2));
/** height at x between measured points [x, height] */
const curve = (x: number, at: [number, number][]) => {
  if (x <= at[0][0] || x >= at[at.length - 1][0]) return 0;
  const i = at.findIndex((p) => p[0] >= x);
  const [[x0, y0], [x1, y1]] = [at[i - 1], at[i]];
  return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
};

export const STAGES: Record<StageId, Stage> = {
  hall: {
    file: 'bright-hall.jpg',
    W: 1448,
    H: 1086,
    cx: 724,
    cy: 748,
    front: (x) => round(x, 727, 716, 104),
    back: (x) => round(x, 727, 716, 108),
    wall: 580,
    side: 55,
    minTilt: 1.4,
    maxTilt: 2.7,
    drop: 25,
    lift: 30,
    maxW: 0.86,
    maxH: 0.64,
    deep: [0.4, 0.8],
    shadow: { strength: 0.92, colour: [14, 22, 34] },
    reflection: 0.4,
    lights: false,
    floor: 0.36,
    close: { x: 330, y: 690, w: 800, h: 110 },
  },
  stage: {
    file: 'blue-stage.jpg',
    W: 1448,
    H: 1086,
    cx: 724,
    cy: 690,
    front: (x) => curve(x, [[14, 0], [22, 14], [45, 25], [90, 34], [160, 40], [400, 44], [724, 45], [1050, 44], [1290, 40], [1360, 34], [1405, 25], [1428, 14], [1436, 0]]),
    back: (x) => curve(x, [[14, 0], [20, 14], [45, 34], [100, 70], [150, 101], [190, 122], [230, 134], [290, 141], [420, 144], [724, 145], [1030, 144], [1160, 141], [1220, 134], [1260, 122], [1300, 101], [1350, 70], [1405, 34], [1430, 14], [1436, 0]]),
    wall: 500,
    side: 95,
    minTilt: 1.6,
    maxTilt: 2.8,
    drop: 85,
    lift: 10,
    maxW: 0.86,
    maxH: 0.64,
    deep: [0.1, 0.65],
    shadow: { strength: 0.95, colour: [4, 14, 44] },
    reflection: 0.38,
    lights: true,
    floor: 0.1,
    close: { x: 260, y: 568, w: 900, h: 125 },
  },
};

/** the vehicle's outline: w / h, and the line its tyres stand on (0 … 1 of its width and height); hangs = the floor below a bumper */
export type Stand = { ratio: number; line: { x: number; y: number; hangs?: boolean }[]; /** seen straight from the front or the back */ level?: boolean };
export type Plan = { tilt: number; cy: number; left: number; top: number; w: number; h: number };

/** the least tilt with which the vehicle stands on the stage */
export function planStage(s: Stage, v: Stand): Plan {
  let plan: Plan | null = null;
  const ys = v.line.map((p) => p.y);
  const low = Math.max(...ys);
  const rise = Math.max(...v.line.filter((p) => !p.hangs).map((p) => p.y), low - 0.1) - Math.min(...ys);
  // seen from the side, a rear tyre much higher than the front one means a camera high up: more of the stage's top is shown
  const least = v.ratio > 1.9 ? Math.min(s.maxTilt, s.minTilt + Math.max(0, Math.min(0.5, (rise - 0.1) * 4))) : v.level ? s.minTilt + 0.45 : s.minTilt;
  for (const size of [1, 0.95, 0.9, 0.85, 0.8]) {
    const w = Math.min(s.W * s.maxW, s.H * s.maxH * v.ratio) * size;
    const h = w / v.ratio;
    const left = s.cx - w / 2;
    // from the front or the back only one end is seen, near the stage's front edge
    const corner = v.ratio < 1.5 ? 1 : Math.min(1, (rise * h) / (s.H * 0.055));
    for (let tilt = least; tilt <= s.maxTilt + 0.001; tilt += 0.05) {
      const cy = s.cy + s.drop - s.lift * (tilt - 1);
      let top = cy + s.front(s.cx) * tilt * (s.deep[0] + (s.deep[1] - s.deep[0]) * (v.level ? 0.6 : corner)) - low * h;
      let over = 0;
      for (const p of v.line) over = Math.max(over, top + p.y * h - (cy + s.front(left + p.x * w) * tilt * (p.hangs ? 1.02 : 0.9)));
      top -= over;
      plan = { tilt, cy, left, top, w, h };
      // the far side of the vehicle needs room behind the tyres that are seen
      if (v.line.every((p) => top + p.y * h > cy - s.back(left + p.x * w) * tilt + rise * h * 0.08)) return plan;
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
      // moved (or stretched, when the stage goes down), stretched, moved: per column, so the stage's outline stays an outline
      const from = t < wall ? (wall > s.wall ? (t * s.wall) / wall : s.wall + (t - wall)) : t < edge ? s.cy + (t - p.cy) / p.tilt : t - move - (even - move) * ease((t - below) / (s.H - below));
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
