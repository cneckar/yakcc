# Firmware update tool: core logic

Implement the pure logic behind a tool that sends firmware images to devices in chunks, verifies them and recovers from failures. Create `src/index.ts`, exporting the functions below. Use TypeScript and only the standard library. The code must run under Node's built-in type stripping (no `enum`, namespaces or parameter properties).

No function performs I/O, reads the clock or generates randomness. Unless stated otherwise, inputs are well-typed and need no validation, and functions do not modify their arguments. "Integer" means a whole number as judged by `Number.isInteger`.

## 1. Checksum

`crc32(data: Uint8Array): number`

The standard CRC-32 used by zip and PNG (reflected, polynomial `0xEDB88320`, initial value and final XOR `0xFFFFFFFF`), returned as an unsigned 32-bit number.

- `crc32(bytes of "123456789")` → `3421780262` (`0xCBF43926`)
- `crc32(new Uint8Array())` → `0`

## 2. Chunking

`splitImage(image: Uint8Array, chunkSize: number): { index: number; offset: number; data: Uint8Array; crc32: number }[]`

Cuts the image into consecutive chunks of `chunkSize` bytes; the last one may be shorter. `index` counts from 0, `offset` is the chunk's starting byte in the image, `data` is a plain `Uint8Array` copy (changing the image afterwards does not change it), and `crc32` is the checksum of `data`. An empty image gives `[]`. A `chunkSize` that is not a positive integer throws `RangeError`.

- image = bytes of "123456789a", size 9 → `[{index:0, offset:0, data: bytes "123456789", crc32:0xCBF43926}, {index:1, offset:9, data: bytes "a", crc32:0xE8B7BE43}]`
- empty image, size 4 → `[]`

## 3. Version comparison

`compareVersions(a: string, b: string): -1 | 0 | 1`

A version is exactly `MAJOR.MINOR.PATCH`, optionally followed by `-rcN`, where each of the four is one or more decimal digits. Nothing else is allowed (no `v` prefix, spaces or missing parts). Numbers compare numerically (leading zeros are irrelevant): major, then minor, then patch. With those equal, a release candidate is older than the release, and candidates compare by `N`. Returns -1 if `a` is older than `b`, 1 if newer, 0 if equal. If either string is invalid, throws `Error`.

- `("1.9.0", "1.10.0")` → `-1`
- `("2.0.0", "2.0.0-rc9")` → `1`
- `("01.2.3", "1.2.3")` → `0`

## 4. Update eligibility

`checkEligibility(device, manifest): { eligible: boolean; reasons: string[] }`

- `device`: `{ model: string; hardwareRevision: number; version: string; batteryPercent: number }`
- `manifest`: `{ models: string[]; minHardwareRevision: number; version: string; minBatteryPercent: number; allowDowngrade: boolean }`

`reasons` lists every failed rule, in this order; `eligible` is true only when it is empty. Versions are valid and compared as in section 3.

1. `"model"`: the device model is not in `models` (case-sensitive).
2. `"hardware"`: the hardware revision is below the minimum.
3. `"battery"`: the battery percentage is below the minimum.
4. `"same-version"`: the manifest version equals the device version.
5. `"downgrade"`: the manifest version is older than the device's and `allowDowngrade` is false.

With device `{model:"A1", hardwareRevision:2, version:"1.0.0", batteryPercent:50}` and manifest `{models:["A1"], minHardwareRevision:2, version:"1.1.0", minBatteryPercent:50, allowDowngrade:false}`:

- as given → `{eligible:true, reasons:[]}`
- device model `"a1"`, revision 1, battery 49, manifest version `"0.9.0"` → `{eligible:false, reasons:["model","hardware","battery","downgrade"]}`

## 5. Resume planning

`chunksToSend(expected: {index: number; crc32: number}[], reported: {index: number; crc32: number}[]): number[]`

After a reconnect the device reports the chunks it already holds. Return, in ascending order, the indices of the expected chunks that the device does not report or reports with a different checksum. `expected` has unique indices, in any order. If `reported` mentions an index more than once, the last entry wins. Reported indices that are not expected are ignored.

Writing each entry as `{index, crc32}`:

- expected `[{2,30},{0,10},{1,20}]`, reported `[]` → `[0,1,2]`
- same expected, reported `[{0,99},{0,10},{1,21},{7,1}]` → `[1,2]`

## 6. Retry delay

`retryDelay(attempt: number, options: { baseMs: number; maxMs: number; jitter: number }, random: number): number`

The un-jittered delay is `baseMs` for attempt 1 and doubles with each further attempt, capped at `maxMs`. The result is that delay multiplied by `(1 - jitter * random)`, then rounded with `Math.round`. Throws `RangeError` unless `attempt` is an integer ≥ 1, `baseMs` ≥ 0, `maxMs` ≥ `baseMs`, `0 ≤ jitter ≤ 1` and `0 ≤ random < 1`.

- `(3, {baseMs:100, maxMs:1000, jitter:0.5}, 0)` → `400`
- `(10, {baseMs:100, maxMs:1000, jitter:0.5}, 0.5)` → `750`

## 7. Transfer state machine

`createTransfer(totalChunks: number, pending: number[], options: { maxRetries: number; maxVerifyAttempts: number }): TransferState`

`transferStep(state: TransferState, event: TransferEvent): TransferState`

```
TransferState = {
  phase: "sending" | "verifying" | "done" | "failed",
  totalChunks, pending: number[], retries, verifyFailures,
  maxRetries, maxVerifyAttempts,
  failure: "retries-exhausted" | "verify-failed" | null
}
TransferEvent =
  {type:"ack", index} | {type:"nack", index} | {type:"timeout"} |
  {type:"verify-ok"} | {type:"verify-fail", badChunks: number[]}
```

The state has exactly these fields.

**Creating.** `pending` is stored sorted ascending with duplicates removed. The phase is `"sending"`, or `"verifying"` if `pending` is empty. Counters start at 0 and `failure` is `null`. Throws `RangeError` if `totalChunks` or `maxRetries` is not a non-negative integer, `maxVerifyAttempts` is not a positive integer, or any pending index is not an integer from 0 to `totalChunks - 1`.

**Stepping.** `transferStep` returns the next state and never modifies the one passed in. An event not listed for the current phase changes nothing; in particular `"done"` and `"failed"` ignore everything.

A *retry* adds 1 to `retries`; if `retries` then exceeds `maxRetries`, the phase becomes `"failed"` with failure `"retries-exhausted"` (`pending` and `retries` keep their values).

In `"sending"`, the chunk in flight is `pending[0]`:

- `ack` for it removes it and resets `retries` to 0; if nothing is left, the phase becomes `"verifying"`.
- `nack` for it is a retry.
- `timeout` is a retry.
- `ack` or `nack` for any other index is stale and changes nothing.

In `"verifying"`:

- `timeout` is a retry.
- `verify-ok` sets the phase to `"done"` and `retries` to 0.
- `verify-fail` adds 1 to `verifyFailures` and resets `retries` to 0. If `verifyFailures` has now reached `maxVerifyAttempts`, the phase becomes `"failed"` with failure `"verify-failed"`, and `pending` stays empty. Otherwise `pending` becomes `badChunks` (sorted, duplicates removed), or every index `0 … totalChunks - 1` if `badChunks` is empty, and the phase returns to `"sending"` (it stays `"verifying"` if `pending` is still empty because `totalChunks` is 0). A `badChunks` entry that is not an integer from 0 to `totalChunks - 1` throws `RangeError`.

Examples, with `o = {maxRetries:1, maxVerifyAttempts:2}`.

`createTransfer`:

- `createTransfer(3, [2,0,2], o)` → `{phase:"sending", totalChunks:3, pending:[0,2], retries:0, verifyFailures:0, maxRetries:1, maxVerifyAttempts:2, failure:null}`
- `createTransfer(3, [], o)` → the same but `phase:"verifying"`, `pending:[]`

`transferStep`:

- From `createTransfer(3, [0,1], o)`: `timeout`, then `nack` for 0 → `phase:"failed"`, `pending:[0,1]`, `retries:2`, `failure:"retries-exhausted"`
- From `createTransfer(3, [], o)`: `verify-fail` with `[2,0,2]` → `phase:"sending"`, `pending:[0,2]`, `verifyFailures:1`, `retries:0`
