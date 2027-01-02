export type Value = string | number | boolean | null;
export type Row = Record<string, Value>;
export type ColumnType = "boolean" | "integer" | "float" | "timestamp" | "string";
export type Schema = Record<string, ColumnType>;

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const clean = (s: string) =>
  s.replace(/([a-z0-9])(?=[A-Z])/g, "$1_").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

function parseTs(s: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(s)) return null;
  const full = s.length === 20 ? s.slice(0, 19) + ".000Z" : s;
  const d = new Date(full);
  return !Number.isNaN(d.getTime()) && d.toISOString() === full ? full : null;
}

export function correctTimestamp(timestamp: number, sentAt: number | null, receivedAt: number, maxAgeMs: number): number | null {
  const t = Math.min(sentAt === null ? timestamp : receivedAt - (sentAt - timestamp), receivedAt);
  return receivedAt - t > maxAgeMs ? null : t;
}

export function flattenProperties(properties: Record<string, unknown>, maxDepth: number): Row {
  const out = new Map<string, Value>();
  const walk = (obj: Record<string, unknown>, prefix: string, depth: number) => {
    for (const key of Object.keys(obj)) {
      let name = clean(key);
      const v = obj[key];
      if (!name || v === undefined) continue;
      if (/^\d/.test(name)) name = "_" + name;
      const col = prefix + name;
      const isObj = typeof v === "object" && v !== null && !Array.isArray(v);
      if (isObj && depth < maxDepth) {
        walk(v as Record<string, unknown>, col + "__", depth + 1);
        continue;
      }
      if (out.has(col)) continue;
      if (typeof v === "object" && v !== null) out.set(col, JSON.stringify(v));
      else if (typeof v === "number" && !Number.isFinite(v)) out.set(col, null);
      else out.set(col, v as Value);
    }
  };
  walk(properties, "", 1);
  return Object.fromEntries(out);
}

function typeOf(v: string | number | boolean): ColumnType {
  if (typeof v === "boolean") return "boolean";
  if (typeof v === "number") return Number.isSafeInteger(v) ? "integer" : "float";
  return parseTs(v) ? "timestamp" : "string";
}

export function evolveSchema(schema: Schema, row: Row) {
  const next: Schema = { ...schema };
  const added: string[] = [];
  const widened: string[] = [];
  for (const [col, v] of Object.entries(row)) {
    if (v === null) continue;
    const t = typeOf(v);
    if (!Object.hasOwn(schema, col)) {
      next[col] = t;
      added.push(col);
    } else if (schema[col] !== t) {
      const pair = [schema[col], t].sort().join();
      const merged: ColumnType = pair === "float,integer" ? "float" : "string";
      if (merged !== schema[col]) {
        next[col] = merged;
        widened.push(col);
      }
    }
  }
  return { schema: next, added: added.sort(), widened: widened.sort() };
}

export function coerceRow(row: Row, schema: Schema): Row {
  const out: Row = {};
  for (const [col, type] of Object.entries(schema)) {
    const v = Object.hasOwn(row, col) ? row[col] : null;
    let r: Value | undefined;
    if (v === null) r = null;
    else if (type === "boolean") r = typeof v === "boolean" ? v : undefined;
    else if (type === "integer") r = Number.isSafeInteger(v) ? v : undefined;
    else if (type === "float") r = Number.isFinite(v) ? v : undefined;
    else if (type === "timestamp") r = typeof v === "string" ? parseTs(v) ?? undefined : undefined;
    else r = String(v);
    if (r === undefined) throw new Error(`Cannot coerce column ${col} to ${type}`);
    out[col] = r;
  }
  return out;
}

export function partitionPath(eventName: string, timestamp: number, receivedAt: number, lateAfterMs: number): string {
  const iso = new Date(timestamp).toISOString();
  const late = receivedAt - timestamp > lateAfterMs ? "/late" : "";
  return `events_${clean(eventName) || "unknown"}/dt=${iso.slice(0, 10)}/hour=${iso.slice(11, 13)}${late}`;
}

type Session = { userId: string; start: number; end: number; eventIds: string[] };

export function sessionize(events: { eventId: string; userId: string; timestamp: number }[], timeoutMs: number): Session[] {
  const sorted = [...events].sort((a, b) => cmp(a.userId, b.userId) || a.timestamp - b.timestamp || cmp(a.eventId, b.eventId));
  const out: Session[] = [];
  const day = (t: number) => Math.floor(t / 86400000);
  for (const e of sorted) {
    const s = out[out.length - 1];
    if (s && s.userId === e.userId && e.timestamp - s.end <= timeoutMs && day(e.timestamp) === day(s.end)) {
      s.end = e.timestamp;
      s.eventIds.push(e.eventId);
    } else out.push({ userId: e.userId, start: e.timestamp, end: e.timestamp, eventIds: [e.eventId] });
  }
  return out.sort((a, b) => a.start - b.start || cmp(a.userId, b.userId));
}

export function stitchIdentities(events: { anonymousId: string; userId?: string | null; timestamp: number }[]): string[] {
  const known = events.filter((e) => e.userId).sort((a, b) => a.timestamp - b.timestamp);
  return events.map((e) => {
    if (e.userId) return e.userId;
    const same = known.filter((k) => k.anonymousId === e.anonymousId);
    const hit = same.find((k) => k.timestamp >= e.timestamp) ?? same[same.length - 1];
    return hit?.userId ?? e.anonymousId;
  });
}
