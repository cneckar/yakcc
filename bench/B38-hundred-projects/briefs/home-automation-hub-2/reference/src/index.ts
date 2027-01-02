export function topicMatches(filter: string, topic: string): boolean {
  const f = filter.split("/");
  if (!filter || f.some((l, i) => (l.length > 1 && /[+#]/.test(l)) || (l === "#" && i !== f.length - 1)))
    throw new Error("invalid filter");
  if (!topic || /[+#]/.test(topic)) throw new Error("invalid topic");
  const t = topic.split("/");
  for (let i = 0; i < f.length; i++) {
    if (f[i] === "#") return true;
    if (i >= t.length || (f[i] !== "+" && f[i] !== t[i])) return false;
  }
  return f.length === t.length;
}

type Ev = { at: number; value: string };
export function debounce(events: Ev[], holdMs: number, now: number): Ev[] {
  if (!Number.isFinite(holdMs) || holdMs < 0) throw new RangeError("holdMs");
  const byTime = new Map<number, string>();
  for (const e of events) if (e.at <= now) byTime.set(e.at, e.value);
  const runs: Ev[] = [];
  for (const [at, value] of [...byTime].sort((a, b) => a[0] - b[0]))
    if (runs.at(-1)?.value !== value) runs.push({ at, value });
  const out: Ev[] = [];
  runs.forEach((r, i) => {
    const done = r.at + holdMs;
    if (done <= (runs[i + 1]?.at ?? now) && out.at(-1)?.value !== r.value) out.push({ at: done, value: r.value });
  });
  return out;
}

export function hysteresis(
  readings: number[],
  { low, high, mode, initial }: { low: number; high: number; mode: "heat" | "cool"; initial: boolean },
): boolean[] {
  if (low > high) throw new RangeError("low > high");
  let on = initial;
  return readings.map((r) => {
    if (Number.isFinite(r)) {
      if (r < low) on = mode === "heat";
      else if (r > high) on = mode === "cool";
    }
    return on;
  });
}

type Value = string | number | boolean;
type Req = { device: string; attribute: string; value: Value | null; priority: number; at: number; expiresAt?: number };
export function arbitrate(requests: Req[], now: number): { device: string; attribute: string; value: Value }[] {
  // stable sort: equal times keep input order
  const ordered = requests.filter((r) => r.at <= now).sort((a, b) => a.at - b.at);
  const live = new Map<string, Req[]>();
  for (const r of ordered) {
    const key = JSON.stringify([r.device, r.attribute, r.priority]);
    if (r.value === null) live.delete(key);
    else live.set(key, [...(live.get(key) ?? []), r]);
  }
  const best = new Map<string, Req>();
  for (const group of live.values())
    for (const r of group) {
      if (r.expiresAt !== undefined && now >= r.expiresAt) continue;
      const pair = JSON.stringify([r.device, r.attribute]);
      const b = best.get(pair);
      if (!b || r.priority > b.priority || (r.priority === b.priority && r.at >= b.at)) best.set(pair, r);
    }
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return [...best.values()]
    .map((r) => ({ device: r.device, attribute: r.attribute, value: r.value as Value }))
    .sort((a, b) => cmp(a.device, b.device) || cmp(a.attribute, b.attribute));
}

export function rampSteps(from: number, to: number, durationMs: number, intervalMs: number) {
  if (![from, to, durationMs, intervalMs].every(Number.isInteger) || durationMs < 0 || intervalMs <= 0)
    throw new RangeError("invalid ramp");
  const out: { offsetMs: number; value: number }[] = [];
  let last = from;
  const push = (offsetMs: number, value: number) => {
    if (value !== last) out.push({ offsetMs, value: (last = value || 0) });
  };
  if (durationMs === 0) push(0, to);
  else {
    for (let o = intervalMs; o < durationMs; o += intervalMs)
      push(o, Math.round(from + ((to - from) * o) / durationMs));
    push(durationMs, to);
  }
  return out;
}

export function energyUsage(samples: { at: number; watts: number }[], from: number, to: number, maxGapMs?: number): number {
  if (to < from) throw new RangeError("to < from");
  const byTime = new Map<number, number>();
  for (const s of samples) byTime.set(s.at, s.watts);
  const s = [...byTime].sort((a, b) => a[0] - b[0]);
  let total = 0;
  s.forEach(([at, watts], i) => {
    const end = Math.min(s[i + 1]?.[0] ?? to, maxGapMs === undefined ? to : at + maxGapMs, to);
    total += watts * Math.max(0, end - Math.max(at, from));
  });
  return total / 3600000;
}
