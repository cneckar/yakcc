# Issue tracker sync: the plumbing around mirroring

Implement the logic below in TypeScript in `src/index.ts`, exporting the named functions. Use only the standard library. All functions are pure: no network, files, clock or randomness, and they must not modify their arguments. "Whitespace trimmed from the end" means what `String.prototype.trimEnd` does. "Digits" and "letters" mean ASCII only.

## 1. Mirror stamps

So that a mirrored comment is not mirrored back again, it carries a hidden stamp naming where it came from:

    <!-- mirrored:SYSTEM:ID -->

`SYSTEM` is one or more of `a-z`, `0-9`, `-`. `ID` is one or more of letters, digits, `_`, `-`. Spacing is exactly as shown.

A body has a **trailing stamp** when, after trimming whitespace from its end, it ends with a well-formed stamp that is either at the very start of the string or immediately preceded by a newline (`\n`). A stamp anywhere else is ordinary text.

### `readStamp(body: string): { body: string; origin: { system: string; id: string } | null }`

With a trailing stamp: `origin` is its system and id, and `body` is the text before that stamp with whitespace trimmed from the end. Only the last stamp is removed. Without one: `origin` is `null` and `body` is the input, completely unchanged.

- `readStamp("Hi\n\n<!-- mirrored:jira:10_a -->\n")` → `{ body: "Hi", origin: { system: "jira", id: "10_a" } }`
- `readStamp("see <!-- mirrored:jira:1 -->")` → `{ body: "see <!-- mirrored:jira:1 -->", origin: null }`

### `stampComment(body: string, origin: { system: string; id: string }): string`

First removes trailing stamps from `body` repeatedly until there are none, and trims whitespace from the end. The result is that text, then `\n\n`, then the new stamp. If the remaining text is empty, the result is the stamp alone. Throws `RangeError` if `system` or `id` is not well formed.

- `stampComment("Hello  \n", { system: "linear", id: "c-9" })` → `"Hello\n\n<!-- mirrored:linear:c-9 -->"`
- `stampComment("<!-- mirrored:jira:1 -->", { system: "linear", id: "2" })` → `"<!-- mirrored:linear:2 -->"`

## 2. Reference rewriting

### `rewriteReferences(text: string, maps: { users: Record<string, string>; issues: Record<string, string> }): string`

Rewrites user mentions and issue keys for the destination tool. Everything else is kept exactly. Only a map's own properties count, and lookups are case-sensitive.

**Code is never rewritten.** Reading left to right:
- three backticks open a fenced block that runs through the next three backticks, or to the end of the text if there are none;
- otherwise a single backtick opens an inline span if there is another backtick later on the same line; the span runs through that backtick;
- otherwise the backtick is ordinary text.

**Mentions** are `@` followed by a handle, where the `@` is at the start of the text or preceded by a character that is not a letter, digit or `_`. A handle is one or more segments of letters, digits and `_`, joined by single `.` or `-` characters; take the longest such match (so a final full stop is not part of it). A handle found in `users` becomes `@` plus the mapped value. An unknown mention is wrapped in backticks (`` `@name` ``) so that it notifies nobody.

**Issue keys** are an uppercase letter, then any number of uppercase letters or digits, then `-`, then one or more digits. The characters immediately before and after the key (if any) must not be a letter, digit, `_` or `-`. A key found in `issues` is replaced by exactly the mapped value; an unknown key stays as it is. Text that is part of a mention is never treated as an issue key.

With `maps = { users: { "ann": "ann.lee" }, issues: { "OPS-7": "#31" } }`:

- `rewriteReferences("@ann see OPS-7.", maps)` → `"@ann.lee see #31."`
- `rewriteReferences("ask @bob, not `@ann` (x@ann.io, OPS-8)", maps)` → ``"ask `@bob`, not `@ann` (x@ann.io, OPS-8)"``

## 3. Creation order

### `orderByParent(issues: { id: string; parentId: string | null }[]): { ordered: string[]; cyclic: string[] }`

Parents must be created before their children. Build `ordered` one id at a time: always take the issue earliest in the input that is not yet taken and whose `parentId` is `null`, is not the id of any input issue, or is already in `ordered`. When no issue qualifies, stop. `cyclic` lists the ids never taken (cycles, including an issue that is its own parent, and everything below them), in input order. Throws `RangeError` if two issues have the same id.

