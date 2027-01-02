# LED light controller: link, timing, input, power and settings core

Create `src/index.ts` (other files under `src/` are allowed) and export the functions below. Use only the TypeScript/JavaScript standard library.

All logic is pure: values go in, values come out. No function may modify its arguments. Bytes are integers 0–255. A colour is a tuple `[r, g, b]` of integers 0–255. You may assume arguments have the stated types and ranges unless an error is described.

**Millisecond clock.** Timestamps come from an unsigned 32-bit counter (0 to 4294967295) that wraps to 0. Wherever "elapsed time from A to B" is mentioned, it means `(B - A)` modulo 2^32, always non-negative. So the elapsed time from 4294967290 to 4 is 10.

## 1. `extractFrames(bytes: readonly number[])`

Returns `{ frames: { command: number; payload: number[] }[]; rest: number[]; errors: number }`.

Decodes remote commands from a serial receive buffer. A frame is: start byte `0xAA`, length `LEN`, command `CMD`, `LEN` payload bytes, checksum. The checksum is the XOR of `LEN`, `CMD` and all payload bytes. `LEN` may be 0 to 16.

Scan from the beginning:
- Bytes outside a frame that are not `0xAA` are silently discarded.
- At a `0xAA`, if the following `LEN` byte is present and greater than 16, count one error at once (even if nothing else has arrived), discard only that `0xAA`, and continue scanning at the next byte.
- If the frame is not yet complete, stop: `rest` is everything from that `0xAA` to the end. Do not look for other frames inside it.
- If the frame is complete but the checksum is wrong, count one error, discard only that `0xAA`, and continue scanning at the next byte (so a real frame starting inside the bad one is still found).
- If the frame is valid, add it to `frames` and continue after its checksum. A `0xAA` inside a valid frame has no special meaning.

`rest` is empty when no incomplete frame remains.

Examples:
- `extractFrames([0xAA, 1, 2, 5, 6])` → `{ frames: [{ command: 2, payload: [5] }], rest: [], errors: 0 }`
- `extractFrames([0, 0xAA, 0, 7, 7, 0xAA, 2])` → `{ frames: [{ command: 7, payload: [] }], rest: [0xAA, 2], errors: 0 }`

## 2. `advanceTimer(lastMs: number, nowMs: number, intervalMs: number, maxSteps: number)`

Returns `{ steps: number; lastMs: number }`: how many animation steps are due, and the new reference time.

Let `due` be the number of whole intervals in the elapsed time from `lastMs` to `nowMs`.
- If `due <= maxSteps`: `steps` is `due`, and the new `lastMs` is the old one plus `due * intervalMs`, modulo 2^32 (the leftover fraction of an interval is kept).
- If `due > maxSteps`: `steps` is `maxSteps`, and the new `lastMs` is `nowMs` (the backlog is dropped).

Throws `RangeError` if `intervalMs` or `maxSteps` is not a positive integer.

Examples:
- `advanceTimer(1000, 1250, 100, 5)` → `{ steps: 2, lastMs: 1200 }`
- `advanceTimer(0, 1050, 100, 3)` → `{ steps: 3, lastMs: 1050 }`

## 3. `debounce(state, raw: boolean, nowMs: number, settleMs: number)`

`state` is `{ stable: boolean; candidate: boolean; sinceMs: number }` (`true` means pressed). Returns `{ state, edge }`, where `state` is the new state of the same shape and `edge` is `"press"`, `"release"` or `null`.

Processes one sample of a bouncing button, in this order:
1. If `raw` differs from `candidate`, set `candidate` to `raw` and `sinceMs` to `nowMs`. Otherwise both stay as they are.
2. Then, if `candidate` differs from `stable` and the elapsed time from `sinceMs` to `nowMs` is at least `settleMs`, set `stable` to `candidate`. The edge is `"press"` if `stable` became `true`, `"release"` if it became `false`.

In all other cases the edge is `null`. With `settleMs` 0, a change takes effect on the same sample.

Throws `RangeError` if `settleMs` is not a non-negative integer.

Examples:
- `debounce({ stable: false, candidate: false, sinceMs: 0 }, true, 100, 20)` → `{ state: { stable: false, candidate: true, sinceMs: 100 }, edge: null }`
- `debounce({ stable: false, candidate: true, sinceMs: 100 }, true, 120, 20)` → `{ state: { stable: true, candidate: true, sinceMs: 100 }, edge: "press" }`

