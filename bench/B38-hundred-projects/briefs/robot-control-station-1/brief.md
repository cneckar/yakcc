# Core logic for a robot control station

Implement the logic below in TypeScript. Create `src/index.ts` and export the seven functions from it (you may add other files under `src/`). Use only the standard library. All functions are pure: they take values, return values, and never modify their arguments. Time is always passed in, in milliseconds.

Wherever a returned number is zero, it is `0`, never `-0`.

## 1. Joystick to velocity

`mapJoystick(x: number, y: number, options: { deadzone: number; maxLinear: number; maxAngular: number }): { linear: number; angular: number }`

`x` is the stick's sideways position (positive = right), `y` its forward position (positive = forward).

- Each axis is handled independently. A non-finite value (`NaN`, `Infinity`, `-Infinity`) counts as 0. Other values are clamped to [-1, 1].
- If the absolute value is less than or equal to `deadzone`, the axis is 0. Otherwise it keeps its sign and its magnitude becomes `(|v| - deadzone) / (1 - deadzone)`.
- `linear` is the processed `y` times `maxLinear`. `angular` is the processed `x` times `maxAngular`, negated: positive angular means turning left, so pushing right gives a negative value.
- Both results are rounded to the nearest 0.001.
- Throws `RangeError` if `deadzone` is not in [0, 1), or if `maxLinear` or `maxAngular` is negative or non-finite. `NaN` is invalid for all three.

```ts
mapJoystick(0, 1, { deadzone: 0.1, maxLinear: 2, maxAngular: 1.5 })
// { linear: 2, angular: 0 }
mapJoystick(0.55, -0.4, { deadzone: 0.1, maxLinear: 2, maxAngular: 1.5 })
// { linear: -0.667, angular: -0.75 }
```

## 2. Command encoding

`encodeCommand(seq: number, command: Command): string`, where

`type Command = { type: "move"; linear: number; angular: number } | { type: "stop" } | { type: "estop" }`

The result is `$<body>*<checksum>`, with no line ending.

- The body is `CMD,<seq>,MOVE,<linear>,<angular>`, `CMD,<seq>,STOP` or `CMD,<seq>,ESTOP`.
- `linear` and `angular` are written with exactly three decimals. A value that would print as `-0.000` is written `0.000`.
- The checksum is the XOR of the character codes of every character in the body (not including `$` or `*`), written as exactly two uppercase hexadecimal digits.
- Throws `RangeError` if `seq` is not an integer from 0 to 65535, or if a move command's `linear` or `angular` is non-finite.

```ts
encodeCommand(1, { type: "stop" })                            // "$CMD,1,STOP*63"
encodeCommand(7, { type: "move", linear: 0.5, angular: -1 })  // "$CMD,7,MOVE,0.500,-1.000*45"
```

## 3. Telemetry parsing

`parseTelemetry(line: string): ParseResult`, where

```ts
type ParseResult =
  | { ok: true; telemetry: { seq: number; battery: number; heading: number; speed: number } }
  | { ok: false; error: "format" | "checksum" | "value" };
```

A valid line is `$TEL,<seq>,<battery>,<heading>,<speed>*<checksum>`, with the checksum calculated as in section 2. Any `\r` and `\n` characters at the end of the line are ignored. The function never throws for a string input. Checks are made in this order, and the first failure decides the error:

1. `format`: the line is not a `$`, then a body containing neither `$` nor `*`, then `*`, then exactly two hexadecimal digits (either case), with nothing else before or after.
2. `checksum`: the two digits do not match the body's checksum.
3. `format`: the body, split at commas, does not have exactly five fields, or the first is not exactly `TEL`.
4. `value`: a field is invalid.
   - `seq`: one or more digits only, value from 0 to 65535.
   - `battery`, `heading`, `speed`: an optional `-`, one or more digits, and optionally a `.` followed by one or more digits. Nothing else (no spaces, `+`, exponent, or empty field).
   - `battery` must be from 0 to 100 inclusive. `heading` must be at least 0 and less than 360. `speed` has no range limit.

```ts
parseTelemetry("$TEL,42,87.5,270,-0.25*4E\r\n")
// { ok: true, telemetry: { seq: 42, battery: 87.5, heading: 270, speed: -0.25 } }
parseTelemetry("$TEL,42,87.5,270,-0.25*00")
// { ok: false, error: "checksum" }
```

