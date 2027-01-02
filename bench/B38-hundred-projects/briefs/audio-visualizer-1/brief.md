# Audio-reactive visualizer: core logic

Implement the logic below in TypeScript in `src/index.ts`, exporting the eight functions. Use only the standard library. Everything is pure: no function may modify its arguments, and results depend only on the arguments. The file must run directly under Node 22's built-in type stripping, so use only erasable TypeScript syntax (no `enum`, `namespace` or parameter properties).

"Throws `RangeError`" means the function throws an instance of `RangeError`. Only the errors described here are required. Numeric results need to be accurate to within 1e-9.

## 1. `magnitudeSpectrum(samples: readonly number[]): number[]`

Turns one frame of `N` audio samples into its amplitude spectrum.

- `N` must be a power of two and at least 2, otherwise throw `RangeError`.
- First multiply sample `n` (counting from 0) by the periodic Hann window `0.5 - 0.5·cos(2πn/N)`.
- Then take the discrete Fourier transform of the windowed frame and return the magnitudes of bins `0` to `N/2` inclusive (`N/2 + 1` numbers).
- Scale the magnitudes by the sum `S` of the window values: bin `0` and bin `N/2` are `|X|/S`; every other bin is `2·|X|/S`.

Examples:
- `magnitudeSpectrum([1,1,1,1,1,1,1,1])` → `[1, 1, 0, 0, 0]`
- `magnitudeSpectrum([1,0,-1,0,1,0,-1,0])` → `[0, 0.5, 1, 0.5, 0]`

## 2. `bandLevels(magnitudes: readonly number[], sampleRate: number, edges: readonly number[]): number[]`

Groups a spectrum into frequency bands (bass, mids, and so on).

- `magnitudes` holds `M` bins covering 0 Hz to half the sample rate, so bin `i` is at `i · sampleRate / (2·(M−1))` Hz.
- `edges` are band boundaries in Hz; the result has `edges.length − 1` numbers.
- Band `j` contains the bins with frequency `f` where `edges[j] <= f < edges[j+1]`. The last band also includes a bin exactly at the last edge.
- A band's level is the root mean square of its magnitudes, or `0` if it contains no bins.
- Throw `RangeError` if `M < 2`, if `sampleRate <= 0`, if there are fewer than 2 edges, if any edge is negative, or if the edges are not strictly increasing.

Examples (`M = 5`, sample rate 8000, so bins are at 0, 1000, 2000, 3000, 4000 Hz):
- `bandLevels([1,3,4,2,2], 8000, [0,1000,3000,4000])` → `[1, Math.sqrt(12.5), 2]` (bins `{0}`, `{1,2}`, `{3,4}`)
- `bandLevels([1,3,4,2,2], 8000, [100,200,1000])` → `[0, 3]`

## 3. `normalizeLevel(amplitude: number, floorDb: number): number`

Maps a linear amplitude to a 0–1 drawing value on a decibel scale.

- The level in decibels is `20·log10(amplitude)`.
- `floorDb` maps to `0`, 0 dB maps to `1`, linearly in between; results are clamped to `[0, 1]`.
- An amplitude that is zero, negative or `NaN` gives `0`.
- `floorDb` must be a finite number below 0, otherwise throw `RangeError`.

Examples:
- `normalizeLevel(0.1, -40)` → `0.5`
- `normalizeLevel(2, -60)` → `1`
- `normalizeLevel(0.001, -40)` → `0`

## 4. `smoothLevels(previous: readonly number[], current: readonly number[], dt: number, attack: number, release: number): number[]`

Smooths band levels between animation frames so bars rise and fall at different speeds. `dt`, `attack` and `release` are in seconds.

- Throw `RangeError` if `dt`, `attack` or `release` is negative (this applies on the first frame too).
- If `previous` is empty (the first frame), return a copy of `current`.
- Otherwise the two arrays must have the same length, or throw `RangeError`.
- For each element, the time constant `tau` is `attack` if the current value is greater than the previous one, else `release`. The result is `current + (previous − current)·exp(−dt/tau)`.
- If `dt` is `0`, each result is the previous value (even if `tau` is `0`). Otherwise, if `tau` is `0`, the result is the current value.

Examples:
- `smoothLevels([0, 1], [1, 0], 0.1, 0, 0.1)` → `[1, Math.exp(-1)]`
- `smoothLevels([], [0.2, 0.4], 0.1, 1, 1)` → `[0.2, 0.4]`

