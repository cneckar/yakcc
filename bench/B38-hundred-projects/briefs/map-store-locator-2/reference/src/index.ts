export type LatLng = { lat: number; lng: number };
export type Period = { day: number; open: string; close: string };
export type Bounds = { south: number; west: number; north: number; east: number };
export type FacetPlace = { id: string; category: string; tags: string[] };
export type Selection = { categories: string[]; tags: string[] };
export type ViewState = { lat: number; lng: number; zoom: number; q: string; categories: string[] };

export function parseCoordinates(input: string): LatLng | null {
  const s = input.trim();
  const sep = "(?:\\s*,\\s*|\\s+)";
  const signed = "([+-]?\\d+(?:\\.\\d+)?)";
  const num = "(\\d+(?:\\.\\d+)?)";
  let lat: number, lng: number;
  let m = s.match(new RegExp(`^${signed}${sep}${signed}$`));
  if (m) {
    lat = Number(m[1]);
    lng = Number(m[2]);
  } else {
    m = s.match(new RegExp(`^${num}([NS])${sep}${num}([EW])$`, "i"));
    if (!m) return null;
    lat = Number(m[1]) * (m[2].toUpperCase() === "S" ? -1 : 1);
    lng = Number(m[3]) * (m[4].toUpperCase() === "W" ? -1 : 1);
  }
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat: lat + 0, lng: lng + 0 };
}

const WEEK = 7 * 1440;

function time(s: string, isClose: boolean): number {
  if (isClose && s === "24:00") return 1440;
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(s);
  if (!m) throw new RangeError("bad time");
  return Number(m[1]) * 60 + Number(m[2]);
}

function checkInt(n: number, max: number) {
  if (!Number.isInteger(n) || n < 0 || n > max) throw new RangeError("out of range");
}

export function openStatus(schedule: Period[], day: number, minute: number) {
  checkInt(day, 6);
  checkInt(minute, 1439);
  const week = new Array<boolean>(WEEK).fill(false);
  for (const p of schedule) {
    checkInt(p.day, 6);
    const a = time(p.open, false);
    let b = time(p.close, true);
    if (b <= a) b += 1440;
    for (let t = a; t < b; t++) week[(p.day * 1440 + t) % WEEK] = true;
  }
  const now = day * 1440 + minute;
  const open = week[now];
  let minutesUntilChange: number | null = null;
  for (let k = 1; k < WEEK; k++) {
    if (week[(now + k) % WEEK] !== open) {
      minutesUntilChange = k;
      break;
    }
  }
  return { open, minutesUntilChange };
}

export function filterByViewport<T extends LatLng>(places: T[], b: Bounds): T[] {
  if (b.south > b.north) throw new RangeError("south > north");
  return places.filter((p) => {
    if (p.lat < b.south || p.lat > b.north) return false;
    return b.west <= b.east ? p.lng >= b.west && p.lng <= b.east : p.lng >= b.west || p.lng <= b.east;
  });
}

export function fitView(
  points: LatLng[],
  o: { width: number; height: number; padding: number; maxZoom: number },
): { center: LatLng; zoom: number } | null {
  const w = o.width - 2 * o.padding;
  const h = o.height - 2 * o.padding;
  if (w <= 0 || h <= 0) throw new RangeError("no usable area");
  if (points.length === 0) return null;
  const lngs = points.map((p) => p.lng).sort((a, b) => a - b);
  let west = lngs[0];
  let span = lngs[lngs.length - 1] - lngs[0];
  for (let i = 1; i < lngs.length; i++) {
    const s = 360 - (lngs[i] - lngs[i - 1]);
    if (s < span - 1e-9) {
      span = s;
      west = lngs[i];
    }
  }
  let lng = west + span / 2;
  if (lng >= 180) lng -= 360;
  const ys = points.map((p) => {
    const s = Math.sin((p.lat * Math.PI) / 180);
    return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
  });
  const lo = Math.min(...ys);
  const hi = Math.max(...ys);
  const y = (lo + hi) / 2;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
  let zoom = o.maxZoom;
  while (zoom > 0 && ((span / 360) * 256 * 2 ** zoom > w || (hi - lo) * 256 * 2 ** zoom > h)) zoom--;
  return { center: { lat, lng }, zoom };
}

export function formatDistance(meters: number, units: "metric" | "imperial"): string {
  if (!Number.isFinite(meters) || meters < 0) throw new RangeError("bad distance");
  const metric = units === "metric";
  const small = Math.round((metric ? meters : meters / 0.3048) / 10) * 10;
  if (small < 1000) return `${small} ${metric ? "m" : "ft"}`;
  const big = meters / (metric ? 1000 : 1609.344);
  const tenths = Math.round(big * 10);
  const text = tenths < 100 ? (tenths / 10).toFixed(1) : String(Math.round(big));
  return `${text} ${metric ? "km" : "mi"}`;
}

export function countFacets(places: FacetPlace[], sel: Selection) {
  const categories: Record<string, number> = {};
  const tags: Record<string, number> = {};
  for (const c of sel.categories) categories[c] = 0;
  for (const t of sel.tags) tags[t] = 0;
  for (const p of places) {
    categories[p.category] ??= 0;
    for (const t of p.tags) tags[t] ??= 0;
    const catOk = sel.categories.length === 0 || sel.categories.includes(p.category);
    const tagOk = sel.tags.every((t) => p.tags.includes(t));
    if (tagOk) categories[p.category]++;
    if (tagOk && catOk) for (const t of new Set(p.tags)) tags[t]++;
  }
  return { categories, tags };
}

const unique = (list: string[]) => [...new Set(list)].sort();

function coord(n: number): string {
  const s = n.toFixed(5);
  return s === "-0.00000" ? "0.00000" : s;
}

export function encodeViewState(s: ViewState): string {
  const out = [`lat=${coord(s.lat)}`, `lng=${coord(s.lng)}`, `z=${s.zoom}`];
  const q = s.q.trim();
  if (q) out.push(`q=${encodeURIComponent(q)}`);
  if (s.categories.length) out.push(`cat=${unique(s.categories).map(encodeURIComponent).join(",")}`);
  return out.join("&");
}

function decode(s: string): string | null {
  try {
    return decodeURIComponent(s.replace(/\+/g, " "));
  } catch {
    return null;
  }
}

export function decodeViewState(query: string, defaults: ViewState): ViewState {
  const params = new Map<string, string>();
  for (const part of query.replace(/^\?/, "").split("&")) {
    const i = part.indexOf("=");
    const k = i < 0 ? part : part.slice(0, i);
    if (!params.has(k)) params.set(k, i < 0 ? "" : part.slice(i + 1));
  }
  const number = (key: string, limit: number, fallback: number) => {
    const v = params.get(key);
    if (v === undefined || !/^-?\d+(\.\d+)?$/.test(v) || Math.abs(Number(v)) > limit) return fallback;
    return Number(v) + 0;
  };
  const z = params.get("z");
  const q = params.get("q");
  const cat = params.get("cat");
  const text = q === undefined ? null : decode(q);
  return {
    lat: number("lat", 90, defaults.lat),
    lng: number("lng", 180, defaults.lng),
    zoom: z !== undefined && /^\d+$/.test(z) && Number(z) <= 22 ? Number(z) : defaults.zoom,
    q: text === null ? defaults.q : text.trim(),
    categories:
      cat === undefined
        ? [...defaults.categories]
        : unique(cat.split(",").map(decode).filter((c): c is string => !!c)),
  };
}
