const UNIT_MS: Record<string, number> = { s: 1e3, m: 6e4, h: 36e5, d: 864e5, w: 6048e5 };

function resolveOne(expr: string, now: number, isTo: boolean): number {
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(expr);
  if (date) {
    const t = Date.UTC(Number(date[1]), Number(date[2]) - 1, Number(date[3]));
    if (new Date(t).toISOString().slice(0, 10) !== expr) throw new RangeError(`bad date ${expr}`);
    return isTo ? t + UNIT_MS.d : t;
  }
  const rel = /^now(?:-(\d+)([smhdw]))?(?:\/([smhdw]))?$/.exec(expr);
  if (!rel) throw new RangeError(`bad expression ${expr}`);
  const t = rel[1] ? now - Number(rel[1]) * UNIT_MS[rel[2]] : now;
  if (!rel[3]) return t;
  const size = UNIT_MS[rel[3]];
  // The epoch was a Thursday; Monday is four days later.
  const offset = rel[3] === "w" ? 4 * UNIT_MS.d : 0;
  const start = Math.floor((t - offset) / size) * size + offset;
  return isTo ? start + size : start;
}

export function resolveRange(input: { from: string; to: string }, now: number) {
  const from = resolveOne(input.from, now, false);
  const to = resolveOne(input.to, now, true);
  if (!(from < to)) throw new RangeError("empty range");
  return { from, to };
}

export function counterRates(points: { t: number; v: number }[], maxGapMs: number) {
  if (!(maxGapMs > 0)) throw new RangeError("bad gap");
  points.forEach((p, i) => {
    if (p.v < 0 || (i > 0 && p.t <= points[i - 1].t)) throw new RangeError("bad points");
  });
  return points.slice(1).map((p, i) => {
    const prev = points[i];
    const dt = p.t - prev.t;
    const inc = p.v < prev.v ? p.v : p.v - prev.v;
    return { t: p.t, rate: dt > maxGapMs ? null : inc / (dt / 1000) };
  });
}

export function niceTicks(min: number, max: number, maxTicks: number): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) throw new RangeError("bad bounds");
  if (!Number.isInteger(maxTicks) || maxTicks < 3) throw new RangeError("bad maxTicks");
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const snap = (x: number) => (Math.abs(x - Math.round(x)) <= 1e-12 * Math.max(1, Math.abs(x)) ? Math.round(x) : x);
  for (let k = -12; ; k++) {
    const scale = 10 ** Math.abs(k);
    for (const m of [1, 2, 5]) {
      const div = (x: number) => snap(k < 0 ? (x * scale) / m : x / (m * scale));
      const lo = Math.floor(div(min));
      const hi = Math.ceil(div(max));
      if (hi - lo + 1 > maxTicks) continue;
      return Array.from({ length: hi - lo + 1 }, (_, i) => {
        const n = (lo + i) * m;
        return (k < 0 ? n / scale : n * scale) + 0;
      });
    }
  }
}

export type Series = { name: string; points: { t: number; v: number | null }[] };

export function topSeries(series: Series[], n: number, otherLabel = "Other"): Series[] {
  if (!Number.isInteger(n) || n < 0) throw new RangeError("bad n");
  if (new Set(series.map((s) => s.name)).size !== series.length) throw new RangeError("duplicate name");
  const total = (s: Series) => s.points.reduce((a, p) => a + (p.v ?? 0), 0);
  const ranked = [...series].sort((a, b) => total(b) - total(a) || (a.name < b.name ? -1 : 1));
  if (ranked.length <= n) return ranked;
  const sums = new Map<number, number | null>();
  for (const s of ranked.slice(n)) {
    for (const p of s.points) {
      const cur = sums.get(p.t) ?? null;
      sums.set(p.t, p.v === null ? cur : (cur ?? 0) + p.v);
    }
  }
  const points = [...sums].sort((a, b) => a[0] - b[0]).map(([t, v]) => ({ t, v }));
  return [...ranked.slice(0, n), { name: otherLabel, points }];
}

type Breach = { start: number; end: number; peak: number; count: number };

export function findBreaches(
  points: { t: number; v: number | null }[],
  options: { threshold: number; direction: "above" | "below"; minDurationMs: number; maxGapMs: number },
): Breach[] {
  const above = options.direction === "above";
  const runs: Breach[] = [];
  let run: Breach | null = null;
  for (const { t, v } of points) {
    if (v === null || !(above ? v > options.threshold : v < options.threshold)) {
      run = null;
    } else if (run && t - run.end <= options.maxGapMs) {
      run.end = t;
      run.count++;
      run.peak = above ? Math.max(run.peak, v) : Math.min(run.peak, v);
    } else {
      run = { start: t, end: t, peak: v, count: 1 };
      runs.push(run);
    }
  }
  return runs.filter((r) => r.end - r.start >= options.minDurationMs);
}

const UNITS = ["year", "month", "day", "hour", "minute"] as const;

export function drillInto(range: { from: number; to: number }, at: number) {
  const { from, to } = range;
  if (!(from < to) || at < from || at >= to) throw new RangeError("bad range");
  const d = new Date(at);
  const parts = [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes()];
  for (let i = 0; i < UNITS.length; i++) {
    const p = [0, 0, 1, 0, 0].map((zero, j) => (j <= i ? parts[j] : zero));
    const start = Date.UTC(p[0], p[1], p[2], p[3], p[4]);
    p[i]++;
    const end = Date.UTC(p[0], p[1], p[2], p[3], p[4]);
    if (end - start < to - from) return { from: Math.max(start, from), to: Math.min(end, to), unit: UNITS[i] };
  }
  return null;
}
