# Support triage bot: message intake and follow-up logic

Implement the core logic of a Slack support triage bot. Create `src/index.ts` (other files under `src/` are allowed) and export the seven functions below, along with whatever types you like. Use only the TypeScript/JavaScript standard library. Everything is pure: no network, files, clock or randomness. Inputs must not be modified. All timestamps are numbers in epoch milliseconds. Inputs are well-typed; only the errors described here need to be raised.

In the examples, `T(d, h, m = 0)` is shorthand for `Date.UTC(2027, 0, d, h, m)`. 4 January 2027 is a Monday.

## 1. `cleanSlackText(text: string): string`

Turns Slack message markup into plain text. A token is `<`, then one or more characters other than `<` and `>`, then `>`. A token's content is split at its first `|` into a target and a label; a missing or empty label counts as no label. A `<` or `>` that is not part of a token stays as it is.

- `@ID` target (user mention): `@label`, or `@ID` without a label.
- `#ID` target (channel): `#label`, or `#ID` without a label.
- `!here`, `!channel`, `!everyone`: `@here`, `@channel`, `@everyone`, even if there is a label.
- Any other `!name` target: the label exactly as written, or `@name` without a label.
- Anything else is a link. First remove a leading `mailto:` from the target. The result is `label (target)`, or just the target if there is no label or the label equals the target.

After all tokens are replaced, decode `&lt;`, `&gt;` and `&amp;` in a single pass (so `&amp;lt;` becomes `&lt;`, and decoded brackets are never treated as tokens). Finally, collapse every run of whitespace, including newlines, to one space and trim the ends.

Examples:
- `cleanSlackText("Hi <@U1|ana>, see <https://x.io/a|the doc>")` → `"Hi @ana, see the doc (https://x.io/a)"`
- `cleanSlackText("<!here>  mail <mailto:a@b.co|a@b.co>\n1 &lt; 2")` → `"@here mail a@b.co 1 < 2"`

## 2. `parseTriageCommand(input: string, callerId: string): Command`

Parses a command typed by an agent. Words are separated by any amount of whitespace; leading and trailing whitespace is ignored. The first word is the command, case-insensitive.

- `assign <target>` → `{ type: "assign", userId }`. The target is either `me` (any case), giving `callerId`, or a mention `<@ID>` or `<@ID|name>`, giving `ID`. An ID is `U` or `W` followed by one or more uppercase letters or digits. A name here contains no whitespace.
- `priority <p>` → `{ type: "priority", level }`, where `<p>` is `p1` to `p4` (any case) and `level` is the number 1 to 4.
- `snooze <duration>` → `{ type: "snooze", minutes }`. The duration is one word made of one or more parts `<n>d`, `<n>h`, `<n>m` (`<n>` is digits), in that order, each unit at most once, any case. A day is 24 hours. The total must be greater than zero.
- `resolve [note…]` → `{ type: "resolve", note }`, where `note` is the remaining words joined by single spaces, or `""`.

Anything else throws an `Error`: empty input, an unknown command, a missing or extra argument (`assign`, `priority` and `snooze` take exactly one), or a malformed argument.

Examples:
- `parseTriageCommand("snooze 1d2h30m", "U9")` → `{ type: "snooze", minutes: 1590 }`
- `parseTriageCommand("  Assign ME ", "U9")` → `{ type: "assign", userId: "U9" }`

## 3. `businessMinutesBetween(start: number, end: number, hours: Hours): number`

`Hours` is `{ utcOffsetMinutes: number; openMinute: number; closeMinute: number; workDays: number[]; holidays: string[] }`.

Returns how much office time lies in the interval from `start` to `end`. Local time is UTC plus `utcOffsetMinutes` (fixed; no daylight saving). On each local date whose weekday is in `workDays` (0 = Sunday … 6 = Saturday) and whose `YYYY-MM-DD` form is not in `holidays`, the office is open from `openMinute` up to `closeMinute`, both counted in minutes after local midnight. Add up the open time inside the interval across all dates, then round the total down to whole minutes. If `end <= start`, the result is 0.

Throws `RangeError` unless `0 <= openMinute < closeMinute <= 1440`.

With `h = { utcOffsetMinutes: 0, openMinute: 540, closeMinute: 1020, workDays: [1,2,3,4,5], holidays: [] }`:
- `businessMinutesBetween(T(4,16), T(5,10), h)` → `120`
- `businessMinutesBetween(T(8,16,30), T(11,9,15), h)` → `45` (Friday to Monday)

## 4. `onCallAt(rotation: Rotation, at: number): string | null`

`Rotation` is `{ members: string[]; startAt: number; shiftMinutes: number; overrides: { userId: string; from: number; to: number }[]; unavailable: string[] }`.

- Throws `RangeError` if `shiftMinutes <= 0`.
- An override is active when `from <= at < to`. Of the active overrides whose user is not in `unavailable`, the one that appears last in the list wins. Its user need not be in `members`.
- Otherwise the regular rotation applies. The shift beginning at `startAt` belongs to `members[0]`, the next to `members[1]`, and so on, wrapping around. The pattern also extends backwards: the shift just before `startAt` belongs to the last member.
- If the scheduled member is unavailable, take the next available one in list order, wrapping around.
- If there are no members or none is available (and no override applies), return `null`.

