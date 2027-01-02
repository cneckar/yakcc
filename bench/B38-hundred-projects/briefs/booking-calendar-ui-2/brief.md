# Booking changes: conflicts, holds, rescheduling and availability updates

Implement the core logic behind the part of an appointment booking front end where a customer holds, reserves or moves a slot.

Create `src/index.ts` and export the six functions below from it (other files under `src/` are allowed). Use TypeScript and only the standard library.

## Conventions

- Every time (`start`, `end`, `now`, `expiresAt` and so on) is an integer number of minutes since a shared, arbitrary origin. Every duration is an integer number of minutes. No time zones or `Date` objects are involved, and the current time is always passed in.
- Intervals are half-open: `start` is included, `end` is not.
- No function may modify its arguments.
- Where ids are used to break ties, compare them with ordinary string comparison (`<`, by UTF-16 code units), not locale rules.
- Where an error is specified, throw a `RangeError`. Inputs not covered by a rule need no validation.

## 1. `findConflicts(candidate, bookings, buffer, ignoreId?)`

- `candidate`: `{ start, end }`
- `bookings`: array of `{ id: string, start, end, status: "confirmed" | "cancelled" }`, in any order
- `buffer`: minimum free gap required between the candidate and a booking
- `ignoreId`: optional id of a booking to skip (the one being moved)
- Returns `string[]`: ids of the conflicting bookings, ordered by booking `start`, then id.

A confirmed booking conflicts if it overlaps the candidate, or the gap between them (on either side) is smaller than `buffer`. A gap exactly equal to `buffer` is fine, so with a buffer of 0, back-to-back intervals do not conflict. Cancelled bookings never conflict. Throws if `candidate.end <= candidate.start` or `buffer < 0`.

Examples, with `bookings = [{id:"b", start:160, end:190, status:"confirmed"}, {id:"a", start:60, end:90, status:"confirmed"}, {id:"x", start:100, end:130, status:"cancelled"}]`:

- `findConflicts({start:100, end:150}, bookings, 10)` → `[]` (both gaps are exactly 10)
- `findConflicts({start:100, end:150}, bookings, 15)` → `["a", "b"]`
- `findConflicts({start:100, end:150}, bookings, 15, "a")` → `["b"]`

## 2. `checkReschedule(booking, newStart, now, policy)`

- `booking`: `{ start, status: "confirmed" | "cancelled", rescheduleCount: number }`
- `policy`: `{ minNotice, maxReschedules, maxAdvance }`
- Returns `{ ok: true }` or `{ ok: false, reason }` (no other properties).

Check the rules in this order and report the first that fails:

1. `"cancelled"`: the booking is cancelled.
2. `"already-started"`: `now` is at or after `booking.start`.
3. `"too-late"`: fewer than `minNotice` minutes remain from `now` to `booking.start`.
4. `"limit-reached"`: `rescheduleCount` is at least `maxReschedules`.
5. `"same-time"`: `newStart` equals `booking.start`.
6. `"too-soon"`: `newStart - now` is less than `minNotice` (this includes a `newStart` in the past).
7. `"too-far"`: `newStart - now` is greater than `maxAdvance`.

Exactly `minNotice` or exactly `maxAdvance` is allowed. This function never throws.

Examples, with `policy = {minNotice:60, maxReschedules:2, maxAdvance:1000}` and `booking = {start:500, status:"confirmed", rescheduleCount:0}`:

- `checkReschedule(booking, 600, 100, policy)` → `{ok:true}`
- `checkReschedule(booking, 600, 450, policy)` → `{ok:false, reason:"too-late"}`
- `checkReschedule(booking, 1101, 100, policy)` → `{ok:false, reason:"too-far"}`

## 3. `placeHold(holds, request, now, ttl)`

A hold temporarily reserves a slot while a customer fills in their details.

