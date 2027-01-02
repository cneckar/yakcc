export type LineBuffer = { pending: string; discarding: boolean; skipLF: boolean };
export function createLineBuffer(): LineBuffer {
  return { pending: "", discarding: false, skipLF: false };
}
export function feedLines(buffer: LineBuffer, chunk: string, maxLength: number) {
  if (!Number.isInteger(maxLength) || maxLength < 1) throw new RangeError("maxLength");
  let { pending, discarding, skipLF } = buffer;
  const lines: string[] = [];
  let overflows = 0;
  for (const c of chunk.split("")) {
    const skip = skipLF && c === "\n";
    skipLF = c === "\r";
    if (skip) continue;
    if (c === "\r" || c === "\n") {
      if (!discarding && pending) lines.push(pending);
      pending = "";
      discarding = false;
    } else if (!discarding) {
      pending += c;
      if (pending.length > maxLength) {
        overflows++;
        discarding = true;
        pending = "";
      }
    }
  }
  return { buffer: { pending, discarding, skipLF }, lines, overflows };
}

export type PortInfo = { path: string; vendorId?: string; productId?: string; serialNumber?: string };
export type PortFilter = { vendorId: string; productId?: string };
const usbId = (s: string | undefined): number | undefined =>
  s !== undefined && /^(0x)?[0-9a-f]{1,4}$/i.test(s) ? parseInt(s.replace(/^0x/i, ""), 16) : undefined;
const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
function natural(a: string, b: string): number {
  const x: string[] = a.match(/\d+|\D+/g) ?? [];
  const y: string[] = b.match(/\d+|\D+/g) ?? [];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const digits = /^\d/.test(x[i]) && /^\d/.test(y[i]);
    const r = digits ? Number(x[i]) - Number(y[i]) : byCode(x[i], y[i]);
    if (r) return r;
  }
  return x.length - y.length || byCode(a, b);
}
export function rankPorts(ports: PortInfo[], filters: PortFilter[], preferredSerial?: string): PortInfo[] {
  const need = (s: string) => {
    const n = usbId(s);
    if (n === undefined) throw new TypeError("bad USB id");
    return n;
  };
  const fs = filters.map((f) => ({ v: need(f.vendorId), p: f.productId === undefined ? undefined : need(f.productId) }));
  const pref = (p: PortInfo) => (preferredSerial !== undefined && p.serialNumber === preferredSerial ? 0 : 1);
  return ports
    .map((port) => ({
      port,
      rank: fs.length
        ? fs.findIndex((f) => usbId(port.vendorId) === f.v && (f.p === undefined || usbId(port.productId) === f.p))
        : 0,
    }))
    .filter((e) => e.rank >= 0)
    .sort((a, b) => pref(a.port) - pref(b.port) || a.rank - b.rank || natural(a.port.path, b.port.path))
    .map((e) => e.port);
}

export type PollItem = { id: string; intervalMs: number; lastPolledMs: number | null; priority: number };
export function duePolls(items: PollItem[], now: number, limit: number): string[] {
  if (!Number.isInteger(limit) || limit < 0 || items.some((i) => i.intervalMs < 0)) throw new RangeError("duePolls");
  const late = (i: PollItem) =>
    i.lastPolledMs === null || i.lastPolledMs > now ? 0 : now - i.lastPolledMs - i.intervalMs;
  return items
    .filter(
      (i) =>
        i.intervalMs > 0 &&
        (i.lastPolledMs === null || i.lastPolledMs > now || now - i.lastPolledMs >= i.intervalMs),
    )
    .sort(
      (a, b) =>
        b.priority - a.priority ||
        Number(b.lastPolledMs === null) - Number(a.lastPolledMs === null) ||
        late(b) - late(a) ||
        byCode(a.id, b.id),
    )
    .slice(0, limit)
    .map((i) => i.id);
}

export type RequestState = {
  status: "idle" | "waiting" | "backoff" | "done" | "failed";
  attempts: number;
  deadlineMs: number | null;
};
export type RequestEvent =
  | { type: "send" | "tick" | "ack"; now: number }
  | { type: "nak"; now: number; reason: "busy" | "invalid" };
