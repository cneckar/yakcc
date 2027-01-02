# Log pipeline core: logfmt, multiline entries, templates, sessions, rollup merging and reordering

Implement six pure functions in `src/index.ts` and export them by the names below. Use only the TypeScript/JavaScript standard library. The file is run directly by Node's built-in type stripping, so use only erasable TypeScript syntax (no `enum`, `namespace` or constructor parameter properties). No function may modify its arguments.

In this document, "whitespace" inside a line or message means spaces and tabs, and "string order" means the order given by comparing strings with `<` (not locale-aware).

## 1. `parseLogfmt(line: string): Record<string, string>`

Parses one logfmt line into a plain object.

- Pairs are separated by one or more whitespace characters. Leading and trailing whitespace is ignored. An empty or all-whitespace line gives `{}`.
- A key is one or more characters other than whitespace, `=` and `"`.
- A key with no `=` after it is a flag, with the value `"true"`.
- `key=` followed by whitespace or the end of the line has the value `""`.
- An unquoted value runs up to the next whitespace or the end of the line. It may contain `=`, but not `"`. Backslashes in it are ordinary characters.
- A quoted value starts with `"` immediately after the `=` and ends at the next unescaped `"`. The quotes are not part of the value. Inside it, `\"` means `"`, `\\` means a backslash, `\n` means a newline and `\t` means a tab. A backslash before any other character is kept, along with that character.
- If a key occurs more than once, the last value wins.
- Throw a `SyntaxError` for: a pair with an empty key (it starts with `=` or `"`); a `"` in a key or an unquoted value; a quoted value with no closing quote; a closing quote followed by anything other than whitespace or the end of the line.

Examples (the inputs are shown as raw text, not as source-code string literals):

- `level=info msg="user logged in" cached` → `{ level: "info", msg: "user logged in", cached: "true" }`
- `q=a=b empty= n=1 n=2` → `{ q: "a=b", empty: "", n: "2" }`
- `msg="say \"hi\""` → `{ msg: 'say "hi"' }`
- `msg="oops` → throws `SyntaxError`

## 2. `groupMultiline(lines: string[]): Entry[]`

`Entry` is `{ line: number; head: string; continuation: string[] }`. Groups physical lines (such as stack traces) into logical entries, in input order.

- First, remove a single trailing `\r` from each line, if present.
- A blank line (empty or only whitespace) closes the current entry and is discarded. This rule takes priority over the next one.
- A continuation line is one that starts with a space or a tab, or starts with exactly `Caused by: `. It is appended, unchanged apart from the `\r` rule, to the `continuation` of the current entry.
- Any other line starts a new entry and is its `head`.
- A continuation line when there is no current entry (at the start of input, or after a blank line) starts a new entry as its `head`.
- `line` is the 1-based position of the head in the input, counting blank lines.

Examples:

- `["Error: boom", "  at a()", "Caused by: io", "ok"]` → `[{ line: 1, head: "Error: boom", continuation: ["  at a()", "Caused by: io"] }, { line: 4, head: "ok", continuation: [] }]`
- `["a\r", "", "  b", "\tc"]` → `[{ line: 1, head: "a", continuation: [] }, { line: 3, head: "  b", continuation: ["\tc"] }]`

## 3. `fingerprint(message: string): string`

Turns a log message into a template by replacing variable parts, so that similar messages compare equal.

- Split the message into tokens on runs of whitespace, ignoring leading and trailing whitespace. The result is the processed tokens joined by single spaces (an empty or all-whitespace message gives `""`).
- In each token, set aside the longest leading run of the characters `( [ { " '` and then, from what is left, the longest trailing run of the characters `) ] } " ' . , ; : ! ?`. What remains is the core. The characters set aside are put back unchanged.
- If the core contains `=`, everything up to and including the first `=` is kept unchanged and only the rest is classified. Otherwise the whole core is classified.
- The classified text is replaced only if all of it matches one of these:
  - a UUID (hex digits in groups of 8-4-4-4-12 joined by `-`, either case) → `<uuid>`
  - an IPv4 address (four groups of 1 to 3 digits, each 0–255, joined by `.`), optionally followed by `:` and one or more digits → `<ip>` (the port is replaced along with the address)
  - `0x` (lowercase `x`) followed by one or more hex digits (either case) → `<hex>`
  - a number: an optional `-`, one or more digits, optionally `.` and one or more digits, then optionally one of the units `ms`, `s`, `KB`, `MB`, `%` → `<num>` followed by the unit, if any
