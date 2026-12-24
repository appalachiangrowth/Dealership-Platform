/** Distance between dealerships, from the map pin in Business details (TenantSettings.lat / lng, kept as text). */
export interface Point {
  lat: number;
  lng: number;
}

/** null when the pin is missing or not a real place (0, 0 = never set) */
export function pointOf(s: { lat: string; lng: string } | null | undefined): Point | null {
  if (!s?.lat?.trim() || !s.lng?.trim()) return null;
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
