# Device fleet provisioning: rollout and monitoring core

Implement the six functions below in TypeScript, exported from `src/index.ts` (the file you must create; you may add other files under `src/`). Use only the language's standard library. All functions are pure: they use no network, files, clock or randomness, and they do not modify their arguments.

"Throws" means throwing an `Error` (or a subclass). Error messages are not specified. Inputs always have the declared TypeScript types; only the invalid values described below need to be rejected.

## 1. `compareVersions(a: string, b: string): -1 | 0 | 1`

Compares two firmware versions. Returns `-1` if `a` is older than `b`, `1` if newer, `0` if equal.

A valid version is `MAJOR.MINOR.PATCH`, optionally preceded by a lowercase `v` and optionally followed by `-` and a pre-release tag.

- `MAJOR`, `MINOR` and `PATCH` are non-negative integers without leading zeros (`0` itself is fine). They will not exceed `Number.MAX_SAFE_INTEGER`.
- The pre-release tag is one or more identifiers separated by `.`. Each identifier is a non-empty run of ASCII letters, digits and `-`. An identifier made only of digits is *numeric* and must not have leading zeros.
- Anything else (surrounding spaces, missing parts, `+build` suffixes, and so on) is invalid. If either argument is invalid, throw.

Ordering:
- Compare major, then minor, then patch, numerically. The leading `v` is ignored.
- With equal numbers, a version with a pre-release tag is older than one without.
- Two pre-release tags are compared identifier by identifier from the left. Two numeric identifiers compare numerically; two non-numeric ones compare by ASCII code order; a numeric identifier is older than a non-numeric one. If all shared identifiers are equal, the tag with fewer identifiers is older.

Examples:
- `compareVersions("1.9.0", "1.10.0")` → `-1`
- `compareVersions("v2.0.0", "2.0.0-rc.1")` → `1`

## 2. `matchesSelector(labels: Record<string, string>, selector: string): boolean`

Decides whether a device with the given labels is targeted by a selector. A selector is a comma-separated list of requirements, **all** of which must hold. A selector that is empty or only whitespace matches every device.

Each requirement has one of four forms:

| Form | Holds when |
|---|---|
| `key=value` | the device has label `key` and its value is exactly `value` |
| `key!=value` | the device lacks label `key`, or its value differs from `value` |
| `key` | the device has label `key` (with any value, including the empty string) |
| `!key` | the device lacks label `key` |

- Whitespace is allowed around each requirement, around `=` and `!=`, and between `!` and the key. It is ignored.
- A key is one or more of ASCII letters, digits, `_`, `.`, `-`, `/`. A value is one or more of ASCII letters, digits, `_`, `.`, `-`.
- Matching is case-sensitive. Only the object's own properties count as labels.
- A malformed requirement (including an empty one, as in a trailing comma, or `key==value`) makes the function throw. The whole selector is validated, so it throws even if an earlier requirement already fails to hold.

Examples:
- `matchesSelector({ site: "berlin", role: "sensor" }, "site=berlin, role!=gateway")` → `true`
- `matchesSelector({ site: "berlin" }, "site,!site")` → `false`

## 3. `planRollout(deviceIds: string[], percentages: number[]): string[][]`

Splits devices into rollout stages. `percentages` are **cumulative** targets: `[10, 50, 100]` means 10% of devices after stage 1, 50% after stage 2, all after stage 3.

- First remove duplicate ids, keeping the first occurrence and otherwise the original order. Let `n` be the number of remaining ids.
- After stage `i`, the number of devices covered so far is `n × percentages[i] / 100`, rounded up.
- Return one array per percentage, holding only the devices newly added in that stage, taken in order. A stage that adds nothing is an empty array (it is not dropped).
- `percentages` must be non-empty integers, each from 1 to 100, strictly increasing, ending in 100. Otherwise throw, even if there are no devices.

Examples:
- `planRollout(["a","b","c","d","e"], [10, 50, 100])` → `[["a"], ["b","c"], ["d","e"]]`
- `planRollout(["a","b","a"], [50, 60, 100])` → `[["a"], ["b"], []]`

## 4. `diffConfig(current: ConfigObject, desired: ConfigObject): Change[]`

```
type ConfigValue = null | boolean | number | string | ConfigValue[] | ConfigObject
type ConfigObject = { [key: string]: ConfigValue }
type Change =
  | { path: string; op: "add"; after: ConfigValue }
  | { path: string; op: "remove"; before: ConfigValue }
  | { path: string; op: "change"; before: ConfigValue; after: ConfigValue }
```

Lists what must change to turn `current` into `desired`. Export the three types as well.

