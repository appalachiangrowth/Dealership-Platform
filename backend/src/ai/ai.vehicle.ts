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
/** NHTSA VehicleType → the forms' Vehicle type (Car, SUV, Truck, Van, Commercial Truck, Bus, RV / Camper, Trailer, Specialty / Off-Road, Motorcycle, Other) */
function mapType(t: string) {
  const x = t.toLowerCase();
  if (x.includes('trailer')) return 'Trailer';
  if (x.includes('bus')) return 'Bus';
  if (x.includes('motorcycle')) return 'Motorcycle';
  if (x.includes('off road') || x.includes('low speed')) return 'Specialty / Off-Road';
  if (x.includes('incomplete')) return 'Commercial Truck';
  if (x.includes('truck')) return 'Truck';
  if (x.includes('multipurpose') || x.includes('mpv')) return 'SUV';
  if (x.includes('van')) return 'Van';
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
- description: 80-130 words, plain text in 2 short paragraphs, using ONLY the VIN record and what you saw. Open with the year, make, model and trim and the vehicle's strongest real appeal (never with "Welcome", the dealership's name or a question); then the key specs and clearly visible equipment in specific, natural sentences; finish with one short call to action naming the dealership (schedule a test drive or reach out with questions). No filler or clichés ("reliable option for your driving needs", "straightforward", "pleased to offer", "we invite you"). No price, VIN, mileage, owners, accidents, warranty or financing.`;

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
- frames: one entry for EVERY frame. Judge each frame as a photo a car dealership would publish in its inventory listing, aiming to capture the complete 16-angle dealership gallery (4 corners, front, rear, both side profiles, wheel, gauge cluster, dashboard, trunk, front seats, rear seats straight and from the side, engine bay).
  n = frame number.
  bottom_edge (MANDATORY, judge EVERY frame on its own): dealers turn and flip the phone during a walkaround (often when they step inside the car), so neighbouring frames can be turned differently. Never copy the orientation of other frames. Find the TRUE BOTTOM of the scene and say which edge of the image, as you see it now, it is on:
    - Exterior (whole car, wheels, engine bay seen from outside): the ground / asphalt / pavement and the bottom of the tyres are the TRUE BOTTOM; the roof and the sky are the TRUE TOP.
    - Interior (instrument_cluster, dashboard_wide, front_seats, rear_seats_straight, rear_seats_side_angle): floor mats, footwells, seat cushions, the base of the centre console and the bottom of the steering wheel are the TRUE BOTTOM; the roof headliner, sun visors, top of the windshield and headrest tops are the TRUE TOP. Text on the screen and the gauges must read normally once upright.
    - Engine and trunk: the front bumper / grille lip or the cargo floor mat is the TRUE BOTTOM; the open hood underside or the open trunk lid is the TRUE TOP.
    bottom_edge = "bottom" (already upright), "left" (true bottom is on the LEFT edge now), "top" (upside down: true bottom is on the TOP edge now) or "right" (true bottom is on the RIGHT edge now).
    Judge angle, is_full_view, reject and quality as the frame will look once turned upright: a turned frame is NOT a reason to reject it.
  angle = what the frame mainly shows. LEFT / RIGHT always mean the CAR's own sides (left = driver side, right = passenger side), never the sides of the picture. Decide it from where the car's NOSE (front) points in the picture:
    front_right_three_quarter: front corner, the grille plus the car's RIGHT side; the nose points to the RIGHT of the picture and the side runs off to the left (the hero cover shot)
    front_left_three_quarter: front corner, the grille plus the car's LEFT side; the nose points to the LEFT of the picture
    front: straight-on front, grille and both headlights centred
    left_side_profile: full side profile of the car's LEFT side; the car faces the LEFT of the picture
    rear_left_three_quarter: rear corner, the tailgate / bumper plus the car's LEFT side; the side runs off to the LEFT of the picture (the nose points left)
    rear: straight-on rear, tailgate / trunk and both tail lights centred
    rear_right_three_quarter: rear corner, the tailgate / bumper plus the car's RIGHT side; the side runs off to the RIGHT of the picture (the nose points right)
    right_side_profile: full side profile of the car's RIGHT side; the car faces the RIGHT of the picture
    wheels: clean close-up of a wheel and tyre
    instrument_cluster: the gauge cluster (speedometer, tachometer, odometer)
    dashboard_wide: wide cabin view across the whole dashboard, centre screen and console
    trunk: open trunk / cargo area
    front_seats: driver and front passenger seats, seen from an open front door
    rear_seats_straight: the rear bench seen straight on
    rear_seats_side_angle: the rear seats and legroom seen at an angle from an open rear door
    engine: open hood, engine bay
    vin_label: a VIN sticker / plate, door-jamb barcode label, compliance / emissions decal, tyre placard or window sticker
    document: paperwork
    other: anything else (ground, sky, a building, a person, a moment between two shots)
  If you can't tell the side of a front or rear corner, use front_three_quarter or rear_three_quarter; for rear seats you can't place, interior_rear.
  facing (outside views only, else "none"): where the car's NOSE (front bumper) points in the picture, as you see it: "left" or "right" (also when it points diagonally, as in every corner shot and side profile), "toward" (nose straight at the camera, both headlights equally visible: a straight front) or "away" (tail straight at the camera: a straight rear). Look only at the picture, not at the car's own sides. This is the most important field for corners and profiles: answer it carefully for every outside frame.
  IMPORTANT:
    - An open hood / engine bay is engine; an open rear cargo area is trunk (two different photos).
    - Labels are NEVER listing photos: a door-jamb VIN sticker, barcode label, compliance / emissions decal, tyre-pressure placard, window (Monroney) sticker or windshield VIN plate MUST be vin_label (never a cabin or outside angle). A clean shot of the whole gauge cluster IS a listing photo: instrument_cluster.
  is_full_view = true when the whole vehicle is in the frame: for the four corners and the two side profiles the roof, both bumpers and the wheels on the visible side; for front and rear the whole face from the roof to the bottom of the tyres. STRICT: true only when both bumpers, the roof and the tyres are completely INSIDE the frame with some space between them and the photo edge. false when the photo edge cuts through any bumper, the truck bed or trunk end, the roof or a wheel (even a little), and for every close-up and cabin / engine / trunk frame.
  reject = "none" only when the frame is crisp, well-lit and looks like a real dealership listing photo. Otherwise: cut_off (any exterior frame with is_full_view=false MUST be cut_off: roof, hood, bumper or wheels cut off), too_close (zoomed into a single panel, grille, light or badge, except wheels/dashboard/interior/engine/trunk), blocked (a person, hand, finger or pole covers the car), dark, overexposed, tilted (visibly slanted once upright), blurry (clearly motion-blurred or out of focus, so details are smeared; the slight softness of a phone video frame is NOT blurry), not_vehicle (no car, a moment between shots, or mostly empty ground / sky with the car pushed to an edge).
  quality 1-5 as a listing photo: 5 = tack sharp, well lit, level, well framed; 4 = sharp and clean, ready to publish; 3 = usable but soft or slightly off; 1-2 = not publishable. Clear motion blur is quality 2 or lower; slight phone-video softness is quality 3-4. A frame with a reject reason is quality 2 or lower.
  vin_label, odometer and document frames are strictly for OCR data extraction (VIN + mileage): they are never used as public listing photos.
  side (corners only, else "none"): the car side you see, "driver" (= left) or "passenger" (= right); it must agree with the angle you chose (front_right / rear_right = passenger, front_left / rear_left = driver).
  is_vin_or_gauge = true ONLY for a frame that mainly shows a label: a VIN sticker or plate, a door-jamb / barcode label, a compliance or emissions decal, a tyre placard, a window sticker or paperwork, whatever angle you gave it. Such frames are read for data only. Gauges are NOT labels (false).
  cover_score 0-100: how well the frame (once upright) matches a dealership hero COVER photo: the whole car from a front three-quarter view at about 35°-45° (grille, headlights and front bumper plus one full side down to the rear wheel), nothing cut off, breathing room around the car, sharp, level and well lit = 90-100. Any other angle or a cropped car is at most 40; cabin, wheel, engine, trunk and close-ups are 0.
  Interiors: reject as cut_off or too_close when the seats or dashboard are barely visible or cramped, and as tilted when the cabin is visibly slanted once upright.
- vin_frames: frame numbers where a VIN sticker/plate is visible (even if too small to read). odometer_frames: frame numbers where the instrument cluster/odometer is visible.
- spoken_notes: short, clean bullet notes of what the dealer SAID that a buyer should know (e.g. "New tyres", "One owner"). Only things actually said. No filler. [] if nothing useful.
- Never guess accidents, owners or mechanical condition. visible_condition_notes = visible damage, wear or warning lights only.
- evidence: at most 6 words, start with the frame number, e.g. "Frame 7: odometer".`;

