# Core logic for a Bluetooth wearable companion app

Create `src/index.ts` (TypeScript; you may add other files under `src/`) exporting the eight functions below. Use only the standard library. All functions are pure: they must not modify their arguments, read the clock or use randomness. Timestamps are milliseconds since the Unix epoch. Relative imports must include the `.ts` extension, and only type syntax that can be stripped is allowed (no `enum`, `namespace` or constructor parameter properties; use `import type` for type-only imports).

## 1. Heart rate characteristic

`parseHeartRate(data: Uint8Array): { bpm: number; contact: boolean | null; energy: number | null; rrMs: number[] }`

Decodes a Bluetooth Heart Rate Measurement value. Byte 0 holds flags; the fields follow in this order, and multi-byte numbers are little-endian unsigned.

- Bit 0: if 0, the heart rate is one byte; if 1, two bytes.
- Bit 2: sensor contact is supported. If set, `contact` is the value of bit 1 as a boolean; if clear, `contact` is `null` whatever bit 1 says.
- Bit 3: a two-byte energy expended field follows the heart rate. Otherwise `energy` is `null`.
- Bit 4: all remaining bytes are two-byte RR intervals in units of 1/1024 s. Each is converted to milliseconds and rounded with `Math.round`. The remaining byte count may be zero. If bit 4 is clear, `rrMs` is `[]` and any extra bytes are ignored.
- Bits 5–7 are ignored.

Throw a `RangeError` if the data is empty, is too short for a field announced by the flags, or has an odd number of RR bytes.

Examples:
- bytes `[0x00, 72]` → `{ bpm: 72, contact: null, energy: null, rrMs: [] }`
- bytes `[0x1F, 0x2C, 0x01, 0x0A, 0x00, 0x00, 0x04]` → `{ bpm: 300, contact: true, energy: 10, rrMs: [1000] }`

## 2. Reassembling a chunked message

`assembleMessage(packets: Uint8Array[]): { complete: true; payload: Uint8Array } | { complete: false; missing: number[] }`

Each packet is `[index, total, ...payload, checksum]`, where `index` is 0-based and `checksum` is the sum of all preceding bytes of that packet modulo 256. The payload may be empty.

- A packet is invalid, and silently ignored, if it is shorter than 3 bytes, its checksum is wrong, its `total` is 0, or `index >= total`.
- The message's total is that of the first valid packet in array order. Valid packets with a different total are ignored.
- Packets may arrive in any order. If an index occurs more than once, the last valid one in array order wins.
- When every index is present, return the payloads joined in index order. Otherwise return the missing indexes in ascending order. With no valid packets, return `{ complete: false, missing: [] }`.

Examples (packets shown as byte lists):
- `[[1,2,30,33], [0,2,10,20,32]]` → `{ complete: true, payload: Uint8Array [10,20,30] }`
- `[[1,3,5,9]]` → `{ complete: false, missing: [0, 2] }`

## 3. Merging synced samples

`mergeSamples(existing: Sample[], incoming: Sample[]): { samples: Sample[]; added: number; updated: number }`

where `Sample` is `{ timestamp: number; type: "hr" | "spo2" | "temp"; value: number }`.

- Two samples are the same reading if both `timestamp` and `type` match. Incoming overrides existing; within one array, a later entry overrides an earlier one.
- `samples` holds one entry per reading, sorted by timestamp ascending, then by type (`"hr"`, `"spo2"`, `"temp"`).
- `added` counts readings in the result that were not in `existing`. `updated` counts readings that were in `existing` and whose final value differs from the value `existing` had (after resolving its own duplicates).

Examples:
- existing `[{timestamp:2,type:"hr",value:60}]`, incoming `[{timestamp:2,type:"hr",value:65}, {timestamp:1,type:"temp",value:36.5}]` → `{ samples: [{timestamp:1,type:"temp",value:36.5}, {timestamp:2,type:"hr",value:65}], added: 1, updated: 1 }`
- existing `[]`, incoming `[{timestamp:5,type:"spo2",value:97}, {timestamp:5,type:"hr",value:70}]` → `{ samples: [{timestamp:5,type:"hr",value:70}, {timestamp:5,type:"spo2",value:97}], added: 2, updated: 0 }`

## 4. Daily steps from a device counter

`dailySteps(readings: { timestamp: number; counter: number }[], utcOffsetMinutes: number): { date: string; steps: number }[]`

The wearable reports a running 16-bit step counter (0–65535).

- Process readings in timestamp order (input may be unsorted). Among readings with equal timestamps, only the last in input order is used.
- The steps between consecutive readings are `current - previous` when `current >= previous`. When the counter went down: if `previous >= 60000` and `current <= 5000` it wrapped around, giving `65536 - previous + current`; otherwise the device restarted, giving `current`.
- Those steps belong to the local date of the later reading. The local time is the timestamp plus `utcOffsetMinutes` (positive means ahead of UTC). The first reading contributes 0.
- Return one entry for every local date that has at least one reading (even with 0 steps), dates formatted `YYYY-MM-DD`, ascending. Empty input gives `[]`.

