# Feature flag SDK core: updates, caching, polling and reporting

Create `src/index.ts` (TypeScript). Use only the standard library. Everything is pure logic: no network, storage, clock or randomness except what is passed in as arguments. No function may modify its arguments.

## Shared types

```ts
type FlagValue = boolean | string | number;
type FlagRecord = { version: number; value: FlagValue } | { version: number; deleted: true };
type FlagStore = { [key: string]: FlagRecord };
```

A record with `deleted: true` is a *tombstone*: it remembers the version at which a flag was deleted, and for reading purposes the flag does not exist. Flag keys are strings (never `"__proto__"`); only a store's own properties count as flags (so `"toString"` is not a flag unless it was actually stored). In results, a record has exactly the properties shown above: a live record has no `deleted` property and a tombstone has no `value` property.

## 1. `applyUpdates(store, updates): FlagStore`

`updates` is an array of `{ key: string } & FlagRecord`. Returns a new store with the updates applied one at a time, in array order.

- An update is applied if the store has no record for its key, or its `version` is strictly greater than the stored version (including a version stored by an earlier update in the same array). Otherwise it is ignored.
- A deletion stores a tombstone, even if the key was not in the store before. A later update with a higher version brings the flag back.
- Stored records do not include `key`.

```ts
applyUpdates({ a: { version: 1, value: true } },
  [{ key: "a", version: 2, value: false }, { key: "b", version: 1, value: "x" }])
// => { a: { version: 2, value: false }, b: { version: 1, value: "x" } }

applyUpdates({ a: { version: 3, value: 10 } },
  [{ key: "a", version: 3, value: 11 }, { key: "a", version: 5, deleted: true }, { key: "a", version: 4, value: 12 }])
// => { a: { version: 5, deleted: true } }
```

## 2. `diffFlags(previous, next): FlagChange[]`

`FlagChange` is `{ key: string; type: "added" | "removed" | "changed" }`. Reports what a change listener should hear about when one store replaces another.

- A flag exists in a store if it has a record that is not a tombstone.
- `added`: exists only in `next`. `removed`: exists only in `previous`. `changed`: exists in both and the values are not strictly equal (`1` and `"1"` differ).
- A difference in version alone is not a change.
- The result is sorted by key in ascending UTF-16 code unit order (the default string sort, so `"B"` comes before `"a"`).

```ts
diffFlags({ a: { version: 1, value: true } }, { a: { version: 2, value: false }, b: { version: 1, value: 1 } })
// => [{ key: "a", type: "changed" }, { key: "b", type: "added" }]

diffFlags({ a: { version: 1, value: true } }, { a: { version: 2, deleted: true } })
// => [{ key: "a", type: "removed" }]
```

## 3. `readFlag(store, key, defaultValue): { value: FlagValue; reason: "ok" | "not_found" | "wrong_type" }`

- If the flag does not exist (no record, or a tombstone): the default, with reason `"not_found"`.
- If the stored value's `typeof` differs from that of `defaultValue`: the default, with reason `"wrong_type"`.
- Otherwise the stored value, with reason `"ok"`. Values such as `false`, `0` and `""` are ordinary values.

```ts
readFlag({ a: { version: 1, value: false } }, "a", true)   // => { value: false, reason: "ok" }
readFlag({ a: { version: 1, value: "5" } }, "a", 3)        // => { value: 3, reason: "wrong_type" }
```

## 4. `contextKey(context, ignore?): string`

Produces a stable identifier for an evaluation context, used to tell whether cached flags belong to the current user. `context` is an object whose values are strings, finite numbers, booleans, arrays of strings, `null` or `undefined`. `ignore` is an optional array of attribute names to leave out (default: none).

- Attributes that are ignored, or whose value is `null` or `undefined`, are left out. `false`, `0`, `""` and empty arrays are kept.
- The result is the `JSON.stringify` output (no added whitespace) of an array of `[name, value]` pairs, sorted by name in ascending UTF-16 code unit order.
- The order of elements inside array values is preserved.

```ts
contextKey({ plan: "pro", id: "u1", age: null })            // => '[["id","u1"],["plan","pro"]]'
contextKey({ id: "u1", seen: 7, g: ["b", "a"] }, ["seen"])  // => '[["g",["b","a"]],["id","u1"]]'
```

