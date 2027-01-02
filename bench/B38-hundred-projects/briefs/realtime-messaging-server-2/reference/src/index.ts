export type Frame =
  | { type: "join" | "leave"; room: string }
  | { type: "message"; room: string; text: string }
  | { type: "ping" };

export type ParseResult =
  | { ok: true; frame: Frame }
  | { ok: false; error: "too_large" | "bad_json" | "not_object" | "unknown_type" | "bad_field" };

export function parseFrame(raw: string): ParseResult {
  if (raw.length > 4096) return { ok: false, error: "too_large" };
  let v: any;
  try {
    v = JSON.parse(raw);
  } catch {
    return { ok: false, error: "bad_json" };
  }
  if (v === null || typeof v !== "object" || Array.isArray(v)) return { ok: false, error: "not_object" };
  const type = v.type;
  if (type === "ping") return { ok: true, frame: { type } };
  if (type !== "join" && type !== "leave" && type !== "message") return { ok: false, error: "unknown_type" };
  const room = v.room;
  if (typeof room !== "string" || !/^[a-z0-9-]{1,32}$/.test(room)) return { ok: false, error: "bad_field" };
  if (type === "join" || type === "leave") return { ok: true, frame: { type, room } };
  const text = typeof v.text === "string" ? v.text.trim() : "";
  if (text.length < 1 || text.length > 500) return { ok: false, error: "bad_field" };
  return { ok: true, frame: { type, room, text } };
}

export interface Bucket {
  tokens: number;
  updatedAt: number;
}

export function consumeToken(bucket: Bucket | null, now: number, options: { capacity: number; refillPerSecond: number }) {
  const { capacity, refillPerSecond } = options;
  if (!(capacity >= 1) || !(refillPerSecond > 0)) throw new RangeError("invalid options");
  const start = bucket ?? { tokens: capacity, updatedAt: now };
  const elapsed = Math.max(0, now - start.updatedAt);
  let tokens = Math.min(capacity, start.tokens + (elapsed * refillPerSecond) / 1000);
  const allowed = tokens >= 1;
  const retryAfterMs = allowed ? 0 : Math.ceil(((1 - tokens) * 1000) / refillPerSecond);
  if (allowed) tokens -= 1;
  return { allowed, bucket: { tokens, updatedAt: Math.max(start.updatedAt, now) }, retryAfterMs };
}

export type Status = "online" | "away" | "dnd";

export interface Connection {
  userId: string;
  lastSeenAt: number;
  lastActiveAt: number;
  dnd?: boolean;
}

export function aggregatePresence(
  connections: Connection[],
  now: number,
  options: { timeoutMs: number; awayAfterMs: number },
): Record<string, Status> {
  const result = new Map<string, Status>();
  const rank = { away: 0, online: 1, dnd: 2 };
  for (const c of connections) {
    if (now - c.lastSeenAt > options.timeoutMs) continue;
    const s: Status = c.dnd ? "dnd" : now - c.lastActiveAt < options.awayAfterMs ? "online" : "away";
    const prev = result.get(c.userId);
    if (prev === undefined || rank[s] > rank[prev]) result.set(c.userId, s);
  }
  return Object.fromEntries(result);
}

export function diffPresence(before: Record<string, Status>, after: Record<string, Status>) {
  const get = (r: Record<string, Status>, k: string) => (Object.hasOwn(r, k) ? r[k] : "offline");
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .sort()
    .map((userId) => ({ userId, from: get(before, userId), to: get(after, userId) }))
    .filter((c) => c.from !== c.to);
}

export interface TypingEvent {
  userId: string;
  room: string;
  at: number;
  typing: boolean;
}

export function typingUsers(events: TypingEvent[], room: string, now: number, ttlMs: number): string[] {
  const latest = new Map<string, TypingEvent>();
  for (const e of events) {
    if (e.room !== room || e.at > now) continue;
    const prev = latest.get(e.userId);
    if (!prev || e.at >= prev.at) latest.set(e.userId, e);
  }
  return [...latest.values()]
    .filter((e) => e.typing && now - e.at < ttlMs)
    .map((e) => e.userId)
    .sort();
}

export interface Item {
  kind: "message" | "typing" | "presence";
  key: string;
  body: string;
}

export function enqueueOutbound(queue: Item[], item: Item, maxSize: number): { queue: Item[]; dropped: Item | null } {
  if (!Number.isInteger(maxSize) || maxSize < 1) throw new RangeError("invalid maxSize");
  const next = [...queue];
  if (item.kind !== "message") {
    const i = next.findIndex((q) => q.kind === item.kind && q.key === item.key);
    if (i >= 0) {
      next[i] = item;
      return { queue: next, dropped: null };
    }
  }
  next.push(item);
  if (next.length <= maxSize) return { queue: next, dropped: null };
  let i = next.findIndex((q) => q.kind === "typing");
  if (i < 0) i = next.findIndex((q) => q.kind === "presence");
  if (i < 0) i = 0;
  const [dropped] = next.splice(i, 1);
  return { queue: next, dropped };
}

export interface Entry {
  seq: number;
  body: string;
}

export function replaySince(history: Entry[], lastSeq: number | null, limit: number) {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError("invalid limit");
  if (lastSeq === null) return { messages: history.slice(-limit), gap: false, more: false };
  const unseen = history.filter((m) => m.seq > lastSeq);
  return {
    messages: unseen.slice(0, limit),
    gap: history.length > 0 && history[0].seq > lastSeq + 1,
    more: unseen.length > limit,
  };
}