## 4. Link status

`linkStatus(lastReceivedMs: number | null, nowMs: number, thresholds: { staleAfterMs: number; lostAfterMs: number }): "never" | "ok" | "stale" | "lost"`

- Throws `RangeError` unless `0 < staleAfterMs < lostAfterMs`. This is checked first, even when nothing has been received.
- A `null` last-received time gives `"never"`.
- Otherwise the age is `nowMs - lastReceivedMs`, treated as 0 if negative. An age at or above `lostAfterMs` is `"lost"`; else at or above `staleAfterMs` is `"stale"`; else `"ok"`.

```ts
linkStatus(1000, 1200, { staleAfterMs: 500, lostAfterMs: 2000 })  // "ok"
linkStatus(1000, 1500, { staleAfterMs: 500, lostAfterMs: 2000 })  // "stale"
```

## 5. Battery alarm with hysteresis

`batteryAlarm(previous: Level, percent: number, config: { low: number; critical: number; hysteresis: number }): Level`, where `type Level = "normal" | "low" | "critical"`.

You may assume `critical < low` and `hysteresis >= 0`.

- A non-finite `percent` returns `previous`.
- The alarm gets worse immediately: a percent at or below `critical` always gives `"critical"`; otherwise, if `previous` is `"normal"`, a percent at or below `low` gives `"low"`, and anything higher stays `"normal"`.
- It recovers only when the battery is clearly above a threshold:
  - From `"critical"`: stays `"critical"` unless percent is strictly above `critical + hysteresis`. If it is, the result is `"normal"` when percent is also strictly above `low + hysteresis`, and `"low"` otherwise.
  - From `"low"` (and percent above `critical`): stays `"low"` unless percent is strictly above `low + hysteresis`, which gives `"normal"`.

```ts
batteryAlarm("normal", 20, { low: 20, critical: 10, hysteresis: 5 })  // "low"
batteryAlarm("low", 23, { low: 20, critical: 10, hysteresis: 5 })     // "low"
```

## 6. Heading error

`headingError(currentDeg: number, targetDeg: number): number`

Returns the smallest signed rotation in degrees that takes the current heading to the target: `targetDeg - currentDeg`, shifted by whole turns into the range (-180, 180]. An exact half turn is therefore `180`. Inputs may be any finite numbers, including negative or above 360. Throws `RangeError` if either is non-finite.

```ts
headingError(350, 10)  // 20
headingError(10, 350)  // -20
```

## 7. Unacknowledged commands

```ts
checkPending(
  pending: { seq: number; sentAtMs: number; attempts: number }[],
  ackedSeqs: number[],
  nowMs: number,
  options: { timeoutMs: number; maxAttempts: number },
): { pending: { seq: number; sentAtMs: number; attempts: number }[]; resend: number[]; failed: number[] }
```

`attempts` is the number of times the command has been sent so far. Each pending entry is treated as follows:

- If its `seq` is in `ackedSeqs`, it is dropped (even if it has also timed out). Acknowledgements for unknown numbers are ignored.
- Otherwise, it has timed out if `nowMs - sentAtMs >= timeoutMs`. If it has not timed out, it stays unchanged.
- If it has timed out and `attempts < maxAttempts`, its `seq` is listed in `resend`, and it stays with `attempts` increased by 1 and `sentAtMs` set to `nowMs`.
- If it has timed out and `attempts >= maxAttempts`, its `seq` is listed in `failed` and it is dropped.

All three returned arrays keep the order of the input `pending`.

```ts
checkPending([{ seq: 1, sentAtMs: 0, attempts: 1 }, { seq: 2, sentAtMs: 900, attempts: 1 }],
  [], 1000, { timeoutMs: 500, maxAttempts: 3 })
// { pending: [{ seq: 1, sentAtMs: 1000, attempts: 2 }, { seq: 2, sentAtMs: 900, attempts: 1 }],
//   resend: [1], failed: [] }
checkPending([{ seq: 5, sentAtMs: 0, attempts: 3 }, { seq: 6, sentAtMs: 0, attempts: 1 }],
  [6], 1000, { timeoutMs: 500, maxAttempts: 3 })
// { pending: [], resend: [], failed: [5] }
```
