const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const fail = (m: string): never => { throw new Error(m); };

export function buildTopic(template: string, vars: Record<string, string>): string {
  if (!template) fail("empty");
  const literal = template.replace(/\{[A-Za-z0-9_]+\}/g, "");
  if (/[{}+#]/.test(literal)) fail("bad template");
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (_, n: string) => {
    if (!own(vars, n)) fail("missing");
    const v = vars[n]!;
    if (!v || /[\/+#\0]/.test(v)) fail("bad value");
    return v;
  });
}

export function topicMatches(filter: string, topic: string): boolean {
  if (!filter || !topic || /[+#]/.test(topic)) fail("invalid");
  const f = filter.split("/");
  f.forEach((l, i) => {
    if (l.length > 1 && /[+#]/.test(l)) fail("invalid");
    if (l === "#" && i !== f.length - 1) fail("invalid");
  });
  if (topic.startsWith("$") && (f[0] === "+" || f[0] === "#")) return false;
  const t = topic.split("/");
  for (let i = 0; i < f.length; i++) {
    if (f[i] === "#") return true;
    if (i >= t.length || (f[i] !== "+" && f[i] !== t[i])) return false;
  }
  return f.length === t.length;
}

export function dueSensors(sensors: { id: string; intervalMs: number }[], lastReadAt: Record<string, number>, now: number): string[] {
  const seen = new Set<string>();
  const due: { id: string; late: number }[] = [];
  for (const { id, intervalMs } of sensors) {
    if (!Number.isFinite(intervalMs) || intervalMs <= 0 || seen.has(id)) fail("invalid");
    seen.add(id);
    const last = own(lastReadAt, id) ? lastReadAt[id]! : undefined;
    const late = last === undefined || last > now ? Infinity : now - last - intervalMs;
    if (late >= 0) due.push({ id, late });
  }
  return due.sort((a, b) => a.late !== b.late ? (a.late > b.late ? -1 : 1) : a.id < b.id ? -1 : 1).map(d => d.id);
}

type DState = { value: number | null; sentAt: number };
export function applyDeadband(
  state: DState | null,
  reading: { value: number | null; at: number },
  rule: { absolute: number; percent: number; maxSilenceMs: number },
) {
  if (rule.absolute < 0 || rule.percent < 0 || !(rule.maxSilenceMs > 0)) fail("rule");
  const v = reading.value !== null && Number.isFinite(reading.value) ? reading.value : null;
  let reason: "first" | "fault" | "recovered" | "change" | "heartbeat" | "unchanged" = "unchanged";
  if (!state) reason = "first";
  else if (v === null && state.value !== null) reason = "fault";
  else if (v !== null && state.value === null) reason = "recovered";
  else if (v !== null && state.value !== null &&
    Math.abs(v - state.value) > Math.max(rule.absolute, Math.abs(state.value) * rule.percent / 100)) reason = "change";
  else if (reading.at - state.sentAt >= rule.maxSilenceMs) reason = "heartbeat";
  const publish = reason !== "unchanged";
  return { publish, reason, state: publish ? { value: v, sentAt: reading.at } : { ...state! } };
}

type Status = "ok" | "degraded" | "offline";
export function nextHealth(
  state: { status: Status; failures: number; successes: number },
  ok: boolean,
  limits: { degradedAfter: number; offlineAfter: number; recoverAfter: number },
) {
  const { degradedAfter: d, offlineAfter: o, recoverAfter: r } = limits;
  if (![d, o, r].every(n => Number.isInteger(n) && n >= 1) || o <= d) fail("limits");
  let { status } = state;
  const failures = ok ? 0 : state.failures + 1;
  const successes = ok ? state.successes + 1 : 0;
  if (ok) { if (status !== "ok" && successes >= r) status = "ok"; }
  else if (failures >= o) status = "offline";
  else if (failures >= d && status === "ok") status = "degraded";
  return { state: { status, failures, successes }, changed: status !== state.status };
}

export function parseCommand(payload: string) {
  const err = (error: string) => ({ ok: false as const, error });
  const done = (command: object) => ({ ok: true as const, command });
  let j: any;
  try { j = JSON.parse(payload); } catch { return err("bad_json"); }
  if (j === null || typeof j !== "object" || Array.isArray(j)) return err("not_object");
  const name = (s: unknown) => typeof s === "string" && s !== "";
  const int = (n: unknown, a: number, b: number) => Number.isInteger(n) && (n as number) >= a && (n as number) <= b;
  switch (j.cmd) {
    case "set_interval":
      return name(j.sensor) && int(j.intervalMs, 1000, 3600000)
        ? done({ cmd: j.cmd, sensor: j.sensor, intervalMs: j.intervalMs }) : err("bad_field");
    case "read_now":
      if (!own(j, "sensor")) return done({ cmd: j.cmd });
      return name(j.sensor) ? done({ cmd: j.cmd, sensor: j.sensor }) : err("bad_field");
    case "reboot": {
      const delayS = own(j, "delayS") ? j.delayS : 0;
      return int(delayS, 0, 300) ? done({ cmd: j.cmd, delayS }) : err("bad_field");
    }
    default: return err("unknown_cmd");
  }
}

export function packBatches(readings: { sensor: string; at: number; value: number }[], maxBytes: number) {
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) fail("maxBytes");
  const enc = new TextEncoder();
  const batches: string[] = [];
  const dropped: number[] = [];
  let items: string[] = [];
  let size = 2;
  readings.forEach((r, i) => {
    const s = JSON.stringify({ s: r.sensor, t: r.at, v: r.value });
    const n = enc.encode(s).length;
    if (n + 2 > maxBytes) { dropped.push(i); return; }
    if (items.length && size + 1 + n > maxBytes) { batches.push(`[${items.join(",")}]`); items = []; size = 2; }
    size += n + (items.length ? 1 : 0);
    items.push(s);
  });
  if (items.length) batches.push(`[${items.join(",")}]`);
  return { batches, dropped };
}
