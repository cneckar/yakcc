# Standup collection bot: core logic

Implement the logic below in TypeScript in `src/index.ts`, exporting the seven functions and the types shown. Use only the standard library. Everything is pure: no network, files or system clock, and no dependence on the machine's time zone. Inputs must not be modified.

General conventions: a *date* is a `YYYY-MM-DD` string; an *instant* is a number of milliseconds since the Unix epoch; a *weekday* is a number from 0 (Sunday) to 6 (Saturday). Inputs are well formed unless an error is described.

## 1. `parseUpdate(text: string): Update`

`type Update = { yesterday: string[]; today: string[]; blockers: string[] }`

Reads a member's free-text reply.

- Lines are separated by `\n` or `\r\n`. Each line is trimmed.
- A **header** is a trimmed line that starts with `yesterday`, `today`, `blocker` or `blockers` (any letter case), followed by optional whitespace and a colon. It selects the current section. Any text after that colon is treated as a line of that section.
- Other lines belong to the current section. Lines before the first header are ignored. A repeated header adds to the same section. Items keep their order.
- From each section line (including text after a header's colon): trim it, then remove one leading bullet, which is `-`, `*` or `•` followed by whitespace. A line that consists only of one of those three characters is treated as empty. Empty results are skipped. A bulleted line is never a header (`- today: x` is an ordinary item).
- In `blockers` only, items that are exactly `none`, `no`, `n/a` or `nothing` (any letter case) are dropped.

Examples:

- `parseUpdate("Yesterday: fixed login\n- wrote tests\nToday:\n* deploy\nBlockers: None")` → `{ yesterday: ["fixed login", "wrote tests"], today: ["deploy"], blockers: [] }`
- `parseUpdate("hi all\nTODAY : review\nblocker: waiting on API key")` → `{ yesterday: [], today: ["review"], blockers: ["waiting on API key"] }`

## 2. `localDateTime(instant: number, utcOffsetMinutes: number): { date: string; time: string; weekday: number }`

Gives the local date, the local time as 24-hour `HH:MM` (seconds are cut off, not rounded) and the local weekday, for a fixed offset from UTC (positive means ahead of UTC).

Throws `RangeError` if `instant` is not finite, or if the offset is not an integer from -720 to 840 inclusive.

Examples (`Date.UTC(2026, 2, 2, 23, 30)` is Monday 2 March 2026, 23:30 UTC):

- `localDateTime(Date.UTC(2026, 2, 2, 23, 30), 60)` → `{ date: "2026-03-03", time: "00:30", weekday: 2 }`
- `localDateTime(Date.UTC(2026, 2, 2, 23, 30), -300)` → `{ date: "2026-03-02", time: "18:30", weekday: 1 }`

## 3. `membersToPrompt(members: Member[], now: number, submitted: { memberId: string; date: string }[]): string[]`

`type Member = { id: string; utcOffsetMinutes: number; promptAt: string; workdays: number[]; away?: { from: string; to: string }[] }`

Returns the ids of the members who should be prompted at instant `now`, in the order of `members`. Each member is judged by their own local date, time and weekday. A member is included only if all of these hold:

- the local weekday is in `workdays`;
- the local time is at or after `promptAt` (`HH:MM`);
- the local date is not inside any `away` range (both ends inclusive);
- `submitted` has no entry with this member's id and this local date.

Throws `RangeError` if any member's `promptAt` is not a two-digit hour `00`–`23`, a colon and a two-digit minute `00`–`59`, or if any member's offset is invalid as in section 2. This applies even to members who would not be prompted.

Examples, with `now = Date.UTC(2026, 2, 2, 9, 0)` (a Monday), `a = { id: "a", utcOffsetMinutes: 0, promptAt: "09:00", workdays: [1,2,3,4,5] }` and `b = { ...a, id: "b", utcOffsetMinutes: -60 }`:

- `membersToPrompt([a, b], now, [])` → `["a"]` (it is only 08:00 for `b`)
- `membersToPrompt([a], now, [{ memberId: "a", date: "2026-03-02" }])` → `[]`

## 4. `collectUpdates(submissions: Submission[], date: string, deadline: number): Collected[]`

`type Submission = { memberId: string; date: string; sentAt: number; text: string }`

`type Collected = { memberId: string; sentAt: number; late: boolean; update: Update }`

- Only submissions whose `date` equals the given date count.
- A submission whose parsed text (section 1) has all three lists empty is ignored entirely.
- Of the remaining ones, each member keeps only the one with the greatest `sentAt`; on a tie, the one later in the array. Lists are not merged.
- `late` is true when that `sentAt` is strictly greater than the `deadline` instant.
- The result is sorted by `sentAt` ascending, then by `memberId` in ascending code-unit order.

Examples:

- `collectUpdates([{ memberId: "a", date: "2026-03-02", sentAt: 100, text: "today: x" }, { memberId: "a", date: "2026-03-02", sentAt: 300, text: "today: y" }], "2026-03-02", 200)` → `[{ memberId: "a", sentAt: 300, late: true, update: { yesterday: [], today: ["y"], blockers: [] } }]`
- `collectUpdates([{ memberId: "a", date: "2026-03-02", sentAt: 100, text: "hello" }], "2026-03-02", 200)` → `[]`

## 5. `submissionStreak(submittedDates: string[], asOf: string, workdays: number[]): number`

Counts the consecutive workdays, going backwards from `asOf`, on which the member submitted.

- Days whose weekday is not in `workdays` are skipped: they neither count nor break the streak, even if a submission exists for them.
- If `asOf` is a workday with no submission yet, it does not break the streak; counting continues from the day before. Any earlier workday without a submission ends it.
- `submittedDates` may be unordered and contain duplicates. Dates after `asOf` are ignored.

Throws `RangeError` if `workdays` is empty, or if `asOf` or any submitted date is not a real calendar date in `YYYY-MM-DD` form (for example `2026-02-30`).

Examples (2026-03-02 is a Monday):

- `submissionStreak(["2026-02-26", "2026-02-27", "2026-03-02"], "2026-03-02", [1,2,3,4,5])` → `3`
- `submissionStreak(["2026-02-27"], "2026-03-02", [1,2,3,4,5])` → `1`

## 6. `formatSummary(date: string, members: { id: string; name: string }[], updates: Collected[], awayIds: string[]): string`

Builds the message posted to the channel. `updates` has at most one entry per member. Lines are joined with `\n`, with no trailing newline.

1. `Standup for <date>`
2. `Submitted: <n>/<expected>`, where `n` is the number of members who have an update, and `expected` is the number of members who have an update or are not in `awayIds`.
3. For each member with an update, in the order of `members`: an empty line; the member's name, followed by ` (late)` if the update is late; then the sections `Yesterday:`, `Today:`, `Blockers:` in that order, each followed by its items as lines `  - <item>` (two spaces before the dash). A section with no items is omitted.
4. A footer of up to three lines, in this order, each listing names in `members` order separated by `, `:
   - `Blocked: ...` members whose update has at least one blocker;
   - `Missing: ...` members with no update who are not in `awayIds`;
   - `Away: ...` members with no update who are in `awayIds`.

A footer line with no names is omitted. If at least one footer line is present, a single empty line precedes the footer. Updates and away ids that match no member are ignored.

Examples:

- `formatSummary("2026-03-02", [{ id: "a", name: "Ana" }, { id: "b", name: "Ben" }], [{ memberId: "a", sentAt: 1, late: true, update: { yesterday: [], today: ["ship"], blockers: ["CI down"] } }], [])` → `"Standup for 2026-03-02\nSubmitted: 1/2\n\nAna (late)\nToday:\n  - ship\nBlockers:\n  - CI down\n\nBlocked: Ana\nMissing: Ben"`
- `formatSummary("2026-03-02", [{ id: "a", name: "Ana" }], [], ["a"])` → `"Standup for 2026-03-02\nSubmitted: 0/0\n\nAway: Ana"`

## 7. `splitMessage(text: string, maxLength: number): string[]`

Splits a long message into chunks of at most `maxLength` characters (string `length`), for a chat service with a size limit.

- Lines (separated by `\n`) are packed greedily and in order: a line joins the current chunk, with a `\n` between them, if the result still fits; otherwise it starts a new chunk. The `\n` at a break between chunks is discarded.
- A line longer than `maxLength` never joins the preceding chunk. It is cut into pieces of exactly `maxLength` characters, the last possibly shorter, each starting its own chunk; following lines may join the last piece if they fit.
- Chunks that are the empty string are removed from the result. Empty lines are otherwise kept.

Throws `RangeError` if `maxLength` is not a positive integer.

Examples:

- `splitMessage("aaa\nbbb\ncc", 7)` → `["aaa\nbbb", "cc"]`
- `splitMessage("ab\ncdefghij\nk", 4)` → `["ab", "cdef", "ghij", "k"]`
