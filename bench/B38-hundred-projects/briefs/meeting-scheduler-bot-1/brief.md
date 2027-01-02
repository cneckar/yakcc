# Core logic for a meeting scheduling bot

Create `src/index.ts` (TypeScript, standard library only). You may add other files under `src/`, but every function below must be exported from `src/index.ts`. Everything is pure: no network, files, clock or randomness, and no function may modify its arguments.

The code must run directly under Node 22's built-in type stripping: use only erasable TypeScript syntax (no `enum`, `namespace` or constructor parameter properties), use `import type` for type-only imports, and write relative imports with the `.ts` extension.

## Shared conventions

- An **instant** is an integer number of minutes since 1970-01-01T00:00 UTC. That day was a Thursday.
- An **Interval** is `{ start: number; end: number }` (instants), half-open: `start` is included, `end` is not. Intervals that only touch do not overlap.
- An **offset** is a fixed UTC offset in minutes (local time = UTC + offset). `60` is UTC+01:00, `-300` is UTC-05:00. There is no daylight saving.
- Weekdays are numbered 0 = Sunday to 6 = Saturday.
- **WorkingHours** is `{ offsetMinutes: number; startMinute: number; endMinute: number; days: number[] }`. The person works from `startMinute` to `endMinute` (minutes after their local midnight) on each local date whose weekday is in `days`.

In the examples, `[a, b]` is shorthand for `{ start: a, end: b }`.

## 1. `parseRequest(text: string)`

Returns `{ durationMinutes: number; attendees: string[]; day: string | null; part: "morning" | "afternoon" | null }`.

The text is matched case-insensitively. It is split on whitespace into words, and any trailing `, . ! ? ; :` characters are removed from each word.

- **Attendees:** every word that is `@` followed by one or more of ASCII letters, digits, `_`, `.`, `-`. The result is lowercase, without the `@`, without duplicates, in order of first appearance.
- **Duration:** a whole number of minutes (`m`, `min`, `mins`, `minute`, `minutes`) or hours (`h`, `hr`, `hrs`, `hour`, `hours`), with the unit either attached (`45m`) or as the next word (`45 min`). The combined form `<hours>h<minutes>m` in one word (`1h30m`) is also accepted. The first duration in the text wins. Anything else, including decimals such as `1.5h` and numbers without a unit, is ignored. With no duration, use 30.
- **Day:** the first word that is `today`, `tomorrow` or a full English weekday name (`monday` … `sunday`), returned in lowercase; otherwise `null`.
- **Part:** the first word that is `morning` or `afternoon`; otherwise `null`.

Errors: throw an `Error` with message exactly `no attendees` if there are none. Otherwise throw an `Error` with message exactly `invalid duration` if the duration is 0 or more than 480 minutes.

Examples:
- `"Schedule 45 min with @Alice, @bob and @alice Tomorrow afternoon."` → `{ durationMinutes: 45, attendees: ["alice", "bob"], day: "tomorrow", part: "afternoon" }`
- `"book @carol 1h30m friday"` → `{ durationMinutes: 90, attendees: ["carol"], day: "friday", part: null }`

## 2. `resolveWindow(day: string | null, part: "morning" | "afternoon" | null, now: number, offsetMinutes: number): Interval[]`

Turns the requested day into UTC intervals to search. `day` is `null` or one of the lowercase values produced by `parseRequest`. "Today" is the local date of `now` at the given offset.

- `"today"` is that date, `"tomorrow"` the next one, and a weekday name is the first date with that weekday counting from today **inclusive**.
- `null` means each of the 7 dates starting today.
- For each date, take local 00:00–24:00, or 00:00–12:00 for `"morning"`, or 12:00–24:00 for `"afternoon"`.
- Remove anything before `now`, and drop intervals that become empty. Return one interval per remaining date, in order. Do not merge adjacent dates.

Examples (`now = 600`, offset `60`):
- `("tomorrow", null, 600, 60)` → `[[1380, 2820]]`
- `("today", "morning", 600, 60)` → `[[600, 660]]`

## 3. `mergeIntervals(intervals: Interval[]): Interval[]`

Returns the union of the intervals as a list sorted by start, in which overlapping or touching intervals are combined. Input may be in any order. Zero-length intervals are ignored. If any interval has `end < start`, throw a `RangeError`.

Examples:
- `[[60, 90], [0, 30], [30, 45], [70, 80]]` → `[[0, 45], [60, 90]]`
- `[[5, 5], [10, 20], [15, 25]]` → `[[10, 25]]`

## 4. `workingIntervals(window: Interval, hours: WorkingHours): Interval[]`

