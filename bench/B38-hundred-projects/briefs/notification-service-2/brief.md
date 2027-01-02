# Notification delivery: core logic

Implement the core logic of a service that sends email, SMS and push notifications. Create `src/index.ts` (TypeScript) and export the six functions below from it. You may add other files under `src/`. Use only the language's standard library. Everything is pure logic: no network, files, database, clock or randomness. Times are passed in as integer milliseconds since the Unix epoch (UTC). No function may modify its arguments.

## 1. `normalizeRecipient(channel, raw, defaultCountryCode?)`

`channel` is `"email"`, `"sms"` or `"push"`; `raw` is a string; `defaultCountryCode` is an optional string of digits without `+` (for example `"44"`). Returns the normalized address as a string, or `null` if it is invalid. It never throws. In all channels, leading and trailing whitespace is removed first.

**email**
- There must be exactly one `@`.
- The part before it is 1 to 64 characters with no whitespace. Any other character is allowed and its case is kept.
- The domain after it has at least two labels separated by dots. Each label is non-empty, uses only ASCII letters, digits and hyphens, and does not start or end with a hyphen. The last label is at least 2 characters, all letters.
- The whole address is at most 254 characters.
- The result has the domain lowercased.

**sms**
- Remove all spaces, hyphens, dots and parentheses.
- If the result starts with `+`, that is the international form. If it starts with `00`, replace the `00` with `+`.
- Otherwise it is a national number: if `defaultCountryCode` is not given, it is invalid. If it is given, remove one leading `0` if there is one, then prefix `+` and the country code.
- The final value must be `+` followed by 8 to 15 digits, the first of which is not `0`. Anything else (such as letters) is invalid.

**push**
- A device token of 32 to 4096 characters, each an ASCII letter, digit, `_`, `-` or `:`. It is returned unchanged (apart from the trimming).

## 2. `smsSegments(text)`

Returns `{ encoding, units, segments, perSegment }`.

The GSM-7 **basic** characters (1 unit each) are: ASCII letters and digits, space, line feed, carriage return, these punctuation marks: ``! " # $ % & ' ( ) * + , - . / : ; < = > ? @ _``, and these: `£ ¥ è é ù ì ò Ç Ø ø Å å Δ Φ Γ Λ Ω Π Ψ Σ Θ Ξ Æ æ ß É ¤ ¡ Ä Ö Ñ Ü § ¿ ä ö ñ ü à`.

The GSM-7 **extension** characters (2 units each) are: `^ { } \ [ ~ ] | €` and form feed.

- If every character of `text` is in one of those two sets, `encoding` is `"GSM-7"`. A message fits in one segment if it has at most 160 units; otherwise each segment holds at most 153.
- Otherwise (the backtick, for example, is in neither set) `encoding` is `"UCS-2"` and every UTF-16 code unit counts as 1 unit, including characters that would cost 2 in GSM-7. A message fits in one segment if it has at most 70 units; otherwise each segment holds at most 67.
- A 2-unit item (an extension character in GSM-7, or a surrogate pair in UCS-2) is never split across segments. If it does not fit in what is left of a segment, it starts the next one and the leftover space is wasted. Segments are filled in order.
- `units` is the total cost of the text, not counting wasted space.
- `perSegment` is the limit in effect: 160 or 153 for GSM-7, 70 or 67 for UCS-2.
- The empty string gives `{ encoding: "GSM-7", units: 0, segments: 0, perSegment: 160 }`.

## 3. `nextSendTime(nowMs, quietHours, priority)`

Returns the earliest time (ms) at which a notification may be sent.

`quietHours` is `null` or `{ start, end, utcOffsetMinutes }`. `start` and `end` are local times written exactly as two-digit `"HH:MM"` (`00:00` to `23:59`). Local time is UTC plus `utcOffsetMinutes`, an integer from -720 to 840. `priority` is `"normal"` or `"critical"`.

- If `quietHours` is `null`, return `nowMs`.
- Otherwise it is validated first, whatever the priority: a badly formed `start` or `end`, or an invalid offset, throws `RangeError`.
- `"critical"` returns `nowMs`.
- The quiet window includes `start` and excludes `end`. If `start` is later than `end`, the window wraps past midnight. If they are equal, there is no quiet window.
- If `nowMs` is outside the window, return `nowMs`. If inside, return the instant the current window ends (exactly `end` local time, with zero seconds and milliseconds).

## 4. `retryDecision(attempt, failure, nowMs, policy)`

Decides what to do after a failed send. `attempt` is the number of attempts made so far, including the one that just failed. `failure` is `{ status?: number, retryAfterSeconds?: number }`. `policy` is `{ maxAttempts, baseDelayMs, maxDelayMs }`.

Returns `{ action: "retry", atMs }` or `{ action: "give_up", reason }`, where `reason` is `"permanent"` or `"exhausted"`.

