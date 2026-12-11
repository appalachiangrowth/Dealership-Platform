import { VIDEO_RULES, VIDEO_SHAPE } from './ai.vehicle.js';

/**
 * Step 1 (frames exactly as stored): where the true bottom of each frame is. The answers are smoothed over time by
 * the server (smoothEdges), so one misread frame can't turn its photo.
 */
export const ORIENT_PROMPT = `These are frames of ONE car walkaround video, shown exactly as stored. The person filming may have held the phone sideways, so many frames can be turned. Judge EACH frame on its own.
Find the TRUE BOTTOM of the scene:
- outside the car: the ground / asphalt and the bottom of the tires (roof and sky are the top)
- inside the car: floor mats, footwells, seat cushions, the base of the center console, the bottom of the steering wheel (headliner, sun visors and headrest tops are the top; text must read normally once upright)
- engine bay / trunk / truck bed: the bumper or grille lip, or the cargo floor (an open hood or lid is the top)
- a label or sticker: its text must read normally once upright
bottom_edge = which edge of the frame, as you see it now, the true bottom is on: "bottom" (already upright), "left", "top" (upside down) or "right".
sure = true when the ground, floor or text makes it obvious; false when you are guessing.
outside = true when the frame shows the car from outside with the ground visible.
Reply with ONLY this JSON: {"frames":[{"n":1,"bottom_edge":"bottom|left|top|right","sure":true,"outside":true}]}`;

/** the vehicle-fact rules of the existing video prompt: everything except its frame rules (replaced below) */
const FINDING_RULES = (() => {
  const lines = VIDEO_RULES.split('\n');
  const i = lines.findIndex((l) => l.startsWith('- frames:'));
  if (i < 0) return VIDEO_RULES;
  // after the frames block: its other top-level rules (spoken notes, condition, evidence), not vin_frames (re-stated below)
  const tail = lines.slice(i + 1).filter((l) => l.startsWith('- ') && !l.startsWith('- vin_frames'));
  return [...lines.slice(0, i), ...tail].join('\n').trimEnd();
})();
const FINDING_SHAPE = (() => {
  const i = VIDEO_SHAPE.indexOf('"frames":');
  return i > 0 ? VIDEO_SHAPE.slice(0, i) : '{';
})();

/** the kinds of frame the AI names (outside shots are then measured from their boxes, see ai.walkaround.geometry.ts) */
export const WALK_KINDS = [
  'exterior', 'wheel', 'instrument_cluster', 'dashboard', 'front_seats', 'rear_seats', 'rear_seats_side', 'trunk', 'engine',
  'interior_detail', 'exterior_detail', 'vin_label', 'document', 'no_car',
] as const;

/**
 * Step 2 (frames turned upright): the vehicle facts (same rules as before) and, per frame, what it shows. Outside
 * shots get three boxes (whole car, front end, rear end): angle, left / right, cropping and close-ups are worked out
 * from them on the server, never from the AI's words.
 */
export const WALK_RULES = `${FINDING_RULES}
- frames: one entry for EVERY frame (all frames are upright now). The car being sold is the one this video is about: the biggest, sharpest, most central car; ignore other parked cars.
  n = frame number.
  kind = what the frame mainly shows:
    exterior: the car from outside, whole or partly (any angle: front, corner, side, rear)
    wheel: a wheel / tire close-up
    instrument_cluster: the gauges / odometer display
    dashboard: a wide view of the dashboard, center screen and console (steering wheel included); the dashboard is the main subject
    front_seats: a clear view of the front seats (seat backs and cushions) through an open front door; the seats are the main subject
    rear_seats: the rear seats seen straight on
    rear_seats_side: the rear seats and legroom at an angle from an open rear door
    trunk: an open trunk, hatch or truck bed (cargo area)
    engine: the open engine bay
    interior_detail: a close-up inside: part of one seat, a door sill or door panel, a floor mat, a switch, or a blurred / tilted glimpse of the cabin
    exterior_detail: a close-up of a small part outside (a badge, mirror, handle, light, emblem) with no shape of the car
    vin_label: a VIN sticker or plate, door-jamb barcode label, tire placard, emissions decal, window sticker
    document: paperwork
    no_car: no car to speak of (ground, sky, feet, a person, a blur between two shots)
  For kind "exterior" ONLY, draw boxes as [ymin, xmin, ymax, xmax] on a 0-1000 scale of this frame:
    car_box: the WHOLE visible part of the car being sold, from its outermost left to outermost right point and from the roof to the bottom of the tires. If the car runs off the frame, the box runs to that edge (0 or 1000).
    front_box: the car's FRONT END as seen in this frame: grille, headlights and front bumper together. In a side view this is the small headlight / front-bumper end. null if no part of the front end is visible.
    rear_box: the car's REAR END as seen in this frame: tail lights, tailgate / trunk lid and rear bumper together. In a side view this is the small tail-light / rear-bumper end. null if no part of the rear end is visible.
    view = your coarse view, only used when the boxes are missing: "front", "front_corner", "side", "rear_corner", "rear" or "closeup".
  For every other kind: car_box, front_box and rear_box are null; framing 1-10 = how well the subject is shown (10 = the whole subject clear and well composed; 1-3 = only a small part, cramped, cut or a blurred glimpse).
  sharpness 1-10 (every frame): 10 = tack sharp and well lit; 7 = normal clean phone-video frame; 4 = visibly soft, dark or slightly motion-blurred; 1 = smeared.
- vin_frames: frame numbers where a VIN sticker / plate is visible (even if too small to read). odometer_frames: frame numbers where the odometer / instrument cluster is visible.`;

export const WALK_SHAPE = `${FINDING_SHAPE}"frames":[{"n":1,"kind":"${WALK_KINDS.join('|')}","car_box":[120,80,860,940],"front_box":[400,600,860,940],"rear_box":null,"view":"front_corner","framing":null,"sharpness":7},{"n":2,"kind":"dashboard","car_box":null,"front_box":null,"rear_box":null,"view":null,"framing":8,"sharpness":7}],"vin_frames":[],"odometer_frames":[],"spoken_notes":[]}`;
