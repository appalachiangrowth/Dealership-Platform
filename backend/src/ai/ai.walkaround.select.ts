/**
 * Walkaround video → listing photos: the choice and the order (pure and deterministic: the same frames and AI answers
 * always give the same photos in the same order). Nothing here deletes a usable car photo for being tight or soft:
 * framing and sharpness only RANK frames. The only frames never used are labels / paperwork, frames without the car,
 * and repeats of a photo already chosen.
 *
 * Order (the dealership reference grid), in four groups:
 *   1. front:      cover (best whole-car front ¾) · the other front ¾ · front · extra front shots
 *   2. side/rear:  left side · rear left ¾ · rear · rear right ¾ · right side · extra side / rear shots
 *   3. interior:   gauges · dashboard · front seats · rear seats · rear seats from the side · extra interior shots
 *   4. cargo etc.: trunk / truck bed · engine bay · wheel · extra shots of these
 * At least GALLERY_MIN photos whenever the video has that many different usable frames, up to GALLERY_MAX.
 */

/** the angles the AI may give a frame (upright frames) */
export const WALK_ANGLES = [
  'front_right_three_quarter', 'front_left_three_quarter', 'front', 'left_side', 'rear_left_three_quarter', 'rear',
  'rear_right_three_quarter', 'right_side', 'front_three_quarter', 'rear_three_quarter', 'side',
  'instrument_cluster', 'dashboard', 'front_seats', 'rear_seats', 'rear_seats_side', 'interior_detail',
  'trunk', 'engine', 'wheel', 'exterior_detail', 'vin_label', 'document', 'no_car',
] as const;
export type WalkAngle = (typeof WALK_ANGLES)[number];

/** the 16 slots of the reference grid, in order */
export const SLOTS = [
  'front_right_three_quarter', 'front_left_three_quarter', 'front',
  'left_side', 'rear_left_three_quarter', 'rear', 'rear_right_three_quarter', 'right_side',
  'instrument_cluster', 'dashboard', 'front_seats', 'rear_seats', 'rear_seats_side',
  'trunk', 'engine', 'wheel',
] as const;
export type Slot = (typeof SLOTS)[number];

export const SLOT_LABEL: Record<string, string> = {
  front_right_three_quarter: 'Front right ¾', front_left_three_quarter: 'Front left ¾', front: 'Front', left_side: 'Left side',
  rear_left_three_quarter: 'Rear left ¾', rear: 'Rear', rear_right_three_quarter: 'Rear right ¾', right_side: 'Right side',
  instrument_cluster: 'Instrument cluster', dashboard: 'Dashboard', front_seats: 'Front seats', rear_seats: 'Rear seats',
  rear_seats_side: 'Rear seats (side)', trunk: 'Trunk / bed', engine: 'Engine bay', wheel: 'Wheel',
  front_three_quarter: 'Front ¾', rear_three_quarter: 'Rear ¾', side: 'Side', interior_detail: 'Interior', exterior_detail: 'Detail',
};

/** the group of every usable angle (0 front · 1 side/rear · 2 interior · 3 cargo, engine, wheel) */
export const GROUP: Record<string, number> = {
  front_right_three_quarter: 0, front_left_three_quarter: 0, front: 0, front_three_quarter: 0,
  left_side: 1, rear_left_three_quarter: 1, rear: 1, rear_right_three_quarter: 1, right_side: 1, rear_three_quarter: 1, side: 1, exterior_detail: 1,
  instrument_cluster: 2, dashboard: 2, front_seats: 2, rear_seats: 2, rear_seats_side: 2, interior_detail: 2,
  trunk: 3, engine: 3, wheel: 3,
};
/** a generic answer (side not told) may fill these slots when no exact frame exists */
const FALLBACK: Record<string, string[]> = {
  front_right_three_quarter: ['front_three_quarter'], front_left_three_quarter: ['front_three_quarter'],
  rear_left_three_quarter: ['rear_three_quarter'], rear_right_three_quarter: ['rear_three_quarter'],
  left_side: ['side'], right_side: ['side'], rear_seats: ['rear_seats_side'], rear_seats_side: ['rear_seats'],
};
export const EXTERIOR = new Set<string>(['front_right_three_quarter', 'front_left_three_quarter', 'front', 'left_side', 'rear_left_three_quarter', 'rear', 'rear_right_three_quarter', 'right_side', 'front_three_quarter', 'rear_three_quarter', 'side']);
/** usable only to reach the minimum, after every proper shot */
const DETAIL = new Set<string>(['exterior_detail', 'interior_detail']);
/** never a listing photo */
export const NEVER = new Set<string>(['vin_label', 'document', 'no_car']);

