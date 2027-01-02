# Incident bot core: commands, lifecycle, timeline and reporting

Implement the pure logic behind an on-call bot that tracks incidents from chat. Create one file, `src/index.ts`, in TypeScript, exporting the seven functions below. Use only the standard library. The file is run directly by Node's built-in type stripping, so do not use enums, namespaces or constructor parameter properties. Functions never mutate their arguments and never read the clock: all times are passed in as integer milliseconds.

## Shared types

```ts
type Severity = 1 | 2 | 3 | 4;   // 1 is the most severe
type Status = "triggered" | "acknowledged" | "resolved";
```

"Throws `Error("x")`" means an `Error` is thrown whose message is exactly `x`.

## 1. `parseCommand(text: string)`

Parses a chat command. The text is trimmed and split into tokens on runs of whitespace (spaces, tabs, newlines). The shape is `/incident <action> <incident-id> [arguments]`.

- The first token must be `/incident` (any letter case), otherwise throw `Error("not a command")`. This includes empty text.
- The action is `ack`, `resolve`, `note`, `severity` or `assign` (any case). Missing or anything else: `Error("unknown action")`.
- The incident id is `INC-` followed by one or more digits (any case), returned upper-cased with the digits as written. Missing or malformed: `Error("bad incident id")`.
- Arguments, otherwise `Error("bad arguments")`:
  - `ack`: none.
  - `resolve`: optional message.
  - `note`: a message, required.
  - `severity`: exactly one token, `sev1` to `sev4` (any case).
  - `assign`: exactly one token, `@` followed by one or more of letters `A-Z a-z`, digits, `.`, `_`, `-`.
- A message is all remaining tokens joined with single spaces, case preserved.

Checks happen in the order listed, so the first failing one decides the error.

Returns an object with exactly these properties (`action` is lower-case):

- `{ action: "ack", id }`
- `{ action: "resolve", id, message }`, where `message` is `null` if none was given
- `{ action: "note", id, message }`
- `{ action: "severity", id, severity }`, where `severity` is a number
- `{ action: "assign", id, assignee }`, without the `@`, case preserved

Examples:

- `parseCommand("  /Incident ACK inc-42 ")` → `{ action: "ack", id: "INC-42" }`
- `parseCommand("/incident note INC-7 DB   is\nslow")` → `{ action: "note", id: "INC-7", message: "DB is slow" }`
- `parseCommand("/incident severity INC-7 SEV2")` → `{ action: "severity", id: "INC-7", severity: 2 }`
- `parseCommand("/incident assign INC-7 @Dana.K")` → `{ action: "assign", id: "INC-7", assignee: "Dana.K" }`

## 2. `classifySeverity(labels, rules, fallback)`

`labels` is a `Record<string, string>` from an alert. `rules` is an array of `{ match: Record<string, string>, severity: Severity }`. `fallback` is a `Severity`. Returns a `Severity`.

A rule matches when every key in its `match` is present in `labels` and the label value satisfies the pattern. A pattern ending in `*` matches any value that starts with the text before that final `*` (a lone `*` matches any value, including the empty string, but the key must still be present). Any other pattern, including one with `*` only elsewhere, must equal the value exactly. Matching is case-sensitive. An empty `match` matches every alert.

The result is the most severe (lowest number) severity among **all** matching rules, regardless of their order. If none match, return `fallback`. The fallback plays no part when any rule matches.

Examples, with `rules = [{ match: { env: "prod" }, severity: 3 }, { match: { env: "prod", service: "pay*" }, severity: 1 }]`:

- `classifySeverity({ env: "prod", service: "payments" }, rules, 4)` → `1`
- `classifySeverity({ env: "dev", service: "payments" }, rules, 4)` → `4`

## 3. `applyEvent(incident, event)`

`incident` is `{ id: string, status: Status, severity: Severity, assignee: string | null, ackedAt: number | null, resolvedAt: number | null }`.

Every event has `type`, `at: number` and `by: string`. The types are `"ack"`, `"resolve"`, `"reopen"`, `"severity"` (also has `severity: Severity`), `"assign"` (also has `to: string`) and `"note"` (also has `text: string`).

Returns the resulting incident with the same six properties. A disallowed event throws `Error("invalid transition")`.

- `ack`: from `triggered`, status becomes `acknowledged`, `ackedAt` becomes `at`, and if `assignee` is `null` it becomes `by` (an existing assignee is kept). On an `acknowledged` incident nothing changes. Disallowed on `resolved`.
- `resolve`: from `triggered` or `acknowledged`, status becomes `resolved` and `resolvedAt` becomes `at`. `ackedAt` and `assignee` are left as they are. Disallowed on `resolved`.
- `reopen`: only from `resolved`. Status becomes `triggered`, `ackedAt` and `resolvedAt` become `null`, `assignee` is kept.
- `severity` and `assign`: set `severity`, or set `assignee` to `to`. Disallowed on `resolved`.
- `note`: allowed in any status and changes nothing.

