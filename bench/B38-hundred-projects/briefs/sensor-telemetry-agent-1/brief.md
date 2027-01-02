# Core logic for a sensor telemetry agent

Implement the pure logic of an agent that reads sensors on a single-board computer, buffers the readings and publishes them over MQTT. Create the file `src/index.ts` (TypeScript) and export the seven functions below from it. Use only the standard library. There is no hardware, network, file or clock access: everything a function needs is passed in.

The code is run directly by Node's built-in TypeScript type stripping, so use only erasable syntax (no `enum`, `namespace` or constructor parameter properties). If you split the code into several files, relative imports must include the `.ts` extension.

## Shared type

```
Reading = { sensorId: string, timestamp: number, value: number }
```

`timestamp` is a non-negative integer number of milliseconds. `value` is a number that may be `NaN` or infinite (a failed sensor read) unless a section says otherwise.

No function may modify its arguments. No function rounds its numeric results unless its section says so.

## 1. `calibrate(raw, calibration)`

- `raw: number`, `calibration: { scale: number, offset: number, min: number, max: number }`. The four calibration fields are finite, and the arithmetic never overflows.
- Returns `{ value: number | null, quality: "ok" | "out_of_range" | "invalid" }`.
- If `min > max`, throw a `RangeError` (whatever `raw` is). `min === max` is allowed.
- If `raw` is `NaN` or infinite, return `{ value: null, quality: "invalid" }`.
- Otherwise `value = raw * scale + offset`. `quality` is `"ok"` when `min <= value <= max` (both bounds included), else `"out_of_range"`. An out-of-range value is returned as computed, not clamped.

Examples:
- `calibrate(100, { scale: 0.5, offset: -10, min: 0, max: 50 })` → `{ value: 40, quality: "ok" }`
- `calibrate(200, { scale: 0.5, offset: -10, min: 0, max: 50 })` → `{ value: 90, quality: "out_of_range" }`

## 2. `aggregate(readings, windowMs)`

Summarises readings per sensor in fixed time windows.

- `readings: Reading[]`, in any order. `windowMs: number` must be a positive integer, else throw a `RangeError`.
- A reading belongs to the window starting at the largest multiple of `windowMs` that is `<= timestamp`. A reading exactly on a multiple starts that window.
- Returns an array of `{ sensorId, start, count, min, max, mean, last }`, one for each combination of sensor and window that has at least one finite value. `start` is the window's start time.
- Readings with a non-finite value are ignored completely.
- `count` is the number of readings used and `mean` is their arithmetic mean. `last` is the value of the reading with the greatest timestamp in the window; if several share that timestamp, the one appearing latest in the input wins.
- The result is sorted by `start` ascending, then by `sensorId` ascending in plain string comparison order (the order of `<`, so `"B"` comes before `"a"`).
- Empty input gives `[]`.

Examples:
- `aggregate([{sensorId:"t",timestamp:100,value:2},{sensorId:"t",timestamp:900,value:4},{sensorId:"t",timestamp:1000,value:8}], 1000)` → `[{sensorId:"t",start:0,count:2,min:2,max:4,mean:3,last:4},{sensorId:"t",start:1000,count:1,min:8,max:8,mean:8,last:8}]`
- `aggregate([{sensorId:"b",timestamp:5,value:1},{sensorId:"a",timestamp:7,value:NaN},{sensorId:"a",timestamp:6,value:-1}], 10)` → `[{sensorId:"a",start:0,count:1,min:-1,max:-1,mean:-1,last:-1},{sensorId:"b",start:0,count:1,min:1,max:1,mean:1,last:1}]`

## 3. `applyDeadband(readings, options)`

Report-by-exception: keeps only the readings worth publishing.

- `readings: Reading[]`, already in time order for each sensor. `options: { threshold: number, maxSilenceMs: number }`.
- `threshold` must be finite and `>= 0`. `maxSilenceMs` must be `> 0`; `Infinity` is allowed. Otherwise (including `NaN` for either) throw a `RangeError`.
- Returns the readings to publish, in input order. Each sensor is treated independently.
- A sensor's first finite reading is published. A later finite reading is published if `|value - lastPublishedValue| > threshold` (strictly greater), or if `timestamp - lastPublishedTimestamp >= maxSilenceMs`. Both comparisons are against the sensor's last **published** reading, not the last one seen.
- Readings with a non-finite value are never published and have no effect on later decisions.

