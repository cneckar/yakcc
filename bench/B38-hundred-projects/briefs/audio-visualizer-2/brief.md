# Audio-reactive visualizer: scope, meters, tempo and particle core

Implement the pure logic below in TypeScript. Create `src/index.ts` (you may add other files under `src/`) and export the seven functions from `src/index.ts`. Use only the standard library. Nothing here reads a clock, uses randomness or touches audio or graphics APIs: values go in and values come out.

General rules: no function may modify its arguments. Unless a rule says otherwise, inputs are finite numbers of the documented kind and need no validation. "Throws `RangeError`" means an instance of `RangeError` (any message). Fractional results need only be accurate to within 1e-9.

## 1. Waveform columns

`waveformColumns(samples: number[], columns: number): { min: number; max: number }[]`

Reduces a buffer of samples to one min/max pair per screen column. Throws `RangeError` if `columns` is not a positive integer. The result always has exactly `columns` entries. With `n` samples, column `i` (from 0) covers indices from `floor(i * n / columns)` up to, but not including, `floor((i + 1) * n / columns)`. If that range is empty (possible when there are fewer samples than columns), the column uses the single sample at index `floor(i * n / columns)`. If `samples` is empty, every column is `{ min: 0, max: 0 }`.

- `waveformColumns([0, 1, -1, 0.5, 0.2], 2)` → `[{min:0,max:1}, {min:-1,max:0.5}]`
- `waveformColumns([0.3, -0.3], 4)` → `[{min:0.3,max:0.3}, {min:0.3,max:0.3}, {min:-0.3,max:-0.3}, {min:-0.3,max:-0.3}]`

## 2. Oscilloscope trigger

`findTrigger(samples: number[], level: number, hysteresis: number): number`

Finds where to start drawing so that a periodic wave stands still. Throws `RangeError` if `hysteresis` is negative. The trigger starts disarmed. A sample strictly below `level - hysteresis` arms it, and it then stays armed. The result is the index of the first sample at or above `level` that comes after the arming sample. Return `-1` if there is none (including for an empty buffer). So a buffer that begins above `level` does not trigger at index 0.

- `findTrigger([0.5, -0.5, -0.1, 0.2, 0.6], 0, 0.2)` → `3`
- `findTrigger([-0.1, 0.1, -0.3, 0.1], 0, 0.2)` → `3` (`-0.1` is not low enough to arm)

## 3. Automatic gain

`autoGain(levels: number[], decay: number, floor: number): number[]`

Normalizes a sequence of loudness values (one per frame) against a decaying running peak. Throws `RangeError` unless `0 < decay <= 1` and `floor > 0`. The reference starts at `floor`. For each level in order (a negative level counts as 0): the new reference is the largest of the level, the previous reference times `decay`, and `floor`; the output for that frame is the level divided by the new reference. The output has the same length as the input.

- `autoGain([2, 1, 4], 0.5, 1)` → `[1, 1, 1]`
- `autoGain([4, 1, 1], 0.5, 0.5)` → `[1, 0.5, 1]`

## 4. Peak-hold markers

`updatePeaks(state: { value: number; hold: number }[], levels: number[], dt: number, holdTime: number, fallRate: number): { value: number; hold: number }[]`

Advances the little peak markers above spectrum bars by `dt` seconds. `hold` is the seconds left before a marker starts falling; `fallRate` is in units per second. Throws `RangeError` if `dt` is negative. The result has one entry per element of `levels`. A band with no entry in `state` is treated as `{ value: 0, hold: 0 }`; extra `state` entries are dropped. For each band:

- If the level is greater than or equal to the marker's value, the result is `{ value: level, hold: holdTime }`.
- Otherwise let `remaining = hold - dt`. If `remaining >= 0`, the value is unchanged and `hold` becomes `remaining`.
- Otherwise the marker falls only for the part of `dt` left after the hold ran out (`-remaining` seconds). It never falls below the current level, and `hold` becomes 0.

Examples:

- `updatePeaks([], [0.5, 0], 0.1, 1, 2)` → `[{value:0.5,hold:1}, {value:0,hold:1}]`
- `updatePeaks([{value:1,hold:0.25}], [0.2], 0.5, 1, 2)` → `[{value:0.5,hold:0}]`

## 5. Tempo estimate

`estimateTempo(onsets: number[], minBpm: number, maxBpm: number): number | null`

Estimates tempo from beat onset times in seconds, given in the order detected. Throws `RangeError` unless `minBpm > 0` and `maxBpm >= 2 * minBpm`. Take the difference (later entry minus earlier entry) between each pair of consecutive entries, ignoring differences that are zero or negative. Convert each to BPM (`60 / difference`), then double it while it is below `minBpm`, or halve it while it is above `maxBpm` (the limits themselves are in range). The result is the median of these values (for an even count, the mean of the middle two), rounded to one decimal place with `Math.round`. Return `null` if there are no usable differences.

- `estimateTempo([0, 0.5, 1.0, 1.5], 70, 180)` → `120`
- `estimateTempo([0, 2, 2.4], 70, 180)` → `135` (30 BPM folds to 120; 150 stays)

## 6. Colour gradient

`sampleGradient(stops: { at: number; color: string }[], t: number): string`

Picks a colour from a gradient. Each colour is `#` followed by exactly six hex digits, in either case. Throws `RangeError` if `stops` is empty or any colour is not in that form. Stops may be given in any order; order them by `at`, keeping input order among equal positions. If `t` is less than the first position, use the first colour. Otherwise take the last stop (in that order) whose `at` is `<= t`. If it is the final stop, use its colour; if not, interpolate linearly between it and the next stop, separately for red, green and blue, rounding each channel with `Math.round`. The result is always `#rrggbb` in lower case.

- `sampleGradient([{at:0,color:"#000000"},{at:1,color:"#FF8000"}], 0.5)` → `"#804000"`
- `sampleGradient([{at:1,color:"#0000FF"},{at:0,color:"#FF0000"}], -3)` → `"#ff0000"`

## 7. Particle step

`stepParticles(particles: Particle[], dt: number, options: { gravity: number; drag: number }): Particle[]`

where `Particle` is `{ x: number; y: number; vx: number; vy: number; age: number; life: number }`.

Advances particles by `dt` seconds. Throws `RangeError` if `dt` is negative. Each particle's age increases by `dt`; a particle whose new age is greater than or equal to its `life` is removed. Survivors keep their relative order. For each survivor, in this order: add `gravity * dt` to `vy`; multiply both `vx` and `vy` by `max(0, 1 - drag * dt)`; then move `x` and `y` by the new velocity times `dt`. `life` is unchanged.

- `stepParticles([{x:0,y:0,vx:10,vy:0,age:0,life:2}], 0.5, {gravity:4,drag:0})` → `[{x:5,y:1,vx:10,vy:2,age:0.5,life:2}]`
- `stepParticles([{x:0,y:0,vx:8,vy:0,age:0,life:1},{x:1,y:1,vx:0,vy:0,age:0.5,life:1}], 0.5, {gravity:0,drag:1})` → `[{x:2,y:0,vx:4,vy:0,age:0.5,life:1}]`
