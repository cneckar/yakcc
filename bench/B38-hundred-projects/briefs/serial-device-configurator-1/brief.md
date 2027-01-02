# Serial device configurator: core logic

Implement the pure logic behind a tool that reads and changes settings on a device over a serial line. No port access, UI, files, clock or randomness: every function takes values and returns values.

Create `src/index.ts` and export the six functions below from it (other files under `src/` are allowed). Use only the TypeScript/JavaScript standard library. The code is run directly by Node 22 with type stripping, so use only erasable TypeScript syntax (no `enum`, `namespace` or constructor parameter properties), include the `.ts` extension in relative imports, and use `import type` for type-only imports.

Bytes and registers are plain `number[]`. Functions must not modify their arguments. Where an error is specified, throw a `RangeError`.

## 1. `encodeFrame(command: number, payload: number[]): number[]`

A frame is: the start byte `0xAA`, one length byte (number of payload bytes, 0 to 64), one command byte, the payload, and one checksum byte. The checksum is the XOR of the length byte, the command byte and all payload bytes (the start byte is not included).

Throw if `command` or any payload element is not an integer from 0 to 255, or if the payload has more than 64 bytes.

Examples:
- `encodeFrame(0x01, [])` → `[170, 0, 1, 1]`
- `encodeFrame(0x03, [16, 32])` → `[170, 2, 3, 16, 32, 49]`

## 2. `parseFrames(buffer: number[]): { frames: { command: number; payload: number[] }[]; rest: number[]; discarded: number }`

Extracts all frames from received bytes (each element is already a valid byte). Scan from the beginning:

- A byte that is not `0xAA` where a frame should start is dropped and counted in `discarded`.
- At a `0xAA`: if the length byte has arrived and is greater than 64, drop only that `0xAA` (count 1) and continue scanning at the next byte. This applies as soon as the length byte is present.
- Otherwise, if the whole frame has not arrived yet, stop: `rest` is everything from that `0xAA` to the end, even if a complete frame appears to be embedded later in those bytes.
- If the whole frame is there but the checksum is wrong, drop only the `0xAA` (count 1) and continue at the next byte.
- Otherwise add the frame to `frames` and continue after it.

`rest` is empty when nothing is left waiting. `0xAA` may occur inside a payload of a valid frame and has no special meaning there.

Examples:
- `parseFrames([5, 170, 0, 1, 1, 170, 2])` → `{ frames: [{ command: 1, payload: [] }], rest: [170, 2], discarded: 1 }`
- `parseFrames([170, 0, 1, 9])` → `{ frames: [], rest: [], discarded: 4 }`

## 3. `decodeValue(registers: number[], type: "u16" | "i16" | "u32" | "i32", decimals: number): string`

Turns raw 16-bit registers into display text. `u16`/`i16` take exactly one register; `u32`/`i32` take exactly two, high word first. The `i` types are two's complement. The shown value is the raw integer divided by 10^`decimals`, written with exactly `decimals` digits after the point (no point when `decimals` is 0), at least one digit before the point (no other leading zeros), a leading `-` for negative values, and no thousands separators.

Throw if the register count is wrong for the type, a register is not an integer from 0 to 65535, or `decimals` is not an integer from 0 to 4.

Examples:
- `decodeValue([65531], "i16", 2)` → `"-0.05"`
- `decodeValue([1, 0], "u32", 0)` → `"65536"`

## 4. `parseSetting(text: string, spec: { type: "u16" | "i16" | "u32" | "i32"; decimals: number; min?: number; max?: number }): { ok: true; registers: number[] } | { ok: false; error: "format" | "precision" | "range" }`

The reverse direction: turns what the user typed into registers (same layout as above). `spec` is always valid.

Checks, in this order:
1. `"format"`: after trimming surrounding whitespace, the text must be an optional `-`, one or more digits, and optionally a `.` followed by one or more digits. Nothing else is accepted (no `+`, exponent, `.5`, `5.`, or commas).
2. `"precision"`: digits after the point beyond the first `decimals` must all be `0`.
3. `"range"`: the raw integer (value times 10^`decimals`) must fit the type, and must be within `min` and `max` when given. `min` and `max` are inclusive and expressed as **raw** integers (with `decimals: 1`, `max: 500` means 50.0).

`"-0"` is accepted as zero, including for unsigned types. The conversion must be exact (for example `"0.29"` with 2 decimals is raw 29).

Examples:
- `parseSetting(" -1.5 ", { type: "i16", decimals: 1 })` → `{ ok: true, registers: [65521] }`
- `parseSetting("50.1", { type: "u16", decimals: 1, max: 500 })` → `{ ok: false, error: "range" }`

## 5. `planWrites(current: { address: number; value: number }[], desired: { address: number; value: number }[], maxBlock: number): { address: number; values: number[] }[]`

Works out the block writes that apply the changes. A desired register needs writing if its address is absent from `current` or its value differs. If an address appears more than once in either list, the last entry wins. Addresses only in `current` are ignored.

Registers that need writing are grouped into blocks of consecutive addresses, and blocks are returned in ascending address order; `address` is the first address of the block. A block holds at most `maxBlock` values: a longer run is split into full blocks starting from its lowest address, with the remainder last. Unchanged or unknown addresses are never written to bridge a gap.

Throw if `maxBlock` is not a positive integer. Addresses and values are always valid.

Examples:
- `planWrites([{address:1,value:5},{address:2,value:6}], [{address:2,value:7},{address:1,value:5},{address:3,value:8}], 10)` → `[{ address: 2, values: [7, 8] }]`
- `planWrites([], [{address:12,value:3},{address:10,value:1},{address:11,value:2}], 2)` → `[{ address: 10, values: [1, 2] }, { address: 12, values: [3] }]`

## 6. `stepRequest(state, event, options: { timeoutMs: number; maxRetries: number }): { state, action }`

Tracks the single outstanding request, including timeouts and retries.

- `state` is `{ status: "idle" }` or `{ status: "waiting"; command: number; deadline: number; retries: number }`.
- `event` is `{ type: "send"; command: number; now: number }`, `{ type: "response"; command: number; now: number }` or `{ type: "tick"; now: number }`.
- `action` is `"transmit"`, `"done"`, `"fail"`, `"busy"` or `"ignore"`.

Rules:
- `send` while idle: waiting for that command, `deadline = now + timeoutMs`, `retries = 0`; action `"transmit"`.
- `send` while waiting: state unchanged; `"busy"`.
- `response` while waiting with the same command: idle; `"done"`. This holds even if `now` is past the deadline, as long as no tick has acted on it.
- `tick` while waiting with `now >= deadline`: if `retries < maxRetries`, stay waiting with `retries` increased by 1 and `deadline = now + timeoutMs`; `"transmit"`. Otherwise idle; `"fail"`.
- Everything else (a response with another command or while idle, an early tick, a tick while idle): state unchanged; `"ignore"`.

An idle state is exactly `{ status: "idle" }`, with no other properties.

Examples (with `o = { timeoutMs: 100, maxRetries: 1 }`):
- `stepRequest({status:"idle"}, {type:"send", command:3, now:1000}, o)` → `{ state: { status: "waiting", command: 3, deadline: 1100, retries: 0 }, action: "transmit" }`
- `stepRequest({status:"waiting", command:3, deadline:1100, retries:1}, {type:"tick", now:1100}, o)` → `{ state: { status: "idle" }, action: "fail" }`