export const VIDEO_SHAPE =
  '{"vin_in_video":{"value":"string or null","confidence":"high|medium|low","evidence":""},"seen_vehicle":"string or null","exterior_color":{"value":"Black|White|Silver|Gray|Blue|Red|Green|Brown|Beige|Gold|Orange|Yellow|Purple|null","confidence":"","evidence":""},"transmission":{"value":"Automatic|Manual|null","confidence":"","evidence":""},"odometer_miles":{"value":"integer or null","confidence":"","evidence":""},"features":[{"name":"","confidence":"","evidence":""}],"safety_features":[{"name":"","confidence":"","evidence":""}],"visible_condition_notes":[{"note":"","evidence":""}],"frames":[{"n":1,"angle":"front_right_three_quarter|front_left_three_quarter|front|left_side_profile|rear_left_three_quarter|rear|rear_right_three_quarter|right_side_profile|wheels|instrument_cluster|dashboard_wide|trunk|front_seats|rear_seats_straight|rear_seats_side_angle|engine|front_three_quarter|rear_three_quarter|interior_rear|vin_label|document|other","is_full_view":true,"bottom_edge":"bottom|left|top|right","reject":"none|cut_off|too_close|blocked|dark|overexposed|tilted|blurry|not_vehicle","quality":5,"cover_score":0,"side":"driver|passenger|unknown|none","is_vin_or_gauge":false,"facing":"left|right|toward|away|none"}],"vin_frames":[],"odometer_frames":[],"spoken_notes":[]}';

