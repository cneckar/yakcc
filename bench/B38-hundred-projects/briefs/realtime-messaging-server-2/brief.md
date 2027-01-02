# Realtime server core: frames, rate limits, presence and delivery

Implement the pure logic behind a realtime presence and messaging server, in TypeScript. Create one file, `src/index.ts`, that exports the seven functions below. Use only the standard library. There are no sockets, timers, clocks or storage: the current time is always passed in, in milliseconds.

None of the functions may modify its arguments. "Sorted by user id" means ordinary string comparison by UTF-16 code units (so `"Zed"` comes before `"amy"`).

The file is run directly by Node's TypeScript type stripping, so use only erasable syntax (no `enum`, `namespace` or constructor parameter properties).

## 1. `parseFrame(raw: string)`

Validates one incoming text frame. It never throws. It returns either `{ ok: true, frame }` or `{ ok: false, error }`, where `error` is one of the strings below. Checks are made in this order, and the first failure wins:

1. `"too_large"`: `raw.length` is greater than 4096.
2. `"bad_json"`: `raw` is not valid JSON.
3. `"not_object"`: the JSON value is not an object (it is `null`, an array, a string, a number or a boolean).
4. `"unknown_type"`: the `type` property is missing or is not exactly `"join"`, `"leave"`, `"message"` or `"ping"`.
5. `"bad_field"`: a field required by that type is missing or invalid.

Required fields:
- `join` and `leave`: `room`, a string of 1 to 32 characters, each a lowercase letter `a-z`, a digit or `-`.
- `message`: `room` (same rule), and `text`, a string that has 1 to 500 characters (`.length`) after leading and trailing whitespace is trimmed. The returned frame holds the trimmed text.
- `ping`: none.

The returned `frame` contains `type` and that type's required fields only. Any other properties are dropped.

Examples:
- `parseFrame('{"type":"message","room":"lobby","text":"  hi ","x":1}')` → `{ ok: true, frame: { type: "message", room: "lobby", text: "hi" } }`
- `parseFrame('{"type":"join","room":"Lobby"}')` → `{ ok: false, error: "bad_field" }`

## 2. `consumeToken(bucket, now, options)`

A per-connection rate limit. `bucket` is `{ tokens: number, updatedAt: number }`, or `null` for a connection that has not sent anything yet. `options` is `{ capacity: number, refillPerSecond: number }`. Returns `{ allowed: boolean, bucket: { tokens, updatedAt }, retryAfterMs: number }`.

- Throws `RangeError` if `capacity` is less than 1 or `refillPerSecond` is not greater than 0.
- A `null` bucket starts with `capacity` tokens, updated at `now`.
- Otherwise tokens refill continuously (fractions count) for the time elapsed since `updatedAt`, never going above `capacity`.
- If `now` is earlier than `updatedAt`, nothing is refilled and the returned `updatedAt` stays as it was. Otherwise the returned `updatedAt` is `now`.
- If at least 1 token is then available, the call is allowed, 1 token is removed and `retryAfterMs` is 0.
- Otherwise it is refused, no token is removed (the refilled amount is kept), and `retryAfterMs` is the time needed to reach 1 token, rounded up to a whole millisecond.

Examples:
- `consumeToken(null, 1000, { capacity: 3, refillPerSecond: 2 })` → `{ allowed: true, bucket: { tokens: 2, updatedAt: 1000 }, retryAfterMs: 0 }`
- `consumeToken({ tokens: 0, updatedAt: 1000 }, 1250, { capacity: 3, refillPerSecond: 2 })` → `{ allowed: false, bucket: { tokens: 0.5, updatedAt: 1250 }, retryAfterMs: 250 }`

## 3. `aggregatePresence(connections, now, options)`

Combines each user's connections (several devices or tabs) into one status. `connections` is an array of `{ userId: string, lastSeenAt: number, lastActiveAt: number, dnd?: boolean }`. `options` is `{ timeoutMs: number, awayAfterMs: number }`. Returns a plain object mapping user id to `"online"`, `"away"` or `"dnd"`.

- A connection is live if `now - lastSeenAt <= timeoutMs`. Dead connections are ignored completely, including their `dnd` flag and activity.
- A user with no live connection does not appear in the result.
- If any live connection has `dnd: true`, the user is `"dnd"`.
- Otherwise the user is `"online"` if any live connection has `now - lastActiveAt < awayAfterMs`, and `"away"` if none does.

