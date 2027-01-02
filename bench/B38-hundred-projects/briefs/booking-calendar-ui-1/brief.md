# Booking core: time zones, slots and rescheduling

Implement the logic behind an appointment booking front end. Create `src/index.ts` (you may add other files under `src/`) and export the seven functions below from it. Use TypeScript and only the standard library (the built-in `Intl` API is available). There is no UI, network or storage. Nothing may read the current time or depend on the machine's own time zone.

## Shared conventions

- An **instant** is a string in exactly the form `YYYY-MM-DDTHH:mm:ssZ` (UTC, no fractions, no numeric offset), naming a real calendar date and time. Every instant you return uses this form.
- A **date** is `YYYY-MM-DD` and must be a real calendar date. A **time** is `HH:mm`, 24-hour, from `00:00` to `23:59`.
- A **time zone** is an IANA name such as `Europe/Paris`, or `UTC`.
- A **slot** is `{ start: string; end: string }`, two instants with `end` later than `start`. It covers its start but not its end, so two intervals that only touch do not overlap. Busy intervals have the same shape.
- Any malformed or impossible instant, date or time, any unknown time zone, and any slot or busy interval whose `end` is not later than its `start`, makes the function throw a `RangeError`. So do the other invalid arguments listed below.
- Only years 1970 to 2099 need to work.

## 1. `toLocal(instant: string, timeZone: string): { date: string; time: string; offsetMinutes: number }`

The wall-clock date and time shown in the zone at that instant (seconds are dropped), and the zone's offset from UTC at that instant in minutes (positive east of Greenwich).

- `toLocal("2027-01-15T12:00:00Z", "Asia/Kolkata")` → `{ date: "2027-01-15", time: "17:30", offsetMinutes: 330 }`
- `toLocal("2027-01-01T02:00:00Z", "America/New_York")` → `{ date: "2026-12-31", time: "21:00", offsetMinutes: -300 }`

## 2. `toInstant(date: string, time: string, timeZone: string): string`

The instant at which the zone's clocks show that date and time. Daylight saving changes need two rules:

- If the wall time happens twice (clocks went back), return the **earlier** instant.
- If the wall time never happens (clocks jumped forward), move it forward by the length of the jump. With a one-hour jump from 02:00 to 03:00, `02:30` means `03:30`.

Examples:

- `toInstant("2027-07-01", "09:00", "Europe/Paris")` → `"2027-07-01T07:00:00Z"`
- `toInstant("2027-03-14", "02:30", "America/New_York")` → `"2027-03-14T07:30:00Z"`
- `toInstant("2027-11-07", "01:30", "America/New_York")` → `"2027-11-07T05:30:00Z"`

## 3. `generateSlots(options): Slot[]`

`options` is `{ date: string; timeZone: string; open: string; close: string; durationMinutes: number; stepMinutes?: number }`.

Lists the bookable slots within one day's opening hours. `open` and `close` are times on `date` in the business's zone, each turned into an instant by the rules of `toInstant`. The first slot starts at the opening instant, and each later one starts `stepMinutes` after the previous start (default: `durationMinutes`). A slot lasts `durationMinutes` and is included only if it ends at or before the closing instant. Steps and durations are real elapsed time, so a day with a clock change inside opening hours has more or fewer slots than usual. Slots are returned in time order.

Throws `RangeError` if `close` is not later than `open` as a wall time, or if `durationMinutes` or `stepMinutes` is not a positive integer. If `close` is later as a wall time but the two resulting instants leave no room (possible around a clock change), return `[]`.

- `generateSlots({ date: "2027-01-15", timeZone: "Europe/Paris", open: "09:00", close: "10:40", durationMinutes: 30 })` → `[{ start: "2027-01-15T08:00:00Z", end: "2027-01-15T08:30:00Z" }, { start: "2027-01-15T08:30:00Z", end: "2027-01-15T09:00:00Z" }, { start: "2027-01-15T09:00:00Z", end: "2027-01-15T09:30:00Z" }]`
- `generateSlots({ date: "2027-01-15", timeZone: "UTC", open: "09:00", close: "10:30", durationMinutes: 60, stepMinutes: 30 })` → `[{ start: "2027-01-15T09:00:00Z", end: "2027-01-15T10:00:00Z" }, { start: "2027-01-15T09:30:00Z", end: "2027-01-15T10:30:00Z" }]`

## 4. `availableSlots(slots: Slot[], busy: Slot[], rules): Slot[]`

`rules` is `{ now: string; minNoticeMinutes?: number; bufferMinutes?: number }`; both numbers default to 0 and must be non-negative integers (`RangeError` otherwise).

Returns the slots that can still be booked, keeping their input order. A slot is removed if:

