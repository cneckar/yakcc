# Core logic for a realtime presence and messaging server

Implement the pure logic behind a WebSocket chat server: parsing client frames, room membership, routing, presence, heartbeat expiry, rate limiting and message history. There is no networking here.

Create `src/index.ts` (TypeScript) exporting the functions below. You may add other files under `src/`, importing them with the `.ts` extension. The code is run directly by Node's type stripping, so use only erasable TypeScript syntax (no `enum`, `namespace` or constructor parameter properties). Use only the standard library.

## General rules

- All functions are pure: they never mutate their arguments. Time is always passed in, in milliseconds.
- "Sorted" means ascending by default JavaScript string order (so `"B"` comes before `"a"`, and `"c10"` before `"c2"`).
- Room names, connection ids and user ids are never `__proto__` or other built-in object property names.

## Types

```ts
type Rooms = Record<string, string[]>; // room name -> sorted member connection ids
type Connection = { id: string; userId: string; lastSeen: number; lastActive: number };
type Bucket = { tokens: number; updatedAt: number };
type Message = { seq: number; from: string; body: string };
type History = { nextSeq: number; messages: Message[] }; // messages in ascending seq order
```

## 1. Parsing client frames

`parseClientMessage(raw: string)` returns `{ ok: true, message }` or `{ ok: false, error }`. It never throws.

Checks are made in this order, and the first failure decides the error:

1. `raw` must be valid JSON, otherwise `"invalid_json"`.
2. The value must be an object (not `null`, not an array, not a primitive), otherwise `"invalid_shape"`.
3. Its `type` must be exactly one of `"join"`, `"leave"`, `"message"`, `"ping"`, otherwise (including missing) `"unknown_type"`.
4. For `join`, `leave` and `message`: `room` must be a string which, after trimming surrounding whitespace, is 1 to 32 characters, each an ASCII letter, ASCII digit, `_` or `-`. Otherwise `"invalid_room"`. The returned room is the trimmed name in lower case.
5. For `message`: `body` must be a string that is not empty or only whitespace, and whose `length` is at most 500. Otherwise `"invalid_body"`. The body is returned unchanged (not trimmed).

The returned `message` holds only the fields for its type: `{type}` for ping, `{type, room}` for join and leave, `{type, room, body}` for message. Other input fields are dropped.

Examples:
- `parseClientMessage('{"type":"join","room":"  Lobby ","x":1}')` → `{ ok: true, message: { type: "join", room: "lobby" } }`
- `parseClientMessage('{"type":"message","room":"a","body":"   "}')` → `{ ok: false, error: "invalid_body" }`

## 2. Room membership

Room and connection arguments are used as given (no normalising). A room with no members must not be present as a key.

`joinRoom(rooms: Rooms, room: string, connId: string): Rooms` adds the connection to the room, creating the room if needed. Members stay sorted and unique; joining twice changes nothing.

- `joinRoom({}, "lobby", "c2")` → `{ lobby: ["c2"] }`
- `joinRoom({ lobby: ["c2"] }, "lobby", "c1")` → `{ lobby: ["c1", "c2"] }`

`leaveRoom(rooms: Rooms, room: string, connId: string): Rooms` removes the connection from the room, deleting the room if it becomes empty. If the room does not exist or the connection is not in it, the result equals the input.

- `leaveRoom({ lobby: ["c1", "c2"] }, "lobby", "c1")` → `{ lobby: ["c2"] }`
- `leaveRoom({ lobby: ["c1"] }, "lobby", "c1")` → `{}`

`leaveAllRooms(rooms: Rooms, connId: string): { rooms: Rooms; left: string[] }` handles a disconnect: it removes the connection from every room, deletes emptied rooms, and returns in `left` the sorted names of the rooms it was removed from.

- `leaveAllRooms({ b: ["c1"], a: ["c1", "c2"] }, "c1")` → `{ rooms: { a: ["c2"] }, left: ["a", "b"] }`
- `leaveAllRooms({ a: ["c2"] }, "c9")` → `{ rooms: { a: ["c2"] }, left: [] }`

## 3. Routing

`recipientsFor(rooms: Rooms, room: string, senderId: string, options?: { includeSender?: boolean }): string[]` returns the sorted connection ids that should receive a message sent to `room`. The sender is excluded unless `includeSender` is `true`. If the sender is not a member of the room (including when the room does not exist), it throws an `Error`.

- `recipientsFor({ a: ["c1", "c2", "c3"] }, "a", "c2")` → `["c1", "c3"]`
- `recipientsFor({ a: ["c1"] }, "a", "c1", { includeSender: true })` → `["c1"]`

