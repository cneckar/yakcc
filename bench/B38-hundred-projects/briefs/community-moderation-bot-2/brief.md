# Community moderation bot: moderator commands and enforcement core

Create `src/index.ts` (TypeScript; you may add other files under `src/`). Use only the standard library. Export the six functions below from `src/index.ts`. All are pure: no network, disk, clock or randomness, and none may modify its arguments. Times are numbers of seconds on a shared timeline.

The code is run by Node with type stripping, so use only erasable TypeScript syntax (no `enum`, no `namespace`, no constructor parameter properties), use `import type` for type-only imports, and include the `.ts` extension in relative imports.

## 1. `parseDuration(text: string): number | null`

Converts a duration such as `1h30m` to seconds.

- The text is one or more groups, each a run of digits followed by a unit: `w` (7 days), `d`, `h`, `m`, `s`. Units are case-insensitive. Leading zeros are allowed.
- Each unit appears at most once, and units must go from largest to smallest (`w`, `d`, `h`, `m`, `s`). Units may be skipped.
- No spaces (including leading or trailing), signs, decimals or other characters.
- Returns `null` for anything else, including the empty string and a total of zero. Individual zero groups are fine if the total is positive.

Examples:
- `parseDuration("1h30m")` → `5400`
- `parseDuration("1W2d")` → `777600`
- `parseDuration("30m1h")` → `null`

## 2. `parseModCommand(input: string)`

Returns either `{ ok: true, action, targetId, durationSeconds, reason }` or `{ ok: false, error }`, with exactly those properties. It never throws.

- Surrounding whitespace is ignored, and tokens are separated by any run of whitespace.
- The first token is `!` followed by `warn`, `mute`, `kick`, `ban` or `unban`, case-insensitive. `action` is the lowercase name without `!`. Otherwise (including empty input) the error is `"unknown_command"`.
- The second token is the target: either digits only, or `<@` digits `>`. `targetId` is the digits, as a string. If missing or malformed, the error is `"invalid_target"`.
- Only `mute` and `ban` take a duration: the third token, if `parseDuration` accepts it. `mute` requires one, else the error is `"missing_duration"`. For `ban` it is optional; if the third token is not a valid duration, it is the start of the reason.
- `durationSeconds` is `null` when there is no duration. For `warn`, `kick` and `unban`, the third token is always part of the reason.
- `reason` is all remaining tokens joined by single spaces, or `"No reason given"` if there are none.
- When several things are wrong, report the first in this order: command, target, duration.

Examples:
- `parseModCommand("!mute <@42> 10m spamming links")` → `{ ok: true, action: "mute", targetId: "42", durationSeconds: 600, reason: "spamming links" }`
- `parseModCommand("!warn 7")` → `{ ok: true, action: "warn", targetId: "7", durationSeconds: null, reason: "No reason given" }`
- `parseModCommand("!mute 7 being rude")` → `{ ok: false, error: "missing_duration" }`

## 3. `checkModeration(actor, target, action: string, server)`

Decides whether `actor` may perform `action` on `target`.

- `actor` and `target` are `{ id: string, roleIds: string[] }`.
- `server` is `{ ownerId: string, roles: Record<string, { rank: number, permissions: string[] }> }`. Ranks are positive. Role ids not present in `roles` are ignored.

Returns the first result that applies:
1. `"self"` if actor and target have the same id.
2. `"target_is_owner"` if the target is the owner.
3. `"ok"` if the actor is the owner.
4. `"missing_permission"` if none of the actor's roles has `action` or `"admin"` in its permissions.
5. `"hierarchy"` if the actor's highest rank is not strictly greater than the target's highest rank. A member with no known roles has rank 0. The highest rank may come from a different role than the permission does.
6. `"ok"`.