Examples (all for sensor `"t"`, written as `(timestamp, value)`; the result contains the corresponding reading objects):
- `threshold: 1, maxSilenceMs: 10000`, input `(0,20), (1,20.5), (2,21), (3,21.5)` → `(0,20), (3,21.5)`
- `threshold: 5, maxSilenceMs: 100`, input `(0,20), (50,20), (100,20), (150,20), (200,20)` → `(0,20), (100,20), (200,20)`

## 4. `enqueue(buffer, items, capacity)`

Adds items to a bounded offline buffer, discarding the oldest on overflow.

- `buffer: T[]` (oldest first), `items: T[]` (new items, oldest first), `capacity: number`, which must be a non-negative integer, else throw a `RangeError`.
- Returns `{ buffer: T[], dropped: number }`. Take `buffer` followed by `items`; the new buffer is the last `capacity` elements of that (all of them if there are no more than `capacity`), and `dropped` is how many were discarded. This also applies if the incoming `buffer` is already longer than `capacity`.

Examples:
- `enqueue([1,2,3], [4,5], 4)` → `{ buffer: [2,3,4,5], dropped: 1 }`
- `enqueue(["a"], ["b"], 5)` → `{ buffer: ["a","b"], dropped: 0 }`

## 5. `buildBatches(readings, maxBytes)`

Packs readings into MQTT payloads of limited size.

- `readings: Reading[]`, all values finite. `maxBytes: number` must be a positive integer, else throw a `RangeError`.
- Returns `{ payloads: string[], rejected: Reading[] }`.
- Each payload is compact JSON (as `JSON.stringify` produces, with no added whitespace) of a non-empty array of objects with exactly the keys `id`, `t`, `v`, in that order, holding `sensorId`, `timestamp` and `value`. Any other properties on a reading are left out.
- The size of a payload is its length in **UTF-8 bytes**, including brackets and commas, and must be `<= maxBytes`.
- Readings are packed in input order, greedily: each one goes into the current payload if it still fits, otherwise the current payload is finished and a new one is started with it.
- A reading that would exceed `maxBytes` even in a payload on its own is put in `rejected` (in input order). It is skipped without finishing the current payload.
- Empty input gives `{ payloads: [], rejected: [] }`.

Examples:
- `buildBatches([{sensorId:"a",timestamp:1,value:2},{sensorId:"a",timestamp:2,value:3}], 100)` → `{ payloads: ['[{"id":"a","t":1,"v":2},{"id":"a","t":2,"v":3}]'], rejected: [] }`
- The same two readings with `maxBytes` 30 → `{ payloads: ['[{"id":"a","t":1,"v":2}]', '[{"id":"a","t":2,"v":3}]'], rejected: [] }`

## 6. `buildTopic(prefix, deviceId, sensorId)`

- All three are strings; returns the MQTT topic string.
- `prefix` may have several levels separated by `/`. Empty levels (from leading, trailing or repeated slashes) are removed. The prefix may be empty or consist only of slashes, in which case it contributes nothing.
- The topic is the remaining prefix levels, then `deviceId`, then `sensorId`, joined with `/`.
- Throw an `Error` if `deviceId` or `sensorId` is empty or contains `/`, or if any of the three contains `+`, `#` or the NUL character (`\u0000`). Nothing else is changed or rejected (spaces are kept as they are).

Examples:
- `buildTopic("site/line1", "pi-7", "temp")` → `"site/line1/pi-7/temp"`
- `buildTopic("/site//line1/", "pi-7", "temp")` → `"site/line1/pi-7/temp"`

## 7. `backoffDelay(attempt, options, random)`

Delay in milliseconds before a reconnection attempt.

- `attempt: number` (1 for the first retry), `options: { baseMs: number, maxMs: number, jitter: number }`, `random: number` (a random sample supplied by the caller).
- Throw a `RangeError` unless all of these hold: `attempt` is an integer `>= 1`; `baseMs > 0`; `maxMs >= baseMs`; `0 <= jitter <= 1`; `0 <= random < 1`.
- Let `d = min(maxMs, baseMs * 2^(attempt - 1))`. Return `d * (1 - jitter * random)` rounded down to an integer. Very large attempt numbers therefore give the capped delay.

Examples:
- `backoffDelay(3, { baseMs: 1000, maxMs: 60000, jitter: 0 }, 0.9)` → `4000`
- `backoffDelay(10, { baseMs: 1000, maxMs: 30000, jitter: 0.5 }, 0.5)` → `22500`