export const CLOSEUP_PROMPT = `Read these close-ups from a car walkaround video very carefully.
- VIN: the 17-character Vehicle Identification Number on a sticker or plate (it never contains I, O or Q; confusable: 0/D, 1/7, 5/S, 8/B, 2/Z). Copy it character by character. If unsure about a character, give up to 3 full alternatives in candidates.
- Odometer: the total mileage number on the instrument cluster (not trip meter, not speed, not RPM). Miles only; if it shows km, value null.
Unreadable → null. Reply with ONLY this JSON:
{"vin":{"value":"string or null","candidates":[],"confidence":"high|medium|low","evidence":"Close-up N"},"odometer_miles":{"value":"digits or null","confidence":"high|medium|low","evidence":"Close-up N"}}`;

/** Checks listing photos AFTER they were turned upright (second opinion before they are saved). */
export const UPRIGHT_PROMPT = `These are car listing photos that should all be upright. Judge EACH photo on its own.
Find the TRUE BOTTOM of the scene: outside the car = the ground / asphalt and the bottom of the tyres (roof and sky are the top); inside the car = floor mats, footwells, seat cushions, the base of the centre console and the bottom of the steering wheel (roof headliner, sun visors and headrest tops are the top; screen text must read normally); engine bay or trunk = the bumper / grille lip or the cargo floor (the open hood or trunk lid is the top).
bottom_edge = which edge of the photo, as you see it now, the true bottom is on: "bottom" (upright), "left", "top" (upside down) or "right".
problem = "none" unless one of these is clearly true (a car close to the edge of the photo is fine):
  label: a VIN sticker, door-jamb barcode label, decal, window sticker, tyre placard or paperwork (a gauge cluster is NOT a label: it is a listing photo)
  blurry: so blurred or smeared by motion that the car can't be seen clearly (slight softness is fine)
view = what the photo shows, judged as it will look upright: "front_corner" (the front AND one side, at an angle), "front" (straight-on front: grille centred, both headlights about equally big), "side" (side profile), "rear_corner" (the back AND one side, at an angle), "rear" (straight-on back: both tail lights about equally big), "wheel" (a wheel / tyre close-up), "gauges" (instrument cluster), "dashboard" (dashboard, centre screen, steering wheel), "seats" (front or rear seats, door panels inside), "cargo" (trunk or truck bed), "engine" (engine bay), or "other" (anything else).
facing = where the car's NOSE (front bumper) points in the photo: "left" or "right" (also diagonally, as in corner shots and side profiles), "toward" (straight at the camera) or "away" (straight away from it); "none" for "other".
whole_car (outside views only, else null): true ONLY when both bumpers (or the bumper and the end of the truck bed), the roof and the tyres are completely inside the photo with some space to the edge; false when the photo edge cuts through any of them (even a little) or it is a close-up of part of the car. Side profiles too: the front bumper AND the rear end (rear bumper or the end of the truck bed) must both be inside the photo.
framing (outside views only, else null): 1-10, how well the whole car sits in the photo: 10 = whole car centred with comfortable margins, 6 = whole car but tight to an edge, 1-5 = something cut off or a close-up.
Reply with ONLY this JSON: {"photos":[{"n":1,"bottom_edge":"bottom|left|top|right","problem":"none|label|blurry","view":"front_corner|front|side|rear_corner|rear|wheel|gauges|dashboard|seats|cargo|engine|other","facing":"left|right|toward|away|none","whole_car":true,"framing":8}]}`;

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
export const VIDEO_SERVER_VERSION = 'v13-2026-12-09c';
/** the 16 listing angles, in the dealership reference order (slot 1 = front right ¾ hero cover) */
export const SLOT_ANGLES = [
  'front_right_three_quarter', 'front_left_three_quarter', 'front', 'left_side_profile',
  'rear_left_three_quarter', 'rear', 'rear_right_three_quarter', 'right_side_profile',
  'wheels', 'instrument_cluster', 'dashboard_wide', 'trunk',
  'front_seats', 'rear_seats_straight', 'rear_seats_side_angle', 'engine',
];
/** generic answers when the side can't be told: still listing photos (they fill the matching slot that is left) */
export const GENERIC_ANGLES = ['front_three_quarter', 'rear_three_quarter', 'interior_rear'];
/** every angle a video frame can show */
export const VIDEO_ANGLES = [...SLOT_ANGLES, ...GENERIC_ANGLES, 'vin_label', 'document', 'other'];
export const GALLERY_ANGLES = [...SLOT_ANGLES, ...GENERIC_ANGLES];
/** whole-car angles: only usable when the main vehicle body is well-composed */
export const EXTERIOR_ANGLES = [
  'front_right_three_quarter', 'front_left_three_quarter', 'front', 'left_side_profile',
  'rear_left_three_quarter', 'rear', 'rear_right_three_quarter', 'right_side_profile', 'front_three_quarter', 'rear_three_quarter',
];
/** front corners: the cover candidates */
export const FRONT_CORNERS = ['front_right_three_quarter', 'front_left_three_quarter', 'front_three_quarter'];
const REJECTS = ['none', 'cut_off', 'too_close', 'blocked', 'dark', 'overexposed', 'tilted', 'blurry', 'not_vehicle'];
/** older / photo-mode / alias angle names → the 16-slot angles (corners with a known side become left / right) */
const LEGACY_ANGLE: Record<string, string> = {
  front_left: 'front_left_three_quarter', front_right: 'front_right_three_quarter',
  rear_left: 'rear_left_three_quarter', rear_right: 'rear_right_three_quarter',
  left: 'left_side_profile', right: 'right_side_profile', side_driver: 'left_side_profile', side_passenger: 'right_side_profile',
  driver_side: 'left_side_profile', passenger_side: 'right_side_profile',
  dashboard: 'dashboard_wide', console: 'dashboard_wide', odometer: 'instrument_cluster', cluster: 'instrument_cluster',
  interior_front: 'front_seats', rear_seats: 'interior_rear', wheel: 'wheels', engine_or_trunk: 'trunk', cargo: 'trunk',
  detail: 'other', damage: 'other',
};
/**
 * Left / right from where the car's nose points in the picture (a plain visual fact the AI gets right far more often
 * than "which of the car's own sides is this"). Matches the reference grid: front right ¾ = nose to the right, front
 * left ¾ = nose to the left, rear right ¾ = side runs off to the right (nose right), rear left ¾ = nose left, left side
 * profile = car faces left, right side profile = car faces right. A "corner" whose nose points straight at the camera
 * is really the straight front (straight away = the straight rear).
 */
