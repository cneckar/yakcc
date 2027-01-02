# Device fleet provisioning: core logic

Implement the core logic of a tool that registers devices, pushes configuration to them and monitors their health.

Create `src/index.ts` and export the seven functions below from it (other files under `src/` are allowed). Use only the TypeScript/JavaScript standard library. Everything is pure logic: no network, files, database, clock or randomness. The current time is always passed in.

The code is run directly by Node 22 with type stripping: use only erasable TypeScript syntax (no `enum`, `namespace` or constructor parameter properties) and include the `.ts` extension in relative imports.

## Common rules

- No function may modify its arguments.
- "Throws `X`" means throwing an `Error` whose `message` is exactly `X`.
- "Sorted" strings are in plain code-unit order (the default JavaScript sort), not locale order.
- A property described as absent must not be present at all (not even with the value `undefined`).

Shared types:

```ts
type ConfigValue = string | number | boolean | null | ConfigValue[] | { [key: string]: ConfigValue };
type Config = { [key: string]: ConfigValue };
type Status = "healthy" | "degraded" | "critical" | "offline" | "unknown";
```

In the sections below, "object" means a plain key/value object, not an array and not `null`.

## 1. `registerDevice(registry, input, now)`

```ts
type Device = { id: string; serial: string; model: string; tags: string[]; registeredAt: number };
registerDevice(registry: Device[], input: { serial: string; model: string; tags?: string[] }, now: number):
  { registry: Device[]; device: Device }
```

Registers a new device. Returns the new device and a new registry: the old entries in the same order, followed by the new device.

- **Serial:** trim surrounding whitespace. What remains must be 6 to 20 characters, only ASCII letters, digits and hyphens, and must not start or end with a hyphen. It is stored in upper case. Otherwise throws `INVALID_SERIAL`.
- **Model:** trimmed; must not be empty, otherwise throws `INVALID_MODEL`. Case is kept.
- **Tags:** optional, default empty. Each tag is trimmed and must then be 1 to 32 characters of ASCII letters, digits, `_` or `-`, otherwise throws `INVALID_TAG`. Tags are lower-cased, duplicates (after lower-casing) removed, and the result sorted.
- **Duplicates:** if the upper-cased serial equals the `serial` of a device already in the registry, throws `DUPLICATE_SERIAL`.
- When several things are wrong, the error reported is the first in this order: serial, model, tags, duplicate.
- `id` is `"dev-"` followed by the stored serial. `registeredAt` is `now`.

Example 1: `registerDevice([], { serial: "  ab-12345 ", model: " Sensor X ", tags: ["Lab", "edge", "lab"] }, 1000)` returns

```json
{
  "registry": [{ "id": "dev-AB-12345", "serial": "AB-12345", "model": "Sensor X", "tags": ["edge", "lab"], "registeredAt": 1000 }],
  "device": { "id": "dev-AB-12345", "serial": "AB-12345", "model": "Sensor X", "tags": ["edge", "lab"], "registeredAt": 1000 }
}
```

Example 2: calling it again on that registry with `{ serial: "Ab-12345", model: "Other" }` throws `DUPLICATE_SERIAL`.

## 2. `mergeConfig(layers)`

```ts
mergeConfig(layers: Config[]): Config
```

Builds a device's effective configuration from layers (for example global, group, device), applied left to right; later layers win.

- When the existing value and the new value for a key are both objects, they are merged key by key, by these same rules, at any depth.
- Otherwise the new value replaces the old one. Arrays are replaced as a whole, never merged.
- A `null` value for a key removes that key. A still later layer may set it again, and then nothing of the removed value comes back.
- The result never has an object key whose value is `null`, at any depth of nested objects, including keys that come from the first layer or from a newly added object. The contents of arrays are copied exactly as they are, `null`s included.
- An object that ends up with no keys stays as `{}`.
- An empty list of layers gives `{}`.
- The result shares no object or array with any input layer.