- `orderByParent([{id:"b",parentId:"a"},{id:"a",parentId:null},{id:"c",parentId:null}])` → `{ ordered: ["a","b","c"], cyclic: [] }`
- `orderByParent([{id:"x",parentId:"x"},{id:"y",parentId:"gone"}])` → `{ ordered: ["y"], cyclic: ["x"] }`

## 4. Retry delay

### `retryDelayMs(failure: { status: number; attempt: number; retryAfter?: string; nowMs: number }, policy: { baseMs: number; maxMs: number; maxAttempts: number }): number | null`

Returns how many milliseconds to wait before trying again, or `null` to give up. `attempt` is the number of attempts already made; if it is not a positive integer, throw `RangeError`.

- Only statuses 408, 429 and 500–599 except 501 are retried; any other status gives `null`.
- If `attempt >= maxAttempts`, give `null`.
- If `retryAfter` is all digits, it is a number of seconds: return it in milliseconds.
- If `retryAfter` has the form `YYYY-MM-DDTHH:mm:ssZ` (a UTC time), return that time minus `nowMs` (milliseconds since the Unix epoch), but not less than 0.
- A server-given delay from the two rules above is **not** limited by `maxMs`.
- If `retryAfter` is absent or in neither form, return `baseMs × 2^(attempt − 1)`, limited to `maxMs`.

With `policy = { baseMs: 500, maxMs: 4000, maxAttempts: 10 }`:

- `retryDelayMs({ status: 503, attempt: 3, nowMs: 0 }, policy)` → `2000`
- `retryDelayMs({ status: 429, attempt: 1, retryAfter: "120", nowMs: 0 }, policy)` → `120000`
- `retryDelayMs({ status: 404, attempt: 1, nowMs: 0 }, policy)` → `null`

## 5. Coalescing webhook events

### `coalesceEvents(events: { entityId: string; type: "created" | "updated" | "deleted"; seq: number; fields?: Record<string, unknown> }[]): { entityId: string; type: "created" | "updated" | "deleted"; fields: Record<string, unknown> }[]`

Reduces a batch to at most one change per entity. Events may arrive out of order: process them by ascending `seq`. If the same `entityId` and `seq` appear more than once, only the first occurrence in the input counts.

An entity existed before the batch unless its first event is `created`, and it exists after the batch unless its last event is `deleted`:

| before | after | result |
|---|---|---|
| no | no | omitted |
| no | yes | `created` |
| yes | no | `deleted` |
| yes | yes | `updated` |

`fields` is the shallow merge, later events winning, of the fields of all events after the entity's last `deleted` event (all its events if there is none). A `deleted` result therefore has `{}`. Missing `fields` counts as `{}`.

Results are ordered by each entity's lowest `seq`; ties by `entityId` in ascending plain string comparison (`<`).

- `coalesceEvents([{entityId:"1",type:"updated",seq:5,fields:{t:"new"}},{entityId:"1",type:"created",seq:2,fields:{t:"old",p:1}}])` → `[{entityId:"1",type:"created",fields:{t:"new",p:1}}]`
- `coalesceEvents([{entityId:"2",type:"created",seq:1},{entityId:"3",type:"updated",seq:2},{entityId:"2",type:"deleted",seq:3},{entityId:"3",type:"deleted",seq:4}])` → `[{entityId:"3",type:"deleted",fields:{}}]`

## 6. Checkpoint

### `advanceCursor(cursor: number, results: { seq: number; ok: boolean }[]): { cursor: number; retry: number[] }`

Decides how far the sync checkpoint may move. Results with `seq <= cursor` are ignored. A `seq` listed several times succeeded if any of its entries is `ok`. `retry` is the failed seqs, ascending, without duplicates. The new cursor is the highest given `seq` such that it and every smaller given `seq` above the old cursor succeeded; if there is none, the cursor is unchanged. Numbers absent from `results` do not block it. Results may be in any order.

- `advanceCursor(10, [{seq:14,ok:true},{seq:11,ok:true},{seq:13,ok:false}])` → `{ cursor: 11, retry: [13] }`
- `advanceCursor(10, [{seq:12,ok:true},{seq:20,ok:true}])` → `{ cursor: 20, retry: [] }`
