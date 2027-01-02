# Incident and on-call bot: core logic

Implement the core logic of a bot that receives alerts, pages the on-call person and tracks the incident timeline. Create `src/index.ts` and export the seven functions below from it (you may add other files under `src/`). Use TypeScript and only the standard library. Use only erasable TypeScript syntax (no `enum`, no `namespace`, no constructor parameter properties), and write relative imports with the `.ts` extension.

All functions are pure: they must not modify their arguments, read the clock or do I/O. Every time (`at`, `start`, `now`, ...) is an integer number of milliseconds, and every duration ending in `Ms` is in milliseconds. "Throws" means throwing an `Error` (or a subclass); the message is free. Only the errors listed need to be detected; other input is well formed.

## 1. `onCallAt(schedule, at): string | null`

`schedule` is `{ start: number, shiftMs: number, users: string[], overrides: { user: string, start: number, end: number }[] }`.

- The rotation begins at `start`. The first user is on call for `shiftMs`, then the next, and so on, wrapping round to the first. A shift includes its first instant and excludes the instant the next one begins.
- An override covers `start <= at < end`. A covering override takes precedence over the rotation, including before the rotation begins. If several cover `at`, the one latest in the array wins.
- Before `schedule.start`, with no covering override, return `null`.
- Throws if `users` is empty or `shiftMs <= 0`, even if an override covers `at`.

Examples, with `s = { start: 1000, shiftMs: 100, users: ["ann", "bob"], overrides: [{ user: "cat", start: 1150, end: 1160 }] }`:
- `onCallAt(s, 1100)` → `"bob"`
- `onCallAt(s, 1150)` → `"cat"`
- `onCallAt(s, 999)` → `null`

## 2. `groupAlerts(alerts, windowMs): Group[]`

An alert is `{ key: string, severity: "info" | "warning" | "error" | "critical", at: number }`. A group is `{ key, severity, firstAt, lastAt, count }`.

- Alerts may arrive in any order; process them in ascending `at`.
- An alert joins the most recent group with the same `key` if its `at` minus that group's `lastAt` is at most `windowMs` (so the window slides with each alert). Otherwise it starts a new group.
- A group's `severity` is the highest among its alerts (`info` < `warning` < `error` < `critical`); `count` is the number of alerts in it; `firstAt` and `lastAt` are the earliest and latest `at`.
- Return groups ordered by `firstAt`, ties by `key` in ascending code-unit order (the default string sort).
- Throws if `windowMs < 0`. Empty input gives `[]`.

Examples:
- `groupAlerts([{key:"db",severity:"error",at:50},{key:"db",severity:"info",at:10}], 40)` → `[{key:"db",severity:"error",firstAt:10,lastAt:50,count:2}]`
- `groupAlerts([{key:"b",severity:"info",at:0},{key:"a",severity:"warning",at:0}], 5)` → `[{key:"a",severity:"warning",firstAt:0,lastAt:0,count:1},{key:"b",severity:"info",firstAt:0,lastAt:0,count:1}]`

## 3. `duePages(policy, triggeredAt, ackedAt, now): Page[]`

`policy` is `{ levels: { targets: string[], waitMs: number }[], repeat: number }`. `ackedAt` is a number or `null`. A page is `{ level: number, target: string, at: number }`, where `level` counts from 1.

Returns every page that should have been sent by `now`.

- Level 1 is paged at `triggeredAt`. Each following level is paged `waitMs` of the level before it after that level was paged.
- `repeat` is the number of additional passes through all levels. A new pass starts at level 1, the last level's `waitMs` after the last level was paged. After the final pass nothing more is sent.
- A page is sent if its time is `<= now` and, when `ackedAt` is not `null`, strictly less than `ackedAt`.
- Each target of a level gets its own page, in listed order. A name listed twice in the same level is paged once (at its first position). The same name in different levels or passes is paged each time.
- Pages are ordered by time.
- Throws if `levels` is empty, any `waitMs <= 0`, or `repeat` is not a non-negative integer.

Examples, with `p = { levels: [{ targets: ["ann"], waitMs: 10 }, { targets: ["bob","cat"], waitMs: 20 }], repeat: 1 }`:
- `duePages(p, 100, null, 110)` → `[{level:1,target:"ann",at:100},{level:2,target:"bob",at:110},{level:2,target:"cat",at:110}]`
- `duePages(p, 100, 110, 500)` → `[{level:1,target:"ann",at:100}]`

## 4. `replayIncident(triggeredAt, events): Incident`