Example 1: `mergeConfig([{ net: { dns: "a", mtu: 1500 }, tags: [1, 2] }, { net: { dns: "b" }, tags: [3] }])` returns `{ net: { dns: "b", mtu: 1500 }, tags: [3] }`.

Example 2: `mergeConfig([{ a: 1, b: { c: 2 } }, { a: null, b: { c: null } }])` returns `{ b: {} }`.

## 3. `diffConfig(current, desired)`

```ts
type Change = { path: string; type: "add" | "remove" | "change"; before?: ConfigValue; after?: ConfigValue };
diffConfig(current: Config, desired: Config): Change[]
```

Lists what must change on a device to get from `current` to `desired`. Keys never contain `.`.

- `path` is the keys leading to the value, joined with `.`.
- A key only in `desired` is an `add` with `after` (`before` absent). A key only in `current` is a `remove` with `before` (`after` absent). An added or removed object is reported as one entry, not one per inner key.
- When a key is in both and both values are objects, compare them key by key.
- Otherwise, if the values differ, report one `change` with `before` and `after`. Arrays are compared as a whole: same length and equal elements in the same order. Objects inside arrays are equal if they have the same keys with equal values, in any key order.
- `null` is an ordinary value here: it does not mean removal.
- The result is sorted by `path`. Identical configurations give `[]`.

Example 1: `diffConfig({ a: 1, n: { x: 1 } }, { a: 2, n: { x: 1, y: true } })` returns

```json
[{ "path": "a", "type": "change", "before": 1, "after": 2 }, { "path": "n.y", "type": "add", "after": true }]
```

Example 2: `diffConfig({ old: { k: 1 }, list: [1, 2] }, { list: [2, 1] })` returns

```json
[{ "path": "list", "type": "change", "before": [1, 2], "after": [2, 1] }, { "path": "old", "type": "remove", "before": { "k": 1 } }]
```

## 4. `renderTemplate(template, vars)`

```ts
renderTemplate(template: string, vars: Config): string
```

Fills placeholders in a configuration file template.

- A placeholder is `{{`, optional spaces, a name, optional spaces, optionally `|` followed by a default (any characters except `{` and `}`), then `}}`.
- A name is one or more segments joined by `.`, each made of ASCII letters, digits or `_`. `a.b` means key `b` inside the object at key `a`. Only an object's own keys count.
- A string, number or boolean value is inserted as `String(value)`. An empty string, `0` and `false` are real values.
- If the value is absent, `null`, an object or an array, the default is used, with surrounding spaces removed. The default may be empty.
- If any placeholder has no usable value and no default, throws `MISSING_VARIABLE: ` followed by the names of all such placeholders, each listed once, in order of first appearance, joined with `, `.
- Text that does not form a placeholder is left unchanged. Inserted text is not scanned again.

Example 1: `renderTemplate("host={{ net.host }}:{{net.port|80}}", { net: { host: "gw" } })` returns `"host=gw:80"`.

Example 2: `renderTemplate("{{b}} {{a.c}} {{b}}", {})` throws `MISSING_VARIABLE: b, a.c`.

## 5. `evaluateHealth(report, now, options?)`

```ts
type Report = { lastSeen: number | null; cpuPercent?: number; memoryPercent?: number; temperatureC?: number };
evaluateHealth(report: Report, now: number, options?: { staleAfterMs?: number; offlineAfterMs?: number }):
  { status: Status; reasons: string[] }
```

- If `lastSeen` is `null` the device has never reported: status `unknown`, no reasons.
- The age of the report is `now - lastSeen` in milliseconds (a negative age counts as 0).
- `offlineAfterMs` defaults to 300000 and `staleAfterMs` to 60000; each can be overridden on its own.
- If the age is strictly greater than `offlineAfterMs`: status `offline`, reasons `["offline"]`, and metrics are ignored.
- Otherwise these checks apply (thresholds are inclusive for metrics). An absent metric is skipped.

