# Kiosk terminal core: card reader, printer and session logic

Write the core logic of a self-service kiosk that takes card payments and prints receipts. Everything is pure: values in, values out. No UI, devices, files, clock or randomness. Use TypeScript and only the standard library.

Create `src/index.ts` and export the functions below from it (you may add other files under `src/`). The code runs directly under Node's built-in type stripping, so use only erasable TypeScript syntax (no `enum`, `namespace` or parameter properties), use `import type` for type-only imports, and include the `.ts` extension in relative imports.

In the examples, `0x..` numbers are ordinary numbers written in hexadecimal. When a function "throws `Error("x")`", the error's message is exactly `x`.

## 1. Card reader framing

`decodeFrames(bytes: number[]): { frames: number[][]; rest: number[]; errors: number }`

The reader sends a byte stream (each element is 0–255). A frame is: STX (`0x02`), zero or more payload bytes, ETX (`0x03`), then one check byte. The check byte is the bitwise XOR of all payload bytes and the ETX byte (STX is not included).

- `frames` holds the payloads (without STX, ETX or check byte) of all good frames, in order. An empty payload is a good frame if its check byte is right.
- Bytes outside a frame that are not STX are noise: discard them silently.
- The byte right after ETX is always the check byte, whatever its value (even `0x02` or `0x03`).
- A wrong check byte drops that frame and adds 1 to `errors`. Decoding continues with the byte after the check byte.
- An STX that arrives while a payload is being read (before its ETX) abandons the unfinished frame, adds 1 to `errors`, and starts a new frame at that STX.
- If the input ends inside a frame (including just after ETX, before the check byte), `rest` holds all bytes of that frame from its STX onward, and it is not an error. Otherwise `rest` is `[]`.

Examples:

- `decodeFrames([0x02, 0x41, 0x42, 0x03, 0x00])` → `{ frames: [[0x41, 0x42]], rest: [], errors: 0 }`
- `decodeFrames([0x99, 0x02, 0x41, 0x03, 0x00, 0x02, 0x10])` → `{ frames: [], rest: [0x02, 0x10], errors: 1 }` (the correct check byte for payload `[0x41]` is `0x42`)

## 2. Magnetic stripe data

`parseTrack2(raw: string): { pan: string; expiryMonth: number; expiryYear: number; serviceCode: string; discretionary: string }`

The whole string must be exactly: `;`, the card number (PAN, 12 to 19 digits), `=`, expiry year (2 digits), expiry month (2 digits), service code (3 digits), discretionary data (zero or more digits), `?`. Nothing may come before or after.

`expiryYear` is 2000 plus the two-digit year. `expiryMonth` is 1–12.

Checks are made in this order, and the first failure is thrown:

1. The shape above is wrong: `Error("format")`.
2. The PAN fails the Luhn check: `Error("checksum")`. Luhn: counting from the rightmost digit, double every second digit (the rightmost is not doubled); if a doubled value exceeds 9, subtract 9; the sum of all resulting digits must be divisible by 10.
3. The month is not 01–12: `Error("expiry")`.

Examples:

- `parseTrack2(";4111111111111111=29052011234?")` → `{ pan: "4111111111111111", expiryMonth: 5, expiryYear: 2029, serviceCode: "201", discretionary: "1234" }`
- `parseTrack2(";378282246310005=3012101?")` → `{ pan: "378282246310005", expiryMonth: 12, expiryYear: 2030, serviceCode: "101", discretionary: "" }`

## 3. Card display and expiry

`maskPan(pan: string): string` takes a string of 12 to 19 digits. Every digit except the last four becomes `*`. The result is then split into groups of four **starting from the left**, joined by single spaces (the last group may be shorter).

- `maskPan("4111111111111111")` → `"**** **** **** 1111"`
- `maskPan("378282246310005")` → `"**** **** ***0 005"`

`isExpired(card: { expiryMonth: number; expiryYear: number }, year: number, month: number): boolean`, where `year` is the four-digit current year and `month` is 1–12. A card is valid through the whole of its expiry month and expired from the following month on.

- `isExpired({ expiryMonth: 5, expiryYear: 2029 }, 2029, 5)` → `false`
- `isExpired({ expiryMonth: 12, expiryYear: 2029 }, 2030, 1)` → `true`