export function angleFromFacing(angle: string, facing: string): string {
  const f = facing === 'left' || facing === 'right' || facing === 'toward' || facing === 'away' ? facing : '';
  if (!f) return angle;
  const frontCorner = ['front_right_three_quarter', 'front_left_three_quarter', 'front_three_quarter'].includes(angle);
  const rearCorner = ['rear_right_three_quarter', 'rear_left_three_quarter', 'rear_three_quarter'].includes(angle);
  const profile = angle === 'left_side_profile' || angle === 'right_side_profile';
  if (frontCorner) return f === 'right' ? 'front_right_three_quarter' : f === 'left' ? 'front_left_three_quarter' : f === 'toward' ? 'front' : angle;
  if (rearCorner) return f === 'right' ? 'rear_right_three_quarter' : f === 'left' ? 'rear_left_three_quarter' : f === 'away' ? 'rear' : angle;
  if (profile) return f === 'right' ? 'right_side_profile' : f === 'left' ? 'left_side_profile' : angle;
  return angle;
}

/** a generic corner with a known side → the left / right corner (left = driver, right = passenger) */
function sidedCorner(angle: string, side: string): string {
  if (angle === 'front_three_quarter') return side === 'passenger' ? 'front_right_three_quarter' : side === 'driver' ? 'front_left_three_quarter' : angle;
  if (angle === 'rear_three_quarter') return side === 'passenger' ? 'rear_right_three_quarter' : side === 'driver' ? 'rear_left_three_quarter' : angle;
  return angle;
}
const yes = (v: unknown) => v === true || v === 'true' || v === 1;

