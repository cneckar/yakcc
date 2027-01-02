const HOUR = 3_600_000;
const DAY = 86_400_000;

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function canonicalizeProductUrl(url: string): string {
  const u = new URL(url);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new TypeError("unsupported scheme");
  const port = u.port && u.port !== "80" && u.port !== "443" ? `:${u.port}` : "";
  const host = u.hostname.replace(/^www\./, "");
  const path = u.pathname.replace(/\/+$/, "") || "/";
  const name = (p: string) => p.split("=")[0];
  const query = u.search.slice(1).split("&")
    .filter((p) => p && !/^(utm_.*|gclid|fbclid|ref|mc_cid|mc_eid)$/i.test(name(p)))
    .sort((a, b) => cmp(name(a), name(b)))
    .join("&");
  return `https://${host}${port}${path}${query ? "?" + query : ""}`;
}

type Offer = { priceCents: number; currency: string; available: boolean };
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function readOffer(o: unknown): Offer | null {
  if (!isObj(o)) return null;
  const raw = o["@type"] === "AggregateOffer" ? o.lowPrice : o.price;
  let n = NaN;
  if (typeof raw === "number") n = raw;
  else if (typeof raw === "string" && /^\d+(\.\d{1,2})?$/.test(raw.trim())) n = Number(raw.trim());
  const c = o.priceCurrency;
  if (!Number.isFinite(n) || n <= 0 || typeof c !== "string" || !/^[A-Za-z]{3}$/.test(c)) return null;
  const available = !(typeof o.availability === "string" && /(OutOfStock|SoldOut|Discontinued)$/.test(o.availability));
  return { priceCents: Math.round(n * 100), currency: c.toUpperCase(), available };
}

export function extractOffer(data: unknown): Offer | null {
  if (Array.isArray(data)) {
    for (const d of data) {
      const r = extractOffer(d);
      if (r) return r;
    }
    return null;
  }
  if (!isObj(data)) return null;
  const type = data["@type"];
  if (type !== "Product" && !(Array.isArray(type) && type.includes("Product"))) return extractOffer(data["@graph"]);
  const all = (Array.isArray(data.offers) ? data.offers : [data.offers]).map(readOffer).filter((o): o is Offer => o !== null);
  if (!all.length) return null;
  const same = all.filter((o) => o.currency === all[0].currency);
  const avail = same.filter((o) => o.available);
  return (avail.length ? avail : same).reduce((best, o) => (o.priceCents < best.priceCents ? o : best));
}

export function unitPrice(title: string, priceCents: number): { unit: "g" | "ml" | "count"; quantity: number; centsPer: number } | null {
  if (!Number.isInteger(priceCents) || priceCents <= 0) throw new RangeError("bad price");
  const start = "(?<![\\p{L}\\p{N}.])";
  const end = "(?![\\p{L}\\p{N}])";
  const measure = new RegExp(`(?:${start}(\\d+) *[x×] *|${start})(\\d+(?:\\.\\d+)?) ?(kg|g|ml|l)${end}`, "iu").exec(title);
  const pack = new RegExp(`${start}(?:(\\d+)[ -]?(?:pack|count|ct)|pack of (\\d+))${end}`, "iu").exec(title);
  const packSize = pack ? Number(pack[1] ?? pack[2]) : null;
  let unit: "g" | "ml" | "count";
  let quantity: number;
  if (measure) {
    const u = measure[3].toLowerCase();
    unit = u === "g" || u === "kg" ? "g" : "ml";
    const factor = measure[1] !== undefined ? Number(measure[1]) : (packSize ?? 1);
    quantity = Number(measure[2]) * (u === "kg" || u === "l" ? 1000 : 1) * factor;
  } else if (packSize !== null) {
    unit = "count";
    quantity = packSize;
  } else return null;
  quantity = Math.round(quantity * 1000) / 1000;
  if (quantity === 0) return null;
  const base = unit === "count" ? 1 : 100;
  return { unit, quantity, centsPer: Math.round((priceCents * base * 100) / quantity) / 100 };
}

type Point = { at: number; priceCents: number };

export function compactHistory(points: Point[], now: number): Point[] {
  const sorted = [...new Map(points.map((p) => [p.at, p])).values()].sort((a, b) => a.at - b.at);
  if (!sorted.length) return [];
  const keep = new Set<Point>([sorted[0], sorted[sorted.length - 1]]);
  const lows = new Map<string, Point>();
  const highs = new Map<string, Point>();
  let min = sorted[0];
  for (const p of sorted) {
    if (p.priceCents < min.priceCents) min = p;
    const age = now - p.at;
    if (age < 7 * DAY) { keep.add(p); continue; }
    const recent = age < 90 * DAY;
    const key = recent ? `d${Math.floor(p.at / DAY)}` : `w${Math.floor(p.at / (7 * DAY))}`;
    const lo = lows.get(key);
    if (!lo || p.priceCents < lo.priceCents) lows.set(key, p);
    if (recent) {
      const hi = highs.get(key);
      if (!hi || p.priceCents > hi.priceCents) highs.set(key, p);
    }
  }
  keep.add(min);
  for (const p of lows.values()) keep.add(p);
  for (const [key, p] of highs) if (p.priceCents !== lows.get(key)!.priceCents) keep.add(p);
  return sorted.filter((p) => keep.has(p));
}

export function nextCheckTime(
  item: { lastCheckedAt: number | null; lastChangedAt: number | null; consecutiveFailures: number },
  now: number,
): number {
  const { lastCheckedAt, lastChangedAt, consecutiveFailures: f } = item;
  if (!Number.isInteger(f) || f < 0) throw new RangeError("bad failure count");
  if (lastCheckedAt === null) return now;
  let interval = 24 * HOUR;
  if (f > 0) interval = Math.min((HOUR / 4) * 2 ** (f - 1), 24 * HOUR);
  else if (lastChangedAt !== null) {
    const since = lastCheckedAt - lastChangedAt;
    if (since < DAY) interval = HOUR;
    else if (since < 7 * DAY) interval = 6 * HOUR;
  }
  return Math.max(now, lastCheckedAt + interval);
}

export type Entry = { id: string; title: string; targetCents: number | null; addedAt: number; updatedAt: number; deleted: boolean };

export function mergeWatchlists(local: Entry[], remote: Entry[], now: number): Entry[] {
  const byId = new Map<string, Entry>();
  for (const e of [...local, ...remote]) {
    const old = byId.get(e.id);
    if (!old) { byId.set(e.id, { ...e }); continue; }
    const wins = e.updatedAt > old.updatedAt || (e.updatedAt === old.updatedAt && e.deleted && !old.deleted);
    byId.set(e.id, { ...(wins ? e : old), addedAt: Math.min(e.addedAt, old.addedAt) });
  }
  return [...byId.values()]
    .filter((e) => !(e.deleted && now - e.updatedAt > 30 * DAY))
    .sort((a, b) => a.addedAt - b.addedAt || cmp(a.id, b.id));
}
