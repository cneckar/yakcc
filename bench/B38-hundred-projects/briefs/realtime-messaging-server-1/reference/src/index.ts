export type Rooms = Record<string, string[]>;
export type Connection = { id: string; userId: string; lastSeen: number; lastActive: number };
export type Bucket = { tokens: number; updatedAt: number };
export type Message = { seq: number; from: string; body: string };
export type History = { nextSeq: number; messages: Message[] };

export function parseClientMessage(raw: string) {
  const fail = (error: string) => ({ ok: false as const, error });
  let v: any;
  try { v = JSON.parse(raw); } catch { return fail("invalid_json"); }
  if (v === null || typeof v !== "object" || Array.isArray(v)) return fail("invalid_shape");
  const type = v.type;
  if (!["join", "leave", "message", "ping"].includes(type)) return fail("unknown_type");
  if (type === "ping") return { ok: true as const, message: { type } };
  const room = typeof v.room === "string" ? v.room.trim() : "";
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(room)) return fail("invalid_room");
  const message = { type, room: room.toLowerCase() };
  if (type !== "message") return { ok: true as const, message };
  const body = v.body;
  if (typeof body !== "string" || body.trim() === "" || body.length > 500) return fail("invalid_body");
  return { ok: true as const, message: { ...message, body } };
}

export function joinRoom(rooms: Rooms, room: string, connId: string): Rooms {
  return { ...rooms, [room]: [...new Set([...(rooms[room] ?? []), connId])].sort() };
}

export function leaveRoom(rooms: Rooms, room: string, connId: string): Rooms {
  const out = { ...rooms };
  if (!rooms[room]?.includes(connId)) return out;
  const rest = rooms[room].filter((id) => id !== connId);
  if (rest.length) out[room] = rest;
  else delete out[room];
  return out;
}

export function leaveAllRooms(rooms: Rooms, connId: string) {
  const left = Object.keys(rooms).filter((r) => rooms[r].includes(connId)).sort();
  return { rooms: left.reduce((acc, r) => leaveRoom(acc, r, connId), { ...rooms }), left };
}

export function recipientsFor(rooms: Rooms, room: string, senderId: string, options?: { includeSender?: boolean }) {
  const members = rooms[room];
  if (!members?.includes(senderId)) throw new Error("sender is not in room");
  return members.filter((id) => options?.includeSender === true || id !== senderId).sort();
}

export function userStatus(connections: Connection[], userId: string, now: number, awayAfterMs: number) {
  const mine = connections.filter((c) => c.userId === userId);
  if (!mine.length) return "offline";
  return mine.some((c) => now - c.lastActive < awayAfterMs) ? "online" : "away";
}

export function findStaleConnections(connections: Connection[], now: number, timeoutMs: number) {
  return connections.filter((c) => now - c.lastSeen > timeoutMs).map((c) => c.id).sort();
}

export function consumeToken(bucket: Bucket, now: number, limits: { capacity: number; refillPerSecond: number }) {
  const elapsed = Math.max(0, now - bucket.updatedAt);
  let tokens = Math.min(limits.capacity, bucket.tokens + (elapsed * limits.refillPerSecond) / 1000);
  const allowed = tokens >= 1;
  const retryAfterMs = allowed ? 0 : Math.ceil(((1 - tokens) * 1000) / limits.refillPerSecond);
  if (allowed) tokens -= 1;
  return { allowed, bucket: { tokens, updatedAt: Math.max(now, bucket.updatedAt) }, retryAfterMs };
}

export function appendMessage(history: History, input: { from: string; body: string }, limit: number) {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError("limit must be a positive integer");
  const message: Message = { seq: history.nextSeq, from: input.from, body: input.body };
  const messages = [...history.messages, message].slice(-limit);
  return { history: { nextSeq: history.nextSeq + 1, messages }, message };
}

export function messagesSince(history: History, afterSeq: number) {
  const messages = history.messages.filter((m) => m.seq > afterSeq);
  return { messages, gap: messages.length < history.nextSeq - 1 - afterSeq };
}