- If `attempt` is not a positive integer, throw `RangeError`.
- A failure with no `status` (network error), or with status 408, 429 or 500 to 599, is retryable. Any other status is permanent.
- A permanent failure gives reason `"permanent"`, even if attempts are also used up.
- Otherwise, if `attempt >= maxAttempts`, the reason is `"exhausted"`.
- Otherwise the delay is `baseDelayMs` doubled for each attempt after the first (attempt 1 waits `baseDelayMs`, attempt 2 twice that, and so on), capped at `maxDelayMs`.
- If `retryAfterSeconds` is given, the delay is the larger of that (converted to ms) and the capped delay. `maxDelayMs` does not limit it.
- `atMs` is `nowMs` plus the delay.

## 5. `applyDeliveryEvent(record, event)`

Updates a message's delivery status from a provider callback. Callbacks may be repeated or arrive out of order.

`record` is `{ status, atMs, seenEventIds }`, where `status` is `"queued"`, `"sent"`, `"delivered"`, `"opened"`, `"bounced"` or `"failed"`, and `seenEventIds` is an array of strings. `event` is `{ id, type, atMs }`, where `type` is any status except `"queued"`. Returns a record of the same shape.

- If `event.id` is already in `seenEventIds`, the result equals the input record.
- Otherwise the id is appended to `seenEventIds`, whether or not the status changes.
- `queued` → `sent` → `delivered` → `opened` only moves forward. Skipping steps is allowed.
- `bounced` and `failed` apply only when the current status is `queued` or `sent`.
- Once `bounced` or `failed`, the status never changes.
- When the status changes, `atMs` becomes `event.atMs` (even if that is earlier than the old value). Otherwise `atMs` is unchanged.

## 6. `buildDigests(notifications, windowMs, maxItems)`

Batches notifications into digests. Each notification is `{ id, userId, channel, category, createdAtMs }` (all strings except `createdAtMs`). Returns an array of `{ userId, channel, category, itemIds, sendAtMs }`.

- Throw `RangeError` if `windowMs` or `maxItems` is not a positive integer.
- If several notifications share an `id`, only the first in input order counts.
- Only notifications with the same `userId`, `channel` and `category` can share a digest.
- Within such a group, take notifications by `createdAtMs`, then by `id`. The first one opens a digest. Following ones join it while their `createdAtMs` is less than the opener's `createdAtMs + windowMs` and the digest has fewer than `maxItems` items. The first one that cannot join opens the next digest.
- `itemIds` are in that same order.
- A digest that reaches `maxItems` has `sendAtMs` equal to its last item's `createdAtMs`. Any other digest has `sendAtMs` equal to its opener's `createdAtMs + windowMs`.
- The result is sorted by `sendAtMs`, then `userId`, `channel`, `category`; digests still tied are ordered by their opening notification (`createdAtMs`, then `id`).
- All string ordering is by plain code unit comparison (as `<` does), not by locale.
- Empty input gives `[]`.

## Examples

```
normalizeRecipient("email", "  Jo.Doe@Example.COM ")      → "Jo.Doe@example.com"
normalizeRecipient("email", "jo@localhost")               → null
normalizeRecipient("sms", "(0)7700 900-123", "44")        → "+447700900123"
normalizeRecipient("sms", "0044 7700 900123")             → "+447700900123"

smsSegments("Hi €")
  → { encoding: "GSM-7", units: 5, segments: 1, perSegment: 160 }
smsSegments("a".repeat(161))
  → { encoding: "GSM-7", units: 161, segments: 2, perSegment: 153 }

// 82800000 is 1970-01-01T23:00Z
nextSendTime(82800000, { start: "22:00", end: "07:00", utcOffsetMinutes: 0 }, "normal")    → 111600000
nextSendTime(82800000, { start: "22:00", end: "07:00", utcOffsetMinutes: -120 }, "normal") → 82800000

retryDecision(3, { status: 503 }, 1000, { maxAttempts: 5, baseDelayMs: 100, maxDelayMs: 10000 })
  → { action: "retry", atMs: 1400 }
retryDecision(1, { status: 400 }, 1000, { maxAttempts: 5, baseDelayMs: 100, maxDelayMs: 10000 })
  → { action: "give_up", reason: "permanent" }

applyDeliveryEvent({ status: "sent", atMs: 10, seenEventIds: ["a"] }, { id: "b", type: "delivered", atMs: 20 })
  → { status: "delivered", atMs: 20, seenEventIds: ["a", "b"] }
applyDeliveryEvent({ status: "delivered", atMs: 20, seenEventIds: ["b"] }, { id: "c", type: "sent", atMs: 30 })
  → { status: "delivered", atMs: 20, seenEventIds: ["b", "c"] }

buildDigests([
  { id: "n1", userId: "u", channel: "email", category: "social", createdAtMs: 0 },
  { id: "n2", userId: "u", channel: "email", category: "social", createdAtMs: 50 },
], 100, 10)
  → [{ userId: "u", channel: "email", category: "social", itemIds: ["n1", "n2"], sendAtMs: 100 }]

// same input, maxItems 1
buildDigests(input, 100, 1)
  → [{ userId: "u", channel: "email", category: "social", itemIds: ["n1"], sendAtMs: 0 },
     { userId: "u", channel: "email", category: "social", itemIds: ["n2"], sendAtMs: 50 }]
```
