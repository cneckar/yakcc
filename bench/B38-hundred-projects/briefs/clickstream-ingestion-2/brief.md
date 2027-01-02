# Clickstream ingestion: shaping accepted events for the warehouse

Create `src/index.ts` (TypeScript) exporting the seven functions below. Use only the standard library. Everything is pure: no I/O, no clock, no randomness. Functions must not modify their arguments. All times are integer milliseconds since the Unix epoch unless stated otherwise, and inputs match the declared types.

Shared types:

- `Value` is `string | number | boolean | null`.
- `Row` is `Record<string, Value>`.
- `ColumnType` is `"boolean" | "integer" | "float" | "timestamp" | "string"`.
- `Schema` is `Record<string, ColumnType>`.

A **timestamp string** is exactly `YYYY-MM-DDTHH:mm:ssZ` or `YYYY-MM-DDTHH:mm:ss.sssZ` (four-digit year, exactly three fraction digits if any, capital `T` and `Z`) that names a real UTC date and time (hours 00–23, minutes and seconds 00–59). `2026-02-30T00:00:00Z` is not one.

**Name cleaning** turns any text into a warehouse identifier, in this order: (1) insert `_` wherever a lowercase ASCII letter or digit is immediately followed by an uppercase ASCII letter; (2) lowercase; (3) replace each run of characters other than `a-z` and `0-9` with a single `_`; (4) remove leading and trailing `_`. The result may be empty.

## 1. `correctTimestamp(timestamp: number, sentAt: number | null, receivedAt: number, maxAgeMs: number): number | null`

Corrects for a wrong client clock. `timestamp` (when the event happened) and `sentAt` (when it was sent) come from the client clock; `receivedAt` comes from the server. If `sentAt` is not null, the corrected time is `receivedAt - (sentAt - timestamp)`; otherwise it is `timestamp`. A corrected time later than `receivedAt` becomes `receivedAt`. If the result is more than `maxAgeMs` before `receivedAt`, return `null` (exactly `maxAgeMs` old is kept).

- `correctTimestamp(1000, 3000, 10000, 60000)` → `8000`
- `correctTimestamp(20000, null, 10000, 60000)` → `10000`

## 2. `flattenProperties(properties: Record<string, unknown>, maxDepth: number): Row`

Flattens JSON-like event properties (strings, numbers, booleans, null, undefined, arrays, plain objects) into columns. `maxDepth` is at least 1; top-level keys are at depth 1.

- Each key is name-cleaned; if the cleaned name starts with a digit, prefix `_`. If it is empty, the property and everything under it is dropped.
- A nested column name is the cleaned names along the path joined with `__` (two underscores).
- A plain object at depth less than `maxDepth` is expanded into its keys (so an empty one produces no column). A plain object at depth `maxDepth` becomes its `JSON.stringify` text.
- An array at any depth becomes its `JSON.stringify` text.
- `undefined` values are omitted; `null` is kept; `NaN` and infinities become `null`.
- If two properties produce the same column name, the first one met wins, visiting keys in `Object.keys` order and finishing each nested object before moving to the next key.

Examples:

- `flattenProperties({ pageURL: "/a", user: { firstName: "Ann", tags: [1, 2] } }, 3)` → `{ page_url: "/a", user__first_name: "Ann", user__tags: "[1,2]" }`
- `flattenProperties({ a: { b: { c: 1 } }, "2x": true }, 2)` → `{ a__b: "{\"c\":1}", _2x: true }`

## 3. `evolveSchema(schema: Schema, row: Row): { schema: Schema; added: string[]; widened: string[] }`

Returns the schema that can hold both the old data and this row. A value's type is: boolean → `boolean`; number that is a safe integer → `integer`; any other number → `float`; timestamp string → `timestamp`; any other string → `string`. Row numbers are always finite. `null` values are ignored: they neither add nor change a column.

A column not yet in the schema is added with the value's type. For an existing column: equal types stay; `integer` combined with `float` (either way round) is `float`; every other mismatch is `string`. Columns absent from the row are unchanged. `added` lists new column names and `widened` lists existing columns whose type changed, each sorted in default JavaScript string order.