Returns the parts of `window` that fall within the person's working hours, as UTC intervals sorted and merged as in `mergeIntervals`. Local dates and weekdays are determined at the person's offset, so a local working day may fall partly on a different UTC date.

`startMinute` and `endMinute` must satisfy `0 <= startMinute < endMinute <= 1440`, otherwise throw a `RangeError`. An empty `days` gives `[]`.

Examples (`days = [1,2,3,4,5]`, 540–1020):
- window `[0, 7200]`, offset `0` → `[[540, 1020], [1980, 2460], [6300, 6780]]`
- window `[0, 1440]`, offset `600` → `[[0, 420], [1380, 1440]]`

## 5. `findCommonFree(window: Interval, people: { hours: WorkingHours; busy: Interval[] }[], minDuration: number): Interval[]`

Returns the intervals inside `window` during which **every** person is within working hours and **no** person is busy, keeping only those at least `minDuration` minutes long. The result is sorted and merged. `busy` lists may be unsorted and overlapping, and may extend outside the window. If `people` is empty, throw a `RangeError`.

Examples, with A = `{ hours: offset 0, 540–1020, weekdays; busy: [[600, 660]] }` and B = `{ hours: offset 60, 540–1020, weekdays; busy: [[720, 780]] }`:
- `([0, 1440], [A, B], 30)` → `[[540, 600], [660, 720], [780, 960]]`
- `([0, 1440], [A, B], 90)` → `[[780, 960]]`

## 6. `proposeSlots(free: Interval[], options): Interval[]`

`options` is `{ duration: number; step: number; limit: number; offsetMinutes: number; preferredMinute?: number }`. `free` is sorted and merged.

- A candidate is an interval of length `duration` that lies entirely within one free interval and whose **local** start instant (`start + offsetMinutes`) is a multiple of `step`.
- Candidates are ranked by earliest start. If `preferredMinute` is given, they are ranked instead by the absolute difference between the local time of day of the start (0–1439) and `preferredMinute` (no wrapping around midnight), with ties going to the earlier start.
- Go through candidates in rank order, taking each one that does not overlap one already taken, until `limit` are taken or none remain. Return them in the order taken.

`duration`, `step` and `limit` must be positive integers, otherwise throw a `RangeError`.

Examples:
- free `[[545, 660], [780, 900]]`, `{ duration: 30, step: 30, limit: 3, offsetMinutes: 0 }` → `[[570, 600], [600, 630], [630, 660]]`
- same, plus `preferredMinute: 840` → `[[840, 870], [810, 840], [870, 900]]`

## 7. `bookMeeting(events: Event[], request: Event)`

`Event` is `{ id: string; title: string; start: number; end: number; attendees: string[] }`. Attendee names are compared exactly.

Returns `{ status, events, conflicts }`, checked in this order:

1. If `request.end <= request.start`, throw a `RangeError`.
2. If an existing event has the same `id`: `status: "duplicate"` (whatever its other fields are), `events` unchanged, `conflicts: []`.
3. If any existing event overlaps the request in time and shares an attendee: `status: "conflict"`, `events` unchanged, and `conflicts` listing the requested attendees who are busy, without duplicates, sorted alphabetically.
4. Otherwise `status: "booked"`, `events` is a new array with the request appended at the end, and `conflicts: []`.

Examples, with `E = { id: "e1", title: "Standup", start: 60, end: 90, attendees: ["bob", "amy"] }`:
- `([E], { id: "e2", title: "Sync", start: 90, end: 120, attendees: ["amy"] })` → `{ status: "booked", events: [E, request], conflicts: [] }`
- `([E], { id: "e3", title: "Sync", start: 75, end: 105, attendees: ["zed", "bob", "amy"] })` → `{ status: "conflict", events: [E], conflicts: ["amy", "bob"] }`

## 8. `formatSlot(slot: Interval, offsetMinutes: number): string`

Formats a slot (`end > start`, shorter than 24 hours) in local time for a chat reply.

- Same local date: `Ddd YYYY-MM-DD HH:MM-HH:MM (UTC±HH:MM)`.
- A slot ending exactly at local midnight counts as the same date, and its end is written `24:00`.
- Otherwise: `Ddd YYYY-MM-DD HH:MM - Ddd YYYY-MM-DD HH:MM (UTC±HH:MM)`.

`Ddd` is `Sun`, `Mon`, `Tue`, `Wed`, `Thu`, `Fri` or `Sat`. Hours use the 24-hour clock, times and dates are zero-padded, and offset zero is `UTC+00:00`.

Examples:
- `([540, 570], 60)` → `"Thu 1970-01-01 10:00-10:30 (UTC+01:00)"`
- `([1410, 1470], 0)` → `"Thu 1970-01-01 23:30 - Fri 1970-01-02 00:30 (UTC+00:00)"`
