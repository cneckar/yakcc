export type Reading = { sensorId: string; timestamp: number; value: number };

export function calibrate(
  raw: number,
  c: { scale: number; offset: number; min: number; max: number },
): { value: number | null; quality: "ok" | "out_of_range" | "invalid" } {
  if (c.min > c.max) throw new RangeError("min > max");
  if (!Number.isFinite(raw)) return { value: null, quality: "invalid" };
  const value = raw * c.scale + c.offset;
  return { value, quality: value >= c.min && value <= c.max ? "ok" : "out_of_range" };
}

export function aggregate(readings: Reading[], windowMs: number) {
  if (!Number.isInteger(windowMs) || windowMs <= 0) throw new RangeError("windowMs");
  const groups = new Map<string, { sensorId: string; start: number; items: Reading[] }>();
  for (const r of readings) {
    if (!Number.isFinite(r.value)) continue;
    const start = r.timestamp - (r.timestamp % windowMs);
    const key = JSON.stringify([start, r.sensorId]);
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { sensorId: r.sensorId, start, items: [] }));
    g.items.push(r);
  }
  return [...groups.values()]
    .sort((a, b) => a.start - b.start || (a.sensorId < b.sensorId ? -1 : a.sensorId > b.sensorId ? 1 : 0))
    .map(({ sensorId, start, items }) => {
      const values = items.map((r) => r.value);
      return {
        sensorId,
        start,
        count: values.length,
        min: values.reduce((a, b) => Math.min(a, b)),
        max: values.reduce((a, b) => Math.max(a, b)),
        mean: values.reduce((a, b) => a + b, 0) / values.length,
        last: items.reduce((a, b) => (b.timestamp >= a.timestamp ? b : a)).value,
      };
    });
}

export function applyDeadband(readings: Reading[], o: { threshold: number; maxSilenceMs: number }): Reading[] {
  if (!Number.isFinite(o.threshold) || o.threshold < 0) throw new RangeError("threshold");
  if (!(o.maxSilenceMs > 0)) throw new RangeError("maxSilenceMs");
  const published = new Map<string, Reading>();
  return readings.filter((r) => {
    if (!Number.isFinite(r.value)) return false;
    const p = published.get(r.sensorId);
    const keep = !p || Math.abs(r.value - p.value) > o.threshold || r.timestamp - p.timestamp >= o.maxSilenceMs;
    if (keep) published.set(r.sensorId, r);
    return keep;
  });
}

export function enqueue<T>(buffer: T[], items: T[], capacity: number): { buffer: T[]; dropped: number } {
  if (!Number.isInteger(capacity) || capacity < 0) throw new RangeError("capacity");
  const all = [...buffer, ...items];
  const dropped = Math.max(0, all.length - capacity);
  return { buffer: all.slice(dropped), dropped };
}

export function buildBatches(readings: Reading[], maxBytes: number): { payloads: string[]; rejected: Reading[] } {
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) throw new RangeError("maxBytes");
  const encoder = new TextEncoder();
  const payloads: string[] = [];
  const rejected: Reading[] = [];
  let current: string[] = [];
  let size = 2;
  for (const r of readings) {
    const s = JSON.stringify({ id: r.sensorId, t: r.timestamp, v: r.value });
    const n = encoder.encode(s).length;
    if (n + 2 > maxBytes) {
      rejected.push(r);
      continue;
    }
    if (current.length && size + 1 + n > maxBytes) {
      payloads.push(`[${current.join(",")}]`);
      current = [];
      size = 2;
    }
    size += n + (current.length ? 1 : 0);
    current.push(s);
  }
  if (current.length) payloads.push(`[${current.join(",")}]`);
  return { payloads, rejected };
}

export function buildTopic(prefix: string, deviceId: string, sensorId: string): string {
  if ([prefix, deviceId, sensorId].some((s) => /[+#\u0000]/.test(s))) throw new Error("illegal character");
  if ([deviceId, sensorId].some((s) => s === "" || s.includes("/"))) throw new Error("illegal level");
  return [...prefix.split("/").filter(Boolean), deviceId, sensorId].join("/");
}

export function backoffDelay(
  attempt: number,
  o: { baseMs: number; maxMs: number; jitter: number },
  random: number,
): number {
  const ok =
    Number.isInteger(attempt) && attempt >= 1 && o.baseMs > 0 && o.maxMs >= o.baseMs &&
    o.jitter >= 0 && o.jitter <= 1 && random >= 0 && random < 1;
  if (!ok) throw new RangeError("invalid backoff arguments");
  const d = Math.min(o.maxMs, o.baseMs * 2 ** (attempt - 1));
  return Math.floor(d * (1 - o.jitter * random));
}
