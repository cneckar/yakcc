# Sensor telemetry agent: topics, scheduling, reporting and commands

Implement the core logic of a telemetry agent that runs on a single-board computer, reads sensors and talks MQTT. Everything here is pure: values go in, values come out. No I/O, clock or randomness. Use TypeScript and only the standard library.

Create `src/index.ts` and export the seven functions below from it (you may add other files under `src/`). Times are in milliseconds. Functions must not modify their arguments. Where a function is said to "throw", it throws an `Error` (the message is up to you). Only the error cases listed need handling; otherwise assume arguments have the stated types.

## 1. `buildTopic(template: string, vars: Record<string, string>): string`

Builds a publish topic from a template such as `site/{site}/{sensor}/state`. A placeholder is `{name}`, where `name` is one or more ASCII letters, digits or underscores. A template level (the text between `/` characters) may contain any number of placeholders mixed with literal text. Each placeholder is replaced by `vars[name]`; inserted values are never expanded again. Unused entries in `vars` are ignored. Empty levels (leading, trailing or doubled `/`) are kept as they are.

Throws if:
- the template is the empty string;
- the template has a `{` or `}` that is not part of a well-formed placeholder;
- a placeholder's name is not an own property of `vars`;
- a value used by a placeholder is empty or contains `/`, `+`, `#` or the NUL character;
- the literal text of the template contains `+` or `#`.

Examples:
- `buildTopic("site/{site}/{sensor}/state", {site: "barn", sensor: "t1"})` → `"site/barn/t1/state"`
- `buildTopic("/dev-{id}_{n}", {id: "a", n: "2", extra: "x"})` → `"/dev-a_2"`

## 2. `topicMatches(filter: string, topic: string): boolean`

MQTT subscription matching, level by level (split on `/`), case-sensitive.
- `+` matches exactly one level, including an empty one.
- `#` matches any number of remaining levels, including none, so `a/#` matches `a`.
- A topic beginning with `$` is not matched by a filter whose first level is `+` or `#`.

Throws if the filter is empty, if `+` or `#` shares a level with other characters, or if `#` is not the last level. Throws if the topic is empty or contains `+` or `#`.

Examples:
- `topicMatches("cmd/+/set", "cmd/t1/set")` → `true`
- `topicMatches("cmd/+", "cmd/t1/set")` → `false`

## 3. `dueSensors(sensors: {id: string; intervalMs: number}[], lastReadAt: Record<string, number>, now: number): string[]`

Returns the ids of the sensors that should be read now. A sensor counts as never read if its id is not an own property of `lastReadAt`, or if its last read time is greater than `now` (the clock jumped backwards). A never-read sensor is due. Any other sensor is due when `now - last >= intervalMs`.

Order: never-read sensors first, then the others by lateness (`now - last - intervalMs`), largest first. Ties (including among never-read sensors) are ordered by id, ascending, by plain string comparison (not locale-aware).

Throws if any `intervalMs` is not a finite number greater than 0, or if two sensors share an id.

Examples:
- `dueSensors([{id: "a", intervalMs: 100}, {id: "b", intervalMs: 100}, {id: "c", intervalMs: 100}], {a: 900, b: 700, c: 950}, 1000)` → `["b", "a"]`
- `dueSensors([{id: "a", intervalMs: 10}, {id: "z", intervalMs: 10}], {a: 0}, 50)` → `["z", "a"]`

## 4. `applyDeadband(state, reading, rule)`

Report-by-exception: decides whether a reading is worth publishing.

- `state`: `{value: number | null; sentAt: number} | null`, describing the last **published** reading (`null` if nothing has been published).
- `reading`: `{value: number | null; at: number}`.
- `rule`: `{absolute: number; percent: number; maxSilenceMs: number}`.

Returns `{publish: boolean; reason: "first" | "fault" | "recovered" | "change" | "heartbeat" | "unchanged"; state: {value: number | null; sentAt: number}}`.

A reading value of `null` means the sensor failed; `NaN` and `±Infinity` are treated exactly like `null` (and stored as `null`). The first matching rule wins:
1. `state` is `null`: `"first"`.
2. The reading is `null` and the stored value is not: `"fault"`.
3. The stored value is `null` and the reading is not: `"recovered"`.
4. Both are numbers and `|reading - stored|` is strictly greater than the threshold, which is the larger of `absolute` and `percent` % of `|stored|`: `"change"`.
5. `reading.at - state.sentAt >= maxSilenceMs`: `"heartbeat"`.
6. Otherwise `"unchanged"`.

Every reason except `"unchanged"` publishes, and the returned state is `{value: <reading value>, sentAt: reading.at}`. For `"unchanged"`, `publish` is `false` and the returned state has the same contents as the input state.

