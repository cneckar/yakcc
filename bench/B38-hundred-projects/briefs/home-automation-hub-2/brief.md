# Home automation controller: signal and command logic

Write this in TypeScript. Create `src/index.ts` and export the six functions below from it (you may add other files under `src/`). Use only the standard library. Everything is pure logic: no I/O, no clock, no randomness. All times are integer milliseconds passed in as arguments.
## 1. Topic matching

`topicMatches(filter: string, topic: string): boolean`

Devices publish on topics made of levels separated by `/`; subscriptions use filters. Levels may be empty (`a//b` has three levels). Comparison is case-sensitive.

- A filter level that is exactly `+` matches exactly one topic level, including an empty one.
- A filter level that is exactly `#` must be the last level. It matches all remaining topic levels, including none (`a/#` matches `a`, `a/b` and `a/b/c`). The filter `#` matches every valid topic.
- Any other filter level must equal the topic level exactly.
- Without `#`, filter and topic must have the same number of levels.

Throw an `Error`, whether or not the rest would match, if the filter is the empty string, has `#` anywhere but as the whole last level, or has a level that contains `+` or `#` together with other characters; or if the topic is the empty string or contains `+` or `#`.

Examples:
- `topicMatches("home/+/temp", "home/kitchen/temp")` → `true`
- `topicMatches("home/+", "home/kitchen/temp")` → `false`

## 2. Debouncing a noisy sensor

`debounce(events: { at: number; value: string }[], holdMs: number, now: number): { at: number; value: string }[]`

Returns the confirmed state changes of a sensor, oldest first.

- Events may arrive in any order; process them by `at`. If several have the same `at`, only the one latest in the input counts and the others are ignored entirely.
- Events with `at > now` are ignored.
- A run starts at the first event with a given value and continues through repeats of that value (repeats do not restart the timer). It ends at the next event with a different value.
- A run is confirmed if it lasts at least `holdMs`: the next different value arrives at or after `start + holdMs`, or there is none and `start + holdMs <= now`.
- A confirmed run produces `{ at: start + holdMs, value }`, unless its value equals that of the previously confirmed run. The first confirmed run always produces an entry. Unconfirmed runs have no effect on what was previously confirmed.
- Throw a `RangeError` if `holdMs` is negative or not finite.

Examples:
- `debounce([{at:0,value:"off"},{at:1000,value:"on"},{at:1200,value:"off"},{at:5000,value:"on"}], 500, 6000)` → `[{at:500,value:"off"},{at:5500,value:"on"}]`
- `debounce([{at:0,value:"open"},{at:100,value:"open"}], 300, 300)` → `[{at:300,value:"open"}]`

## 3. Thermostat hysteresis

`hysteresis(readings: number[], options: { low: number; high: number; mode: "heat" | "cool"; initial: boolean }): boolean[]`

Returns, for each reading in order, whether the appliance is on after that reading. The state before the first reading is `initial`.

- `"heat"`: turns on when the reading is strictly below `low`, off when strictly above `high`.
- `"cool"`: turns on when the reading is strictly above `high`, off when strictly below `low`.
- Otherwise (including readings equal to `low` or `high`) the state is unchanged.
- A reading that is not a finite number (`NaN`, `Infinity`, `-Infinity`) leaves the state unchanged.
- Throw a `RangeError` if `low > high`. `low === high` is allowed.

Examples:
- `hysteresis([20, 18, 20, 23, 20], {low:19, high:22, mode:"heat", initial:false})` → `[false, true, true, false, false]`
- `hysteresis([25, 27, 25, 23], {low:24, high:26, mode:"cool", initial:false})` → `[false, true, true, false]`

## 4. Command arbitration

`arbitrate(requests: { device: string; attribute: string; value: string | number | boolean | null; priority: number; at: number; expiresAt?: number }[], now: number): { device: string; attribute: string; value: string | number | boolean }[]`

Several rules may ask for different values of the same device attribute. Return the winning value for each device and attribute pair.

- Requests with `at > now` are ignored completely.
- A request with `expiresAt` is no longer active once `now >= expiresAt`.
- A request with value `null` is a release. It permanently cancels every earlier request with the same device, attribute and priority. "Earlier" means a smaller `at`, or the same `at` and an earlier position in the input. A release never wins, its `expiresAt` is ignored, and requests made after it are unaffected.
- Among the remaining active requests for a pair, the highest `priority` wins; on equal priority the larger `at`; on equal `at` the one later in the input.
- Values such as `false`, `0` and `""` are ordinary values.
- Pairs with no winner are omitted. Each result has exactly the keys `device`, `attribute`, `value`. Sort by `device`, then by `attribute`, in plain code-unit order (so `"Z"` comes before `"a"`).

Examples:
- `arbitrate([{device:"lamp",attribute:"on",value:true,priority:1,at:10},{device:"lamp",attribute:"on",value:false,priority:5,at:5,expiresAt:100}], 50)` → `[{device:"lamp",attribute:"on",value:false}]`
- The same requests with `now` = `100` → `[{device:"lamp",attribute:"on",value:true}]`

## 5. Dimmer ramp

`rampSteps(from: number, to: number, durationMs: number, intervalMs: number): { offsetMs: number; value: number }[]`

Plans the commands for a linear transition from level `from` to level `to`.

- Candidate offsets are `intervalMs`, `2 * intervalMs`, and so on while less than `durationMs`, followed by `durationMs` itself (listed once).
- The value at an offset is `from + (to - from) * offset / durationMs`, rounded to the nearest integer; exact halves round toward positive infinity. A zero value is `0`, never `-0`.
- Skip a step whose value equals the value of the last step kept (before any step is kept, compare with `from`).
- If `durationMs` is `0`, the result is `[{ offsetMs: 0, value: to }]`, or `[]` when `from === to`.
- Throw a `RangeError` if `from` or `to` is not an integer, `durationMs` is not a non-negative integer, or `intervalMs` is not a positive integer.

Examples:
- `rampSteps(0, 100, 1000, 300)` → `[{offsetMs:300,value:30},{offsetMs:600,value:60},{offsetMs:900,value:90},{offsetMs:1000,value:100}]`
- `rampSteps(0, 2, 400, 100)` → `[{offsetMs:100,value:1},{offsetMs:300,value:2}]`

## 6. Energy usage

`energyUsage(samples: { at: number; watts: number }[], from: number, to: number, maxGapMs?: number): number`

Returns the energy in watt-hours used in the window from `from` to `to`, unrounded.

- Samples may be in any order. If several have the same `at`, the one latest in the input counts.
- Each sample's power holds from its `at` until the next sample's `at`; the last one holds indefinitely.
- If `maxGapMs` is given, a sample holds for at most `maxGapMs` after its `at`; the power is then zero until the next sample.
- Only the part inside the window counts. A sample from before `from` can contribute to it. Time before the first sample counts as zero.
- Negative watts (export) are allowed and subtract.
- 1 watt-hour is 1 watt for 3,600,000 ms.
- Throw a `RangeError` if `to < from`. If `to === from`, return `0`.

Examples:
- `energyUsage([{at:0,watts:100},{at:3600000,watts:200}], 0, 7200000)` → `300`
- `energyUsage([{at:0,watts:100}], 1800000, 7200000, 3600000)` → `50`