export type BottomEdge = 'bottom' | 'left' | 'top' | 'right';
export type VideoFrame = {
  n: number;
  angle: string;
  quality: number;
  /** the AI's quality before a reject capped it at 2 (ranks fallback frames) */
  ai_quality: number;
  is_full_view: boolean;
  full_vehicle: boolean;
  /** where the true bottom of the scene is in the frame as filmed */
  bottom_edge: BottomEdge;
  /** clockwise turn that puts the true bottom at the bottom */
  rotate_deg: 0 | 90 | 180 | 270;
  cover_score: number;
  /** front / rear ¾ corner: which side of the car is visible */
  side: 'driver' | 'passenger' | 'unknown' | 'none';
  /** a VIN sticker / barcode label / decal / window sticker / paperwork: read for data only, never a listing photo */
  is_vin_or_gauge: boolean;
  reject: string;
  usable: boolean;
};

/**
 * Clockwise turn for each edge the ground can be on: ground on the RIGHT → +90° (right edge goes to the bottom),
 * ground at the TOP → 180°, ground on the LEFT → 270° (= −90°: left edge goes to the bottom).
 */
/** what the second look can still find wrong with a picked photo */
export const PHOTO_PROBLEMS = ['none', 'label', 'blurry'];
/** the second look's view of an upright photo (it decides the outside angle: see the portal's verifiedAngle) */
export const CHECK_VIEWS = ['front_corner', 'front', 'side', 'rear_corner', 'rear', 'wheel', 'gauges', 'dashboard', 'seats', 'cargo', 'engine', 'other'];
export const CHECK_FACING = ['left', 'right', 'toward', 'away', 'none'];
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
 * at quality 2 and cover_score at 40 for anything but a front ¾ corner, maps legacy / generic angles to the 16 slot
 * angles (a generic corner with a known side becomes front/rear left/right), and excludes VIN / label / paperwork frames.
 */