- `holds`: array of `{ slotId: string, customerId: string, expiresAt }`
- `request`: `{ slotId: string, customerId: string }`
- `ttl`: how long the new hold lasts. Throws if `ttl <= 0`.
- Returns `{ ok: true, holds }` or `{ ok: false, heldUntil }` (no other properties).

A hold is expired when `expiresAt <= now`; expired holds are ignored. If another customer has an unexpired hold on the requested slot, the request fails and `heldUntil` is that hold's `expiresAt` (there is at most one such hold). Otherwise it succeeds. The returned `holds` contains the unexpired existing holds that belong to other customers, in their original order, followed by the new hold `{ slotId, customerId, expiresAt: now + ttl }`. So a customer has at most one hold: any earlier one of theirs, on this slot or another, is replaced.

Examples, with `holds = [{slotId:"s1", customerId:"ann", expiresAt:110}, {slotId:"s2", customerId:"bob", expiresAt:100}]`:

- `placeHold(holds, {slotId:"s1", customerId:"cat"}, 100, 5)` → `{ok:false, heldUntil:110}`
- `placeHold(holds, {slotId:"s2", customerId:"cat"}, 100, 5)` → `{ok:true, holds:[{slotId:"s1", customerId:"ann", expiresAt:110}, {slotId:"s2", customerId:"cat", expiresAt:105}]}`

## 4. `diffSlots(previous, next)`

Describes what changed when availability is refreshed.

- Each argument is an array of `{ id: string, start, remaining: number }` with unique ids, in any order. `remaining` is the number of places left (0 or more).
- Returns `{ added: string[], removed: string[], changed: string[] }`.

A slot with `remaining` 0 counts as not available, exactly as if it were absent. `added` holds ids available in `next` but not in `previous`; `removed` holds ids available in `previous` but not in `next`; `changed` holds ids available in both whose `start` or `remaining` differs. Each list is ordered by slot `start`, then id; `added` and `changed` use the `start` from `next`, `removed` uses the `start` from `previous`.

Examples:

- `diffSlots([{id:"a", start:10, remaining:1}, {id:"b", start:20, remaining:2}], [{id:"b", start:20, remaining:1}, {id:"c", start:30, remaining:1}])` → `{added:["c"], removed:["a"], changed:["b"]}`
- `diffSlots([{id:"a", start:10, remaining:0}], [{id:"a", start:10, remaining:3}])` → `{added:["a"], removed:[], changed:[]}`

## 5. `suggestAlternatives(requestedStart, freeStarts, limit, now)`

Offers other start times when the requested one cannot be booked.

- `freeStarts`: array of start times, in any order, possibly with duplicates
- `limit`: maximum number of suggestions. Throws if it is negative or not an integer.
- Returns `number[]`.

Only start times strictly after `now` and different from `requestedStart` are eligible, each counted once. Choose up to `limit` of them that are closest to `requestedStart` (earlier or later); when two are equally close, prefer the earlier. Return the chosen times in ascending order.

Examples:

- `suggestAlternatives(100, [160, 70, 100, 130, 90], 3, 0)` → `[70, 90, 130]`
- `suggestAlternatives(100, [130, 70, 70], 1, 0)` → `[70]` (equally close, so the earlier)

## 6. `formatTimeUntil(start, now)`

Returns the countdown text shown next to a booking. Let `d = start - now`.

- If `d <= 0`, return `"now"`.
- Otherwise split `d` into whole days (1440 minutes), hours and minutes.
- With at least one day: `"in Xd Yh"`; minutes are dropped (not rounded), and ` Yh` is left out when the hours are 0.
- Otherwise, with at least one hour: `"in Xh Ym"`; ` Ym` is left out when the minutes are 0.
- Otherwise: `"in Ym"`.

Examples:

- `formatTimeUntil(1625, 0)` → `"in 1d 3h"` (the remaining 5 minutes are dropped)
- `formatTimeUntil(125, 0)` → `"in 2h 5m"`
- `formatTimeUntil(10, 10)` → `"now"`