Throws if `absolute` or `percent` is negative, or `maxSilenceMs` is not greater than 0.

Examples:
- `applyDeadband(null, {value: 20, at: 5}, {absolute: 1, percent: 0, maxSilenceMs: 1000})` → `{publish: true, reason: "first", state: {value: 20, sentAt: 5}}`
- `applyDeadband({value: 200, sentAt: 0}, {value: 215, at: 10}, {absolute: 1, percent: 10, maxSilenceMs: 1000})` → `{publish: false, reason: "unchanged", state: {value: 200, sentAt: 0}}`

## 5. `nextHealth(state, ok, limits)`

Tracks a sensor's health across read attempts.

- `state`: `{status: "ok" | "degraded" | "offline"; failures: number; successes: number}`, where the counters are consecutive failures and successes.
- `ok`: `boolean`, whether the latest read succeeded.
- `limits`: `{degradedAfter: number; offlineAfter: number; recoverAfter: number}`.

Returns `{state: <new state>, changed: boolean}`; `changed` says whether `status` differs from the input.

On failure: `failures` goes up by 1 and `successes` becomes 0. If `failures >= offlineAfter` the status becomes `"offline"`; otherwise, if `failures >= degradedAfter` and the status is `"ok"`, it becomes `"degraded"`; otherwise it is unchanged (a failure never improves the status).

On success: `successes` goes up by 1 and `failures` becomes 0. If the status is not `"ok"` and `successes >= recoverAfter`, it becomes `"ok"` (directly, even from `"offline"`); otherwise it is unchanged.

Throws if any limit is not an integer of at least 1, or if `offlineAfter <= degradedAfter`.

Examples, with limits `{degradedAfter: 2, offlineAfter: 4, recoverAfter: 2}`:
- `nextHealth({status: "ok", failures: 1, successes: 0}, false, limits)` → `{state: {status: "degraded", failures: 2, successes: 0}, changed: true}`
- `nextHealth({status: "offline", failures: 7, successes: 0}, true, limits)` → `{state: {status: "offline", failures: 0, successes: 1}, changed: false}`

## 6. `parseCommand(payload: string)`

Parses a command received over MQTT. It never throws. It returns `{ok: true, command}` or `{ok: false, error}`, where `error` is the first of these that applies:
- `"bad_json"`: the payload is not valid JSON;
- `"not_object"`: the JSON is not an object (arrays and `null` are not objects);
- `"unknown_cmd"`: `cmd` is missing or is not exactly one of the names below;
- `"bad_field"`: a field of that command is missing or invalid.

| `cmd` | fields |
|---|---|
| `"set_interval"` | `sensor`: non-empty string, required. `intervalMs`: integer from 1000 to 3600000 inclusive, required. |
| `"read_now"` | `sensor`: non-empty string, optional. If absent, `command` has no `sensor` key. |
| `"reboot"` | `delayS`: integer from 0 to 300 inclusive, optional. `command` always has `delayS`, 0 if absent. |

Values are not converted (`"5000"` is not an integer), and an optional field that is present but invalid (including `null`) is `"bad_field"`. `command` contains only `cmd` and the fields listed for it; other fields are dropped.

Examples:
- `parseCommand('{"cmd":"set_interval","sensor":"t1","intervalMs":5000,"x":1}')` → `{ok: true, command: {cmd: "set_interval", sensor: "t1", intervalMs: 5000}}`
- `parseCommand('[1]')` → `{ok: false, error: "not_object"}`

## 7. `packBatches(readings: {sensor: string; at: number; value: number}[], maxBytes: number): {batches: string[]; dropped: number[]}`

Packs readings into MQTT payloads no larger than `maxBytes`. Each batch is compact JSON (as `JSON.stringify` produces) of an array of objects with the keys `s` (sensor), `t` (at) and `v` (value), in that order. Size is the length of the batch string in **UTF-8 bytes**, and it may equal `maxBytes`.

Readings stay in input order. Each is added to the current batch if it still fits; otherwise that batch is closed and a new one is started with it. A reading too large to fit even in a batch on its own is skipped: its input index is added to `dropped`, and the current batch stays open for later readings. There are never empty batches. Values are finite numbers.

Throws if `maxBytes` is not an integer greater than 0.

Examples:
- `packBatches([{sensor: "a", at: 1, value: 2}, {sensor: "b", at: 2, value: 3}], 100)` → `{batches: ['[{"s":"a","t":1,"v":2},{"s":"b","t":2,"v":3}]'], dropped: []}`
- `packBatches([{sensor: "a", at: 1, value: 2}, {sensor: "b", at: 2, value: 3}], 25)` → `{batches: ['[{"s":"a","t":1,"v":2}]', '[{"s":"b","t":2,"v":3}]'], dropped: []}`
