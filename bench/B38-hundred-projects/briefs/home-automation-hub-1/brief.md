# Home automation controller: core rules and scheduling logic

Create `src/index.ts` (you may add other files under `src/`), exporting the seven functions below. Use only the TypeScript/JavaScript standard library. The code must run directly under Node 22 type stripping, so use only erasable TypeScript syntax (no `enum`, `namespace` or constructor parameter properties).

All functions are pure: they never mutate their arguments, and they read no clock, network or files. Returned objects are plain objects and arrays containing exactly the fields described.

## Shared types

```ts
type Value = string | number | boolean;              // numbers are always finite
type States = Record<string, Record<string, Value>>; // deviceId -> attribute -> value
type Change = { deviceId: string; attribute: string; from: Value | null; to: Value | null };
type Update = { deviceId: string; attributes: Record<string, Value | null> };
type Command = { deviceId: string; attribute: string; value: Value };
type Proposed = Command & { priority: number; ruleId: string };
```

Values are always compared strictly: `1`, `"1"` and `true` are all different.

A time string is exactly `HH:MM`, two digits each, from `00:00` to `23:59`. Anything else (`"7:00"`, `"24:00"`, `"12:60"`) is invalid.

## 1. `applyUpdate(states: States, update: Update): { states: States; changes: Change[] }`

Merges a device report into the known states. Attributes not mentioned keep their values. A `null` removes the attribute. An unknown device is added; the returned states always contain the updated device, even if it ends up with no attributes.

`changes` lists only attributes whose value actually differs afterwards, sorted by attribute name in ascending code-unit order. `from` is `null` for a newly added attribute and `to` is `null` for a removed one. Reporting the current value, or removing an absent attribute, is not a change.

Examples:
- `applyUpdate({ lamp: { on: false, level: 10 } }, { deviceId: "lamp", attributes: { on: true, level: 10 } })` returns `{ states: { lamp: { on: true, level: 10 } }, changes: [{ deviceId: "lamp", attribute: "on", from: false, to: true }] }`
- `applyUpdate({}, { deviceId: "s", attributes: { t: 5, h: 40, x: null } })` returns `{ states: { s: { t: 5, h: 40 } }, changes: [{ deviceId: "s", attribute: "h", from: null, to: 40 }, { deviceId: "s", attribute: "t", from: null, to: 5 }] }`

## 2. `evaluateCondition(condition: Condition, states: States, minuteOfDay: number): boolean`

```ts
type Condition =
  | { type: "compare"; deviceId: string; attribute: string; op: "eq" | "neq" | "gt" | "gte" | "lt" | "lte"; value: Value }
  | { type: "all"; conditions: Condition[] }
  | { type: "any"; conditions: Condition[] }
  | { type: "not"; condition: Condition }
  | { type: "timeWindow"; start: string; end: string };
```

- `compare` puts the device's current value on the left and `value` on the right. If the device or attribute is missing, the result is `false` for every operator, including `neq`. `gt`, `gte`, `lt` and `lte` are `false` unless both sides are numbers.
- `all` is true when every child is true (true when empty). `any` is true when at least one child is true (false when empty). `not` negates its child.
- `timeWindow` is true when `minuteOfDay` (minutes since midnight) is at or after `start` and before `end`. If `start` is later than `end`, the window wraps past midnight. If they are equal, the window covers the whole day.

Errors: throw `RangeError` if `minuteOfDay` is not an integer from 0 to 1439 (whatever the condition), or if an evaluated `timeWindow` has an invalid time string. (Whether a window that did not need evaluating is checked is up to you.)

Examples:
- `evaluateCondition({ type: "compare", deviceId: "s", attribute: "t", op: "gte", value: 20 }, { s: { t: 20 } }, 0)` returns `true`
- `evaluateCondition({ type: "timeWindow", start: "22:00", end: "06:00" }, {}, 360)` returns `false` (06:00 is the excluded end)

## 3. `matchesTrigger(trigger: Trigger, change: Change): boolean`

```ts
type Trigger = { deviceId: string; attribute: string; from?: Value; to?: Value; above?: number; below?: number };
```

The trigger matches when `deviceId` and `attribute` equal those of the change, and every optional field that is present holds:
- `from` / `to`: the change's `from` / `to` equals it.
- `above`: the value has just crossed upwards: the new value is a number greater than `above`, and the old value was either not a number (including `null`) or was less than or equal to `above`.
- `below`: likewise downwards: the new value is a number less than `below`, and the old value was either not a number or was greater than or equal to `below`.

Examples:
- `matchesTrigger({ deviceId: "s", attribute: "t", above: 25 }, { deviceId: "s", attribute: "t", from: 25, to: 26 })` returns `true`
- `matchesTrigger({ deviceId: "s", attribute: "t", above: 25 }, { deviceId: "s", attribute: "t", from: 26, to: 27 })` returns `false`

## 4. `nextRunTime(schedule: { time: string; days?: number[] }, afterMs: number): number`

Returns the first instant **strictly after** `afterMs` (Unix milliseconds) at which the schedule fires. Everything is in UTC. The schedule fires at `time`, with zero seconds and milliseconds, on each weekday listed in `days` (0 = Sunday … 6 = Saturday). Omitting `days` means every day. Repeated entries are allowed.

