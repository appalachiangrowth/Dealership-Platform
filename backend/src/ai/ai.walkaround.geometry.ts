import type { WalkAngle } from './ai.walkaround.select.js';

/**
 * Outside shots: the angle, left / right, cropping and close-ups are worked out here from three boxes the AI draws on
 * the upright frame (the whole car, its front end, its rear end): plain geometry, the same answer every time, instead
 * of the AI's own words for "left", "right" or "cut off" (which proved unreliable).
 *
 * Boxes arrive as [ymin, xmin, ymax, xmax] on a 0-1000 scale (Gemini's native box format; 0-1 is accepted too).
 */
export type Box = { x0: number; y0: number; x1: number; y1: number };

/**
 * a box closer than this (share of the frame) to an edge touches it: something of the car is cut off there.
 * AI boxes are accurate to a few percent, so a car within 2.5 % of the edge counts as cut off.
 */
export const EDGE = 0.025;
/** an end box centred within STRAIGHT_OFF of the car (or at least STRAIGHT_W of its width) is a straight front / rear */
export const STRAIGHT_W = 0.85;
export const STRAIGHT_OFF = 0.13;
/** a car box this tall (share of the frame height) is a close-up: a whole car never fills a frame top to bottom */
export const FULL_H = 0.92;
/** an end box below this share of the car's width is a side view's headlight / tail-light end */
export const CORNER_W = 0.15;
/** in a corner shot the near end box is at least this many times as wide as the far one */
export const CORNER_RATIO = 2;