## 4. Printer status

`decodePrinterStatus(status: number): { canPrint: boolean; problems: string[] }`

The printer reports one status byte. Bit 0 is the least significant.

| Bit | Problem name |
|-----|--------------|
| 0 | `paper-out` |
| 1 | `paper-low` |
| 2 | `cover-open` |
| 3 | `cutter-jam` |
| 4 | `overheated` |

- Bits 5–7 are reserved and ignored.
- `problems` lists the set problems in this fixed order: `cover-open`, `paper-out`, `cutter-jam`, `overheated`, `paper-low`.
- When `paper-out` is set, `paper-low` is left out.
- `canPrint` is `false` if any problem other than `paper-low` is present, otherwise `true`.
- If `status` is not an integer from 0 to 255, throw a `RangeError` (any message).

Examples:

- `decodePrinterStatus(0x02)` → `{ canPrint: true, problems: ["paper-low"] }`
- `decodePrinterStatus(0x05)` → `{ canPrint: false, problems: ["cover-open", "paper-out"] }`

## 5. Kiosk operating mode

`kioskMode(devices: { printerStatus: number | null; reader: "ok" | "fault" | "offline" }): { mode: "ready" | "degraded" | "out-of-service"; receipt: "print" | "screen"; notices: string[] }`

`printerStatus` is the status byte of section 4, or `null` when the printer is disconnected.

- `receipt` is `"print"` if the printer is connected and can print, otherwise `"screen"`. This holds in every mode.
- `mode` is `"out-of-service"` if the reader is not `"ok"`. Otherwise it is `"degraded"` if `receipt` is `"screen"`, otherwise `"ready"`.
- `notices` lists first `reader-fault` or `reader-offline` (if the reader is not `"ok"`), then either `printer-offline` (disconnected printer) or the printer's problem names as given by section 4.
- An invalid status number throws a `RangeError`, as in section 4.

Examples:

- `kioskMode({ printerStatus: 0x02, reader: "ok" })` → `{ mode: "ready", receipt: "print", notices: ["paper-low"] }`
- `kioskMode({ printerStatus: null, reader: "fault" })` → `{ mode: "out-of-service", receipt: "screen", notices: ["reader-fault", "printer-offline"] }`

## 6. Keypad amount entry

`enterAmount(keys: string[], maxCents: number): number`

Replays key presses on an amount field that starts at 0 and fills from the right, and returns the final amount in cents. `maxCents` is a non-negative integer.

- `"0"` to `"9"`: the amount becomes amount × 10 + digit.
- `"00"`: the amount becomes amount × 100.
- `"back"`: removes the last digit (amount ÷ 10, rounded down).
- `"clear"`: the amount becomes 0.
- A digit or `"00"` press whose result would exceed `maxCents` is ignored entirely; later presses still apply. A result equal to `maxCents` is allowed.
- Any other key throws `Error("unknown key")`.

Examples:

- `enterAmount(["1", "2", "5", "0"], 100000)` → `1250`
- `enterAmount(["5", "00", "back"], 100000)` → `50`

## 7. Idle session timeout

`sessionState(activity: number[], now: number, limits: { warnAfterMs: number; expireAfterMs: number }): { state: "active" | "warning" | "expired"; remainingMs: number }`

`activity` holds the millisecond timestamps of the session's start and each later touch, in non-decreasing order, none later than `now`.

- Idle time is `now` minus the last timestamp.
- Idle below `warnAfterMs` is `"active"`; from `warnAfterMs` up to but not including `expireAfterMs` is `"warning"`; `expireAfterMs` or more is `"expired"`.
- Expiry is permanent: if any gap between two consecutive timestamps is `expireAfterMs` or more, the session is `"expired"` regardless of later touches.
- `remainingMs` is `expireAfterMs` minus idle time, or 0 when expired.
- Throw a `RangeError` (any message) unless `0 < warnAfterMs < expireAfterMs`.
- Otherwise, if `activity` is empty, throw `Error("no activity")`.

Examples, with `limits = { warnAfterMs: 30000, expireAfterMs: 45000 }`:

- `sessionState([1000, 5000], 40000, limits)` → `{ state: "warning", remainingMs: 10000 }`
- `sessionState([0, 50000], 51000, limits)` → `{ state: "expired", remainingMs: 0 }`
