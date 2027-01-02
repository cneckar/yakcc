# Clickstream event ingestion: core logic

Write the core of a service that receives analytics events, validates and deduplicates them, and prepares batches for a warehouse. Create `src/index.ts` (other files under `src/` are allowed) and export the six functions below from `src/index.ts`. Use TypeScript and only the standard library. The functions are pure: no network, database, files, clock or randomness beyond what is passed in. None of them may modify its arguments.

In this brief, "object" means a value that is not `null`, not an array, and has type object (all inputs are JSON-like data, apart from the `Map`, `undefined` and non-finite numbers mentioned below). All times are milliseconds since the Unix epoch, and all calendar values are UTC.

## 1. `validateEvent(input: unknown, receivedAt: number)`

Returns `{ ok: true, event }` or `{ ok: false, errors }`. It never throws.

`event` has exactly these keys: `eventId: string`, `type: string`, `userId: string | null`, `anonymousId: string | null`, `timestamp: number`, `properties: object`. Other input keys are ignored.

If `input` is not an object, `errors` is `["input"]`. Otherwise every rule is checked, and `errors` lists each failing name once, in this order: `"eventId"`, `"type"`, `"identity"`, `"timestamp"`, `"properties"`.

- `eventId`: a string which, after trimming, is 1 to 64 characters long. The trimmed value is kept.
- `type`: a string which, after trimming, is 1 to 40 characters long, starts with a lowercase letter `a-z` and contains only `a-z`, `0-9` and `_`. Uppercase is rejected, not converted. The trimmed value is kept.
- identity (`userId`, `anonymousId`): each may be missing, `null` or a string. Strings are trimmed; missing, `null` and empty-after-trimming all become `null`. `"identity"` is reported if either has any other type, or if both end up `null`.
- `timestamp`: required. Either an integer number of milliseconds, or a string of the exact form `YYYY-MM-DDTHH:mm:ssZ` or `YYYY-MM-DDTHH:mm:ss.sssZ`. A string must name a real date and time (hours 00-23, minutes and seconds 00-59; 30 February is invalid). The time must be no more than 7 days before `receivedAt` and no more than 5 minutes after it (both limits are allowed). The output is always a number.
- `properties`: if missing, becomes `{}`. Otherwise it must be an object (`null` is invalid) and is passed through with the same contents.

Examples:

```
validateEvent({ eventId: " e1 ", type: "page_view", userId: "u1", timestamp: "2023-11-14T22:13:20Z" }, 1700000000000)
→ { ok: true, event: { eventId: "e1", type: "page_view", userId: "u1", anonymousId: null, timestamp: 1700000000000, properties: {} } }

validateEvent({ eventId: "", type: "Click", timestamp: 1700000000000 }, 1700000000000)
→ { ok: false, errors: ["eventId", "type", "identity"] }
```

## 2. `deduplicate(events, seen, now, ttlMs)`

`events` is an array of objects each having a string `eventId`. `seen` is a `Map<string, number>` from event id to the time it was first accepted. Returns `{ unique, duplicates, seen }`.

- An entry of `seen` is expired if `now - time >= ttlMs`. Expired entries count as absent and are not in the returned map.
- Events are processed in order. An event is a duplicate if its id is in the unexpired entries or was accepted earlier in this call. Otherwise it is accepted and its id is recorded with time `now`.
- A duplicate does not change the recorded time.
- `unique` and `duplicates` keep the input order. The returned `seen` is a new `Map` holding all unexpired old entries and all newly accepted ids.

Examples:

```
deduplicate([{eventId:"a"}, {eventId:"b"}, {eventId:"a"}], new Map([["b", 900]]), 1000, 500)
→ { unique: [{eventId:"a"}], duplicates: [{eventId:"b"}, {eventId:"a"}], seen: Map { "b" => 900, "a" => 1000 } }

deduplicate([{eventId:"b"}], new Map([["b", 500], ["c", 100]]), 1000, 500)
→ { unique: [{eventId:"b"}], duplicates: [], seen: Map { "b" => 1000 } }
```

## 3. `flattenProperties(properties: Record<string, unknown>)`

Turns nested properties into one flat object of warehouse columns whose values are strings, numbers, booleans or `null`.