## 4. `limitPower(pixels: readonly [number, number, number][], budgetMa: number)`

Returns `{ pixels: [number, number, number][]; estimatedMa: number }`: the frame dimmed if needed to fit the power supply.

Each pixel draws 1 mA when idle, plus `20 * value / 255` mA for each of its three channels. The idle current cannot be reduced.

- If the estimated total is at most `budgetMa`, the colours are unchanged.
- Otherwise every channel of every pixel is multiplied by the same factor, `(budgetMa - idle total) / (colour total)`, and rounded down. Here "colour total" is the current in mA drawn by all channels, without idle current. An exact whole-number result must not be lost to floating-point error.
- If the frame does not fit and `budgetMa` is less than or equal to the idle total, every channel becomes 0.

`estimatedMa` is the estimated total current of the **returned** pixels, rounded up to a whole mA. It can exceed the budget only because of idle current. An empty strip gives 0.

Throws `RangeError` if `budgetMa` is not a non-negative integer.

Examples:
- `limitPower([[255, 255, 255]], 500)` → `{ pixels: [[255, 255, 255]], estimatedMa: 61 }`
- `limitPower([[255, 255, 255]], 31)` → `{ pixels: [[127, 127, 127]], estimatedMa: 31 }`

## 5. `fadeColor(from, to, startMs: number, durationMs: number, nowMs: number)`

`from` and `to` are colours. Returns the colour `[r, g, b]` of a linear fade at `nowMs`.

Let `elapsed` be the elapsed time from `startMs` to `nowMs`.
- If `elapsed` is 2147483648 (2^31) or more, the fade has not started yet: return `from`.
- Otherwise, if `elapsed >= durationMs` (including `durationMs` 0): return `to`.
- Otherwise each channel is `from` plus the offset `(to - from) * elapsed / durationMs`, with the offset truncated toward zero before it is added.

Throws `RangeError` if `durationMs` is not a non-negative integer.

Examples:
- `fadeColor([0, 100, 200], [255, 0, 200], 1000, 1000, 1500)` → `[127, 50, 200]`
- `fadeColor([10, 20, 30], [20, 30, 40], 5000, 100, 4999)` → `[10, 20, 30]`

## 6. `encodeSettings(settings)` and `decodeSettings(bytes: readonly number[])`

Settings are `{ brightness: number; pattern: number; speed: number; on: boolean }`, with `brightness` 0–255, `pattern` 0–15 and `speed` 1–1000, all integers.

`encodeSettings` returns the 7-byte non-volatile memory record:

| Index | Content |
|---|---|
| 0 | `0x4C` |
| 1 | version, `1` |
| 2 | brightness |
| 3 | bit 7: `on`; bits 4–6: zero; bits 0–3: pattern |
| 4 | speed, low byte |
| 5 | speed, high byte |
| 6 | sum of bytes 0–5, modulo 256 |

It throws `RangeError` if any number is out of range or not an integer.

`decodeSettings` returns `{ ok: boolean; settings }` and never throws. It reads the first 7 bytes and ignores any after them. The record is invalid if there are fewer than 7 bytes, the first byte or version is wrong, the checksum is wrong, any of bits 4–6 of byte 3 is set, or the speed is outside 1–1000. For a valid record, `ok` is `true`. For an invalid one, `ok` is `false` and `settings` is the default `{ brightness: 128, pattern: 0, speed: 100, on: true }`.

Examples:
- `encodeSettings({ brightness: 200, pattern: 3, speed: 500, on: true })` → `[76, 1, 200, 131, 244, 1, 141]`
- `encodeSettings({ brightness: 0, pattern: 15, speed: 1000, on: false })` → `[76, 1, 0, 15, 232, 3, 71]`
- `decodeSettings([76, 1, 200, 131, 244, 1, 141])` → `{ ok: true, settings: { brightness: 200, pattern: 3, speed: 500, on: true } }`
- `decodeSettings([255, 255, 255, 255, 255, 255, 255])` → `{ ok: false, settings: { brightness: 128, pattern: 0, speed: 100, on: true } }`
