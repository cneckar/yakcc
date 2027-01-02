# Firmware update core: image headers, upgrade paths, flash plans, boot slots and resume

Create `src/index.ts` in TypeScript and export the six functions below from it. You may add other files under `src/`. Use only the standard library.

Everything is pure logic: values in, values out. No function may modify its arguments.

## Versions

A version is a string `MAJOR.MINOR.PATCH`: exactly three decimal integers separated by dots, with no leading zeros (a lone `0` is fine), no signs, spaces or suffixes. Versions compare numerically, part by part, so `1.10.0` is newer than `1.9.0`. Where a function takes versions as input strings (sections 2, 4 and 6), any malformed one makes it throw a `RangeError`, even if that entry would not affect the result.

## 1. `parseImageHeader(bytes: Uint8Array)`

An image is a 16-byte header followed by the payload. Multi-byte numbers are little-endian. `bytes` may be a view into a larger buffer; offsets are relative to the start of the view.

| Offset | Size | Field |
|---|---|---|
| 0 | 4 | magic: ASCII `FWIM` |
| 4 | 1 | header format version, must be 1 |
| 5 | 1 | hardware id |
| 6 | 1 | firmware major |
| 7 | 1 | firmware minor |
| 8 | 2 | firmware patch |
| 10 | 4 | payload length (unsigned) |
| 14 | 2 | header checksum: sum of bytes 0 to 13, modulo 65536 |

Returns `{ ok: true, hardwareId: number, version: string, payloadLength: number }`, or `{ ok: false, error }`. It never throws. When several things are wrong, report the first in this order:

1. `"too-short"`: fewer than 16 bytes
2. `"bad-magic"`
3. `"bad-checksum"`
4. `"unsupported-header"`: header format version is not 1
5. `"empty-payload"`: declared payload length is 0
6. `"length-mismatch"`: declared payload length differs from the number of bytes after the header (either way)

Examples:

- `[70,87,73,77, 1, 7, 1, 2, 3,0, 4,0,0,0, 69,1, 9,9,9,9]` → `{ ok: true, hardwareId: 7, version: "1.2.3", payloadLength: 4 }`
- the same without its last byte → `{ ok: false, error: "length-mismatch" }`

## 2. `planUpgradePath(current: string, target: string, releases: Release[]): string[] | null`

`Release` is `{ version: string; minFrom: string; blocked?: boolean }`. Release versions are unique. A release can be installed on a device running version `v` only if it is not blocked, `v >= minFrom`, and its version is strictly newer than `v` (no downgrades or reinstalls).

Return the versions to install, in order, to get from `current` to `target`. `current` need not appear in `releases`.

- If `current` equals `target`, return `[]` (whatever `releases` contains).
- Otherwise return `null` if there is no valid path (including when `target` is older than `current`, not listed, or blocked).
- Use the fewest installs. Among equally short paths, compare them step by step from the first; at the first step where they differ, prefer the newer version.

Examples, with `releases` = `1.1.0 (minFrom 1.0.0)`, `1.2.0 (minFrom 1.0.0)`, `2.0.0 (minFrom 1.1.0)`, `3.0.0 (minFrom 2.0.0)`:

- `planUpgradePath("1.0.0", "3.0.0", releases)` → `["1.2.0", "2.0.0", "3.0.0"]`
- `planUpgradePath("2.0.0", "1.2.0", releases)` → `null`

## 3. `planFlashWrites(current: Uint8Array, next: Uint8Array, sectorSize: number)`

Decides which flash sectors to touch so that the region holding `current` ends up holding the image `next`. `current` is the whole region; `next` starts at its beginning and may be shorter.

Only sectors that contain at least one byte of `next` are considered; later ones are left alone. A sector's desired content is the corresponding bytes of `next`, padded with `0xFF` up to `sectorSize` if the image ends inside it (the whole sector is compared, including the padded part).

- If the sector already holds the desired content, do nothing.
- Otherwise, writing can only turn 1 bits into 0 bits. If the desired content can be reached that way, write the sector without erasing.
- Otherwise erase it (all bytes become `0xFF`), then write it, unless the desired content is entirely `0xFF`, in which case the erase is enough.

Returns `{ erase: number[], write: number[], bytesToWrite: number }`: `erase` and `write` are zero-based sector indices in ascending order, and `bytesToWrite` is `write.length * sectorSize`.