## 5. `loadCache(raw, expectedContextKey, now, policy): { store: FlagStore; status: "fresh" | "stale" } | null`

`raw` is a string previously saved by the application. It should be JSON of the shape `{ "contextKey": string, "savedAt": number, "flags": { [key]: record } }`. `now` and `savedAt` are in milliseconds. `policy` is `{ freshMs: number; maxStaleMs: number }`. It never throws for a bad `raw`.

Return `null` if any of these hold:

- `raw` is not valid JSON, or the parsed value is not an object (`null` and arrays are not objects here);
- `contextKey` is not exactly equal to `expectedContextKey`;
- `savedAt` is not a number;
- `flags` is not an object (again, not `null` or an array);
- the age, `now - savedAt`, is greater than `freshMs + maxStaleMs`.

Otherwise the status is `"fresh"` if the age is less than or equal to `freshMs` (this includes a negative age), else `"stale"`.

Each entry of `flags` is checked on its own, and invalid entries are dropped without rejecting the cache. A valid entry is an object (not `null` or an array) whose `version` is a non-negative integer, and which either has `deleted` equal to `true`, or has `deleted` absent or `false` and a `value` that is a boolean, string or number. Valid entries are returned in the `FlagRecord` shape, without any extra properties.

```ts
loadCache('{"contextKey":"k","savedAt":1000,"flags":{"a":{"version":1,"value":true,"x":9},"b":{"value":1}}}',
  "k", 1500, { freshMs: 500, maxStaleMs: 1000 })
// => { store: { a: { version: 1, value: true } }, status: "fresh" }

loadCache('{"contextKey":"k","savedAt":1000,"flags":{}}', "other", 1000, { freshMs: 500, maxStaleMs: 1000 })
// => null
```

## 6. `nextPollDelay(failures, options, random, retryAfterMs?): number`

How long to wait before the next fetch. `options` is `{ baseIntervalMs: number; maxIntervalMs: number; jitterRatio: number }`, with `0 < baseIntervalMs <= maxIntervalMs` and `0 <= jitterRatio <= 1`. `random` is a number in `[0, 1)`. `failures` is the count of consecutive failed fetches.

- Throw a `RangeError` if `failures` is not a non-negative integer.
- The un-jittered delay is `baseIntervalMs * 2^failures`, capped at `maxIntervalMs` (very large failure counts give the cap).
- Jitter only shortens: subtract `delay * jitterRatio * random`, then round down to an integer. This applies even when `failures` is 0.
- If `retryAfterMs` is given and is larger than that result, return `retryAfterMs` instead (it may exceed `maxIntervalMs`).

```ts
const o = { baseIntervalMs: 1000, maxIntervalMs: 10000, jitterRatio: 0.5 };
nextPollDelay(2, o, 0.5)          // => 3000
nextPollDelay(20, o, 0, 15000)    // => 15000
```

## 7. `summarizeExposures(events, windowMs): ExposureSummary[]`

Compresses a log of flag evaluations before it is reported. Each event is `{ flagKey: string; value: FlagValue; timestamp: number }` (timestamps are non-negative integer milliseconds, in any order). `ExposureSummary` is `{ flagKey: string; value: FlagValue; windowStart: number; count: number }`.

- Throw a `RangeError` if `windowMs` is not a positive integer.
- An event's window starts at the largest multiple of `windowMs` that is less than or equal to its timestamp.
- Events are counted together when they have the same window, `flagKey` and `value` (strict equality: `true` and `"true"` are different).
- Sort by `windowStart` ascending, then `flagKey` in ascending UTF-16 code unit order. Summaries that tie on both keep the order in which each first appeared in `events`.

```ts
summarizeExposures([
  { flagKey: "a", value: true, timestamp: 1200 },
  { flagKey: "a", value: true, timestamp: 1999 },
  { flagKey: "a", value: false, timestamp: 2000 },
], 1000)
// => [{ flagKey: "a", value: true, windowStart: 1000, count: 2 },
//     { flagKey: "a", value: false, windowStart: 2000, count: 1 }]

summarizeExposures([], 1000)   // => []
```
