import zipcodes from 'zipcodes';

/** Distance between dealerships: from the map pin in Business details, else from the ZIP code, else from the city. */
export interface Point {
  lat: number;
  lng: number;
}

export interface Address {
  lat: string;
  lng: string;
  zip: string;
  city: string;
  state: string;
}

/** null when nothing in the address is a known place */
export function pointOf(s: Address | null | undefined): Point | null {
  return s ? pinOf(s) || placeOf(s.zip, s.city, s.state) : null;
}

const places = new Map<string, Point | null>();
/** the middle of the ZIP code, or of the city. Looked up in a list that ships with the app: nothing is sent anywhere. */
function placeOf(zipRaw: string, cityRaw: string, stateRaw: string): Point | null {
  const zip = /^\s*(\d{5})(-\d{4})?\s*$/.exec(zipRaw || '')?.[1] || '';
  const city = (cityRaw || '').trim();
  const state = zipcodes.states.normalize((stateRaw || '').trim()) || '';
  const key = `${zip}|${city.toLowerCase()}|${state}`;
  const known = places.get(key);
  if (known !== undefined) return known;
  const z = zip ? zipcodes.lookup(zip) : undefined;
  // a ZIP code of another state is a typing mistake: the city decides then
  const found = z && (!state || z.state === state) ? [z] : city && state ? zipcodes.lookupByName(city, state) : [];
  const at = found.length ? { lat: found.reduce((n, p) => n + p.latitude, 0) / found.length, lng: found.reduce((n, p) => n + p.longitude, 0) / found.length } : null;
  if (places.size > 5000) places.clear();
  places.set(key, at);
  return at;
}

/** null when the pin is missing or not a real place (0, 0 = never set) */
function pinOf(s: { lat: string; lng: string }): Point | null {
  if (!s.lat?.trim() || !s.lng?.trim()) return null;
  const lat = Number(s.lat);
  const lng = Number(s.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null;
  return { lat, lng };
}

/** straight-line miles; null when either place is unknown */
export function milesBetween(a: Point | null, b: Point | null): number | null {
  if (!a || !b) return null;
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** nearest first; unknown distances after every known one */
export const byMiles = (a: number | null, b: number | null) => (a === null ? (b === null ? 0 : 1) : b === null ? -1 : a - b);
