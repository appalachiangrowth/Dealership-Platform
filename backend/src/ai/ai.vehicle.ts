/** AI Quick Add — VIN record (NHTSA vPIC), prompts and clean-up of the AI answers. Values use the portal's own spelling. */

type Rec = Record<string, unknown>;

const pick = (r: Rec, k: string) => {
  const v = String(r?.[k] ?? '').trim();
  return v !== '' && v !== 'Not Applicable' && v !== '0' ? v : '';
};

function niceMake(m: string) {
  return m
    .split(/([\s-])/)
    .map((w) => (w.length <= 3 && /^[A-Z]+$/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
    .join('');
}

function mapBody(b: string) {
  const x = b.toLowerCase();
  if (!x) return '';
  const table: [string, string][] = [
    ['pickup', 'Truck'], ['sport utility', 'SUV'], ['suv', 'SUV'], ['crossover', 'SUV'], ['minivan', 'Minivan'], ['convertible', 'Convertible'],
    ['cabriolet', 'Convertible'], ['coupe', 'Coupe'], ['wagon', 'Wagon'], ['hatchback', 'Hatchback'], ['liftback', 'Hatchback'], ['sedan', 'Sedan'],
    ['saloon', 'Sedan'], ['cargo van', 'Cargo Van'], ['van', 'Van / Passenger Van'],
  ];
  for (const [k, v] of table) if (x.includes(k)) return v;
  return '';
}
function mapDrive(d: string) {
  const x = d.toLowerCase();
  if (!x) return '';
  if (/awd|all-wheel|all wheel/.test(x)) return 'All-Wheel Drive';
  if (/4wd|4x4|4-wheel|four/.test(x)) return 'Four-Wheel Drive';
  if (/fwd|front/.test(x)) return 'Front-Wheel Drive';
  if (/rwd|rear/.test(x)) return 'Rear-Wheel Drive';
  if (/2wd|4x2|two[\s-]?wheel|2[\s-]?wheel/.test(x)) return 'Two-Wheel Drive'; // NHTSA "4x2" / "2WD"
  return '';
}
function mapTrans(t: string) {
  const x = t.toLowerCase();
  if (!x) return '';
  if (/cvt|continuously/.test(x)) return 'CVT';
  if (/dual|dct/.test(x)) return 'Dual-Clutch';
  if (/manual|standard/.test(x)) return 'Manual';
  if (x.includes('auto')) return 'Automatic';
  return '';
}
function mapFuel(r: Rec) {
  const f = pick(r, 'FuelTypePrimary').toLowerCase();
  const e = pick(r, 'ElectrificationLevel').toLowerCase();
  if (/phev|plug/.test(e)) return 'Plug-in Hybrid';
  if (e.includes('bev') || f.includes('electric')) return 'Electric';
  if (/hev|hybrid/.test(e)) return 'Hybrid';
  if (f.includes('diesel')) return 'Diesel';
  if (/gasoline|flexible/.test(f)) return 'Gasoline';
  return '';
}
function mapType(t: string) {
  const x = t.toLowerCase();
  if (x.includes('truck')) return 'Truck';
  if (x.includes('multipurpose') || x.includes('mpv')) return 'SUV';
  if (x.includes('motorcycle')) return 'Motorcycle';
  if (x.includes('bus') || x.includes('van')) return 'Van';
  if (x.includes('passenger car')) return 'Car';
  return '';
}

const SAFETY_NAMES: Record<string, string> = {
  ABS: 'Anti-lock brakes (ABS)', ESC: 'Electronic stability control', TractionControl: 'Traction control', TPMS: 'Tire pressure monitoring',
  RearVisibilitySystem: 'Backup camera', BackupCamera: 'Backup camera', BlindSpotMon: 'Blind-spot warning', BlindSpotWarning: 'Blind-spot warning',
  BlindSpotIntervention: 'Blind-spot intervention', LaneDepartureWarning: 'Lane departure warning', LaneKeepSystem: 'Lane keeping assist',
  LaneCenteringAssistance: 'Lane centering assist', ForwardCollisionWarning: 'Forward collision warning', CIB: 'Automatic emergency braking',
  DynamicBrakeSupport: 'Dynamic brake support', PedestrianAutomaticEmergencyBraking: 'Pedestrian emergency braking', AdaptiveCruiseControl: 'Adaptive cruise control',
  RearCrossTrafficAlert: 'Rear cross-traffic alert', RearAutomaticEmergencyBraking: 'Rear automatic braking', ParkAssist: 'Park assist',
  AdaptiveDrivingBeam: 'Adaptive headlights', AutomaticHeadlampsSwitching: 'Automatic high beams', DaytimeRunningLight: 'Daytime running lights',
  KeylessIgnition: 'Keyless ignition', AutoReverseSystem: 'Auto-reverse windows', CAN_AACN: 'Automatic crash notification',
};
/** Safety equipment the manufacturer reported as "Standard" in the official record. */
function vinSafety(r: Rec) {
  const out: string[] = [];
  for (const [k, v] of Object.entries(r || {})) {
    if (String(v ?? '').trim() !== 'Standard') continue;
    const label = SAFETY_NAMES[k] || k.replace(/(?<!^)([A-Z][a-z])/g, ' $1').trim();
    if (!out.includes(label)) out.push(label);
  }
  return out;
}

export function mapNhtsa(r: Rec) {
  const disp = pick(r, 'DisplacementL');
  const cyl = pick(r, 'EngineCylinders');
  const turbo = pick(r, 'Turbo') === 'Yes';
  const cylTxt = cyl ? (['6', '8', '10', '12'].includes(cyl) && /v/i.test(pick(r, 'EngineConfiguration')) ? ` V${cyl}` : ` ${cyl}-cylinder`) : '';
  const engine = disp ? `${Number(disp).toFixed(1)}L${cylTxt}${turbo ? ' Turbo' : ''}` : '';
  // trim: only NHTSA's own Trim / Trim2 — never "Series" (chassis / model codes such as "1500", "JK", "3 Series"),
  // and never just the model name again ("F-150" / "F-150"); nothing found = empty, for the dealer to fill in
  const model = pick(r, 'Model');
  const same = (a: string, b: string) => a.toLowerCase().replace(/[\s-]+/g, '') === b.toLowerCase().replace(/[\s-]+/g, '');
  const trim = [pick(r, 'Trim'), pick(r, 'Trim2')]
    .filter((x) => x && !(model && same(x, model)))
    .join(' ')
    .trim()
    .toUpperCase();
  const codes = (pick(r, 'ErrorCode') || '0').split(',').map((c) => c.trim());
  const clean = codes.every((c) => c === '0');
  const hp = pick(r, 'EngineHP');
  return {
    fields: {
      year: pick(r, 'ModelYear'),
      make: niceMake(pick(r, 'Make')),
      model,
      trim,
      body: mapBody(pick(r, 'BodyClass')),
      vtype: mapType(pick(r, 'VehicleType')),
      engine,
      cyl,
      hp: hp ? String(Math.round(Number(hp))) : '',
      fuel: mapFuel(r),
      drive: mapDrive(pick(r, 'DriveType')),
      trans: mapTrans(pick(r, 'TransmissionStyle')),
      doors: pick(r, 'Doors'),
      seats: pick(r, 'Seats'),
    },
    clean,
    warnings: clean ? [] : [pick(r, 'ErrorText')].filter(Boolean),
    safety: vinSafety(r),
    manufacturer: pick(r, 'Manufacturer'),
    plant: [pick(r, 'PlantCity'), pick(r, 'PlantCountry')].filter(Boolean).join(', '),
  };
}

/** The 9th character of a VIN is a check digit: a misread VIN is caught. */
export function vinOk(v: unknown): boolean {
  const s = String(v || '').toUpperCase();
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(s)) return false;
  const map: Record<string, number> = { A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8, J: 1, K: 2, L: 3, M: 4, N: 5, P: 7, R: 9, S: 2, T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9 };
  const w = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += (/\d/.test(s[i]) ? Number(s[i]) : map[s[i]]) * w[i];
  const cd = sum % 11 === 10 ? 'X' : String(sum % 11);
  return cd === s[8];
}

/* ---------- prompts ---------- */
export const FAST_RULES = `You fill in a car dealer's vehicle listing from their photos. Accuracy beats completeness.
RULES
- Report ONLY what is clearly visible. Never add equipment just because this model usually has it.
- transmission: Automatic only if a P-R-N-D gear selector, dial or buttons is clearly visible; Manual only if an H-pattern gear stick (clutch pedal) is visible; otherwise null.
- Not visible or unsure → value null. Null is a good answer.
- Colours: closest plain name from the allowed list. Silver vs gray or black vs dark blue unclear → confidence medium/low.
- Do NOT report the interior colour or the seat / interior material (cloth, leather …), not even as a feature: the dealer always chooses them.
- odometer_miles: only if the odometer number is sharp; miles only (km display → null). Digits only.
- vin_in_photo: only if readable.
- vehicle_matches_vin.status: mismatch only if badges/shape clearly show another make or model.
- Never guess accidents, owners or mechanical condition. condition_notes = visible damage, wear or warning lights only.
- evidence: at most 6 words, start with the photo number, e.g. "Photo 9: front bumper".
- photos: one entry for EVERY photo: n = photo number, angle = what it mainly shows (front_left = front three-quarter from driver side, front_right = front three-quarter from passenger side, left/right = side profile, rear_left/rear_right = rear three-quarter, interior_front = view into the front cabin, console = centre screen/console, vin_label = VIN sticker, document = paperwork), quality 1-5 (5 = sharp, well lit, whole subject in frame; 1 = blurry, dark or cut off).
- best_cover_photo: the best front three-quarter exterior photo (the listing cover).
- description: 60-100 words, friendly and professional, plain text, using ONLY the VIN record and what you saw. No price, VIN, mileage, owners, accidents, warranty or financing. End with an invitation to visit or contact the dealership.`;

export const FAST_SHAPE =
  '{"vehicle_matches_vin":{"status":"match|mismatch|unsure","note":""},"exterior_color":{"value":"Black|White|Silver|Gray|Blue|Red|Green|Brown|Beige|Gold|Orange|Yellow|Purple|null","confidence":"high|medium|low","evidence":""},"transmission":{"value":"Automatic|Manual|null","confidence":"","evidence":""},"odometer_miles":{"value":"integer or null","confidence":"","evidence":""},"vin_in_photo":{"value":"string or null","confidence":"","evidence":""},"features":[{"name":"","confidence":"","evidence":""}],"safety_features":[{"name":"","confidence":"","evidence":""}],"visible_condition_notes":[{"note":"","evidence":""}],"photos":[{"n":1,"angle":"front_left|front|front_right|left|right|rear_left|rear|rear_right|wheel|interior_front|dashboard|odometer|console|front_seats|rear_seats|trunk|engine|detail|damage|vin_label|document|other","quality":5}],"best_cover_photo":"integer or null","description":""}';

export const VIDEO_RULES = `These are still frames from a car dealer's walkaround video of ONE vehicle, plus (if given) the audio of the dealer talking while filming. Accuracy beats completeness.
- transmission: Automatic only if a P-R-N-D gear selector, dial or buttons is clearly visible; Manual only if an H-pattern gear stick (clutch pedal) is visible; otherwise null.
RULES
- Report ONLY what is clearly visible or clearly said. Never add equipment just because this model usually has it. Unsure → null.
- vin_in_video: read the 17-character VIN only if clearly readable (door sticker, windshield plate, paperwork). Copy exactly. Otherwise null.
- odometer_miles: only if the odometer number is sharp; miles only. Digits only.
- seen_vehicle: make and model from badges/shape, e.g. "Buick Lucerne", or null.
- Colours: closest plain name from the allowed list; ambiguous lighting → confidence medium/low.
- Do NOT report the interior colour or the seat / interior material (cloth, leather …), not even as a feature: the dealer always chooses them.
- frames: one entry for EVERY frame. Judge each frame as a photo a car dealership would publish in its inventory listing, aiming to capture a complete 8–15 photo dealership gallery (all exterior angles + dashboard + front & rear interior + wheels/trunk/engine).
  n = frame number.
  bottom_edge (MANDATORY, judge EVERY frame on its own): dealers turn and flip the phone during a walkaround (often when they step inside the car), so neighbouring frames can be turned differently. Never copy the orientation of other frames. Find the TRUE BOTTOM of the scene and say which edge of the image, as you see it now, it is on:
    - Exterior (whole car, wheels, engine bay seen from outside): the ground / asphalt / pavement and the bottom of the tyres are the TRUE BOTTOM; the roof and the sky are the TRUE TOP.
    - Interior (dashboard, interior_front, interior_rear, odometer): floor mats, footwells, seat cushions, the base of the centre console and the bottom of the steering wheel are the TRUE BOTTOM; the roof headliner, sun visors, top of the windshield and headrest tops are the TRUE TOP. Text on the screen and the gauges must read normally once upright.
    - Engine and trunk: the front bumper / grille lip or the cargo floor mat is the TRUE BOTTOM; the open hood underside or the open trunk lid is the TRUE TOP.
    bottom_edge = "bottom" (already upright), "left" (true bottom is on the LEFT edge now), "top" (upside down: true bottom is on the TOP edge now) or "right" (true bottom is on the RIGHT edge now).
    Judge angle, is_full_view, reject and quality as the frame will look once turned upright: a turned frame is NOT a reason to reject it.
  angle = what the frame mainly shows: front_three_quarter (front corner: entire front grille/headlights AND full side profile at ~35-45° — hero cover shot), front (straight-on full front), side_passenger (full passenger/right side profile), rear_three_quarter (full rear corner: back AND one side visible), rear (straight-on full rear), side_driver (full driver/left side profile), dashboard (steering wheel, instrument cluster, and/or center infotainment screen), interior_front (front cabin: driver & passenger seats), interior_rear (rear bench / back seats), wheels (clean alloy wheel / tire close-up), engine (open hood / engine bay / motor compartment — separate from trunk), trunk (open trunk / rear cargo hatch area — separate from engine), odometer (close-up of mileage digits on the instrument cluster), vin_label (close-up of a VIN sticker, door-jamb barcode label, or windshield VIN plate), document (paperwork), other (anything else, e.g. ground, sky, a building, a person, a transition blur).
  IMPORTANT:
    - If any frame shows an open hood / engine bay, classify it as engine (separate from trunk for the rear cargo area). Always include the sharpest engine frame and sharpest trunk frame when present.
    - Labels are NEVER listing photos: any close-up of a door-jamb VIN sticker, barcode label, compliance / emissions decal, tyre-pressure placard, window (Monroney) sticker or windshield VIN plate MUST be labeled vin_label (never interior_front, dashboard, front_three_quarter or any other angle), and any close-up of the instrument cluster, gauges or odometer digits MUST be labeled odometer (dashboard = the whole dashboard with the steering wheel and centre screen).
  is_full_view = true ONLY if the WHOLE vehicle is inside the frame with margin on every side: for front_three_quarter, side_passenger, rear_three_quarter and side_driver the roof, both bumpers and both wheels on the visible side; for front and rear the whole face from the roof down to the bottom of the tyres, both headlights / tail lights and both front / rear corners. false as soon as ANY part of the roof, hood, windshield, a bumper or a wheel is cut by the frame edge (e.g. only the grille and bumper, a door with half the car, the car sliding out of a pan), and false for every close-up (wheels, interior, dashboard, engine, trunk, odometer, vin_label).
  reject = "none" only when the frame is crisp, well-lit and looks like a real dealership listing photo. Otherwise: cut_off (any exterior frame with is_full_view=false MUST be cut_off: roof, hood, bumper or wheels cut off), too_close (zoomed into a single panel, grille, light or badge, except wheels/dashboard/interior/engine/trunk), blocked (a person, hand, finger or pole covers the car), dark, overexposed, tilted (visibly slanted once upright), blurry (ANY motion blur or smearing from walking or panning past the car, soft edges, out of focus: be strict), not_vehicle (no car, a moment between shots, or mostly empty ground / sky with the car pushed to an edge).
  quality 1-5 as a listing photo: 5 = tack sharp, well lit, level, well framed; 4 = sharp and clean, ready to publish; 3 = usable but soft or slightly off; 1-2 = not publishable. Any motion blur is quality 3 or lower. A frame with a reject reason is quality 2 or lower.
  vin_label, odometer and document frames are strictly for OCR data extraction (VIN + mileage): they are never used as public listing photos.
  side (front_three_quarter and rear_three_quarter only, else "none"): which side of the car is visible next to the front or back: "driver" (the car's left side) or "passenger" (the car's right side); "unknown" if you can't tell. The two front corners and the two rear corners of a walkaround are different photos.
  is_vin_or_gauge = true for every frame that mainly shows a VIN sticker or plate, a door-jamb / barcode label, a compliance or emissions decal, a tyre placard, a window sticker, paperwork, or a close-up of the gauges / odometer, whatever angle you gave it. Such frames are read for data only.
  cover_score 0-100: how well the frame (once upright) matches a dealership hero COVER photo: the whole car from a front three-quarter view at about 35°-45° (grille, headlights and front bumper plus one full side down to the rear wheel), nothing cut off, breathing room around the car, sharp, level and well lit = 90-100. A straight-on front, a side profile, a rear view or a cropped car is at most 40; interiors, wheels, engine, trunk and close-ups are 0.
  Interiors: reject as cut_off or too_close when the seats or dashboard are barely visible or cramped, and as tilted when the cabin is visibly slanted once upright.
- vin_frames: frame numbers where a VIN sticker/plate is visible (even if too small to read). odometer_frames: frame numbers where the instrument cluster/odometer is visible.
- spoken_notes: short, clean bullet notes of what the dealer SAID that a buyer should know (e.g. "New tyres", "One owner"). Only things actually said. No filler. [] if nothing useful.
- Never guess accidents, owners or mechanical condition. visible_condition_notes = visible damage, wear or warning lights only.
- evidence: at most 6 words, start with the frame number, e.g. "Frame 7: odometer".`;

export const VIDEO_SHAPE =
  '{"vin_in_video":{"value":"string or null","confidence":"high|medium|low","evidence":""},"seen_vehicle":"string or null","exterior_color":{"value":"Black|White|Silver|Gray|Blue|Red|Green|Brown|Beige|Gold|Orange|Yellow|Purple|null","confidence":"","evidence":""},"transmission":{"value":"Automatic|Manual|null","confidence":"","evidence":""},"odometer_miles":{"value":"integer or null","confidence":"","evidence":""},"features":[{"name":"","confidence":"","evidence":""}],"safety_features":[{"name":"","confidence":"","evidence":""}],"visible_condition_notes":[{"note":"","evidence":""}],"frames":[{"n":1,"angle":"front_three_quarter|front|side_driver|side_passenger|rear_three_quarter|rear|wheels|interior_front|dashboard|interior_rear|engine|trunk|odometer|vin_label|document|other","is_full_view":true,"bottom_edge":"bottom|left|top|right","reject":"none|cut_off|too_close|blocked|dark|overexposed|tilted|blurry|not_vehicle","quality":5,"cover_score":0,"side":"driver|passenger|unknown|none","is_vin_or_gauge":false}],"vin_frames":[],"odometer_frames":[],"spoken_notes":[]}';

export const CLOSEUP_PROMPT = `Read these close-ups from a car walkaround video very carefully.
- VIN: the 17-character Vehicle Identification Number on a sticker or plate (it never contains I, O or Q; confusable: 0/D, 1/7, 5/S, 8/B, 2/Z). Copy it character by character. If unsure about a character, give up to 3 full alternatives in candidates.
- Odometer: the total mileage number on the instrument cluster (not trip meter, not speed, not RPM). Miles only; if it shows km, value null.
Unreadable → null. Reply with ONLY this JSON:
{"vin":{"value":"string or null","candidates":[],"confidence":"high|medium|low","evidence":"Close-up N"},"odometer_miles":{"value":"digits or null","confidence":"high|medium|low","evidence":"Close-up N"}}`;

/** Checks listing photos AFTER they were turned upright (second opinion before they are saved). */
export const UPRIGHT_PROMPT = `These are car listing photos that should all be upright. Judge EACH photo on its own.
Find the TRUE BOTTOM of the scene: outside the car = the ground / asphalt and the bottom of the tyres (roof and sky are the top); inside the car = floor mats, footwells, seat cushions, the base of the centre console and the bottom of the steering wheel (roof headliner, sun visors and headrest tops are the top; screen text must read normally); engine bay or trunk = the bumper / grille lip or the cargo floor (the open hood or trunk lid is the top).
bottom_edge = which edge of the photo, as you see it now, the true bottom is on: "bottom" (upright), "left", "top" (upside down) or "right".
problem = "none" if the photo is fit for a dealership listing, otherwise the main reason (judge it as it will look upright):
  label: a VIN sticker, door-jamb barcode label, decal, window sticker, tyre placard, paperwork, or a close-up of the gauges / odometer
  cut_off: an outside view where any part of the roof, hood, windshield, a bumper or a wheel is cut by the edge (e.g. only the grille and bumper), or the car is pushed to an edge with mostly empty ground
  blurry: any motion blur, smearing or soft focus
  other: no car, dark, blocked, or not a useful listing photo (a whole dashboard, seats, an open engine bay or trunk, or a clean close-up of a wheel are fine).
Reply with ONLY this JSON: {"photos":[{"n":1,"bottom_edge":"bottom|left|top|right","problem":"none|label|cut_off|blurry|other"}]}`;

/* ---------- clean-up ---------- */
const EXT = ['Black', 'White', 'Silver', 'Gray', 'Blue', 'Red', 'Green', 'Brown', 'Beige', 'Gold', 'Orange', 'Yellow', 'Purple'];
const CONF = ['high', 'medium', 'low'];
const ANGLES = ['front_left', 'front', 'front_right', 'left', 'right', 'rear_left', 'rear', 'rear_right', 'wheel', 'interior_front', 'dashboard', 'odometer', 'console', 'front_seats', 'rear_seats', 'trunk', 'engine', 'detail', 'damage', 'vin_label', 'document', 'other'];

export type Finding = { value: any; confidence: string; evidence: string };

function fix(x: any, allowed?: string[]): Finding {
  if (!x || typeof x !== 'object' || Array.isArray(x)) x = { value: x };
  let v = x.value === undefined || x.value === '' || x.value === 'null' ? null : x.value;
  let note = '';
  if (allowed && v !== null) {
    const hit = allowed.find((a) => a.toLowerCase() === String(v).toLowerCase()) || null;
    if (!hit) note = `AI said "${v}", which is not one of the standard choices. Please pick one. `;
    v = hit;
  }
  const conf = v === null ? 'low' : CONF.includes(x.confidence) ? x.confidence : 'medium';
  return { value: v, confidence: conf, evidence: note + String(x.evidence ?? (v === null ? 'not visible' : 'no evidence given')) };
}
function list(a: any) {
  return (Array.isArray(a) ? a : [])
    .filter((i) => i && typeof i === 'object' && i.name)
    .map((i) => ({ name: String(i.name), confidence: CONF.includes(i.confidence) ? i.confidence : 'medium', evidence: String(i.evidence ?? 'no evidence given') }));
}

export function normalize(f: any) {
  f = f && typeof f === 'object' ? f : {};
  const odo = fix(f.odometer_miles);
  if (odo.value !== null) {
    const n = String(odo.value).replace(/[^0-9]/g, '');
    odo.value = n === '' ? null : Number(n);
  }
  const m = f.vehicle_matches_vin && typeof f.vehicle_matches_vin === 'object' ? f.vehicle_matches_vin : {};
  const notes = (Array.isArray(f.visible_condition_notes) ? f.visible_condition_notes : [])
    .filter((n: any) => n && typeof n === 'object' && n.note)
    .map((n: any) => ({ note: String(n.note), evidence: String(n.evidence ?? '') }));
  return {
    vehicle_matches_vin: { status: ['match', 'mismatch', 'unsure'].includes(m.status) ? m.status : 'unsure', note: String(m.note ?? '') },
    exterior_color: fix(f.exterior_color, EXT),
    // never read by AI (the dealer chooses them); kept in the reply, always empty, for older portal versions
    interior_color: { value: null, confidence: 'low', evidence: 'Not read by AI: choose the interior color yourself.' },
    interior_material: { value: null, confidence: 'low', evidence: 'Not read by AI: choose the interior material yourself.' },
    transmission: fix(f.transmission, ['Automatic', 'Manual']),
    odometer_miles: odo,
    vin_in_photo: fix(f.vin_in_photo),
    features: list(f.features),
    safety_features: list(f.safety_features),
    visible_condition_notes: notes,
    best_cover_photo: Number.isInteger(f.best_cover_photo) ? f.best_cover_photo : null,
  } as Record<string, any>;
}

export function normFrames(input: any, max: number) {
  const out = new Map<number, { n: number; angle: string; quality: number }>();
  for (const x of Array.isArray(input) ? input : []) {
    if (!x || typeof x !== 'object' || !Number.isFinite(Number(x.n))) continue;
    const n = Math.trunc(Number(x.n));
    if (n < 1 || n > max) continue;
    out.set(n, { n, angle: ANGLES.includes(x.angle) ? x.angle : 'other', quality: Math.max(1, Math.min(5, Math.trunc(Number(x.quality) || 3))) });
  }
  return [...out.values()];
}

/* ---------- walkaround video: framing verdicts ---------- */
/**
 * Version of the server side of the video photo pipeline (prompts + rules). Part of the video cache key: change it
 * whenever the video prompts or the frame rules change, so old cached results are not reused.
 */
export const VIDEO_SERVER_VERSION = 'v5-2026-12-05';
/** angles a video frame can show; the first 12 can become listing photos (in dealership gallery order: hero front ¾ first) */
export const VIDEO_ANGLES = [
  'front_three_quarter', 'front', 'side_passenger', 'rear_three_quarter', 'rear', 'side_driver',
  'dashboard', 'interior_front', 'interior_rear', 'wheels', 'engine', 'trunk', 'odometer', 'vin_label', 'document', 'other',
];
export const GALLERY_ANGLES = VIDEO_ANGLES.slice(0, 12);
/** whole-car angles: only usable when the main vehicle body is well-composed */
export const EXTERIOR_ANGLES = ['front_three_quarter', 'front', 'side_passenger', 'rear_three_quarter', 'rear', 'side_driver'];
const REJECTS = ['none', 'cut_off', 'too_close', 'blocked', 'dark', 'overexposed', 'tilted', 'blurry', 'not_vehicle'];
/** older / photo-mode / alias angle names → video angles */
const LEGACY_ANGLE: Record<string, string> = {
  front_left: 'front_three_quarter', front_right: 'front_three_quarter', left: 'side_driver', right: 'side_passenger',
  driver_side: 'side_driver', passenger_side: 'side_passenger',
  rear_left: 'rear_three_quarter', rear_right: 'rear_three_quarter', wheel: 'wheels', console: 'dashboard', front_seats: 'interior_front',
  rear_seats: 'interior_rear', engine_or_trunk: 'trunk', detail: 'other', damage: 'other',
};
const yes = (v: unknown) => v === true || v === 'true' || v === 1;

export type BottomEdge = 'bottom' | 'left' | 'top' | 'right';
export type VideoFrame = {
  n: number;
  angle: string;
  quality: number;
  is_full_view: boolean;
  full_vehicle: boolean;
  /** where the true bottom of the scene is in the frame as filmed */
  bottom_edge: BottomEdge;
  /** clockwise turn that puts the true bottom at the bottom */
  rotate_deg: 0 | 90 | 180 | 270;
  cover_score: number;
  /** front / rear ¾ corner: which side of the car is visible */
  side: 'driver' | 'passenger' | 'unknown' | 'none';
  /** a VIN sticker / label / decal / gauge close-up: read for data only, never a listing photo */
  is_vin_or_gauge: boolean;
  reject: string;
  usable: boolean;
};

/**
 * Clockwise turn for each edge the ground can be on: ground on the RIGHT → +90° (right edge goes to the bottom),
 * ground at the TOP → 180°, ground on the LEFT → 270° (= −90°: left edge goes to the bottom).
 */
/** what the second look can still find wrong with a picked photo */
export const PHOTO_PROBLEMS = ['none', 'label', 'cut_off', 'blurry', 'other'];
export const EDGE_TO_ROT: Record<BottomEdge, 0 | 90 | 180 | 270> = { bottom: 0, right: 90, top: 180, left: 270 };
/** older replies: "tilted_left" meant the ground is on the left edge */
const OLD_ORIENTATION: Record<string, BottomEdge> = { upright: 'bottom', upside_down: 'top', tilted_left: 'left', tilted_right: 'right' };
export function bottomEdgeOf(x: any): BottomEdge {
  const e = String(x?.bottom_edge ?? '').toLowerCase();
  if (e === 'bottom' || e === 'left' || e === 'top' || e === 'right') return e;
  return OLD_ORIENTATION[String(x?.current_orientation ?? '').toLowerCase()] || 'bottom';
}

/**
 * Normalizes AI frame verdicts: hard-rejects partial/cropped exterior frames (is_full_view === false),
 * turns each frame's own bottom_edge into its clockwise rotate_deg (no video-wide rotation), caps rejected frames
 * at quality 2 and cover_score at 40 for anything but a usable full-car front ¾, and excludes VIN/odometer/document frames.
 */
export function normVideoFrames(input: any, max: number): VideoFrame[] {
  const out = new Map<number, VideoFrame>();
  for (const x of Array.isArray(input) ? input : []) {
    if (!x || typeof x !== 'object' || !Number.isFinite(Number(x.n))) continue;
    const n = Math.trunc(Number(x.n));
    if (n < 1 || n > max) continue;
    const a = String(x.angle ?? '');
    const angle = VIDEO_ANGLES.includes(a) ? a : LEGACY_ANGLE[a] || 'other';
    let quality = Math.max(1, Math.min(5, Math.trunc(Number(x.quality) || 3)));
    const is_full_view = x.is_full_view !== undefined ? yes(x.is_full_view) : yes(x.full_vehicle);
    const bottom_edge = bottomEdgeOf(x);
    const rotate_deg = EDGE_TO_ROT[bottom_edge];
    let reject = REJECTS.includes(String(x.reject)) ? String(x.reject) : 'none';
    if (reject === 'none' && EXTERIOR_ANGLES.includes(angle) && !is_full_view) reject = 'cut_off';
    if (reject === 'none' && angle === 'other') reject = 'not_vehicle';
    if (reject !== 'none') quality = Math.min(quality, 2);
    const NON_GALLERY = new Set(['vin_label', 'odometer', 'document', 'other']);
    // publishable only: sharp and clean (quality 4+), never a label / gauge close-up
    const is_vin_or_gauge = NON_GALLERY.has(angle) && angle !== 'other' ? true : yes(x.is_vin_or_gauge);
    const usable = !is_vin_or_gauge && !NON_GALLERY.has(angle) && reject === 'none' && quality >= 4 && GALLERY_ANGLES.includes(angle);
    let cover_score = Math.max(0, Math.min(100, Math.round(Number(x.cover_score) || 0)));
    if (angle !== 'front_three_quarter' || !usable) cover_score = Math.min(cover_score, EXTERIOR_ANGLES.includes(angle) && usable ? 40 : 0);
    const sd = String(x.side ?? '').toLowerCase();
    const corner = angle === 'front_three_quarter' || angle === 'rear_three_quarter';
    const side = !corner ? 'none' : sd === 'driver' || sd === 'left' ? 'driver' : sd === 'passenger' || sd === 'right' ? 'passenger' : 'unknown';
    out.set(n, { n, angle, quality, is_full_view, full_vehicle: is_full_view, bottom_edge, rotate_deg, cover_score, side, is_vin_or_gauge, reject, usable });
  }
  return [...out.values()].sort((a, b) => a.n - b.n);
}