export type RequestConfig = { timeoutMs: number; maxAttempts: number; retryDelayMs: number };
type Step = { state: RequestState; action: "none" | "transmit" | "complete" | "give-up" };
export function createRequest(): RequestState {
  return { status: "idle", attempts: 0, deadlineMs: null };
}
export function stepRequest(state: RequestState, event: RequestEvent, config: RequestConfig): Step {
  const { timeoutMs, maxAttempts, retryDelayMs } = config;
  if (timeoutMs <= 0 || !Number.isInteger(maxAttempts) || maxAttempts < 1 || retryDelayMs < 0) {
    throw new RangeError("config");
  }
  const { status, attempts, deadlineMs } = state;
  const attempt = (): Step => ({
    state: { status: "waiting", attempts: attempts + 1, deadlineMs: event.now + timeoutMs * 2 ** attempts },
    action: "transmit",
  });
  const fail = (): Step => ({ state: { status: "failed", attempts, deadlineMs: null }, action: "give-up" });
  const expired = deadlineMs !== null && event.now >= deadlineMs;
  if (status === "idle" && event.type === "send") return attempt();
  if (status === "waiting" || status === "backoff") {
    if (event.type === "ack") return { state: { status: "done", attempts, deadlineMs: null }, action: "complete" };
    if (event.type === "tick" && expired) {
      return status === "backoff" || attempts < maxAttempts ? attempt() : fail();
    }
    if (status === "waiting" && event.type === "nak") {
      if (event.reason === "invalid" || attempts >= maxAttempts) return fail();
      return { state: { status: "backoff", attempts, deadlineMs: event.now + retryDelayMs }, action: "none" };
    }
  }
  return { state, action: "none" };
}

export type SettingDef = {
  id: string;
  min: number;
  max: number;
  readOnly?: boolean;
  requiresReboot?: boolean;
  after?: string[];
};
export function planWrites(defs: SettingDef[], current: Record<string, number>, desired: Record<string, number>) {
  const errors: { id: string; code: "unknown" | "read-only" | "out-of-range" }[] = [];
  const changed = new Set<string>();
  for (const [id, value] of Object.entries(desired)) {
    const def = defs.find((d) => d.id === id);
    if (!def) errors.push({ id, code: "unknown" });
    else if (Object.hasOwn(current, id) && current[id] === value) continue;
    else if (def.readOnly) errors.push({ id, code: "read-only" });
    else if (!Number.isFinite(value) || value < def.min || value > def.max) errors.push({ id, code: "out-of-range" });
    else changed.add(id);
  }
  const writes: { id: string; value: number }[] = [];
  let rebootRequired = false;
  if (errors.length) return { writes, rebootRequired, errors: errors.sort((a, b) => byCode(a.id, b.id)) };
  const left = defs.filter((d) => changed.has(d.id));
  while (left.length) {
    const ready = left.filter((d) => !(d.after ?? []).some((a) => changed.has(a)));
    const next = ready.find((d) => !d.requiresReboot) ?? ready[0];
    if (!next) throw new Error("dependency cycle");
    left.splice(left.indexOf(next), 1);
    changed.delete(next.id);
    writes.push({ id: next.id, value: desired[next.id] });
    rebootRequired ||= !!next.requiresReboot;
  }
  return { writes, rebootRequired, errors };
}

export function summarizeSamples(
  samples: { t: number; value: number }[],
  now: number,
  windowMs: number,
  staleMs: number,
) {
  if (windowMs < 0 || staleMs < 0) throw new RangeError("duration");
  const usable = samples.filter((s) => Number.isFinite(s.value) && s.t <= now).sort((a, b) => a.t - b.t);
  const newest = usable.at(-1);
  const v = usable.filter((s) => s.t >= now - windowMs).map((s) => s.value);
  const n = v.length;
  return {
    count: n,
    min: n ? Math.min(...v) : null,
    max: n ? Math.max(...v) : null,
    mean: n ? v.reduce((a, b) => a + b, 0) / n : null,
    latest: n ? v[n - 1] : null,
    stale: !newest || now - newest.t > staleMs,
  };
}