With `r = { members: ["a","b","c"], startAt: T(4,0), shiftMinutes: 1440, overrides: [], unavailable: [] }`:
- `onCallAt(r, T(5,12))` → `"b"`
- `onCallAt(r, T(3,12))` → `"c"`

## 5. `applyEvent(ticket: Ticket, event: TicketEvent): Ticket`

`Ticket` is `{ status: "new" | "open" | "pending" | "resolved"; assigneeId: string | null; firstResponseAt: number | null; lastActivityAt: number; reopenCount: number }`. Returns the updated ticket as a new object. Every successful event sets `lastActivityAt` to the larger of its old value and `event.at`. Fields not mentioned are unchanged.

- `{ type: "assign", userId, at }`: sets the assignee; `new` becomes `open`. Throws `Error` on a resolved ticket.
- `{ type: "staff_reply", userId, at }`: sets `firstResponseAt` to `at` if it is null. On an unresolved ticket the status becomes `pending` and, if there is no assignee, `userId` becomes the assignee. On a resolved ticket status and assignee stay.
- `{ type: "customer_reply", at }`: `pending` becomes `open`. `resolved` becomes `open` if there is an assignee, otherwise `new`, and `reopenCount` goes up by 1. `new` and `open` stay.
- `{ type: "resolve", at }`: status becomes `resolved`. Throws `Error` if already resolved.

With `t = { status: "new", assigneeId: null, firstResponseAt: null, lastActivityAt: 100, reopenCount: 0 }`:
- `applyEvent(t, { type: "staff_reply", userId: "U1", at: 200 })` → `{ status: "pending", assigneeId: "U1", firstResponseAt: 200, lastActivityAt: 200, reopenCount: 0 }`
- `applyEvent(t, { type: "resolve", at: 50 })` → `{ status: "resolved", assigneeId: null, firstResponseAt: null, lastActivityAt: 100, reopenCount: 0 }`

## 6. `findDuplicate(incoming: Request, existing: Existing[], options: { windowMs: number; threshold: number }): string | null`

`Request` is `{ requesterId: string; channelId: string; text: string; createdAt: number }`. `Existing` is a `Request` plus `{ id: string; resolved: boolean }`.

Returns the id of the existing request that `incoming` repeats, or `null`. The words of a text are the distinct maximal runs of letters `a-z` and digits in its lowercased form, keeping only those of 3 or more characters. Similarity is the number of distinct words the two texts share divided by the number of distinct words found in either. If either text has no words, they do not match.

A candidate must be unresolved, share the channel or the requester (either is enough), have `0 <= incoming.createdAt - candidate.createdAt <= windowMs`, and have similarity `>= threshold` (thresholds are greater than 0). Pick the highest similarity; on a tie, the latest `createdAt`; then the smallest id in ordinary string order.

With `n = { requesterId: "u", channelId: "c", text: "Login page is broken", createdAt: 1000 }`, `e = { id: "A", requesterId: "u", channelId: "z", text: "login page broken!", createdAt: 500, resolved: false }` and `o = { windowMs: 600, threshold: 0.5 }`:
- `findDuplicate(n, [e], o)` → `"A"` (similarity 3/3; "is" is too short)
- `findDuplicate(n, [{ ...e, resolved: true }], o)` → `null`

## 7. `formatDigest(items: DigestItem[], now: number, limit: number): string`

`DigestItem` is `{ id: string; priority: 1 | 2 | 3 | 4; assigneeId: string | null; title: string; lastActivityAt: number }`.

Builds the reminder message for stale requests. Throws `RangeError` unless `limit` is a positive integer (even when there are no items). With no items, returns `"No stale requests."`.

Order items by priority (1 first), then oldest `lastActivityAt`, then id in ordinary string order. Each item is one line:

`[P<priority>] <id> <title> — <owner> (idle <age>)`

- The dash is an em dash (`—`) with a space on each side.
- `<owner>` is `<@ID>` (with literal angle brackets, where `ID` is the `assigneeId`) or `unassigned`.
- A title longer than 40 characters becomes its first 39 characters followed by `…` (one character). After that, escape `&`, `<`, `>` in the title as `&amp;`, `&lt;`, `&gt;`.
- `<age>` is `now - lastActivityAt` in whole minutes, rounded down, with negative values treated as 0. Write it as days, hours and minutes (`1d 2h 5m`), leaving out zero parts; a zero total is `0m`.

Show at most `limit` item lines. If items remain, add a final line `…and <N> more`, where `N` is how many were left out. Lines are joined with `\n`, with no trailing newline.

Examples:
- `formatDigest([{ id: "T-1", priority: 2, assigneeId: "U1", title: "VPN down", lastActivityAt: 0 }], 7500000, 5)` → `"[P2] T-1 VPN down — <@U1> (idle 2h 5m)"`
- `formatDigest([{ id: "T-2", priority: 3, assigneeId: null, title: "A & B", lastActivityAt: 0 }, { id: "T-3", priority: 1, assigneeId: null, title: "Outage", lastActivityAt: 0 }], 60000, 1)` → `"[P1] T-3 Outage — unassigned (idle 1m)\n…and 1 more"`