An event is `{ type: "ack" | "resolve" | "reopen" | "note", at: number, by: string, text?: string }`. The result is `{ status: "triggered" | "acknowledged" | "resolved", assignee: string | null, ackedAt: number | null, resolvedAt: number | null, timeline: Event[] }`.

The incident starts as `triggered` with the three nullable fields `null` and an empty timeline. Apply events in ascending `at`; events with equal `at` keep their input order. The timeline lists, in the order applied, only the events that had an effect. Ignored events are left out.

- `ack` on a triggered incident: status becomes `acknowledged`, `assignee` is `by`, `ackedAt` is `at`.
- `ack` on an acknowledged incident by someone other than the assignee: `assignee` changes, `ackedAt` stays. By the current assignee: ignored.
- `ack` on a resolved incident: ignored.
- `resolve` on a triggered or acknowledged incident: status becomes `resolved`, `resolvedAt` is `at`; `assignee` and `ackedAt` are unchanged. On a resolved incident: ignored.
- `reopen` on a resolved incident: status becomes `triggered` and `assignee`, `ackedAt`, `resolvedAt` become `null`. Otherwise ignored.
- `note` has an effect in any status if `text`, trimmed, is non-empty; it changes only the timeline. A note with missing or blank text is ignored.

A timeline entry is `{ type, at, by }`, plus `text` (trimmed) for notes only; any `text` on other events is dropped.

Throws if any event has `at < triggeredAt`.

Examples:
- `replayIncident(0, [{type:"resolve",at:9,by:"bob"},{type:"ack",at:5,by:"ann"}])` → `{status:"resolved",assignee:"ann",ackedAt:5,resolvedAt:9,timeline:[{type:"ack",at:5,by:"ann"},{type:"resolve",at:9,by:"bob"}]}`
- `replayIncident(0, [{type:"reopen",at:1,by:"ann"},{type:"note",at:2,by:"ann",text:" looking "}])` → `{status:"triggered",assignee:null,ackedAt:null,resolvedAt:null,timeline:[{type:"note",at:2,by:"ann",text:"looking"}]}`

## 5. `incidentStats(incidents): Stats`

Each incident is `{ triggeredAt: number, ackedAt: number | null, resolvedAt: number | null }`. Returns `{ total, open, mttaMs, mttrMs }`.

- `total` is the number of incidents; `open` is the number with `resolvedAt === null`.
- `mttaMs` is the mean of `ackedAt - triggeredAt` over incidents with a non-null `ackedAt`; `mttrMs` is the mean of `resolvedAt - triggeredAt` over incidents with a non-null `resolvedAt`.
- Means are rounded to the nearest integer, halves up. A mean over no incidents is `null`.

Examples:
- `incidentStats([{triggeredAt:0,ackedAt:10,resolvedAt:100},{triggeredAt:0,ackedAt:15,resolvedAt:null}])` → `{total:2,open:1,mttaMs:13,mttrMs:100}`
- `incidentStats([])` → `{total:0,open:0,mttaMs:null,mttrMs:null}`

## 6. `formatDuration(ms): string`

- Drop any partial second (round down).
- Units are `d` (24 h), `h`, `m`, `s`, each written as the number followed directly by the letter. Show the largest non-zero unit, followed by the unit immediately below it if that one is non-zero, separated by one space. Anything smaller is dropped.
- Under one second gives `"0s"`.
- Throws if `ms` is negative, `NaN` or infinite.

Examples:
- `formatDuration(90500)` → `"1m 30s"`
- `formatDuration(3630000)` → `"1h"` (the minutes are zero, and seconds are not the unit immediately below hours)
- `formatDuration(97200000)` → `"1d 3h"`

## 7. `parseCommand(text): Command | null`

Parses a chat message of the form `[/incident] <verb> <id> [note text]`. Returns `{ action, id }`, plus `text` for notes only, or `null` if the message is not a valid command. It never throws.

- Surrounding whitespace is ignored; parts are separated by any amount of whitespace (including newlines).
- The `/incident` prefix is optional. The prefix and verb are case-insensitive.
- Verbs are `ack`, `acknowledge` (reported as action `"ack"`), `resolve`, `reopen` and `note`.
- `id` is a positive integer written in decimal digits, optionally preceded by `INC-` (any case). It is returned as a number. Zero is invalid.
- `note` requires text: everything after the id, trimmed, with its inner spacing and case preserved. The other verbs allow nothing after the id.

Examples:
- `parseCommand("/incident ACK inc-12")` → `{action:"ack",id:12}`
- `parseCommand("note 3  DB  is back ")` → `{action:"note",id:3,text:"DB  is back"}`
- `parseCommand("resolve 3 now")` → `null`
