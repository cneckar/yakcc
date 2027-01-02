# LED controller core: commands, patterns and power limiting

Write the logic core of a microcontroller script that drives an LED strip and accepts text commands over a serial link. Create `src/index.ts` (you may add other files under `src/`) and export the six functions below from `src/index.ts`. Use TypeScript and only the standard library. The code is pure logic: no hardware access, timers, clock or randomness. It must run under Node's built-in TypeScript type stripping, so use only erasable syntax (no `enum`, `namespace` or constructor parameter properties) and include the `.ts` extension in relative imports.

No function may modify its arguments.

## Shared types

- A **colour** is `{ r, g, b }`, each an integer from 0 to 255. "Black" is all zeros.
- A **pattern** is one of the strings `"solid"`, `"blink"`, `"chase"`, `"breathe"`, `"rainbow"`.
- A **state** is `{ on: boolean, brightness: number, color: colour, pattern: pattern, periodMs: number }`, where `brightness` is an integer 0–255 and `periodMs` is an integer 50–60000.
- A **command** is one of:
  - `{ type: "on" }`
  - `{ type: "off" }`
  - `{ type: "brightness", value: number }`
  - `{ type: "color", color: colour }`
  - `{ type: "pattern", pattern: pattern, periodMs?: number }`

Wherever "round" appears, it means to the nearest integer with halves going up, applied to the mathematically exact value.

## 1. `feedSerial(serial, chunk)`

Assembles lines from serial data that arrives in arbitrary pieces. `serial` is `{ pending: string, discarding: boolean }`; the starting value is `{ pending: "", discarding: false }`. `chunk` is a string. Returns `{ serial, lines }`: the new serial value and an array of the lines completed by this chunk, in order.

- Both `\n` and `\r` end a line. The terminator is not part of the line.
- Empty lines are never reported (so `\r\n` yields one line, even if split across two chunks).
- Characters after the last terminator are kept in `pending` for the next call.
- A line may be at most 64 characters, not counting the terminator. As soon as a line reaches 65 characters it is dropped: `pending` becomes `""` and `discarding` becomes `true`. While discarding, all characters are ignored up to and including the next terminator, after which `discarding` is `false` and normal assembly resumes.

Examples:

- `feedSerial({ pending: "", discarding: false }, "ON\r\nBRI")` → `{ serial: { pending: "BRI", discarding: false }, lines: ["ON"] }`
- `feedSerial({ pending: "BRI", discarding: false }, "GHT 5\n")` → `{ serial: { pending: "", discarding: false }, lines: ["BRIGHT 5"] }`
- `feedSerial({ pending: "", discarding: true }, "xxx\nOFF\n")` → `{ serial: { pending: "", discarding: false }, lines: ["OFF"] }`

## 2. `parseCommand(line)`

Parses one line. Returns `{ ok: true, command }` or `{ ok: false, error }`. It never throws for any string.

Leading and trailing spaces and tabs are ignored, and words are separated by one or more spaces or tabs. Command words, pattern names and hex digits are case-insensitive. Pattern names in the result are lower case.

| Line | Command |
|---|---|
| `ON` | on |
| `OFF` | off |
| `BRIGHT n` | brightness, `n` from 0 to 255 |
| `COLOR #RRGGBB` | color, exactly six hex digits after `#` |
| `COLOR r g b` | color, each from 0 to 255 |
| `PATTERN name` | pattern, with no `periodMs` property at all |
| `PATTERN name ms` | pattern, `ms` from 50 to 60000 |

Numbers consist of decimal digits only (leading zeros are fine); signs, decimal points and exponents are not allowed.

`error` is:

- `"empty"` if the line has no words;
- `"unknown-command"` if the first word is not `ON`, `OFF`, `BRIGHT`, `COLOR` or `PATTERN`;
- `"bad-arguments"` for anything else that does not match the table: wrong number of words, malformed or out-of-range number or hex colour, or unknown pattern name.

Examples:

- `parseCommand("  bright 128 ")` → `{ ok: true, command: { type: "brightness", value: 128 } }`
- `parseCommand("COLOR #ff8000")` → `{ ok: true, command: { type: "color", color: { r: 255, g: 128, b: 0 } } }`
- `parseCommand("BRIGHT 256")` → `{ ok: false, error: "bad-arguments" }`
- `parseCommand("BLINK")` → `{ ok: false, error: "unknown-command" }`

## 3. `applyCommand(state, command)`