Examples, with `inc = { id: "INC-1", status: "triggered", severity: 2, assignee: null, ackedAt: null, resolvedAt: null }`:

- `applyEvent(inc, { type: "ack", at: 5000, by: "ana" })` → `{ id: "INC-1", status: "acknowledged", severity: 2, assignee: "ana", ackedAt: 5000, resolvedAt: null }`
- `applyEvent(inc, { type: "reopen", at: 5000, by: "ana" })` → throws `Error("invalid transition")`

## 4. `formatDuration(ms: number)`

Formats a length of time as a string. Fractions of a second are dropped. The time is broken into days (`d`), hours (`h`), minutes (`m`) and seconds (`s`). Of the units that are not zero, only the two largest are shown (the rest is cut off, not rounded), each written as number then letter, separated by one space. A zero unit is never shown, so the two shown need not be adjacent. Anything under one second is `"0s"`. A negative or non-finite input throws `RangeError`.

Examples:

- `formatDuration(330000)` → `"5m 30s"`
- `formatDuration(3605000)` → `"1h 5s"`
- `formatDuration(90061000)` → `"1d 1h"`

## 5. `buildTimeline(events, startedAt)`

`events` is an array of events as in section 3, each also having `id: string` (the event's own id). Returns an array of strings.

- Events may be delivered more than once: of those sharing an `id`, keep only the first in input order.
- Order by `at`, earliest first; events with equal `at` keep their input order.
- Each line is `[<sign><duration>] <by> <description>`. The duration is `formatDuration` of the absolute difference between `at` and `startedAt`. The sign is `-` if `at` is before `startedAt`, otherwise `+`.
- Descriptions: `acknowledged`, `resolved`, `reopened`, `set severity to SEV<n>`, `assigned to <to>`, `noted: <text>`.

The timeline only reports events; it does not check that they are valid transitions.

Examples:

- `buildTimeline([{ id: "b", type: "resolve", at: 400000, by: "bo" }, { id: "a", type: "ack", at: 70000, by: "ana" }], 10000)` → `["[+1m] ana acknowledged", "[+6m 30s] bo resolved"]`
- `buildTimeline([{ id: "n", type: "note", at: 8000, by: "cy", text: "early sign" }], 10000)` → `["[-2s] cy noted: early sign"]`

## 6. `computeMetrics(incidents)`

`incidents` is an array of `{ startedAt: number, ackedAt: number | null, resolvedAt: number | null }`. Returns `{ count, acked, resolved, mttaMs, mttrMs }`:

- `count`: number of incidents.
- `acked` / `resolved`: how many have a non-null `ackedAt` / `resolvedAt` (`0` is a valid time).
- `mttaMs`: mean of `ackedAt - startedAt` over the acked ones. `mttrMs`: mean of `resolvedAt - startedAt` over the resolved ones. Each is rounded to the nearest integer (halves up), or `null` if there are none to average.

Examples:

- `computeMetrics([{ startedAt: 1000, ackedAt: 2000, resolvedAt: 5000 }, { startedAt: 0, ackedAt: 2001, resolvedAt: null }])` → `{ count: 2, acked: 2, resolved: 1, mttaMs: 1501, mttrMs: 4000 }`
- `computeMetrics([])` → `{ count: 0, acked: 0, resolved: 0, mttaMs: null, mttrMs: null }`

## 7. `renderPage(page, maxLength)`

`page` is `{ id: string, severity: Severity, service: string, title: string }`. Returns the text sent to the pager: `[SEV<n>] <id> <service>: <title>`.

In the title, every run of whitespace becomes one space and the ends are trimmed. If nothing is left, the title is `(no title)`.

`maxLength` is a non-negative integer; lengths are JavaScript string lengths. If the full text fits, return it. Otherwise cut the end off the title and append `...`, so that the result is exactly `maxLength` long (no further trimming at the cut). The part before the title (through the space after the colon) is never cut: if the full text does not fit and `maxLength` cannot hold that part plus `...`, throw `RangeError`.

Examples, with `page = { id: "INC-9", severity: 1, service: "api", title: "Error rate high" }`:

- `renderPage(page, 160)` → `"[SEV1] INC-9 api: Error rate high"`
- `renderPage(page, 27)` → `"[SEV1] INC-9 api: Error ..."`
