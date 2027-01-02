export type FlagValue = boolean | string | number;
export type FlagRecord = { version: number; value: FlagValue } | { version: number; deleted: true };
export type FlagStore = { [key: string]: FlagRecord };
export type FlagUpdate = { key: string } & FlagRecord;

const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const live = (s: FlagStore, k: string): FlagValue | undefined => {
  if (!own(s, k)) return undefined;
  const r = s[k]!;
  return "deleted" in r ? undefined : r.value;
};

export function applyUpdates(store: FlagStore, updates: FlagUpdate[]): FlagStore {
  const map = new Map<string, FlagRecord>(Object.entries(store));
  for (const u of updates) {
    const cur = map.get(u.key);
    if (cur && u.version <= cur.version) continue;
    map.set(u.key, "deleted" in u ? { version: u.version, deleted: true } : { version: u.version, value: u.value });
  }
  return Object.fromEntries(map);
}

export function diffFlags(previous: FlagStore, next: FlagStore) {
  const out: { key: string; type: "added" | "removed" | "changed" }[] = [];
  for (const key of [...new Set([...Object.keys(previous), ...Object.keys(next)])].sort(cmp)) {
    const a = live(previous, key);
    const b = live(next, key);
    if (a === b) continue;
    out.push({ key, type: a === undefined ? "added" : b === undefined ? "removed" : "changed" });
  }
  return out;
}

export function readFlag(store: FlagStore, key: string, defaultValue: FlagValue) {
  const v = live(store, key);
  if (v === undefined) return { value: defaultValue, reason: "not_found" as const };
  if (typeof v !== typeof defaultValue) return { value: defaultValue, reason: "wrong_type" as const };
  return { value: v, reason: "ok" as const };
}

export function contextKey(
  context: Record<string, FlagValue | string[] | null | undefined>,
  ignore: string[] = [],
): string {
  return JSON.stringify(
    Object.entries(context)
      .filter(([k, v]) => v !== null && v !== undefined && !ignore.includes(k))
      .sort(([a], [b]) => cmp(a, b)),
  );
}

export function loadCache(
  raw: string,
  expectedContextKey: string,
  now: number,
  policy: { freshMs: number; maxStaleMs: number },
): { store: FlagStore; status: "fresh" | "stale" } | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObject(data)) return null;
  const { contextKey: ck, savedAt, flags } = data;
  if (ck !== expectedContextKey || typeof savedAt !== "number" || !isObject(flags)) return null;
  const age = now - savedAt;
  if (age > policy.freshMs + policy.maxStaleMs) return null;
  const entries: [string, FlagRecord][] = [];
  for (const [k, r] of Object.entries(flags)) {
    if (!isObject(r)) continue;
    const { version, value, deleted } = r;
    if (typeof version !== "number" || !Number.isInteger(version) || version < 0) continue;
    if (deleted === true) entries.push([k, { version, deleted: true }]);
    else if (
      (deleted === undefined || deleted === false) &&
      (typeof value === "boolean" || typeof value === "string" || typeof value === "number")
    ) entries.push([k, { version, value }]);
  }
  return { store: Object.fromEntries(entries), status: age <= policy.freshMs ? "fresh" : "stale" };
}

export function nextPollDelay(
  failures: number,
  options: { baseIntervalMs: number; maxIntervalMs: number; jitterRatio: number },
  random: number,
  retryAfterMs?: number,
): number {
  if (!Number.isInteger(failures) || failures < 0) throw new RangeError("invalid failures");
  const capped = Math.min(options.baseIntervalMs * 2 ** failures, options.maxIntervalMs);
  const delay = Math.floor(capped - capped * options.jitterRatio * random);
  return retryAfterMs !== undefined && retryAfterMs > delay ? retryAfterMs : delay;
}

export function summarizeExposures(
  events: { flagKey: string; value: FlagValue; timestamp: number }[],
  windowMs: number,
) {
  if (!Number.isInteger(windowMs) || windowMs <= 0) throw new RangeError("invalid windowMs");
  const groups = new Map<string, { flagKey: string; value: FlagValue; windowStart: number; count: number }>();
  for (const { flagKey, value, timestamp } of events) {
    const windowStart = Math.floor(timestamp / windowMs) * windowMs;
    const id = JSON.stringify([windowStart, flagKey, value]);
    const g = groups.get(id);
    if (g) g.count++;
    else groups.set(id, { flagKey, value, windowStart, count: 1 });
  }
  return [...groups.values()].sort((a, b) => a.windowStart - b.windowStart || cmp(a.flagKey, b.flagKey));
}