| reason | degraded when | critical when |
|---|---|---|
| `stale` | age strictly greater than `staleAfterMs` | never |
| `cpu` | `cpuPercent` >= 80 | >= 95 |
| `memory` | `memoryPercent` >= 85 | >= 95 |
| `temperature` | `temperatureC` >= 70 | >= 85 |

The status is the worst level triggered (`critical`, then `degraded`), or `healthy` if none. `reasons` lists every triggered check once, in the order of the table, whatever its level.

Example 1: `evaluateHealth({ lastSeen: 0, cpuPercent: 80, temperatureC: 90 }, 1000)` returns `{ status: "critical", reasons: ["cpu", "temperature"] }`.

Example 2: `evaluateHealth({ lastSeen: 0, cpuPercent: 99 }, 300001)` returns `{ status: "offline", reasons: ["offline"] }`.

## 6. `summarizeFleet(devices)`

```ts
summarizeFleet(devices: { id: string; status: Status }[]): {
  total: number;
  counts: Record<Status, number>;
  availability: number | null;
  attention: string[];
}
```

- `counts` always has all five statuses, with 0 where there are none.
- `availability` is the percentage of devices that are `healthy`, `degraded` or `critical`, among all devices that are not `unknown`, rounded to one decimal place (halves round up). It is `null` if there are no devices other than `unknown` ones.
- `attention` lists the ids of `critical` devices first, then `offline`, then `degraded`; ids are sorted within each group.

Example 1: `summarizeFleet([{ id: "c", status: "degraded" }, { id: "b", status: "offline" }, { id: "a", status: "healthy" }, { id: "d", status: "unknown" }])` returns

```json
{ "total": 4, "counts": { "healthy": 1, "degraded": 1, "critical": 0, "offline": 1, "unknown": 1 }, "availability": 66.7, "attention": ["b", "c"] }
```

Example 2: `summarizeFleet([])` returns

```json
{ "total": 0, "counts": { "healthy": 0, "degraded": 0, "critical": 0, "offline": 0, "unknown": 0 }, "availability": null, "attention": [] }
```

## 7. `planRollout(devices, options)`

```ts
planRollout(
  devices: { id: string; version: string; status: Status }[],
  options: { targetVersion: string; canaryCount: number; batchSize: number }
): { waves: string[][]; skipped: { id: string; reason: "up-to-date" | "unavailable" | "unhealthy" }[] }
```

Plans the order in which devices receive a firmware update.

- `canaryCount` must be an integer >= 0 and `batchSize` an integer >= 1, otherwise throws `INVALID_OPTIONS`.
- Versions have the form `MAJOR.MINOR.PATCH`, each part one or more ASCII digits, and are compared numerically part by part. If the target or any device's version (including devices that would be skipped) has another form, throws `INVALID_VERSION`. `INVALID_OPTIONS` takes precedence.
- A device is skipped for the first reason that applies: `up-to-date` (version equal to or newer than the target), `unavailable` (status `offline` or `unknown`), `unhealthy` (status `critical`). `skipped` is sorted by id.
- The remaining devices are ordered: `healthy` before `degraded`; within that, older version first; within that, by id.
- The first wave holds the first `canaryCount` of them (no canary wave if it is 0). The rest are split in order into waves of `batchSize`; the last may be smaller. There are never empty waves.

Example 1: with `targetVersion: "2.0.0"`, `canaryCount: 1`, `batchSize: 2` and devices
`a` (1.10.0, healthy), `b` (1.9.0, healthy), `c` (1.0.0, degraded), `d` (2.0.0, offline), `e` (1.0.0, critical), it returns

```json
{ "waves": [["b"], ["a", "c"]], "skipped": [{ "id": "d", "reason": "up-to-date" }, { "id": "e", "reason": "unhealthy" }] }
```

Example 2: with `targetVersion: "1.0.1"`, `canaryCount: 0`, `batchSize: 5` and devices `x` (1.0.0, unknown), `y` (1.0.0, healthy), it returns

```json
{ "waves": [["y"]], "skipped": [{ "id": "x", "reason": "unavailable" }] }
```