- Anything else is left unchanged.

Examples:

- `User 42 from 10.0.0.1:8080 took  15ms.` → `User <num> from <ip> took <num>ms.`
- `(id=550e8400-e29b-41d4-a716-446655440000, ptr=0x1F) v2 300.1.1.1` → `(id=<uuid>, ptr=<hex>) v2 300.1.1.1`

## 4. `sessionize(events: { user: string; ts: number }[], gapMs: number): Session[]`

`Session` is `{ user: string; start: number; end: number; count: number }`. Splits each user's events into sessions.

- Events may arrive in any order; each user's events are considered in ascending `ts` order.
- A new session starts when the time since that user's previous event is strictly greater than `gapMs`. A difference equal to `gapMs` stays in the same session.
- `start` and `end` are the first and last timestamps in the session; `count` is the number of events, including duplicates.
- Sessions are returned sorted by `start`, then by `user` in string order.
- Throw a `RangeError` if `gapMs` is negative or not a finite number.

Examples:

- `sessionize([{user:"b",ts:100},{user:"a",ts:100},{user:"a",ts:160},{user:"a",ts:111}], 49)` → `[{user:"a",start:100,end:160,count:3},{user:"b",start:100,end:100,count:1}]`
- `sessionize([{user:"a",ts:0},{user:"a",ts:10},{user:"a",ts:21}], 10)` → `[{user:"a",start:0,end:10,count:2},{user:"a",start:21,end:21,count:1}]`

## 5. `mergeRollups(parts: Rollup[][]): Rollup[]`

`Rollup` is `{ key: string; count: number; sum: number; min: number; max: number }`. Combines partial rollups computed by separate workers.

- All rows with the same key, whether from different parts or the same part, become one row: `count` and `sum` are added, `min` is the smallest `min` and `max` is the largest `max`.
- A row with `count` equal to 0 holds no data and is ignored completely, including its `min` and `max`. A key that has only such rows does not appear in the result.
- The result is sorted by `key` in string order.

Examples:

- `mergeRollups([[{key:"b",count:1,sum:5,min:5,max:5}], [{key:"a",count:2,sum:3,min:1,max:2},{key:"b",count:2,sum:4,min:1,max:3}]])` → `[{key:"a",count:2,sum:3,min:1,max:2},{key:"b",count:3,sum:9,min:1,max:5}]`
- `mergeRollups([[{key:"x",count:0,sum:0,min:0,max:0}], []])` → `[]`

## 6. `reorder(events: LogEvent[], allowedLateness: number): { batches: LogEvent[][]; late: LogEvent[] }`

`LogEvent` is `{ id: string; ts: number }`. Simulates a buffer that puts slightly out-of-order events back into time order. `events` is given in arrival order and processed one at a time.

- Let `maxTs` be the largest `ts` among the events that arrived earlier. An event is late if `ts < maxTs - allowedLateness`. The first event is never late. Late events go to `late`, in arrival order, and are not buffered.
- Any other event is added to the buffer, and `maxTs` is updated. Then every buffered event with `ts <= maxTs - allowedLateness` (using the new value of `maxTs`) is removed from the buffer and released together as one batch.
- After the last event, whatever is still buffered is released as one final batch.
- Within a batch, events are ordered by `ts`, and events with equal `ts` keep their arrival order.
- A batch is never empty: a step that releases nothing adds no batch.
- Throw a `RangeError` if `allowedLateness` is negative or not a finite number.

Examples (events written as `id@ts`, meaning `{ id, ts }`):

- `reorder([a@10, b@8, c@15, d@9, e@13], 5)` → `{ batches: [[b@8, a@10], [e@13, c@15]], late: [d@9] }`
- `reorder([a@1, b@2, c@2, d@1], 0)` → `{ batches: [[a@1], [b@2], [c@2]], late: [d@1] }`