- A key only in `desired` is an `add`; a key only in `current` is a `remove`. A key set to `null` is present, not absent.
- When a key holds an object (not an array, not `null`) on both sides, compare their contents recursively; the object itself produces no entry.
- Otherwise, if the two values differ, emit one `change` with the whole old and new values. This includes an object replaced by a non-object and the reverse.
- Arrays are compared as whole values: same length and deeply equal elements in the same order. Object key order never matters, including inside arrays.
- An added or removed object is a single entry carrying the whole object, even if it is empty.
- `path` is the keys from the top joined with `.`. Keys never contain `.`.
- Each entry has only the properties shown for its `op` (an `add` has no `before` property at all).
- Entries are sorted by the full `path` string using plain string comparison (UTF-16 code unit order, not locale order).

Examples:
- `diffConfig({ net: { ssid: "a", mtu: 1500 } }, { net: { ssid: "b", mtu: 1500 }, debug: true })` → `[{ path: "debug", op: "add", after: true }, { path: "net.ssid", op: "change", before: "a", after: "b" }]`
- `diffConfig({ ntp: ["x","y"], led: null }, { ntp: ["y","x"] })` → `[{ path: "led", op: "remove", before: null }, { path: "ntp", op: "change", before: ["x","y"], after: ["y","x"] }]`

## 5. `isInMaintenanceWindow(epochMs: number, window: MaintenanceWindow): boolean`

```
type MaintenanceWindow = {
  days: number[]            // 0 = Sunday ... 6 = Saturday
  start: string             // "HH:MM"
  end: string               // "HH:MM"
  utcOffsetMinutes: number  // local time = UTC + this
}
```

Tells whether the instant `epochMs` (milliseconds since 1970-01-01T00:00:00Z) falls in the device's weekly maintenance window. Days and times are in the local time given by the fixed offset (there is no daylight saving). Export the type as well.

- A window opens at `start` on each listed day. The start instant is inside the window; the end instant is not.
- If `end` is later than `start`, it closes the same day.
- If `end` is earlier than `start`, it closes at `end` on the following day. The listed days are the days on which windows **open**.
- If `end` equals `start`, the window lasts exactly 24 hours.
- An empty `days` list means never. Duplicate days are harmless.
- Throw if `start` or `end` is not exactly two digits, a colon and two digits with hour 00–23 and minute 00–59; if any day is not an integer from 0 to 6; or if `utcOffsetMinutes` is not an integer from -720 to 840. Validation happens even when `days` is empty.

Examples (2024-01-01 was a Monday):
- `isInMaintenanceWindow(Date.UTC(2024,0,1,23,30), { days: [1], start: "22:00", end: "02:00", utcOffsetMinutes: 0 })` → `true`
- `isInMaintenanceWindow(Date.UTC(2024,0,1,23,30), { days: [1], start: "22:00", end: "23:00", utcOffsetMinutes: 60 })` → `false` (local time is Tuesday 00:30)

## 6. `evaluateAlert(samples: Sample[], rule: AlertRule): AlertResult`

```
type Sample = { at: number; value: number }
type AlertRule = { threshold: number; clearBelow: number; raiseAfter: number; clearAfter: number }
type AlertResult = { state: "ok" | "alerting"; events: { type: "raised" | "cleared"; at: number }[] }
```

Replays a device's health readings (for example temperature) and reports when an alert was raised and cleared, without flapping. Export the types as well.

- Process samples in ascending `at` order; the input may be unordered. Samples with equal `at` keep their input order.
- The state starts as `"ok"`.
- While `ok`: when `raiseAfter` **consecutive** samples have `value >= threshold`, the state becomes `alerting` and a `raised` event is recorded with the `at` of the last of those samples.
- While `alerting`: when `clearAfter` **consecutive** samples have `value < clearBelow`, the state becomes `ok` and a `cleared` event is recorded with the `at` of the last of those samples.
- A sample that does not meet the current condition resets the count to zero. Counting also starts from zero after each state change.
- Return the final state and all events in order. No samples gives `{ state: "ok", events: [] }`.
- Throw if `clearBelow > threshold`, or if `raiseAfter` or `clearAfter` is not a positive integer.

Examples, with `rule = { threshold: 80, clearBelow: 70, raiseAfter: 2, clearAfter: 2 }`:
- `evaluateAlert([{at:1,value:85},{at:2,value:80},{at:3,value:75}], rule)` → `{ state: "alerting", events: [{ type: "raised", at: 2 }] }`
- `evaluateAlert([{at:4,value:60},{at:1,value:90},{at:3,value:65},{at:2,value:90}], rule)` → `{ state: "ok", events: [{ type: "raised", at: 2 }, { type: "cleared", at: 4 }] }`
