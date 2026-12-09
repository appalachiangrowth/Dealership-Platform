import { VIDEO_RULES, VIDEO_SHAPE } from './ai.vehicle.js';
import { WALK_ANGLES } from './ai.walkaround.select.js';

/**
 * Step 1 (frames exactly as stored): where the true bottom of each frame is. The answers are smoothed over time by
 * the server (smoothEdges), so one misread frame can't turn its photo.
 */
export const ORIENT_PROMPT = `These are frames of ONE car walkaround video, shown exactly as stored. The person filming may have held the phone sideways, so many frames can be turned. Judge EACH frame on its own.
Find the TRUE BOTTOM of the scene:
- outside the car: the ground / asphalt and the bottom of the tyres (roof and sky are the top)
- inside the car: floor mats, footwells, seat cushions, the base of the centre console, the bottom of the steering wheel (headliner, sun visors and headrest tops are the top; text must read normally once upright)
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

/** Step 2 (frames turned upright): the vehicle facts (same rules as before) and what every frame is worth as a photo. */
export const WALK_RULES = `${FINDING_RULES}
- frames: one entry for EVERY frame (all frames are upright now). Judge each as a photo for a car dealership's online inventory.
  n = frame number.
  angle = what the frame mainly shows. LEFT / RIGHT are the CAR's own sides (left = driver side, right = passenger side), decided from where the car's NOSE points in the picture:
    front_right_three_quarter: the front plus the car's RIGHT side; the nose points to the RIGHT of the picture and the side runs off to the left (the hero cover shot)
    front_left_three_quarter: the front plus the car's LEFT side; the nose points to the LEFT of the picture and the side runs off to the right
    front: straight-on front, grille centred, both headlights about equally big
    left_side: side profile of the LEFT side; the nose points to the LEFT of the picture
    rear_left_three_quarter: the rear plus the car's LEFT side; the nose (far end) points to the LEFT
    rear: straight-on rear, both tail lights about equally big
    rear_right_three_quarter: the rear plus the car's RIGHT side; the nose (far end) points to the RIGHT
    right_side: side profile of the RIGHT side; the nose points to the RIGHT of the picture
    front_three_quarter / rear_three_quarter / side: a front corner / rear corner / side profile when you can't tell left from right
    instrument_cluster: the gauges / odometer display
    dashboard: a wide view of the dashboard, centre screen and console (steering wheel included)
    front_seats: the front seats, usually through an open front door
    rear_seats: the rear seats (straight on or through a rear door)
    rear_seats_side: the rear seats and legroom at an angle from an open rear door
    trunk: an open trunk, hatch or truck bed (cargo area)
    engine: the open engine bay
    wheel: a wheel and tyre close-up
    exterior_detail: a close-up of one part of the outside (a panel, door, handle, light, badge, mirror, grille) that is not a whole-car shot
    interior_detail: a close-up inside (a door panel, a sill, part of a seat, a switch)
    vin_label: a VIN sticker or plate, door-jamb barcode label, tyre placard, emissions decal, window sticker (never a listing photo)
    document: paperwork
    no_car: no car to speak of (ground, sky, feet, a person, a blur between two shots)
  facing (outside views only, else "none"): where the car's nose points in the picture: "left", "right", "toward" (straight front) or "away" (straight rear).
  framing 1-10: outside shots: 10 = the whole car (both bumpers or the end of the truck bed, the roof, all tyres) inside the frame with comfortable space around it; 7 = whole car, a little tight; 5 = an edge just cuts a bumper, the bed end, the roof or a wheel; 1-3 = a large part of the car is cut off or it is a close-up. Inside / engine / trunk / wheel: 10 = the whole subject clearly shown and well composed, 1 = barely visible or cramped.
  sharpness 1-10: 10 = tack sharp and well lit; 7 = normal clean phone-video frame; 4 = visibly soft, dark or slightly motion-blurred; 1 = smeared.
- vin_frames: frame numbers where a VIN sticker / plate is visible (even if too small to read). odometer_frames: frame numbers where the odometer / instrument cluster is visible.`;

export const WALK_SHAPE = `${FINDING_SHAPE}"frames":[{"n":1,"angle":"${WALK_ANGLES.join('|')}","facing":"left|right|toward|away|none","framing":8,"sharpness":7}],"vin_frames":[],"odometer_frames":[],"spoken_notes":[]}`;