Examples (`T = Date.UTC(2026, 0, 1, 23, 0)`, `H = 3600000`; readings written as `(timestamp, counter)`):
- `(T, 100)`, `(T+2*H, 250)`, offset `0` → `[{date:"2026-01-01",steps:0}, {date:"2026-01-02",steps:150}]`
- `(T, 65500)`, `(T+1000, 20)`, offset `-60` → `[{date:"2026-01-01",steps:56}]`

## 5. Time in heart rate zones

`heartRateZones(samples: { timestamp: number; bpm: number }[], maxHr: number, maxGapMs: number): number[]`

Returns six totals in milliseconds, for zones 0 to 5. The zone depends on heart rate as a percentage of `maxHr`: below 50 is zone 0, 50 to below 60 is zone 1, 60 to below 70 is zone 2, 70 to below 80 is zone 3, 80 to below 90 is zone 4, and 90 or more is zone 5.

- Samples are processed in timestamp order (input may be unsorted).
- Each sample lasts until the next sample, but at most `maxGapMs`. The last sample lasts 0.
- A sample with `bpm` 0 means no reading: its duration is not counted in any zone, though it still ends the previous sample.
- Throw a `RangeError` if `maxHr <= 0`.

Examples (samples written as `(timestamp, bpm)`):
- `[(0, 100), (1000, 180), (3000, 90)]`, `maxHr` 200, `maxGapMs` 5000 → `[0, 1000, 0, 0, 0, 2000]`
- `[(0, 120), (60000, 0), (61000, 80)]`, `maxHr` 200, `maxGapMs` 10000 → `[0, 0, 10000, 0, 0, 0]`

## 6. Connection state

`connectionReducer(state: ConnectionState, event: ConnectionEvent): ConnectionState`

`ConnectionState` is `{ status: "idle" | "scanning" | "connecting" | "syncing" | "ready" | "reconnecting"; deviceId: string | null; attempt: number }`. `ConnectionEvent` is `{ type: ... }` with one of the types below; `DEVICE_SELECTED` also carries `deviceId: string`. The initial state is `{ status: "idle", deviceId: null, attempt: 0 }`.

| event | allowed from | result |
|---|---|---|
| `SCAN_START` | idle | scanning |
| `DEVICE_SELECTED` | scanning | connecting, with that `deviceId`, attempt 0 |
| `CONNECTED` | connecting, reconnecting | syncing, attempt 0 |
| `SYNC_DONE` | syncing | ready |
| `SYNC_REQUEST` | ready | syncing |
| `LINK_LOST` | connecting, syncing, ready | reconnecting, attempt 1 |
| `LINK_LOST` | reconnecting | reconnecting, attempt + 1; but if that would exceed 5, the initial state |
| `DISCONNECT` | any state except idle | the initial state |

Fields not mentioned are kept. An event not allowed in the current status returns the very same state object that was passed in.

Examples:
- `{status:"scanning",deviceId:null,attempt:0}` + `{type:"DEVICE_SELECTED",deviceId:"a1"}` → `{status:"connecting",deviceId:"a1",attempt:0}`
- `{status:"reconnecting",deviceId:"a1",attempt:5}` + `{type:"LINK_LOST"}` → `{status:"idle",deviceId:null,attempt:0}`

## 7. Reconnect delay

`reconnectDelay(attempt: number, options?: { baseMs?: number; maxMs?: number; random?: number }): number`

Let `d = min(baseMs * 2^(attempt - 1), maxMs)`, with `baseMs` defaulting to 1000 and `maxMs` to 30000. Without `random`, return `d`. With `random` (a number in [0, 1)), return `Math.round(d / 2 + random * d / 2)`. Throw a `RangeError` if `attempt` is not an integer of at least 1, or `random` is given and is outside [0, 1).

Examples:
- `reconnectDelay(3)` → `4000`
- `reconnectDelay(10, { random: 0.5 })` → `22500`

## 8. "Last synced" label

`formatLastSync(lastSync: number | null, now: number): string`

- `null` → `"Never"`.
- Less than 60 seconds elapsed (including a `lastSync` later than `now`) → `"Just now"`.
- Otherwise, less than 60 minutes → `"N min ago"`.
- Otherwise, less than 24 hours → `"N h ago"`.
- Otherwise `"1 day ago"` or `"N days ago"`.

`N` is the number of whole minutes, hours or days elapsed (rounded down).

Examples:
- `formatLastSync(0, 150000)` → `"2 min ago"`
- `formatLastSync(0, 172800000)` → `"2 days ago"`
