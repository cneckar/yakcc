# Standup bot core: scheduling, reminders, streaks and blockers

Implement the logic below in `src/index.ts` (TypeScript, standard library only; other files under `src/` are allowed). Everything is pure: the current time is always passed in, and nothing reads a clock, the network or disk. The machine's own time zone must not affect any result.

## Shared conventions

- A **date** is a string `YYYY-MM-DD`. An **instant** is a number of milliseconds since the Unix epoch. In the examples, `utc(2027,1,4,9,0)` means the instant 2027-01-04 09:00 UTC (month is 1-based).
- A **weekday** is a number, 0 = Sunday through 6 = Saturday. (2027-01-04 is a Monday.)
- A member's time zone is a fixed offset in minutes: local time = UTC + offset.

```
Member   { id: string; utcOffsetMinutes: number; workdays: number[]; promptAt: "HH:MM"; timeOff: { start: date; end: date }[] }
```

`promptAt` is local time, 24-hour clock.

## 1. `toLocal(instantMs, utcOffsetMinutes)`

Returns `{ date, time, weekday }` for the local moment, with `time` as zero-padded `HH:MM`. Seconds and milliseconds are dropped (never rounded up). Throws `RangeError` if `instantMs` is not a finite number, or if the offset is not an integer from -720 to 840 inclusive.

- `toLocal(utc(2027,1,4,23,30), 60)` → `{ date: "2027-01-05", time: "00:30", weekday: 2 }`
- `toLocal(utc(2027,1,1,2,0), -300)` → `{ date: "2026-12-31", time: "21:00", weekday: 4 }`

## 2. `isExpected(member, date, holidays)`

Returns whether the member is expected to report on `date`: its weekday is in `member.workdays`, it is not in `holidays` (an array of dates), and it is not inside any `timeOff` range. Ranges include both `start` and `end`.

Throws `RangeError` if `date` is not a real calendar date in `YYYY-MM-DD` form (for example `"2027-02-30"` or `"2027-1-4"`), or if any `timeOff` range has `start` after `end`.

For `ana = { id: "ana", utcOffsetMinutes: 60, workdays: [1,2,3,4,5], promptAt: "09:00", timeOff: [{ start: "2027-01-06", end: "2027-01-07" }] }`:

- `isExpected(ana, "2027-01-04", [])` → `true`
- `isExpected(ana, "2027-01-07", [])` → `false` (time off)

## 3. `nextAction(member, nowMs, status, config, holidays)`

Decides what the bot should send this member right now. Returns `"prompt"`, `"remind"` or `"none"`.

```
status { prompted: boolean; remindersSent: number; lastSentMs: number | null; submitted: boolean }
config { reminderIntervalMinutes: number; maxReminders: number; cutoffAfterMinutes: number }
```

`status` describes the member's current local day. `lastSentMs` is when the latest prompt or reminder went out, and is a number whenever `prompted` is true.

The result is `"none"` if any of these hold:
- the member is not expected on their local date at `nowMs`;
- they have already submitted;
- the local time is before `promptAt`;
- `cutoffAfterMinutes` or more minutes have passed since `promptAt` on that local day (local time is taken to whole minutes, as in `toLocal`). The window never carries into the next day.

Otherwise, if not yet prompted, the result is `"prompt"`. If already prompted, it is `"remind"` when `remindersSent < maxReminders` and at least `reminderIntervalMinutes` have elapsed since `lastSentMs` (compared in milliseconds), else `"none"`.

With `ana` above and `config = { reminderIntervalMinutes: 30, maxReminders: 2, cutoffAfterMinutes: 120 }`:

- `nextAction(ana, utc(2027,1,4,8,0), { prompted: false, remindersSent: 0, lastSentMs: null, submitted: false }, config, [])` → `"prompt"` (09:00 local)
- `nextAction(ana, utc(2027,1,4,8,30), { prompted: true, remindersSent: 0, lastSentMs: utc(2027,1,4,8,0), submitted: false }, config, [])` → `"remind"`

## 4. `assignSubmission(member, submittedMs, graceMinutes, holidays)`

Decides which standup a reply belongs to. Returns `{ date, late }` or `null`.

- If the member is expected on the local date of `submittedMs`, that is the date. `late` is true only if the local time (whole minutes) is more than `graceMinutes` after `promptAt`. Replying exactly at the limit, or before `promptAt`, is on time.
- Otherwise the reply goes to the first later date on which the member is expected, with `late: false`.
- If none of the 366 days after the local date qualifies, return `null`.

With `ana` above:

- `assignSubmission(ana, utc(2027,1,4,9,1), 60, [])` → `{ date: "2027-01-04", late: true }` (10:01 local)
- `assignSubmission(ana, utc(2027,1,9,12,0), 60, [])` → `{ date: "2027-01-11", late: false }` (Saturday)

## 5. `streaks(expectedDates, submissions, today)`

`expectedDates` is an array of dates the member was expected to report, `submissions` an array of `{ date, late }`. Neither is necessarily sorted, and both may contain repeats (a repeated expected date counts once). Returns `{ current, longest }`.

- Only expected dates on or before `today` are considered, in date order. Dates that are not expected neither add to nor break a streak, even if they have submissions.
- An expected date counts if it has at least one submission with `late: false`. Otherwise it breaks the streak, including when it only has late ones.
- Exception: if `today` is expected and has no submission at all, it is still pending, so it is ignored.
- `current` is the length of the run ending at the latest considered date (0 if that date breaks it). `longest` is the longest run. Both are 0 when nothing is considered.

Examples:

- `streaks(["2027-01-04","2027-01-05","2027-01-06"], [{date:"2027-01-04",late:false},{date:"2027-01-05",late:false}], "2027-01-06")` → `{ current: 2, longest: 2 }`
- `streaks(["2027-01-04","2027-01-05","2027-01-06"], [{date:"2027-01-04",late:false},{date:"2027-01-05",late:true},{date:"2027-01-06",late:false}], "2027-01-06")` → `{ current: 1, longest: 1 }`

## 6. `openBlockers(reports)`

Tracks blockers carried over from day to day. `reports` is an array of `{ date, memberId, blockers: string[] }` in any order. Returns an array of `{ memberId, text, since, days }`.

- Blocker text is cleaned by trimming it and collapsing each run of whitespace to one space. Two blockers are the same if their cleaned text matches ignoring case. Entries that are empty, `none` or `n/a` (any case) after cleaning are not blockers.
- Several reports from one member with the same date are combined into one.
- A blocker is open if it appears in that member's latest report date. So a newer report without it resolves it.
- Its run goes backwards from the latest report through that member's consecutive report dates that contain it. Calendar days with no report do not break the run; a report without the blocker does. `since` is the earliest date in the run and `days` is the number of report dates in it.
- `text` is the cleaned text as first written (in input order) among the reports of the latest date. A blocker appears once per member.
- Sort by `days` descending, then `since` ascending, then `memberId` ascending, then lower-cased text ascending (plain string comparison, not locale-aware).

Examples:

- `openBlockers([{date:"2027-01-04",memberId:"ana",blockers:["Waiting on  API key"]},{date:"2027-01-06",memberId:"ana",blockers:["waiting on API key","none"]}])` → `[{ memberId: "ana", text: "waiting on API key", since: "2027-01-04", days: 2 }]`
- `openBlockers([{date:"2027-01-04",memberId:"bo",blockers:["CI down"]},{date:"2027-01-05",memberId:"bo",blockers:[]}])` → `[]`
