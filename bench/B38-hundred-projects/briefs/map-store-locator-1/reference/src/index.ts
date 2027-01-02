export type LatLng = { lat: number; lng: number };
export type Period = { day: number; open: number; close: number };
export type Place = {
  id: string; name: string; address: string; category: string; tags: string[];
  lat: number; lng: number; rating?: number; hours?: Period[];
};
export type Bounds = { south: number; west: number; north: number; east: number };
export type Filters = {
  categories?: string[]; tags?: string[]; minRating?: number;
  openAt?: { day: number; minute: number };
};
export type Cluster = { lat: number; lng: number; count: number; ids: string[] };

const rad = (d: number) => (d * Math.PI) / 180;

function assertCoord(p: LatLng): void {
  if (!(Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180)) throw new RangeError("invalid coordinate");
}

export function distanceKm(a: LatLng, b: LatLng): number {
  assertCoord(a);
  assertCoord(b);
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function formatDistance(km: number): string {
  if (!Number.isFinite(km) || km < 0) throw new RangeError("invalid distance");
  const m = Math.round((km * 1000) / 10) * 10;
  if (m < 1000) return `${m} m`;
  const tenth = Math.round(km * 10) / 10;
  return tenth < 10 ? `${tenth.toFixed(1)} km` : `${Math.round(km)} km`;
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function searchPlaces(places: Place[], query: string): Place[] {
  const terms = fold(query).split(/\s+/).filter(Boolean);
  return places.filter((p) => {
    const fields = [p.name, p.address, ...p.tags].map(fold);
    return terms.every((t) => fields.some((f) => f.includes(t)));
  });
}

function isOpen(periods: Period[], day: number, minute: number): boolean {
  return periods.some((p) => {
    if (p.close > p.open) return day === p.day && minute >= p.open && minute < p.close;
    return (day === p.day && minute >= p.open) || (day === (p.day + 1) % 7 && minute < p.close);
  });
}

export function filterPlaces(places: Place[], f: Filters): Place[] {
  return places.filter((p) =>
    (!f.categories?.length || f.categories.includes(p.category)) &&
    (f.tags ?? []).every((t) => p.tags.includes(t)) &&
    (f.minRating === undefined || (p.rating !== undefined && p.rating >= f.minRating)) &&
    (f.openAt === undefined || isOpen(p.hours ?? [], f.openAt.day, f.openAt.minute)));
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function sortByDistance(places: Place[], origin: LatLng, options: { maxDistanceKm?: number; limit?: number } = {}) {
  assertCoord(origin);
  const { maxDistanceKm, limit } = options;
  if (limit !== undefined && !(Number.isInteger(limit) && limit >= 0)) throw new RangeError("invalid limit");
  return places
    .map((place) => ({ place, distanceKm: distanceKm(origin, place) }))
    .filter((r) => maxDistanceKm === undefined || r.distanceKm <= maxDistanceKm)
    .sort((a, b) => a.distanceKm - b.distanceKm || cmp(a.place.name, b.place.name) || cmp(a.place.id, b.place.id))
    .slice(0, limit);
}

export function placesInBounds(places: Place[], b: Bounds): Place[] {
  return places.filter((p) =>
    p.lat >= b.south && p.lat <= b.north &&
    (b.west <= b.east ? p.lng >= b.west && p.lng <= b.east : p.lng >= b.west || p.lng <= b.east));
}

export function boundsOf(places: Place[]): Bounds | null {
  if (places.length === 0) return null;
  const lats = places.map((p) => p.lat);
  const lngs = places.map((p) => p.lng);
  return { south: Math.min(...lats), west: Math.min(...lngs), north: Math.max(...lats), east: Math.max(...lngs) };
}

export function clusterPlaces(places: Place[], zoom: number, radiusPx: number): Cluster[] {
  if (!Number.isInteger(zoom) || zoom < 0 || zoom > 22) throw new RangeError("invalid zoom");
  if (!Number.isFinite(radiusPx) || radiusPx <= 0) throw new RangeError("invalid radius");
  const size = 256 * 2 ** zoom;
  const cells = new Map<string, Place[]>();
  for (const p of places) {
    const s = Math.sin(rad(Math.max(-85.05112878, Math.min(85.05112878, p.lat))));
    const x = ((p.lng + 180) / 360) * size;
    const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * size;
    const key = `${Math.floor(x / radiusPx)},${Math.floor(y / radiusPx)}`;
    const members = cells.get(key);
    if (members) members.push(p);
    else cells.set(key, [p]);
  }
  return [...cells.values()].map((m) => ({
    lat: m.reduce((t, p) => t + p.lat, 0) / m.length,
    lng: m.reduce((t, p) => t + p.lng, 0) / m.length,
    count: m.length,
    ids: m.map((p) => p.id),
  }));
}