Examples, with `server = { ownerId: "1", roles: { mod: { rank: 5, permissions: ["mute"] }, vip: { rank: 8, permissions: [] } } }`:
- `checkModeration({ id: "2", roleIds: ["mod"] }, { id: "3", roleIds: [] }, "mute", server)` → `"ok"`
- `checkModeration({ id: "2", roleIds: ["mod"] }, { id: "3", roleIds: ["vip"] }, "mute", server)` → `"hierarchy"`

## 4. `activeSanctions(actions, now: number)`

Works out who is currently muted or banned from a moderation history.

- Each action is `{ userId: string, type: "mute" | "ban" | "unmute" | "unban", at: number, durationSeconds: number | null }`. `null` means permanent. `durationSeconds` is ignored for `unmute` and `unban`.
- Actions apply in order of `at` (equal times: input order). The input may be unsorted. Actions with `at > now` are ignored; `at === now` counts.
- Mutes and bans are independent. A new mute replaces the user's current mute, even if it ends sooner; `unmute` removes it. Bans and `unban` work the same way. Lifting something that is not there does nothing.
- A sanction expires at `at + durationSeconds`, and is no longer active when that is `<= now`.

Returns an array of `{ userId, type: "mute" | "ban", expiresAt: number | null }` for active sanctions, sorted by `userId` (ordinary string comparison, so `"10"` comes before `"9"`), with `ban` before `mute` for the same user.

Examples:
- `activeSanctions([{ userId: "a", type: "mute", at: 100, durationSeconds: 60 }], 120)` → `[{ userId: "a", type: "mute", expiresAt: 160 }]`
- `activeSanctions([{ userId: "a", type: "ban", at: 10, durationSeconds: null }, { userId: "a", type: "unban", at: 20, durationSeconds: null }], 30)` → `[]`

## 5. `selectForPurge(messages, criteria, now: number): string[]`

Chooses which messages a bulk delete removes, returning their ids.

- Each message is `{ id: string, authorId: string, content: string, sentAt: number, pinned: boolean }`.
- `criteria` is `{ limit: number, authorId?: string, contains?: string, maxAgeSeconds?: number }`.
- Throws `RangeError` unless `limit` is an integer from 1 to 100.
- Pinned messages are never selected. Every filter that is present must match: same `authorId`; `content` includes `contains`, ignoring case; `now - sentAt <= maxAgeSeconds`.
- Results are newest first (`sentAt` descending; equal times by `id` in ascending string order), cut to `limit` after filtering.

Examples, with `msgs = [{ id: "m1", authorId: "a", content: "Buy NOW", sentAt: 10, pinned: false }, { id: "m2", authorId: "b", content: "hello", sentAt: 20, pinned: false }]`:
- `selectForPurge(msgs, { limit: 10 }, 30)` → `["m2", "m1"]`
- `selectForPurge(msgs, { limit: 10, contains: "now" }, 30)` → `["m1"]`

## 6. `detectRaids(joins, options)`

Finds bursts of people joining the server.

- Each join is `{ userId: string, at: number }`; the input may be unsorted. Joins are ordered by `at` (equal times: input order).
- `options` is `{ windowSeconds: number, threshold: number }`. Throws `RangeError` unless `threshold` is an integer of at least 2 and `windowSeconds` is greater than 0.
- A burst is any group of at least `threshold` joins whose latest and earliest times differ by at most `windowSeconds`.
- Bursts that share at least one join are merged into one raid, repeatedly, so a raid can last longer than the window. Bursts sharing no join stay separate raids.
- The threshold counts joins, even repeat joins by one user.

Returns raids in time order as `{ start, end, userIds }`: the times of the raid's first and last join, and its users in join order, each listed once per raid.

Examples:
- `detectRaids([{ userId: "a", at: 0 }, { userId: "b", at: 5 }, { userId: "c", at: 10 }, { userId: "d", at: 100 }], { windowSeconds: 10, threshold: 3 })` → `[{ start: 0, end: 10, userIds: ["a", "b", "c"] }]`
- `detectRaids([{ userId: "a", at: 0 }, { userId: "b", at: 50 }], { windowSeconds: 10, threshold: 2 })` → `[]`