- `evolveSchema({ n: "integer" }, { n: 1.5, ok: true })` → `{ schema: { n: "float", ok: "boolean" }, added: ["ok"], widened: ["n"] }`
- `evolveSchema({ at: "timestamp" }, { at: "yesterday", x: null })` → `{ schema: { at: "string" }, added: [], widened: ["at"] }`

## 4. `coerceRow(row: Row, schema: Schema): Row`

Returns a row with exactly the schema's columns. Missing and `null` values become `null`; row columns not in the schema are left out. Otherwise, by column type:

- `boolean`: only booleans.
- `integer`: only safe integers.
- `float`: any finite number.
- `timestamp`: only timestamp strings, output with three fraction digits (`.000` if there were none).
- `string`: strings unchanged; numbers and booleans converted with `String`.

Any other value throws an `Error` whose message contains the column name.

- `coerceRow({ a: 5, b: "2026-03-01T12:00:00Z", z: 1 }, { a: "string", b: "timestamp", c: "float" })` → `{ a: "5", b: "2026-03-01T12:00:00.000Z", c: null }`
- `coerceRow({ n: 1.5 }, { n: "integer" })` → throws an `Error` mentioning `n`

## 5. `partitionPath(eventName: string, timestamp: number, receivedAt: number, lateAfterMs: number): string`

Returns `<table>/dt=YYYY-MM-DD/hour=HH`, where date and hour are the UTC date and hour of `timestamp`. The table is `events_` followed by the name-cleaned event name (no extra prefix for a leading digit); if the cleaned name is empty, the table is `events_unknown`. If `receivedAt - timestamp` is strictly greater than `lateAfterMs`, append `/late`.

- `partitionPath("PageViewed", Date.UTC(2026, 0, 5, 7, 30), Date.UTC(2026, 0, 5, 7, 31), 3600000)` → `"events_page_viewed/dt=2026-01-05/hour=07"`
- `partitionPath("!!", 0, 5000, 1000)` → `"events_unknown/dt=1970-01-01/hour=00/late"`

## 6. `sessionize(events: { eventId: string; userId: string; timestamp: number }[], timeoutMs: number): { userId: string; start: number; end: number; eventIds: string[] }[]`

Groups events, given in any order, into sessions. Take each user's events ordered by `timestamp`, ties by `eventId` (default string order). A new session starts when the gap from the previous event is strictly greater than `timeoutMs`, or when the event falls on a different UTC calendar day from the previous one. `start` and `end` are the first and last timestamps, and `eventIds` follows the order above. Sessions are returned ordered by `start`, ties by `userId` (default string order). Event ids are unique. An empty input gives `[]`.

- `sessionize([{eventId:"b",userId:"u",timestamp:500},{eventId:"a",userId:"u",timestamp:0},{eventId:"c",userId:"u",timestamp:2000}], 1000)` → `[{userId:"u",start:0,end:500,eventIds:["a","b"]},{userId:"u",start:2000,end:2000,eventIds:["c"]}]`
- `sessionize([{eventId:"1",userId:"u",timestamp:86399999},{eventId:"2",userId:"u",timestamp:86400000}], 1000)` → `[{userId:"u",start:86399999,end:86399999,eventIds:["1"]},{userId:"u",start:86400000,end:86400000,eventIds:["2"]}]`

## 7. `stitchIdentities(events: { anonymousId: string; userId?: string | null; timestamp: number }[]): string[]`

Returns one resolved identity per event, in input order. An event is identified if its `userId` is a non-empty string, and it resolves to that `userId`. An unidentified event looks at identified events with the same `anonymousId`:

1. Use the one with the smallest timestamp at or after its own; among equal timestamps, the first in input order.
2. If there is none, use the one with the largest timestamp before its own; among equal timestamps, the last in input order.
3. If there is none at all, resolve to the `anonymousId`.

Examples:

- `stitchIdentities([{anonymousId:"x",timestamp:1},{anonymousId:"x",userId:"ann",timestamp:5},{anonymousId:"y",timestamp:2}])` → `["ann","ann","y"]`
- `stitchIdentities([{anonymousId:"x",userId:"ann",timestamp:1},{anonymousId:"x",userId:"",timestamp:3},{anonymousId:"x",userId:"bob",timestamp:9}])` → `["ann","bob","bob"]`