Errors: throw `RangeError` for an invalid time string, an empty `days` array, or any day that is not an integer from 0 to 6.

Examples (instants are written with `Date.parse` for readability; the function takes and returns numbers; 2027-01-02 is a Saturday):
- `nextRunTime({ time: "07:30" }, Date.parse("2027-01-02T07:30:00Z"))` returns `Date.parse("2027-01-03T07:30:00Z")`
- `nextRunTime({ time: "18:00", days: [1] }, Date.parse("2027-01-02T12:00:00Z"))` returns `Date.parse("2027-01-04T18:00:00Z")`

## 5. `validateCommand(capabilities: Record<string, Capability>, command: Command): Result`

```ts
type Capability = { type: "boolean" | "number" | "enum"; readOnly?: boolean; min?: number; max?: number; step?: number; values?: string[] };
type Result =
  | { ok: true; command: Command }
  | { ok: false; error: "unknown_attribute" | "read_only" | "wrong_type" | "not_allowed" | "out_of_range" };
```

`capabilities` describes the target device, keyed by attribute name. Check in this order and report the first failure:
1. `unknown_attribute`: no capability for the attribute.
2. `read_only`: `readOnly` is true.
3. `wrong_type`: `boolean` needs a boolean, `number` a number, `enum` a string. Nothing is converted.
4. `not_allowed`: an enum value not listed in `values` (case-sensitive).
5. `out_of_range`: a number below `min` or above `max`. Both bounds are inclusive and each is optional.

On success, return the command. A number with a `step` (always positive) is first snapped to the nearest `min + k * step` for integer `k` (use 0 in place of a missing `min`), with exact halves going upwards. If the snapped value exceeds `max`, use one step lower. Finally round the snapped value to 6 decimal places. The range check applies to the value as given, before snapping.

Examples:
- `validateCommand({ target: { type: "number", min: 16, max: 30, step: 0.5 } }, { deviceId: "th", attribute: "target", value: 21.25 })` returns `{ ok: true, command: { deviceId: "th", attribute: "target", value: 21.5 } }`
- `validateCommand({ mode: { type: "enum", values: ["heat", "cool"] } }, { deviceId: "th", attribute: "mode", value: "dry" })` returns `{ ok: false, error: "not_allowed" }`

## 6. `resolveCommands(commands: Proposed[], states: States): Proposed[]`

Settles conflicts between commands. For each (deviceId, attribute) pair only one command wins: the one with the highest `priority`, and among equals the one latest in the list. Then any winner whose value already equals the current state is dropped (a losing command never takes its place). The results are ordered by where each pair **first** appeared in the input.

Examples (writing `cmd(d, a, v, p, r)` for `{ deviceId: d, attribute: a, value: v, priority: p, ruleId: r }`):
- `resolveCommands([cmd("l","on",true,1,"a"), cmd("f","on",true,0,"b"), cmd("l","on",false,1,"c")], {})` returns `[cmd("l","on",false,1,"c"), cmd("f","on",true,0,"b")]`
- `resolveCommands([cmd("l","on",true,5,"a"), cmd("l","on",false,1,"b")], { l: { on: true } })` returns `[]`

## 7. `runRules(rules: Rule[], states: States, update: Update, context: { now: number; lastFired: Record<string, number> }): { states: States; commands: Proposed[]; fired: string[]; lastFired: Record<string, number> }`

```ts
type Rule = {
  id: string;                 // unique
  enabled?: boolean;          // default true
  priority?: number;          // default 0
  trigger: Trigger;
  condition?: Condition;      // default: always true
  cooldownMs?: number;        // default 0
  actions: Command[];
};
```

The update is applied first, as in `applyUpdate`. A rule fires when all of these hold:
- it is enabled;
- at least one resulting change matches its trigger;
- its condition is true against the **updated** states, with the minute of day taken from `now` (Unix milliseconds, UTC, seconds discarded);
- it is not cooling down: it is blocked if `lastFired` has its id and `now - lastFired[id]` is less than `cooldownMs`.

A rule fires at most once per call. `fired` holds the ids of fired rules in the order of `rules`. Their actions, taken in rule order and then action order, each gain the rule's `priority` and `ruleId`, and are settled as in `resolveCommands` against the updated states. Actions are not validated, and commands are not applied to the returned `states` (which reflect only the update). Rules do not trigger one another within a call.

The returned `lastFired` is the input map with each fired rule's id set to `now`, even if all of that rule's commands were dropped. Other entries are kept.

Examples, with `rules = [{ id: "r1", trigger: { deviceId: "m", attribute: "motion", to: true }, cooldownMs: 1000, actions: [{ deviceId: "l", attribute: "on", value: true }] }]` and `update = { deviceId: "m", attributes: { motion: true } }`:
- `runRules(rules, {}, update, { now: 5000, lastFired: {} })` returns `{ states: { m: { motion: true } }, commands: [{ deviceId: "l", attribute: "on", value: true, priority: 0, ruleId: "r1" }], fired: ["r1"], lastFired: { r1: 5000 } }`
- `runRules(rules, {}, update, { now: 5000, lastFired: { r1: 4500 } })` returns `{ states: { m: { motion: true } }, commands: [], fired: [], lastFired: { r1: 4500 } }`