## 4. Presence

`userStatus(connections: Connection[], userId: string, now: number, awayAfterMs: number): "online" | "away" | "offline"`. A user may have several connections.

- `"offline"` if the user has no connections.
- `"online"` if at least one of their connections has `now - lastActive < awayAfterMs`.
- `"away"` otherwise (so idle for exactly `awayAfterMs` is away).

`lastSeen` does not affect the status.

Examples, with `cs = [{ id: "c1", userId: "u1", lastSeen: 900, lastActive: 100 }, { id: "c2", userId: "u1", lastSeen: 900, lastActive: 800 }]`:
- `userStatus(cs, "u1", 1000, 500)` → `"online"`
- `userStatus(cs, "u1", 2000, 500)` → `"away"`
- `userStatus(cs, "u2", 1000, 500)` → `"offline"`

## 5. Heartbeat expiry

`findStaleConnections(connections: Connection[], now: number, timeoutMs: number): string[]` returns the sorted ids of connections with `now - lastSeen > timeoutMs`. A connection silent for exactly `timeoutMs` is not stale. `lastActive` is ignored.

Examples, with `hs = [{ id: "b", userId: "u", lastSeen: 100, lastActive: 100 }, { id: "a", userId: "u", lastSeen: 200, lastActive: 200 }]`:
- `findStaleConnections(hs, 1000, 500)` → `["a", "b"]`
- `findStaleConnections(hs, 700, 500)` → `["b"]`

## 6. Rate limiting

`consumeToken(bucket: Bucket, now: number, limits: { capacity: number; refillPerSecond: number }): { allowed: boolean; bucket: Bucket; retryAfterMs: number }`, with `capacity >= 1` and `refillPerSecond > 0`.

- First refill: add `refillPerSecond` tokens per 1000 ms elapsed since `updatedAt` (fractions count), capped at `capacity`. If `now` is earlier than `updatedAt`, nothing is added.
- If at least 1 token is then available, the request is allowed, 1 token is removed and `retryAfterMs` is 0.
- Otherwise it is refused, no token is removed, and `retryAfterMs` is the time until 1 token will be available, rounded up to a whole millisecond.
- The returned bucket holds the resulting tokens (also when refused), and `updatedAt` is the later of `now` and the old `updatedAt`.

Examples, with `limits = { capacity: 5, refillPerSecond: 2 }`:
- `consumeToken({ tokens: 5, updatedAt: 0 }, 10000, limits)` → `{ allowed: true, bucket: { tokens: 4, updatedAt: 10000 }, retryAfterMs: 0 }`
- `consumeToken({ tokens: 0, updatedAt: 1000 }, 1250, limits)` → `{ allowed: false, bucket: { tokens: 0.5, updatedAt: 1250 }, retryAfterMs: 250 }`

## 7. Message history

Each room keeps a bounded history so that reconnecting clients can catch up. An empty history is `{ nextSeq: 1, messages: [] }`.

`appendMessage(history: History, input: { from: string; body: string }, limit: number): { history: History; message: Message }` creates a message with `seq` equal to `nextSeq`, appends it, increments `nextSeq`, and keeps only the newest `limit` messages. It throws a `RangeError` if `limit` is not a positive integer.

- `appendMessage({ nextSeq: 1, messages: [] }, { from: "u1", body: "hi" }, 2)` → `{ history: { nextSeq: 2, messages: [{ seq: 1, from: "u1", body: "hi" }] }, message: { seq: 1, from: "u1", body: "hi" } }`
- `appendMessage({ nextSeq: 2, messages: [{ seq: 1, from: "u1", body: "hi" }] }, { from: "u2", body: "yo" }, 1)` → `{ history: { nextSeq: 3, messages: [{ seq: 2, from: "u2", body: "yo" }] }, message: { seq: 2, from: "u2", body: "yo" } }`

`messagesSince(history: History, afterSeq: number): { messages: Message[]; gap: boolean }`, where `afterSeq` is a non-negative integer (the last seq the client saw). `messages` holds the retained messages with `seq > afterSeq`. `gap` is `true` if any message with a seq greater than `afterSeq` (and below `nextSeq`) is no longer retained.

Examples, with `h = { nextSeq: 5, messages: [{ seq: 3, from: "u", body: "c" }, { seq: 4, from: "u", body: "d" }] }`:
- `messagesSince(h, 3)` → `{ messages: [{ seq: 4, from: "u", body: "d" }], gap: false }`
- `messagesSince(h, 1)` → `{ messages: [{ seq: 3, from: "u", body: "c" }, { seq: 4, from: "u", body: "d" }], gap: true }`
