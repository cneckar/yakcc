type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

function parseTime(v: unknown): number | null {
  if (typeof v === "number") return Number.isInteger(v) ? v : null;
  if (typeof v !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3})?Z$/.test(v)) return null;
  const t = Date.parse(v);
  if (Number.isNaN(t)) return null;
  return new Date(t).toISOString().slice(0, 19) === v.slice(0, 19) ? t : null;
}

export function validateEvent(input: unknown, receivedAt: number) {
  if (!isObj(input)) return { ok: false as const, errors: ["input"] };
  const errors: string[] = [];
  const eventId = typeof input.eventId === "string" ? input.eventId.trim() : "";
  if (eventId.length < 1 || eventId.length > 64) errors.push("eventId");
  const type = typeof input.type === "string" ? input.type.trim() : "";
  if (!/^[a-z][a-z0-9_]{0,39}$/.test(type)) errors.push("type");
  let badId = false;
  const id = (v: unknown): string | null => {
    if (v === undefined || v === null) return null;
    if (typeof v !== "string") {
      badId = true;
      return null;
    }
    return v.trim() || null;
  };
  const userId = id(input.userId);
  const anonymousId = id(input.anonymousId);
  if (badId || (userId === null && anonymousId === null)) errors.push("identity");
  const timestamp = parseTime(input.timestamp);
  if (timestamp === null || timestamp < receivedAt - 7 * 86_400_000 || timestamp > receivedAt + 300_000) {
    errors.push("timestamp");
  }
  const properties = input.properties === undefined ? {} : input.properties;
  if (!isObj(properties)) errors.push("properties");
  if (errors.length) return { ok: false as const, errors };
  return {
    ok: true as const,
    event: { eventId, type, userId, anonymousId, timestamp: timestamp!, properties: properties as Obj },
  };
}

export function deduplicate<T extends { eventId: string }>(events: T[], seen: ReadonlyMap<string, number>, now: number, ttlMs: number) {
  const next = new Map([...seen].filter(([, t]) => now - t < ttlMs));
  const unique: T[] = [];
  const duplicates: T[] = [];
  for (const e of events) {
    if (next.has(e.eventId)) duplicates.push(e);
    else {
      next.set(e.eventId, now);
      unique.push(e);
    }
  }
  return { unique, duplicates, seen: next };
}

type Column = string | number | boolean | null;

export function flattenProperties(properties: Obj): Record<string, Column> {
  const out: Record<string, Column> = {};
  const walk = (obj: Obj, path: string[]) => {
    for (const [key, value] of Object.entries(obj)) {
      const clean = key.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
      if (!clean || value === undefined) continue;
      const next = [...path, clean];
      if (isObj(value) && next.length < 3) {
        walk(value, next);
        continue;
      }
      const name = next.join("__");
      if (Object.hasOwn(out, name)) continue;
      if (typeof value === "object" && value !== null) out[name] = JSON.stringify(value);
      else if (typeof value === "number") out[name] = Number.isFinite(value) ? value : null;
      else out[name] = value as Column;
    }
  };
  walk(properties, []);
  return out;
}

export function partitionEvents<T extends { type: string; timestamp: number }>(events: T[]) {
  const groups = new Map<string, T[]>();
  for (const e of events) {
    const iso = new Date(e.timestamp).toISOString();
    const key = `${e.type}/${iso.slice(0, 10)}/${iso.slice(11, 13)}`;
    const group = groups.get(key);
    if (group) group.push(e);
    else groups.set(key, [e]);
  }
  return [...groups.keys()].sort().map((partition) => ({ partition, events: groups.get(partition)! }));
}

export function batchRows<T>(rows: T[], limits: { maxRows: number; maxBytes: number }) {
  const { maxRows, maxBytes } = limits;
  for (const n of [maxRows, maxBytes]) {
    if (!Number.isInteger(n) || n < 1) throw new RangeError("limits must be positive integers");
  }
  const batches: T[][] = [];
  const rejected: T[] = [];
  let current: T[] = [];
  let bytes = 0;
  const encoder = new TextEncoder();
  for (const row of rows) {
    const cost = encoder.encode(JSON.stringify(row)).length + 1;
    if (cost > maxBytes) {
      rejected.push(row);
      continue;
    }
    if (current.length && (current.length >= maxRows || bytes + cost > maxBytes)) {
      batches.push(current);
      current = [];
      bytes = 0;
    }
    current.push(row);
    bytes += cost;
  }
  if (current.length) batches.push(current);
  return { batches, rejected };
}

export function retryDelay(attempt: number, policy: { baseMs: number; maxMs: number; maxAttempts: number }, random: number): number | null {
  if (!Number.isInteger(attempt) || attempt < 1) throw new RangeError("bad attempt");
  if (!(random >= 0 && random < 1)) throw new RangeError("bad random");
  if (attempt >= policy.maxAttempts) return null;
  const ceiling = Math.min(policy.maxMs, policy.baseMs * 2 ** (attempt - 1));
  return Math.floor(ceiling / 2 + (random * ceiling) / 2);
}