## 5. `detectBeats(energies: readonly number[], options: { historySize: number; sensitivity: number; minEnergy: number; refractory: number }): number[]`

Given one energy value per frame, returns the indices of the beat frames in ascending order.

Frame `i` is a beat only if all of these hold:
- there are at least `historySize` frames before it (`i >= historySize`);
- `energies[i] >= minEnergy`;
- `energies[i]` is strictly greater than `sensitivity` times the mean of the `historySize` frames immediately before it (all frames count toward the history, including earlier beats);
- at least `refractory` frames lie strictly between it and the previous beat, if there is one (`i − lastBeat > refractory`).

Throw `RangeError` unless `historySize` is an integer of at least 1 and `refractory` is an integer of at least 0.

Examples:
- `detectBeats([1,1,5,1,1,6], { historySize: 2, sensitivity: 1.5, minEnergy: 0, refractory: 0 })` → `[2, 5]`
- `detectBeats([1,1,5,20,1], { historySize: 2, sensitivity: 1.5, minEnergy: 0, refractory: 1 })` → `[2]`

## 6. `estimateTempo(beatTimes: readonly number[], minBpm: number, maxBpm: number): number | null`

Estimates beats per minute from beat timestamps in seconds.

- Throw `RangeError` unless `minBpm > 0` and `maxBpm >= 2·minBpm`. This is checked however many beats there are.
- With fewer than 2 beats, return `null`.
- The timestamps must be strictly increasing, otherwise throw `RangeError`.
- Take the intervals between consecutive beats and find their median (for an even count, the mean of the two middle values). The raw tempo is `60 / median`.
- While the tempo is below `minBpm`, double it; while it is above `maxBpm`, halve it. A tempo equal to either limit is kept.
- Return the result rounded to one decimal place.

Examples:
- `estimateTempo([0, 0.5, 1, 1.5, 3.5], 70, 180)` → `120`
- `estimateTempo([0, 1.3], 70, 180)` → `92.3` (about 46.15, doubled)

## 7. `stepParticles(particles, dt: number, options): Particle[]`

Advances a particle system by `dt` seconds.

- A particle is `{ x, y, vx, vy, life }`, all numbers; `life` is the remaining seconds.
- `options` is `{ gravity: { x: number; y: number }; drag: number; width: number; height: number; restitution: number }`.
- Throw `RangeError` if `dt` is negative.
- Each particle's new life is `life − dt`. Particles whose new life is `<= 0` are removed; survivors keep their order.
- Velocity is updated first, on each axis: `v = (v + gravity·dt) · max(0, 1 − drag·dt)`. Then position: `p = p + v·dt`, using the new velocity.
- Walls are at `0` and `width` on x, and `0` and `height` on y. If a position is strictly beyond a wall, mirror it back across that wall (`−p` for the wall at 0, `2·width − x` or `2·height − y` for the far wall) and set that velocity component to `−v · restitution`. Mirror at most once per axis per step, then clamp the position into the box.

Examples (with `o = { gravity: {x:0, y:10}, drag: 0, width: 100, height: 100, restitution: 0.5 }`):
- `stepParticles([{x:10,y:10,vx:4,vy:0,life:2}, {x:0,y:0,vx:0,vy:0,life:0.5}], 0.5, o)` → `[{x:12, y:12.5, vx:4, vy:5, life:1.5}]`
- `stepParticles([{x:98,y:50,vx:10,vy:-5,life:3}], 0.5, o)` → `[{x:97, y:50, vx:-5, vy:0, life:2.5}]`

## 8. `sampleGradient(stops: readonly { at: number; color: string }[], t: number): string`

Picks a colour from a gradient.

- Colours are `#rrggbb` strings, upper or lower case. The result is always lower-case `#rrggbb`.
- Throw `RangeError` if `stops` is empty or any colour is not in that form (three-digit shorthand is not accepted).
- Stops may be given in any order; order them by `at`, keeping the given order for equal positions.
- If `t` is less than the first position, return the first colour; if greater than the last, return the last colour.
- If `t` equals the position of one or more stops, return the colour of the last of them in order (so duplicate positions make a hard edge).
- Otherwise interpolate each red, green and blue channel linearly between the neighbouring stops and round to the nearest integer (halves round up).

Examples:
- `sampleGradient([{at:0,color:"#000000"},{at:1,color:"#FFFFFF"}], 0.5)` → `"#808080"`
- `sampleGradient([{at:1,color:"#0000ff"},{at:0,color:"#FF0000"}], -2)` → `"#ff0000"`