export const GALLERY_MIN = 18;
export const GALLERY_MAX = 24;

/** one frame: where it is in the video, how sharp it measured, its picture signature and what the AI saw */
export type WalkFrame = {
  n: number;
  t: number;
  /** measured sharpness (any scale; compared within the video) */
  sharp: number;
  /** picture signature (ai.walkaround.media.ts grayStats) */
  sig: number[];
  /** a photo the dealer took with the shutter while filming */
  manual?: boolean;
  ai: { angle: WalkAngle; framing: number; sharpness: number; room?: number } | null;
};
export type Pick = { n: number; angle: string; slot: Slot | 'extra'; group: number; score: number };

/** coarse signature (2 × 2 blocks): tolerant of the small shifts of a handheld phone */
function coarse(s: number[], w = 24, h = 14): number[] {
  const o: number[] = [];
  for (let y = 0; y < h; y += 2)
    for (let x = 0; x < w; x += 2) {
      let t = 0;
      let k = 0;
      for (let dy = 0; dy < 2; dy++)
        for (let dx = 0; dx < 2; dx++)
          if (y + dy < h && x + dx < w) {
            t += s[(y + dy) * w + x + dx] ?? 0;
            k++;
          }
      o.push(k ? t / k : 0);
    }
  return o;
}
function diff(a: number[], b: number[]) {
  let d = 0;
  const n = Math.min(a.length, b.length) || 1;
  for (let i = 0; i < n; i++) d += Math.abs(a[i] - b[i]);
  return d / n;
}

/**
 * Repeat rules, measured on real walkaround videos (coarse signature: the same shot 6-22, other views 11-53):
 * - a second photo of the SAME angle must come from another moment of the walkaround: ≥ minGap seconds away and
 *   looking different (coarse ≥ sameAngleDiff);
 * - photos of DIFFERENT angles are the same shot only when they look nearly identical and are close in time
 *   (the AI calling one shot "front ¾" and "front").
 */
export type RepeatRule = { minGap: number; sameAngleDiff: number };
export const STRICT: RepeatRule = { minGap: 3, sameAngleDiff: 14 };
const RELAXED: RepeatRule[] = [{ minGap: 2, sameAngleDiff: 12 }, { minGap: 1.2, sameAngleDiff: 10 }];
const CROSS_DIFF = 10;
const STILL = new Set<string>(['wheel', 'engine', 'instrument_cluster', 'trunk', 'dashboard', 'front_seats', 'rear_seats', 'rear_seats_side', 'interior_detail']);
const CROSS_GAP = 1.5;
/** never two photos this close in time, whatever they show */
const MIN_ANY_GAP = 0.5;

/**
 * The rank of a frame (whole numbers): outside shots mostly by framing (whole car with margin first), inside shots
 * mostly by sharpness; the measured sharpness breaks ties of the AI's scores. A clean dealer snapshot gets a small
 * bonus within its own angle. Close-ups of details rank below every proper shot.
 */
export function walkScore(f: WalkFrame, maxSharp: number) {
  if (!f.ai) return 0;
  const m = Math.round((f.sharp / Math.max(1e-9, maxSharp)) * 10);
  const fr = Math.max(1, Math.min(10, Math.round(f.ai.framing || 1)));
  const sh = Math.max(1, Math.min(10, Math.round(f.ai.sharpness || 1)));
  // outside shots: room around the car (average gap to the four edges, from the boxes) breaks ties between whole-car
  // shots: the car with space on every side is the listing photo, a car filling the frame edge to edge is not
  const room = EXTERIOR.has(f.ai.angle) ? Math.round(Math.min(0.4, f.ai.room ?? 0) * 50) : 0;
  const base = EXTERIOR.has(f.ai.angle) ? fr * 12 + sh * 6 + m * 3 + room : fr * 5 + sh * 10 + m * 4;
  return base + (f.manual && sh >= 6 ? 15 : 0) - (DETAIL.has(f.ai.angle) ? 200 : 0);
}

