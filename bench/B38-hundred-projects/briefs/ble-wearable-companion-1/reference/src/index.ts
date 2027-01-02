export function parseHeartRate(data: Uint8Array) {
  let i = 0;
  const read = (n: number) => {
    if (i + n > data.length) throw new RangeError("truncated");
    let v = 0;
    for (let k = 0; k < n; k++) v += data[i++]! * 256 ** k;
    return v;
  };
  const f = read(1);
  const bpm = read(f & 1 ? 2 : 1);
  const contact = f & 4 ? (f & 2) !== 0 : null;
  const energy = f & 8 ? read(2) : null;
  const rrMs: number[] = [];
  if (f & 16) while (i < data.length) rrMs.push(Math.round((read(2) * 1000) / 1024));
  return { bpm, contact, energy, rrMs };
}

export function assembleMessage(packets: Uint8Array[]):
  { complete: true; payload: Uint8Array } | { complete: false; missing: number[] } {
  let total: number | null = null;
  const parts = new Map<number, Uint8Array>();
  for (const p of packets) {
    if (p.length < 3) continue;
    const sum = p.subarray(0, -1).reduce((a, b) => a + b, 0) % 256;
    const index = p[0]!;
    const t = p[1]!;
    if (sum !== p[p.length - 1] || t === 0 || index >= t) continue;
    total ??= t;
    if (t === total) parts.set(index, p.slice(2, -1));
  }
  const missing: number[] = [];
  for (let i = 0; i < (total ?? 0); i++) if (!parts.has(i)) missing.push(i);
  if (total === null || missing.length) return { complete: false, missing };
  const out: number[] = [];
  for (let i = 0; i < total; i++) out.push(...parts.get(i)!);
  return { complete: true, payload: Uint8Array.from(out) };
}

type Sample = { timestamp: number; type: "hr" | "spo2" | "temp"; value: number };

export function mergeSamples(existing: Sample[], incoming: Sample[]) {
  const key = (s: Sample) => `${s.timestamp}|${s.type}`;
  const old = new Map(existing.map((s) => [key(s), s]));
  const all = new Map(old);
  for (const s of incoming) all.set(key(s), s);
  let added = 0;
  let updated = 0;
  for (const [k, s] of all) {
    const o = old.get(k);
    if (!o) added++;
    else if (o.value !== s.value) updated++;
  }
  const samples = [...all.values()]
    .sort((a, b) => a.timestamp - b.timestamp || (a.type < b.type ? -1 : a.type > b.type ? 1 : 0))
    .map((s) => ({ ...s }));
  return { samples, added, updated };
}

export function dailySteps(readings: { timestamp: number; counter: number }[], utcOffsetMinutes: number) {
  const unique = new Map(readings.map((r) => [r.timestamp, r.counter]));
  const days = new Map<string, number>();
  let prev: number | null = null;
  for (const [t, c] of [...unique].sort((a, b) => a[0] - b[0])) {
    const date = new Date(t + utcOffsetMinutes * 60000).toISOString().slice(0, 10);
    let d = 0;
    if (prev !== null) {
      d = c >= prev ? c - prev : prev >= 60000 && c <= 5000 ? 65536 - prev + c : c;
    }
    days.set(date, (days.get(date) ?? 0) + d);
    prev = c;
  }
  return [...days].map(([date, steps]) => ({ date, steps }));
}

export function heartRateZones(samples: { timestamp: number; bpm: number }[], maxHr: number, maxGapMs: number) {
  if (maxHr <= 0) throw new RangeError("maxHr");
  const s = [...samples].sort((a, b) => a.timestamp - b.timestamp);
  const zones = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i + 1 < s.length; i++) {
    const { bpm, timestamp } = s[i]!;
    if (bpm === 0) continue;
    const z = [50, 60, 70, 80, 90].filter((p) => bpm * 100 >= p * maxHr).length;
    zones[z]! += Math.min(s[i + 1]!.timestamp - timestamp, maxGapMs);
  }
  return zones;
}

type Status = "idle" | "scanning" | "connecting" | "syncing" | "ready" | "reconnecting";
type State = { status: Status; deviceId: string | null; attempt: number };
type Event =
  | { type: "DEVICE_SELECTED"; deviceId: string }
  | { type: "SCAN_START" | "CONNECTED" | "SYNC_DONE" | "SYNC_REQUEST" | "LINK_LOST" | "DISCONNECT" };

export function connectionReducer(state: State, event: Event): State {
  const s = state.status;
  const initial: State = { status: "idle", deviceId: null, attempt: 0 };
  switch (event.type) {
    case "SCAN_START":
      return s === "idle" ? { ...state, status: "scanning" } : state;
    case "DEVICE_SELECTED":
      return s === "scanning" ? { status: "connecting", deviceId: event.deviceId, attempt: 0 } : state;
    case "CONNECTED":
      return s === "connecting" || s === "reconnecting" ? { ...state, status: "syncing", attempt: 0 } : state;
    case "SYNC_DONE":
      return s === "syncing" ? { ...state, status: "ready" } : state;
    case "SYNC_REQUEST":
      return s === "ready" ? { ...state, status: "syncing" } : state;
    case "LINK_LOST":
      if (s === "reconnecting") return state.attempt >= 5 ? initial : { ...state, attempt: state.attempt + 1 };
      return s === "connecting" || s === "syncing" || s === "ready"
        ? { ...state, status: "reconnecting", attempt: 1 }
        : state;
    case "DISCONNECT":
      return s === "idle" ? state : initial;
    default:
      return state;
  }
}

export function reconnectDelay(attempt: number, options: { baseMs?: number; maxMs?: number; random?: number } = {}) {
  const { baseMs = 1000, maxMs = 30000, random } = options;
  if (!Number.isInteger(attempt) || attempt < 1) throw new RangeError("attempt");
  if (random !== undefined && !(random >= 0 && random < 1)) throw new RangeError("random");
  const d = Math.min(baseMs * 2 ** (attempt - 1), maxMs);
  return random === undefined ? d : Math.round(d / 2 + (random * d) / 2);
}

export function formatLastSync(lastSync: number | null, now: number): string {
  if (lastSync === null) return "Never";
  const min = Math.floor((now - lastSync) / 60000);
  if (min < 1) return "Just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? "1 day ago" : `${d} days ago`;
}