Throws `RangeError` if `sectorSize` is not a positive integer, `current.length` is not a multiple of `sectorSize`, or `next` is longer than `current`.

Examples with `sectorSize` 2:

- current `[1,2, 0xFF,0xFF, 0,0]`, next `[1,2, 3,4, 5]` → `{ erase: [2], write: [1, 2], bytesToWrite: 4 }`
- current `[0,0, 0xF0,0xFF]`, next `[0xFF,0xFF, 0x30]` → `{ erase: [0], write: [1], bytesToWrite: 2 }`

## 4. `chooseBootSlot(slots: { a: Slot; b: Slot }, maxAttempts: number)`

`Slot` is `{ version: string; valid: boolean; confirmed: boolean; attempts: number; bad: boolean }`.

- A slot is bootable if it is `valid`, not `bad`, and either `confirmed` or has `attempts < maxAttempts`.
- A slot that is valid, unconfirmed and has `attempts >= maxAttempts` is marked `bad: true` (a rollback). Invalid slots are not changed.
- Of the bootable slots choose the newer version; on equal versions prefer the confirmed one; if still tied, `a`.
- If the chosen slot is unconfirmed, its `attempts` goes up by 1. The slot not chosen keeps its count.

Returns `{ boot: "a" | "b" | null, slots: { a: Slot, b: Slot } }` with the updated slots; `boot` is `null` if neither is bootable. Throws `RangeError` if `maxAttempts` is not a positive integer.

Examples with `maxAttempts` 3, writing a slot as (version, valid, confirmed, attempts, bad):

- a = (1.0.0, true, true, 0, false), b = (1.1.0, true, false, 0, false) → boot `"b"`; a unchanged, b = (1.1.0, true, false, 1, false)
- same a, b = (1.1.0, true, false, 3, false) → boot `"a"`; a unchanged, b = (1.1.0, true, false, 3, true)

## 5. `resumeRequests(total: number, received: [number, number][], maxLength: number): [number, number][]`

After an interrupted transfer the device reports which byte ranges it already has. Each range is half-open, `[start, end)`. Reports may be unordered, overlapping, touching, duplicated or empty (`start === end`).

Return the half-open ranges still to be sent, in ascending order, covering exactly the missing bytes of `[0, total)`. Each maximal gap is cut from its start into pieces of `maxLength` bytes, the last piece of a gap possibly shorter. A piece never spans two gaps.

Throws `RangeError` if `total` is not a non-negative integer, `maxLength` is not a positive integer, or any range has a non-integer bound, `start < 0`, `end < start` or `end > total`.

Examples:

- `resumeRequests(10, [[6,8], [0,2]], 3)` → `[[2,5], [5,6], [8,10]]`
- `resumeRequests(4, [[0,3], [1,4]], 8)` → `[]`

## 6. `checkEligibility(device: Device, release: Offer): string[]`

- `Device`: `{ hardwareId: number; version: string; batteryPercent: number; externalPower: boolean; freeBytes: number; rolloutBucket: number }`
- `Offer`: `{ version: string; hardwareIds: number[]; minBatteryPercent: number; sizeBytes: number; rolloutPercent: number; mandatory: boolean }`

Returns every reason the device may not take the release, in this order (`[]` means eligible):

1. `"wrong-hardware"`: `hardwareId` is not in `hardwareIds`
2. `"not-newer"`: the release version is not strictly newer than the device's
3. `"low-battery"`: `batteryPercent < minBatteryPercent` and there is no external power
4. `"insufficient-space"`: `freeBytes < sizeBytes`
5. `"not-in-rollout"`: `rolloutBucket >= rolloutPercent` and the release is not mandatory

Throws `RangeError` if `rolloutBucket` is not an integer from 0 to 99, or `rolloutPercent` is not an integer from 0 to 100.

Examples:

- device `{ hardwareId: 7, version: "1.0.0", batteryPercent: 80, externalPower: false, freeBytes: 1000, rolloutBucket: 10 }`, release `{ version: "1.1.0", hardwareIds: [7], minBatteryPercent: 50, sizeBytes: 1000, rolloutPercent: 25, mandatory: false }` → `[]`
- same release, same device but `batteryPercent: 20, rolloutBucket: 25` → `["low-battery", "not-in-rollout"]`