export function selectWalkaround(frames: WalkFrame[]): { photos: Pick[]; missing: string[] } {
  const maxSharp = Math.max(1e-9, ...frames.map((f) => f.sharp));
  const fam = (a: string) => (a === 'front_three_quarter' ? 'front_corner' : a === 'rear_three_quarter' ? 'rear_corner' : a);
  const pool = frames
    .filter((f) => f.ai && !NEVER.has(f.ai.angle) && GROUP[f.ai.angle] !== undefined)
    .map((f) => ({ ...f, angle: f.ai!.angle as string, c: coarse(f.sig) }))
    .sort((a, b) => a.n - b.n);
  type P = (typeof pool)[number];
  /**
   * The rank of a frame (whole numbers, ties broken by frame number): outside shots are ranked mostly by framing
   * (whole car with margin first), inside shots mostly by sharpness; the measured sharpness breaks ties of the AI's
   * scores. A clean dealer snapshot gets a small bonus within its own angle. Close-ups of details rank below every
   * proper shot.
   */
  const score = (f: P) => walkScore(f, maxSharp);
  const rank = (a: P, b: P) => score(b) - score(a) || a.n - b.n;
  const chosen: { f: P; angle: string }[] = [];
  const clash = (f: P, rule: RepeatRule) =>
    chosen.some(({ f: g, angle }) => {
      const dt = Math.abs(f.t - g.t);
      if (dt < MIN_ANY_GAP || f.n === g.n) return true;
      const d = diff(f.c, g.c);
      // a still subject (wheel, engine, gauges, bed, cabin) filmed twice within seconds is the same photo: the strict
      // rule always applies to it; only outside angles (the view changes as the dealer walks) may be relaxed
      const r = STILL.has(f.angle) ? STRICT : rule;
      if (fam(angle) === fam(f.angle)) return dt < r.minGap || d < r.sameAngleDiff;
      return d < CROSS_DIFF && dt < CROSS_GAP;
    });
  const used = new Set<number>();
  const filled = new Map<Slot, P>();
  const take = (slot: Slot, f: P | undefined) => {
    if (!f) return;
    filled.set(slot, f);
    used.add(f.n);
    chosen.push({ f, angle: f.angle });
  };
  const of = (angles: string[]) => pool.filter((f) => angles.includes(f.angle) && !used.has(f.n)).sort(rank);

  // 1. the cover, as in the reference grid: the best FRONT RIGHT ¾ whenever the video has a clean whole-car one
  //    (framing 6+: nothing cut off, sharpness 5+); otherwise the best front ¾ of either side, else the best front, else
  //    the best outside shot of any angle
  const corners = of(['front_right_three_quarter', 'front_left_three_quarter', 'front_three_quarter']);
  const cleanRight = corners.filter((f) => f.angle === 'front_right_three_quarter' && f.ai!.framing >= 6 && f.ai!.sharpness >= 5);
  const cover =
    cleanRight[0] ||
    corners[0] ||
    of(['front'])[0] ||
    of([...EXTERIOR])[0];
  const coverSlot: Slot = cover && cover.angle === 'front_left_three_quarter' ? 'front_left_three_quarter' : 'front_right_three_quarter';
  if (cover) take(coverSlot, cover);

  // 2. every other slot in grid order: its best frame (exact angle first, then a generic answer) that is not a repeat
  for (const slot of SLOTS) {
    if (filled.has(slot)) continue;
    const exact = of([slot]).find((f) => !clash(f, STRICT));
    const generic = exact ? undefined : of(FALLBACK[slot] || []).find((f) => !clash(f, STRICT));
    if (slot === 'front' && !exact && cover && cover.angle === 'front') continue;
    take(slot, exact || generic);
  }

  // 3. extras up to GALLERY_MIN, then up to GALLERY_MAX while they are good shots: the best remaining frames, at most
  //    3 per angle; the repeat rule relaxes step by step only while the minimum is not reached. Detail close-ups only
  //    when nothing else is left.
  const extras: P[] = [];
  const perAngle = (a: string) => chosen.filter((c) => fam(c.angle) === fam(a)).length;
  const good = (f: P) => (EXTERIOR.has(f.angle) ? f.ai!.framing >= 6 && f.ai!.sharpness >= 6 : f.ai!.sharpness >= 6);
  const total = () => filled.size + extras.length;
  const fill = (rule: RepeatRule, allowDetail: boolean, cap: number, limit: number, onlyGood: boolean) => {
    for (const f of pool.filter((x) => !used.has(x.n)).sort(rank)) {
      if (total() >= limit) return;
      if (DETAIL.has(f.angle) && !allowDetail) continue;
      if (onlyGood && !good(f)) continue;
      if (perAngle(f.angle) >= cap || clash(f, rule)) continue;
      extras.push(f);
      used.add(f.n);
      chosen.push({ f, angle: f.angle });
    }
  };
  fill(STRICT, false, 3, GALLERY_MIN, false);
  for (const r of RELAXED) if (total() < GALLERY_MIN) fill(r, false, 4, GALLERY_MIN, false);
  if (total() < GALLERY_MIN) fill(RELAXED[RELAXED.length - 1], true, 6, GALLERY_MIN, false);
  fill(STRICT, false, 3, GALLERY_MAX, true);

  // 4. the order: cover, then each group — its slots in grid order, then its extras (grid order of their angle, best
  //    first within an angle)
  const slotIndex = (a: string) => {
    const i = (SLOTS as readonly string[]).indexOf(a);
    if (i >= 0) return i;
    const g = Object.entries(FALLBACK).find(([, v]) => v.includes(a));
    return g ? (SLOTS as readonly string[]).indexOf(g[0]) + 0.5 : 99;
  };
  const out: Pick[] = [];
  if (cover) out.push({ n: cover.n, angle: cover.angle, slot: coverSlot, group: 0, score: score(cover) });
  for (let g = 0; g < 4; g++) {
    for (const slot of SLOTS) {
      const f = filled.get(slot);
      if (!f || f === cover || GROUP[slot] !== g) continue;
      out.push({ n: f.n, angle: f.angle, slot, group: g, score: score(f) });
    }
    extras
      .filter((f) => GROUP[f.angle] === g)
      // good shots first (grid order of their angle), weaker fill-ups (tight or soft) at the end of the group
      .sort((a, b) => Number(good(b)) - Number(good(a)) || slotIndex(a.angle) - slotIndex(b.angle) || rank(a, b))
      .forEach((f) => out.push({ n: f.n, angle: f.angle, slot: 'extra', group: g, score: score(f) }));
  }
  return { photos: out, missing: SLOTS.slice(0, 8).filter((s) => !filled.has(s)) };
}

