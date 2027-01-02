export type Point = { timestamp: number; value: number; dimensions: Record<string, string> };
export type Range = { from: number; to: number };
export type Granularity = "hour" | "day" | "week" | "month";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function floor(t: number, g: Granularity): number {
  if (g === "hour") return Math.floor(t / HOUR) * HOUR;
  const day = Math.floor(t / DAY) * DAY;
  if (g === "day") return day;
  const d = new Date(day);
  if (g === "week") return day - ((d.getUTCDay() + 6) % 7) * DAY;
  d.setUTCDate(1);
  return d.getTime();
}

function next(start: number, g: Granularity): number {
  if (g === "hour") return start + HOUR;
  if (g === "day") return start + DAY;
  if (g === "week") return start + 7 * DAY;
  const d = new Date(start);
  d.setUTCMonth(d.getUTCMonth() + 1);
  return d.getTime();
}

export function resolveRange(preset: string, now: number): Range {
  const today = floor(now, "day");
  const month = floor(now, "month");
  switch (preset) {
    case "last24h": return { from: now - DAY, to: now };
    case "last7d": return { from: today - 6 * DAY, to: today + DAY };
    case "last30d": return { from: today - 29 * DAY, to: today + DAY };
    case "monthToDate": return { from: month, to: today + DAY };
    case "previousMonth": return { from: floor(month - 1, "month"), to: month };
    default: throw new RangeError("unknown preset");
  }
}

export function previousPeriod(range: Range): Range {
  return { from: range.from - (range.to - range.from), to: range.from };
}

export function bucketSeries(
  points: Point[], range: Range, granularity: Granularity,
  aggregation: "sum" | "avg" | "min" | "max" | "count",
): { start: number; value: number | null }[] {
  if (range.from > range.to) throw new RangeError("from after to");
  if (range.from === range.to) return [];
  const buckets = new Map<number, number[]>();
  for (let s = floor(range.from, granularity); s < range.to; s = next(s, granularity)) buckets.set(s, []);
  for (const p of points) {
    if (p.timestamp >= range.from && p.timestamp < range.to && Number.isFinite(p.value)) {
      buckets.get(floor(p.timestamp, granularity))!.push(p.value);
    }
  }
  return [...buckets].map(([start, v]) => {
    const sum = v.reduce((a, b) => a + b, 0);
    if (aggregation === "sum") return { start, value: sum };
    if (aggregation === "count") return { start, value: v.length };
    if (!v.length) return { start, value: null };
    if (aggregation === "avg") return { start, value: sum / v.length };
    return { start, value: v.reduce((a, b) => (aggregation === "min" ? Math.min(a, b) : Math.max(a, b))) };
  });
}

export function filterPoints(points: Point[], filters: Record<string, string[]>): Point[] {
  return points.filter((p) =>
    Object.entries(filters).every(([k, allowed]) =>
      !allowed.length || (Object.hasOwn(p.dimensions, k) && allowed.includes(p.dimensions[k]))));
}

export function breakdown(points: Point[], dimension: string, limit: number) {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError("bad limit");
  const groups = new Map<string, number>();
  let all = 0;
  for (const p of points) {
    if (!Number.isFinite(p.value)) continue;
    const key = Object.hasOwn(p.dimensions, dimension) ? p.dimensions[dimension] : "(none)";
    groups.set(key, (groups.get(key) ?? 0) + p.value);
    all += p.value;
  }
  const row = (key: string, total: number, isOther: boolean) =>
    ({ key, total, share: all === 0 ? 0 : total / all, isOther });
  const sorted = [...groups].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const rows = sorted.slice(0, limit).map(([k, t]) => row(k, t, false));
  if (sorted.length > limit) {
    rows.push(row("Other", sorted.slice(limit).reduce((s, [, t]) => s + t, 0), true));
  }
  return rows;
}

export function drillDown(bucketStart: number, granularity: Granularity, range: Range) {
  if (floor(bucketStart, granularity) !== bucketStart) throw new RangeError("unaligned bucket");
  if (granularity === "hour") return null;
  const from = Math.max(bucketStart, range.from);
  const to = Math.min(next(bucketStart, granularity), range.to);
  if (from >= to) return null;
  const finer: Granularity = granularity === "day" ? "hour" : "day";
  return { range: { from, to }, granularity: finer };
}

export function formatMetric(value: number | null, unit: "number" | "currency" | "percent"): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const round = (x: number) => Math.round(x * 10) / 10;
  const abs = Math.abs(value);
  let shown = round(abs);
  let suffix = "";
  if (unit !== "percent") {
    const units = ["", "K", "M", "B"];
    let i = 0;
    while (i < 3 && shown >= 1000) shown = round(abs / 1000 ** ++i);
    suffix = units[i];
  }
  const sign = value < 0 && shown !== 0 ? "-" : "";
  return sign + (unit === "currency" ? "$" : "") + shown + suffix + (unit === "percent" ? "%" : "");
}