Returns the new state after a command. The command is assumed valid.

- `on` / `off` set `on`.
- `brightness` sets `brightness`; `color` sets `color`.
- `pattern` sets `pattern`, and sets `periodMs` only if the command has one; otherwise the current period is kept.

No command changes any other field (for example, setting a colour does not turn the strip on).

Examples, with `S = { on: false, brightness: 255, color: { r: 255, g: 255, b: 255 }, pattern: "solid", periodMs: 1000 }`:

- `applyCommand(S, { type: "on" })` → `S` with `on: true`
- `applyCommand(S, { type: "pattern", pattern: "chase" })` → `S` with `pattern: "chase"` (`periodMs` stays 1000)

## 4. `hsvToRgb(h, s, v)`

Standard HSV to RGB conversion, returning a colour. `h` is a hue in degrees: any finite number, wrapped into 0 (inclusive) to 360 (exclusive), so -120 means 240 and 360 means 0. `s` and `v` are percentages from 0 to 100 inclusive. Each resulting channel is scaled to 0–255 and rounded. Throws `RangeError` if `h` is not finite, or `s` or `v` is outside 0–100 or is `NaN`.

Examples:

- `hsvToRgb(0, 100, 100)` → `{ r: 255, g: 0, b: 0 }`
- `hsvToRgb(210, 100, 100)` → `{ r: 0, g: 128, b: 255 }`
- `hsvToRgb(0, 0, 50)` → `{ r: 128, g: 128, b: 128 }`

## 5. `renderFrame(state, count, timeMs)`

Returns an array of `count` colours: what a strip of `count` pixels shows at time `timeMs`. Throws `RangeError` if `count` or `timeMs` is not a non-negative integer. A `count` of 0 gives `[]`.

If `state.on` is `false`, every pixel is black. Otherwise let `phase` be `timeMs` modulo `periodMs`, and compute pixels by pattern:

- **solid**: every pixel is `color`.
- **blink**: every pixel is `color` while `phase` is less than half the period, otherwise black.
- **chase**: exactly one pixel, at index `floor(phase × count / periodMs)`, is `color`; the rest are black.
- **breathe**: every pixel is `color` multiplied by a level, each channel rounded. The level rises linearly from 0 at phase 0 to 1 at half the period, then falls linearly back towards 0 at the full period.
- **rainbow**: pixel `i` (from 0) is the fully saturated, full value HSV colour with hue `phase × 360 / periodMs + i × 360 / count` degrees. `color` is not used.

Finally, apply brightness to every pattern: each channel becomes `channel × brightness / 255`, rounded. This is a separate step, applied to the already rounded pattern colours.

Examples, with `T = { on: true, brightness: 255, color: { r: 200, g: 100, b: 0 }, pattern: "chase", periodMs: 1000 }` and `black = { r: 0, g: 0, b: 0 }`:

- `renderFrame(T, 4, 1500)` → `[black, black, { r: 200, g: 100, b: 0 }, black]`
- `renderFrame({ ...T, pattern: "breathe", brightness: 51 }, 1, 250)` → `[{ r: 20, g: 10, b: 0 }]`
- `renderFrame({ ...T, pattern: "rainbow" }, 3, 0)` → `[{ r: 255, g: 0, b: 0 }, { r: 0, g: 255, b: 0 }, { r: 0, g: 0, b: 255 }]`

## 6. `limitPower(pixels, maxMilliamps)`

Keeps a frame within the power supply's budget. `pixels` is an array of colours. Each channel draws `20 × value / 255` milliamps, and the frame draws the sum over all channels of all pixels. Returns a new array of colours:

- if the draw is at most `maxMilliamps`, the same values as the input;
- otherwise every channel is multiplied by `maxMilliamps / draw` and rounded **down** (again based on the mathematically exact value).

Throws `RangeError` if `maxMilliamps` is negative or not finite. With a valid budget, an empty array gives `[]`.

Examples:

- `limitPower([{ r: 255, g: 255, b: 255 }], 30)` → `[{ r: 127, g: 127, b: 127 }]` (draw is 60 mA)
- `limitPower([{ r: 255, g: 0, b: 0 }, { r: 0, g: 255, b: 0 }], 10)` → `[{ r: 63, g: 0, b: 0 }, { r: 0, g: 63, b: 0 }]`
- `limitPower([{ r: 10, g: 20, b: 30 }], 500)` → `[{ r: 10, g: 20, b: 30 }]`