- Each key that becomes part of a column name is cleaned: lowercase it, replace each run of characters other than `a-z` and `0-9` with a single `_`, then remove leading and trailing `_`. If nothing is left, that key and its whole value are dropped.
- A column name is the cleaned keys along the path, joined with `__` (two underscores).
- Strings, booleans, finite numbers and `null` are kept as they are. Non-finite numbers become `null`. Keys with value `undefined` are dropped.
- Arrays become their `JSON.stringify` text; their contents are not cleaned or flattened.
- Top-level keys are level 1. An object that is the value of a level 1 or level 2 key is flattened (an empty one yields no columns). An object that is the value of a level 3 key is not flattened: it becomes its `JSON.stringify` text, with its keys unchanged.
- If two paths give the same column name, the first one met wins (depth-first, in the objects' key order).

Examples:

```
flattenProperties({ "Page URL": "/a", utm: { Source: "x" }, tags: [1, 2] })
→ { page_url: "/a", utm__source: "x", tags: "[1,2]" }

flattenProperties({ a: { b: { c: { D: 1 } } }, n: NaN })
→ { a__b__c: "{\"D\":1}", n: null }
```

## 4. `partitionEvents(events)`

`events` is an array of objects each having a string `type` and a numeric `timestamp`. Returns an array of `{ partition, events }`, where `partition` is `"<type>/<YYYY-MM-DD>/<HH>"` from the event's UTC timestamp (`HH` is 00-23). There is one entry per distinct partition, sorted by `partition` in ascending plain string (code unit) order. Events within a partition keep their input order. Empty input gives `[]`.

Examples:

```
partitionEvents([{type:"view", timestamp:1700000000000}, {type:"click", timestamp:1700000000000}])
→ [ { partition: "click/2023-11-14/22", events: [{type:"click", timestamp:1700000000000}] },
    { partition: "view/2023-11-14/22", events: [{type:"view", timestamp:1700000000000}] } ]

partitionEvents([{type:"view", timestamp:3600000}, {type:"view", timestamp:0}, {type:"view", timestamp:3600001}])
→ [ { partition: "view/1970-01-01/00", events: [{type:"view", timestamp:0}] },
    { partition: "view/1970-01-01/01", events: [{type:"view", timestamp:3600000}, {type:"view", timestamp:3600001}] } ]
```

## 5. `batchRows(rows: unknown[], limits: { maxRows: number; maxBytes: number })`

Splits rows into load batches. Returns `{ batches, rejected }`, where `batches` is an array of non-empty arrays of rows, and `rejected` is an array of rows in input order.

- The cost of a row is the number of UTF-8 bytes in `JSON.stringify(row)`, plus 1 for a newline. Every row is a JSON-serializable value.
- A row whose cost alone exceeds `maxBytes` goes into `rejected`. It does not close the current batch.
- Other rows are added in order to the current batch. A new batch starts only when adding the row would make the batch exceed `maxRows` rows or `maxBytes` total cost (reaching a limit exactly is allowed).
- Throws `RangeError` if `maxRows` or `maxBytes` is not a positive integer, even when `rows` is empty.

Examples (`{"a":1}` costs 8):

```
batchRows([{a:1}, {a:2}, {a:3}], { maxRows: 10, maxBytes: 16 })
→ { batches: [[{a:1}, {a:2}], [{a:3}]], rejected: [] }

batchRows(["x", "too long", "y", "z"], { maxRows: 2, maxBytes: 5 })
→ { batches: [["x"], ["y"], ["z"]], rejected: ["too long"] }
```

## 6. `retryDelay(attempt: number, policy: { baseMs: number; maxMs: number; maxAttempts: number }, random: number)`

Says how long to wait before retrying a failed warehouse write. `attempt` is how many attempts have failed so far. `policy` values are positive integers.

- Throws `RangeError` if `attempt` is not an integer of at least 1, or if `random` is not in the range `0 <= random < 1`.
- Returns `null` (give up) if `attempt >= maxAttempts`.
- Otherwise let `ceiling` be the smaller of `maxMs` and `baseMs × 2^(attempt − 1)`. Return `ceiling / 2 + random × ceiling / 2`, rounded down.

Examples:

```
retryDelay(3, { baseMs: 100, maxMs: 1000, maxAttempts: 6 }, 0.5)  → 300
retryDelay(6, { baseMs: 100, maxMs: 1000, maxAttempts: 6 }, 0.5)  → null
```
