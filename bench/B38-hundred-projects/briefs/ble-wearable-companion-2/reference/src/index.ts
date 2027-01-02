export type Ad = { id: string; name: string | null; rssi: number; seenAt: number };

export function rankDevices(ads: Ad[], opts: { namePrefix: string; nowMs: number; maxAgeMs: number }) {
  const groups = new Map<string, Ad[]>();
  for (const a of ads) {
    if (opts.nowMs - a.seenAt > opts.maxAgeMs || a.rssi === 127) continue;
    groups.set(a.id, [...(groups.get(a.id) ?? []), a]);
  }
  const out: { id: string; name: string; rssi: number; bars: 0 | 1 | 2 | 3 }[] = [];
  for (const [id, list] of groups) {
    const name = [...list].sort((a, b) => b.seenAt - a.seenAt).find((a) => a.name !== null)?.name;
    if (name == null || !name.toLowerCase().startsWith(opts.namePrefix.toLowerCase())) continue;
    const rssi = Math.round(list.reduce((s, a) => s + a.rssi, 0) / list.length);
    out.push({ id, name, rssi, bars: rssi >= -60 ? 3 : rssi >= -75 ? 2 : rssi >= -90 ? 1 : 0 });
  }
  return out.sort((a, b) => b.rssi - a.rssi || (a.id < b.id ? -1 : 1));
}

export function reconnectDelay(attempt: number, opts: { baseMs: number; maxMs: number }, random: number): number {
  if (!Number.isInteger(attempt) || attempt < 1 || !(random >= 0 && random < 1)) throw new RangeError("bad argument");
  const d = Math.min(opts.maxMs, opts.baseMs * 2 ** (attempt - 1));
  return Math.floor(d / 2 + (random * d) / 2);
}

export type State = { status: "idle" | "connecting" | "syncing" | "ready" | "waiting"; deviceId: string | null; attempt: number };
export type Event = { type: "connect"; deviceId: string } | { type: "connected" | "synced" | "lost" | "retry" | "disconnect" };

export function connectionReducer(state: State, event: Event): State {
  const s = state.status;
  const idle: State = { status: "idle", deviceId: null, attempt: 0 };
  switch (event.type) {
    case "connect":
      return s === "idle" || s === "waiting" ? { status: "connecting", deviceId: event.deviceId, attempt: 0 } : state;
    case "connected":
      return s === "connecting" ? { ...state, status: "syncing" } : state;
    case "synced":
      return s === "syncing" ? { ...state, status: "ready", attempt: 0 } : state;
    case "lost":
      if (s === "idle" || s === "waiting") return state;
      return state.attempt + 1 > 5 ? idle : { ...state, status: "waiting", attempt: state.attempt + 1 };
    case "retry":
      return s === "waiting" ? { ...state, status: "connecting" } : state;
    case "disconnect":
      return idle;
  }
}

function parse(v: string): number[] {
  if (!/^\d+(\.\d+){0,2}$/.test(v)) throw new Error("bad version");
  const p = v.split(".").map(Number);
  return [p[0], p[1] ?? 0, p[2] ?? 0];
}

function cmp(a: string, b: string): number {
  const x = parse(a), y = parse(b);
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

export function checkFirmware(
  installed: string,
  releases: { version: string; minFrom?: string; mandatory: boolean }[],
  batteryPercent: number,
  charging: boolean,
) {
  parse(installed);
  for (const r of releases) {
    parse(r.version);
    if (r.minFrom !== undefined) parse(r.minFrom);
  }
  const target = releases
    .filter((r) => cmp(r.version, installed) > 0 && (r.minFrom === undefined || cmp(installed, r.minFrom) >= 0))
    .sort((a, b) => cmp(b.version, a.version))[0];
  if (!target) return { action: "none" as const, version: null, mandatory: false };
  const mandatory = releases.some((r) => r.mandatory && cmp(r.version, installed) > 0 && cmp(r.version, target.version) <= 0);
  const action = batteryPercent < 40 && !charging ? ("blocked" as const) : ("update" as const);
  return { action, version: target.version, mandatory };
}

export function chunkPayload(payload: Uint8Array, mtu: number): Uint8Array[] {
  if (!Number.isInteger(mtu) || mtu < 23) throw new RangeError("bad mtu");
  const size = mtu - 5;
  const n = Math.max(1, Math.ceil(payload.length / size));
  if (n > 256) throw new RangeError("too large");
  return Array.from({ length: n }, (_, i) => {
    const flags = (i === 0 ? 1 : 0) | (i === n - 1 ? 2 : 0);
    return Uint8Array.of(i, flags, ...payload.slice(i * size, (i + 1) * size));
  });
}

type Settings = Record<string, string | number | boolean>;

export function mergeSettings(base: Settings, phone: Settings, watch: Settings) {
  const merged: Settings = {};
  const conflicts: string[] = [], toPhone: string[] = [], toWatch: string[] = [];
  const get = (o: Settings, k: string) => (Object.hasOwn(o, k) ? o[k] : undefined);
  for (const k of [...new Set([base, phone, watch].flatMap((o) => Object.keys(o)))].sort()) {
    const b = get(base, k), p = get(phone, k), w = get(watch, k);
    let v = p;
    if (p !== w) {
      if (p === b) v = w;
      else if (w !== b) conflicts.push(k);
    }
    if (v !== undefined) merged[k] = v;
    if (v !== p) toPhone.push(k);
    if (v !== w) toWatch.push(k);
  }
  return { merged, conflicts, toPhone, toWatch };
}

export function formatNotification(
  note: { app: string; title: string; body: string },
  prefs: { mutedApps: string[]; priorityApps: string[]; quietStart: number; quietEnd: number; maxBytes: number },
  minuteOfDay: number,
): string | null {
  const { quietStart: s, quietEnd: e, maxBytes } = prefs;
  if (maxBytes < 3) throw new RangeError("maxBytes");
  if (prefs.mutedApps.includes(note.app)) return null;
  const quiet = s < e ? minuteOfDay >= s && minuteOfDay < e : s > e && (minuteOfDay >= s || minuteOfDay < e);
  if (quiet && !prefs.priorityApps.includes(note.app)) return null;
  const text = [note.title, note.body].map((t) => t.replace(/\s+/g, " ").trim()).filter(Boolean).join(": ");
  if (!text) return null;
  const len = (t: string) => new TextEncoder().encode(t).length;
  if (len(text) <= maxBytes) return text;
  let out = "";
  for (const c of text) {
    if (len(out + c) + 3 > maxBytes) break;
    out += c;
  }
  return out + "…";
}