/** [ymin, xmin, ymax, xmax] (0-1000 or 0-1) → a box in frame shares; null when not a usable box */
export function readBox(v: unknown): Box | null {
  if (!Array.isArray(v) || v.length !== 4) return null;
  const n = v.map(Number);
  if (n.some((x) => !Number.isFinite(x))) return null;
  const s = Math.max(...n) > 1.5 ? 1000 : 1;
  let [y0, x0, y1, x1] = n.map((x) => Math.max(0, Math.min(1, x / s)));
  if (y0 > y1) [y0, y1] = [y1, y0];
  if (x0 > x1) [x0, x1] = [x1, x0];
  if ((x1 - x0) * (y1 - y0) < 0.0005) return null;
  return { x0, y0, x1, y1 };
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;

export type Geometry = {
  angle: WalkAngle;
  framing: number;
  /** edges of the frame the car touches (cut off there) */
  touches: string[];
  /** smallest gap between the car and the frame edge (share of the frame) */
  margin: number;
  /** average gap to the four edges: the room around the car (a classic listing photo has it on every side) */
  room: number;
  area: number;
  /** the car box's width and height (shares of the frame): its shape tells a frame that is still turned 90° */
  boxW: number;
  boxH: number;
  closeup: boolean;
  /** how the angle was decided (for the debug file) */
  why: string;
};

/**
 * One outside frame → angle + framing, from the boxes alone.
 * - Close-up: the car touches 3+ edges, or 2 edges while filling 45 % of the frame, or fills it top to bottom →
 *   exterior_detail (never a slot).
 * - Framing 1-10 from the margins: whole car with room ≥ 8 % → 10; tight (< 3 %) → 6-7; touching one edge → 3;
 *   two edges → 1. A tiny far-away car loses 2-3 points.
 * - Angle: from which end boxes are visible and where they sit inside the car box:
 *     front box only: centred (within 11 % of the car width) or as wide as the car (≥ 85 %) → front; narrow (< 20 %) at one end → side profile;
 *       otherwise a front corner. The nose points to the side of the car box where the front box sits.
 *     rear box only: the same with the rear (rear / side / rear corner); the nose points away from the rear box.
 *     both: one end ≥ 20 % of the car and ≥ 2× the other → that corner; else a side profile. The nose points from the
 *       rear box towards the front box.
 *     neither: the AI's coarse view, without a side (generic corner / side), or a close-up.
 *   Nose right: front right ¾, rear right ¾, right side. Nose left: front left ¾, rear left ¾, left side.
 */
export function outsideGeometry(car: Box | null, front: Box | null, rear: Box | null, view?: string): Geometry {
  if (!car) {
    const a: WalkAngle = view === 'closeup' ? 'exterior_detail' : view === 'front' ? 'front' : view === 'rear' ? 'rear' : view === 'front_corner' ? 'front_three_quarter' : view === 'rear_corner' ? 'rear_three_quarter' : view === 'side' ? 'side' : 'exterior_detail';
    return { angle: a, framing: 3, touches: [], margin: 0, room: 0, area: 0, boxW: 0, boxH: 0, closeup: a === 'exterior_detail', why: 'no car box: AI view only' };
  }
  const gaps: [string, number][] = [
    ['left', car.x0],
    ['top', car.y0],
    ['right', 1 - car.x1],
    ['bottom', 1 - car.y1],
  ];
  const touches = gaps.filter(([, g]) => g < EDGE).map(([e]) => e);
  const margin = Math.min(...gaps.map(([, g]) => g));
  const room = r3(gaps.reduce((a, [, g]) => a + g, 0) / 4);
  const cw = Math.max(1e-6, car.x1 - car.x0);
  const area = cw * (car.y1 - car.y0);
  const ch = car.y1 - car.y0;
  const closeup = touches.length >= 3 || (touches.length >= 2 && area >= 0.45) || (ch >= FULL_H && cw >= 0.3);
  let framing = touches.length ? Math.max(1, 5 - 2 * touches.length) : 6 + Math.min(4, Math.floor(margin / 0.02));
  if (!touches.length && area < 0.04) framing -= 3;
  else if (!touches.length && area < 0.08) framing -= 2;
  framing = Math.max(1, Math.min(10, framing));
  const boxW = r3(cw);
  const boxH = r3(ch);
  if (closeup) return { angle: 'exterior_detail', framing: 1, touches, margin: r3(margin), room, area: r3(area), boxW, boxH, closeup, why: `close-up: touches ${touches.join('+')}, fills ${Math.round(area * 100)}%` };

  // end boxes must overlap the car box (a box drawn on another car is ignored)
  const inside = (b: Box | null) => (b && b.x1 > car.x0 && b.x0 < car.x1 && b.y1 > car.y0 && b.y0 < car.y1 ? b : null);
  const F = inside(front);
  const R = inside(rear);
  const ccx = (car.x0 + car.x1) / 2;
  const cx = (b: Box) => (b.x0 + b.x1) / 2;
  const w = (b: Box) => (b.x1 - b.x0) / cw;
  const name = (kind: 'front_corner' | 'rear_corner' | 'side', right: boolean): WalkAngle =>
    kind === 'front_corner' ? (right ? 'front_right_three_quarter' : 'front_left_three_quarter') : kind === 'rear_corner' ? (right ? 'rear_right_three_quarter' : 'rear_left_three_quarter') : right ? 'right_side' : 'left_side';
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  let angle: WalkAngle;
  let why: string;
  if (F && R) {
    const right = cx(F) > cx(R);
    if (w(F) >= CORNER_W && w(F) >= CORNER_RATIO * w(R)) [angle, why] = [name('front_corner', right), `front ${pct(w(F))} ≫ rear ${pct(w(R))}`];
    else if (w(R) >= CORNER_W && w(R) >= CORNER_RATIO * w(F)) [angle, why] = [name('rear_corner', right), `rear ${pct(w(R))} ≫ front ${pct(w(F))}`];
    else [angle, why] = [name('side', right), `both ends small (front ${pct(w(F))}, rear ${pct(w(R))})`];
    why += `, nose ${right ? 'right' : 'left'}`;
  } else if (F) {
    const off = (cx(F) - ccx) / cw;
    const right = off > 0;
    if (w(F) >= STRAIGHT_W || Math.abs(off) < STRAIGHT_OFF) [angle, why] = ['front', `front box ${pct(w(F))} wide, ${pct(off)} off center`];
    else if (w(F) < CORNER_W) [angle, why] = [name('side', right), `front end only, narrow ${pct(w(F))}, nose ${right ? 'right' : 'left'}`];
    else [angle, why] = [name('front_corner', right), `front box ${pct(w(F))} on the ${right ? 'right' : 'left'}`];
  } else if (R) {
    const off = (cx(R) - ccx) / cw;
    const right = off < 0; // the nose points away from the rear end
    if (w(R) >= STRAIGHT_W || Math.abs(off) < STRAIGHT_OFF) [angle, why] = ['rear', `rear box ${pct(w(R))} wide, ${pct(off)} off center`];
    else if (w(R) < CORNER_W) [angle, why] = [name('side', right), `rear end only, narrow ${pct(w(R))}, nose ${right ? 'right' : 'left'}`];
    else [angle, why] = [name('rear_corner', right), `rear box ${pct(w(R))} on the ${off < 0 ? 'left' : 'right'}`];
  } else {
    angle = view === 'front' ? 'front' : view === 'rear' ? 'rear' : view === 'front_corner' ? 'front_three_quarter' : view === 'rear_corner' ? 'rear_three_quarter' : 'side';
    why = `no end boxes: AI view "${view || '?'}"`;
  }
  return { angle, framing, touches, margin: r3(margin), room, area: r3(area), boxW, boxH, closeup: false, why };
}
