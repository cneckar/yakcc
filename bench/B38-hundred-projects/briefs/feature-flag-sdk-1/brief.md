# Feature flag SDK: the evaluation core

Implement the pure logic of a client-side feature flag SDK in TypeScript. Create `src/index.ts`, exporting the six functions below (other files under `src/` are allowed). Use only the standard library. There is no network, storage, clock or randomness: everything arrives as arguments.

## Shared types

- A **value** is a string, number or boolean.
- A **context** is `{ key: string, attributes?: { [name]: value } }`; `key` identifies the user.
- A **condition** is `{ attribute: string, operator: string, values: value[], negate?: boolean }`.
- A **rollout** is a list of `{ variation: string, weight: number }`.
- A **serve** is either `{ variation: string }` or `{ rollout: rollout }`.
- A **flag** is `{ key: string, enabled: boolean, variations: { [name]: any }, offVariation: string, rules: { id: string, conditions: condition[], serve: serve }[], fallthrough: serve }`.

## 1. `bucketOf(flagKey: string, contextKey: string): number`

Assigns a user to a stable bucket, an integer from 0 to 9999. Join the two strings as `flagKey + ":" + contextKey` and encode the result as UTF-8. Start with the unsigned 32-bit number 2166136261. For each byte in order, XOR the number with the byte, then multiply it by 16777619, keeping only the low 32 bits (unsigned). The bucket is the final number modulo 10000.

- `bucketOf("new-ui", "user-1")` → `7765`
- `bucketOf("search", "user-1")` → `2592`

## 2. `matchesCondition(condition, context): boolean`

The attribute name `"key"` always means `context.key`; any other name is looked up in `context.attributes`. If the context lacks the attribute (including when there are no `attributes`), the result is `false`, whether or not `negate` is set.

Otherwise the condition matches if the attribute's value satisfies the operator against **at least one** entry of `values` (so an empty list matches nothing). `negate: true` then inverts that outcome. A pair of types the operator does not accept simply does not satisfy it (and is therefore inverted by `negate` like any other non-match).

| operator | satisfied when |
|---|---|
| `equals` | same type and same value |
| `contains`, `startsWith`, `endsWith` | both are strings and the attribute contains / starts with / ends with the entry (case-sensitive) |
| `lessThan`, `greaterThan` | both are numbers and the attribute is strictly less / greater than the entry |
| `versionAtLeast` | both are valid versions and the attribute is greater than or equal to the entry |

A valid version is a string of one to three groups of digits separated by dots (`"2"`, `"2.10"`, `"2.10.3"`). Missing groups count as 0, and groups are compared as numbers from left to right, so `"2.10"` is higher than `"2.9.5"`. Anything else (such as `"v1"`) is not a valid version.

- `matchesCondition({attribute: "plan", operator: "equals", values: ["free", "pro"]}, {key: "u", attributes: {plan: "pro"}})` → `true`
- `matchesCondition({attribute: "country", operator: "equals", values: ["CZ"], negate: true}, {key: "u"})` → `false`
- `matchesCondition({attribute: "age", operator: "contains", values: ["3"], negate: true}, {key: "u", attributes: {age: 30}})` → `true`

## 3. `pickVariation(rollout, bucket: number): string`

Weights are in hundredths of a percent. Each weight must be a non-negative integer and the weights must add up to exactly 10000. `bucket` must be an integer from 0 to 9999. Any violation throws a `RangeError`.

Entries take consecutive ranges of buckets in list order: the first gets buckets 0 up to (not including) its weight, the next one starts there, and so on. A weight of 0 gets no buckets. Return the name of the variation whose range holds `bucket`.

With `half = [{variation: "on", weight: 5000}, {variation: "off", weight: 5000}]`:

- `pickVariation(half, 4999)` → `"on"`
- `pickVariation(half, 5000)` → `"off"`

## 4. `evaluateFlag(flag, context): { value, variation, reason, ruleId? }`

1. If the flag is not enabled, serve `offVariation` with reason `"off"`.
2. Otherwise use the first rule, in order, whose conditions **all** match (a rule with no conditions matches everyone). Serve its `serve` with reason `"rule"` and `ruleId` set to its `id`.
3. If no rule matches, serve `fallthrough` with reason `"fallthrough"`.

A `{ variation }` serve names the variation directly. A `{ rollout }` serve picks it with `pickVariation`, using the bucket `bucketOf(flag.key, context.key)`.

`variation` is the chosen name and `value` is `flag.variations[name]`. The result has no `ruleId` property at all unless the reason is `"rule"`. If the chosen name is not in `flag.variations`, throw an `Error`.

With `flag = {key: "new-ui", enabled: true, variations: {on: true, off: false}, offVariation: "off", rules: [{id: "staff", conditions: [{attribute: "staff", operator: "equals", values: [true]}], serve: {variation: "on"}}], fallthrough: {rollout: half}}`:

- `evaluateFlag(flag, {key: "user-3"})` → `{value: true, variation: "on", reason: "fallthrough"}` (bucket 2527)
- `evaluateFlag(flag, {key: "user-1", attributes: {staff: true}})` → `{value: true, variation: "on", reason: "rule", ruleId: "staff"}`

## 5. `cacheStatus(fetchedAt: number | null, now: number, ttlMs: number, staleMs: number): "fresh" | "stale" | "expired"`

Says whether cached flags can be used. Times are in milliseconds. A negative `ttlMs` or `staleMs` throws a `RangeError`, whatever the other arguments are. If `fetchedAt` is `null` (nothing cached) the result is `"expired"`. Otherwise the age is `now - fetchedAt`, treated as 0 if negative. The result is `"fresh"` if age < `ttlMs`; else `"stale"` if age < `ttlMs + staleMs`; else `"expired"`.

- `cacheStatus(1000, 1999, 1000, 500)` → `"fresh"`
- `cacheStatus(1000, 2000, 1000, 500)` → `"stale"`

## 6. `applyUpdates(store, updates): { store, changed: string[] }`

Merges incoming changes into the cached flags. `store` is `{ [flagKey]: { version: number, flag: any } }`, and `updates` is a list of `{ key: string, version: number, flag: any }`. A `flag` of `null` means the flag was deleted.

Apply the updates in order. An update is accepted if its key is not yet in the store, or its version is strictly greater than the version stored at that moment; otherwise it is ignored. An accepted update stores `{ version, flag }` under the key. Deletions are kept as entries with `flag: null` (even for unknown keys), so that older updates arriving later are ignored.

Return the new store and leave the input store unmodified. `changed` lists, once each and sorted in ascending order, the keys that had at least one accepted update, except keys that had no live flag (absent, or `null`) both before the call and after it.

- `applyUpdates({b: {version: 1, flag: "B1"}}, [{key: "b", version: 3, flag: null}, {key: "b", version: 2, flag: "late"}])` → `{store: {b: {version: 3, flag: null}}, changed: ["b"]}`
- `applyUpdates({}, [{key: "d", version: 5, flag: null}])` → `{store: {d: {version: 5, flag: null}}, changed: []}`