/**
 * Where the true bottom of each frame is, smoothed over time (frames in video order). A phone is held the same way for
 * seconds at a time, so each frame takes the weighted majority of itself and its neighbours (±2 frames): one misread
 * frame is outvoted, while a real turn of the phone (several frames in a row) is kept. A confident answer weighs more,
 * and outside shots (the ground is unmistakable) weigh more than cabin shots. A tie keeps the frame's own answer.
 */
export type EdgeVote = { edge: 'bottom' | 'left' | 'top' | 'right'; weight: number };
export function smoothEdges(votes: EdgeVote[]): EdgeVote['edge'][] {
  return votes.map((own, i) => {
    const tally = new Map<string, number>();
    for (let j = Math.max(0, i - 2); j <= Math.min(votes.length - 1, i + 2); j++) {
      const w = votes[j].weight * (j === i ? 1.5 : 1);
      tally.set(votes[j].edge, (tally.get(votes[j].edge) || 0) + w);
    }
    let best = own.edge;
    let most = tally.get(own.edge) || 0;
    for (const [e, w] of tally) if (w > most + 1e-9) [best, most] = [e as EdgeVote['edge'], w];
    return best;
  });
}

/**
 * Same smoothing with several weighted votes per frame (the AI's answer and the sky test): each frame takes the edge
 * with the most weight over itself (×1.5) and its neighbours (±2 frames); a tie keeps the frame's own leader.
 */
export type EdgeTally = Partial<Record<EdgeVote['edge'], number>>;
export function smoothTallies(tallies: EdgeTally[]): EdgeVote['edge'][] {
  const lead = (t: EdgeTally): EdgeVote['edge'] => (Object.entries(t).sort((a, b) => b[1]! - a[1]!)[0]?.[0] as EdgeVote['edge']) || 'bottom';
  // a frame with no vote at all takes the votes of the nearest frame that has some (the phone is held the same way
  // for long stretches)
  const has = (t: EdgeTally) => Object.values(t).some((w) => (w || 0) > 0);
  // (the nearest six frames with votes, on both sides, the closer the more weight: one fooled frame can't decide)
  tallies = tallies.map((t, i) => {
    if (has(t)) return t;
    const near = tallies
      .map((x, j) => ({ x, d: Math.abs(i - j) }))
      .filter(({ x, d }) => d > 0 && has(x))
      .sort((a, b) => a.d - b.d)
      .slice(0, 6);
    const sum: EdgeTally = {};
    for (const { x, d } of near) for (const [e, w] of Object.entries(x)) sum[e as EdgeVote['edge']] = (sum[e as EdgeVote['edge']] || 0) + w! / d;
    return sum;
  });
  return tallies.map((own, i) => {
    const sum: EdgeTally = {};
    for (let j = Math.max(0, i - 2); j <= Math.min(tallies.length - 1, i + 2); j++)
      for (const [e, w] of Object.entries(tallies[j])) sum[e as EdgeVote['edge']] = (sum[e as EdgeVote['edge']] || 0) + w! * (j === i ? 1.5 : 1);
    const mine = lead(own);
    let best = mine;
    let most = sum[mine] || 0;
    for (const [e, w] of Object.entries(sum)) if (w! > most + 1e-9) [best, most] = [e as EdgeVote['edge'], w!];
    return best;
  });
}