- it starts earlier than `now` plus the minimum notice (starting exactly then is allowed), or
- it overlaps any busy interval after that busy interval has been widened by the buffer on both sides. Slots themselves are not widened.

Busy intervals may be unsorted and may overlap each other. The input arrays must not be modified.

In these examples `s(a, b)` is shorthand for `{ start: "2027-01-15T" + a + ":00Z", end: "2027-01-15T" + b + ":00Z" }`:

- `availableSlots([s("09:00","09:30"), s("09:30","10:00"), s("10:00","10:30")], [s("09:30","10:00")], { now: "2027-01-15T08:00:00Z" })` → `[s("09:00","09:30"), s("10:00","10:30")]`
- `availableSlots([s("09:00","09:30"), s("10:00","10:30"), s("11:00","11:30")], [s("09:40","09:50")], { now: "2027-01-15T08:00:00Z", minNoticeMinutes: 60, bufferMinutes: 15 })` → `[s("11:00","11:30")]`

## 5. `groupByDay(slots: Slot[], timeZone: string): { date: string; slots: Slot[] }[]`

Arranges slots for a calendar shown in the viewer's zone. Each slot belongs to the local date on which it **starts**. Days are in ascending order, only days with at least one slot appear, and slots within a day are ordered by start, then by end. Slots keep their UTC instant strings. The input array must not be modified.

- `groupByDay([{ start: "2027-01-15T23:30:00Z", end: "2027-01-16T00:00:00Z" }, { start: "2027-01-15T10:00:00Z", end: "2027-01-15T10:30:00Z" }], "Asia/Tokyo")` → `[{ date: "2027-01-15", slots: [{ start: "2027-01-15T10:00:00Z", end: "2027-01-15T10:30:00Z" }] }, { date: "2027-01-16", slots: [{ start: "2027-01-15T23:30:00Z", end: "2027-01-16T00:00:00Z" }] }]`
- `groupByDay([], "UTC")` → `[]`

## 6. `formatSlot(slot: Slot, timeZone: string): string`

A label for the slot in the viewer's zone. Offsets are written `UTC+HH:mm` or `UTC-HH:mm`; a zero offset is `UTC+00:00`. The dash between the two times is an en dash (`–`, U+2013) with no spaces around it.

- If start and end have the same offset: `<start date> <start time>–<end time> <offset>`
- If the offsets differ: `<start date> <start time> <start offset>–<end time> <end offset>`

In both forms, if the local end date is later than the local start date, `+N` (N = number of calendar days later) is written immediately after the end time. This includes an end at exactly `00:00`.

- `formatSlot({ start: "2027-01-15T08:00:00Z", end: "2027-01-15T08:30:00Z" }, "Europe/Paris")` → `"2027-01-15 09:00–09:30 UTC+01:00"`
- `formatSlot({ start: "2027-01-15T23:30:00Z", end: "2027-01-16T00:30:00Z" }, "UTC")` → `"2027-01-15 23:30–00:30+1 UTC+00:00"`
- `formatSlot({ start: "2027-11-07T05:30:00Z", end: "2027-11-07T06:30:00Z" }, "America/New_York")` → `"2027-11-07 01:30 UTC-04:00–01:30 UTC-05:00"`

## 7. `checkReschedule(booking: Slot, newStart: string, rules)`

`rules` is `{ now: string; busy: Slot[]; cutoffMinutes?: number; minNoticeMinutes?: number; bufferMinutes?: number }`; the numbers default to 0 and must be non-negative integers (`RangeError` otherwise).

Decides whether a customer may move `booking` to start at the instant `newStart`. The moved appointment keeps the booking's duration. Returns `{ ok: true, slot: Slot }` with the new slot, or `{ ok: false, reason }`, where `reason` is the first of these that applies:

1. `"too-late"`: fewer than `cutoffMinutes` remain from `now` to the current booking's start (exactly `cutoffMinutes` is still allowed). A booking that started before `now` is always too late.
2. `"unchanged"`: `newStart` equals the booking's current start.
3. `"too-soon"`: `newStart` is earlier than `now` plus the minimum notice.
4. `"conflict"`: the new slot overlaps a busy interval widened by the buffer on both sides.

`busy` may include the booking being moved: ignore every busy interval whose start and end both equal the booking's.

With `s` as above and `booking = s("12:00","13:00")`:

- `checkReschedule(booking, "2027-01-15T12:30:00Z", { now: "2027-01-15T08:00:00Z", busy: [booking] })` → `{ ok: true, slot: s("12:30","13:30") }`
- `checkReschedule(booking, "2027-01-15T14:00:00Z", { now: "2027-01-15T11:00:00Z", busy: [], cutoffMinutes: 120 })` → `{ ok: false, reason: "too-late" }`