Examples, both with `now = 100000` and `{ timeoutMs: 30000, awayAfterMs: 60000 }`:
- `[{ userId: "amy", lastSeenAt: 90000, lastActiveAt: 10000 }, { userId: "amy", lastSeenAt: 95000, lastActiveAt: 80000 }]` → `{ amy: "online" }`
- `[{ userId: "bo", lastSeenAt: 90000, lastActiveAt: 40000 }, { userId: "cy", lastSeenAt: 60000, lastActiveAt: 60000 }]` → `{ bo: "away" }`

## 4. `diffPresence(before, after)`

Both arguments are objects like the result of `aggregatePresence`. Returns an array of `{ userId, from, to }`, one for each user whose status changed, sorted by user id. A user absent from an object has the status `"offline"` there. Unchanged users are left out.

Examples:
- `diffPresence({ bo: "online" }, { bo: "away", amy: "online" })` → `[{ userId: "amy", from: "offline", to: "online" }, { userId: "bo", from: "online", to: "away" }]`
- `diffPresence({ cy: "dnd", di: "away" }, { di: "away" })` → `[{ userId: "cy", from: "dnd", to: "offline" }]`

## 5. `typingUsers(events, room, now, ttlMs)`

Each event is `{ userId: string, room: string, at: number, typing: boolean }`. Events may arrive in any order. Returns the ids of the users currently typing in `room`, sorted by user id, each at most once.

- Only events for `room` with `at <= now` count.
- For each user, only their latest such event (largest `at`) matters. If two share that `at`, the one later in the array wins.
- The user is typing if that event has `typing: true` and `now - at < ttlMs`.

Examples:
- `typingUsers([{ userId: "bo", room: "a", at: 900, typing: true }, { userId: "amy", room: "a", at: 950, typing: true }], "a", 1000, 500)` → `["amy", "bo"]`
- `typingUsers([{ userId: "bo", room: "a", at: 900, typing: false }, { userId: "bo", room: "a", at: 800, typing: true }], "a", 1000, 500)` → `[]`

## 6. `enqueueOutbound(queue, item, maxSize)`

Manages the bounded send queue of a slow connection. An item is `{ kind: "message" | "typing" | "presence", key: string, body: string }`. `queue` is an array of items, oldest first, no longer than `maxSize`. Returns `{ queue, dropped }`, where `queue` is the new array and `dropped` is an item or `null`.

- Throws `RangeError` if `maxSize` is not an integer of at least 1.
- If `item` is `typing` or `presence` and the queue already holds an item with the same `kind` and `key`, the new item takes the old one's position. `dropped` is `null`.
- Otherwise the item is added at the end. Messages are never merged, even with equal keys.
- If the queue is then longer than `maxSize`, exactly one item is removed and returned as `dropped`: the oldest `typing` item; if there is none, the oldest `presence` item; if there is none, the oldest `message`. The item just added is a candidate like any other.

Examples:
- `enqueueOutbound([{ kind: "presence", key: "amy", body: "online" }, { kind: "message", key: "m1", body: "hi" }], { kind: "presence", key: "amy", body: "away" }, 2)` → `{ queue: [{ kind: "presence", key: "amy", body: "away" }, { kind: "message", key: "m1", body: "hi" }], dropped: null }`
- `enqueueOutbound([{ kind: "message", key: "m1", body: "hi" }], { kind: "message", key: "m2", body: "yo" }, 1)` → `{ queue: [{ kind: "message", key: "m2", body: "yo" }], dropped: { kind: "message", key: "m1", body: "hi" } }`

## 7. `replaySince(history, lastSeq, limit)`

Decides what to send a client that connects or reconnects to a room. `history` is the retained tail of the room's messages, an array of `{ seq: number, body: string }` with consecutive, increasing `seq` values. `lastSeq` is the last sequence number the client received, or `null` for a new client. Returns `{ messages, gap, more }`.

- Throws `RangeError` if `limit` is not an integer of at least 1.
- If `lastSeq` is `null`: `messages` is the newest `limit` entries (oldest first), and `gap` and `more` are `false`.
- Otherwise `messages` is the first `limit` entries with `seq > lastSeq`, oldest first. `more` is `true` if further such entries remain.
- `gap` is `true` when messages the client has not seen are no longer retained: `lastSeq` is not `null`, the history is not empty and its first `seq` is greater than `lastSeq + 1`.

Examples, with `h = [{ seq: 5, body: "e" }, { seq: 6, body: "f" }, { seq: 7, body: "g" }]`:
- `replaySince(h, 2, 2)` → `{ messages: [{ seq: 5, body: "e" }, { seq: 6, body: "f" }], gap: true, more: true }`
- `replaySince(h, null, 2)` → `{ messages: [{ seq: 6, body: "f" }, { seq: 7, body: "g" }], gap: false, more: false }`