export function normVideoFrames(input: any, max: number): VideoFrame[] {
  const out = new Map<number, VideoFrame>();
  for (const x of Array.isArray(input) ? input : []) {
    if (!x || typeof x !== 'object' || !Number.isFinite(Number(x.n))) continue;
    const n = Math.trunc(Number(x.n));
    if (n < 1 || n > max) continue;
    const a = String(x.angle ?? '');
    const sd = String(x.side ?? '').toLowerCase();
    const side0 = sd === 'driver' || sd === 'left' ? 'driver' : sd === 'passenger' || sd === 'right' ? 'passenger' : 'unknown';
    const facing = String(x.facing ?? '').toLowerCase();
    // the nose direction (when given) decides left / right over the AI's own side label
    const angle = angleFromFacing(sidedCorner(VIDEO_ANGLES.includes(a) ? a : LEGACY_ANGLE[a] || 'other', side0), facing);
    let quality = Math.max(1, Math.min(5, Math.trunc(Number(x.quality) || 3)));
    const is_full_view = x.is_full_view !== undefined ? yes(x.is_full_view) : yes(x.full_vehicle);
    const bottom_edge = bottomEdgeOf(x);
    const rotate_deg = EDGE_TO_ROT[bottom_edge];
    let reject = REJECTS.includes(String(x.reject)) ? String(x.reject) : 'none';
    if (reject === 'none' && EXTERIOR_ANGLES.includes(angle) && !is_full_view) reject = 'cut_off';
    if (reject === 'none' && angle === 'other') reject = 'not_vehicle';
    const ai_quality = quality; // before the cap: used to rank fallback frames
    if (reject !== 'none') quality = Math.min(quality, 2);
    const NON_GALLERY = new Set(['vin_label', 'document', 'other']);
    // publishable only: sharp and clean (quality 4+), never a label (gauge cluster shots ARE listing photos now)
    const is_vin_or_gauge = NON_GALLERY.has(angle) && angle !== 'other' ? true : yes(x.is_vin_or_gauge ?? x.is_label);
    const usable = !is_vin_or_gauge && !NON_GALLERY.has(angle) && reject === 'none' && quality >= 4 && GALLERY_ANGLES.includes(angle);
    let cover_score = Math.max(0, Math.min(100, Math.round(Number(x.cover_score) || 0)));
    if (!FRONT_CORNERS.includes(angle)) cover_score = Math.min(cover_score, EXTERIOR_ANGLES.includes(angle) ? 40 : 0);
    else if (reject !== 'none') cover_score = Math.min(cover_score, 60); // a cut-off / rejected front ¾ ranks below clean ones
    // the side follows the angle (left = driver, right = passenger); generic corners keep the AI's answer
    const side = /_right_three_quarter$/.test(angle)
      ? 'passenger'
      : /_left_three_quarter$/.test(angle)
        ? 'driver'
        : GENERIC_ANGLES.includes(angle) && angle !== 'interior_rear'
          ? side0
          : 'none';
    out.set(n, { n, angle, quality, ai_quality, is_full_view, full_vehicle: is_full_view, bottom_edge, rotate_deg, cover_score, side, is_vin_or_gauge, reject, usable });
  }
  return [...out.values()].sort((a, b) => a.n - b.n);
}
