# Wearable companion core: discovery, connection, updates and messaging

Create `src/index.ts` (TypeScript). Use only the standard library. The code is pure logic: no Bluetooth, network, storage, clock or randomness. Every such value is passed in as an argument. Export the seven functions below. Functions must not modify their arguments.

## 1. Ranking scan results

`rankDevices(ads, opts)`

- `ads`: `{ id: string; name: string | null; rssi: number; seenAt: number }[]`, in any order.
- `opts`: `{ namePrefix: string; nowMs: number; maxAgeMs: number }`
- Returns `{ id: string; name: string; rssi: number; bars: 0 | 1 | 2 | 3 }[]`

Rules:
- First discard advertisements whose age (`nowMs - seenAt`) is greater than `maxAgeMs` (an age equal to it is kept), and those with `rssi` equal to 127 (meaning "not available").
- Group what remains by `id`. A device's `rssi` is the mean of its readings, rounded to the nearest integer, with exact halves rounded towards positive infinity (-60.5 becomes -60).
- A device's name is the non-null name of its latest (largest `seenAt`) remaining advertisement that has one. Devices with no name are left out.
- Keep only devices whose name starts with `namePrefix`, ignoring case. The returned name keeps its original case.
- `bars`, from the rounded rssi: 3 if >= -60, otherwise 2 if >= -75, otherwise 1 if >= -90, otherwise 0.
- Sort by rssi, strongest (highest) first; ties by `id` in ascending code-unit order.

Examples (`opts = { namePrefix: "fit", nowMs: 10000, maxAgeMs: 5000 }`):
- `[{id:"a",name:"FitBand",rssi:-60,seenAt:9000},{id:"a",name:null,rssi:-61,seenAt:9500},{id:"b",name:"Fit2",rssi:-80,seenAt:5000}]` → `[{id:"a",name:"FitBand",rssi:-60,bars:3},{id:"b",name:"Fit2",rssi:-80,bars:1}]`
- `[{id:"c",name:"Fit",rssi:127,seenAt:9000},{id:"d",name:"Other",rssi:-50,seenAt:9000},{id:"e",name:"fit",rssi:-91,seenAt:9000}]` → `[{id:"e",name:"fit",rssi:-91,bars:0}]`

## 2. Reconnect delay

`reconnectDelay(attempt, opts, random)` with `opts: { baseMs: number; maxMs: number }` returns a number of milliseconds.

- Let `d` be `baseMs * 2^(attempt - 1)`, capped at `maxMs`. The result is `d/2 + random * d/2`, rounded down.
- Throws `RangeError` if `attempt` is not an integer >= 1, or `random` is not in `[0, 1)`.

Examples (`opts = { baseMs: 1000, maxMs: 30000 }`):
- `reconnectDelay(1, opts, 0)` → `500`
- `reconnectDelay(3, opts, 0.5)` → `3000`
- `reconnectDelay(10, opts, 0)` → `15000`

## 3. Connection state

`connectionReducer(state, event)` returns the next state.

- `state`: `{ status: "idle" | "connecting" | "syncing" | "ready" | "waiting"; deviceId: string | null; attempt: number }`
- `event`: `{ type: "connect"; deviceId: string }` or `{ type: "connected" | "synced" | "lost" | "retry" | "disconnect" }`

Transitions:
- `connect`, from `idle` or `waiting`: `connecting`, with the event's `deviceId` and `attempt` 0.
- `connected`, from `connecting`: `syncing`.
- `synced`, from `syncing`: `ready`, `attempt` 0.
- `lost`, from `connecting`, `syncing` or `ready`: `waiting`, `attempt` increased by 1. If the increased value would exceed 5, give up instead: `idle`, `deviceId` null, `attempt` 0.
- `retry`, from `waiting`: `connecting` (`attempt` unchanged).
- `disconnect`, from any status: `idle`, `deviceId` null, `attempt` 0.

Fields not mentioned keep their values. Any status/event combination not listed above returns the very same state object that was passed in.

Examples:
- `{status:"idle",deviceId:null,attempt:0}` + `{type:"connect",deviceId:"a"}` → `{status:"connecting",deviceId:"a",attempt:0}`
- `{status:"ready",deviceId:"a",attempt:0}` + `{type:"lost"}` → `{status:"waiting",deviceId:"a",attempt:1}`
- `{status:"connecting",deviceId:"a",attempt:5}` + `{type:"lost"}` → `{status:"idle",deviceId:null,attempt:0}`

## 4. Firmware update check

`checkFirmware(installed, releases, batteryPercent, charging)`

- `releases`: `{ version: string; minFrom?: string; mandatory: boolean }[]`, in any order.
- Returns `{ action: "none" | "blocked" | "update"; version: string | null; mandatory: boolean }`

Rules:
- A version is one to three dot-separated groups of decimal digits. Missing groups are 0, and groups compare as numbers (`1.10` > `1.9`; `2` equals `2.0.0`). If `installed`, or any release's `version` or `minFrom`, is not a valid version, throw an `Error`.
- A release is eligible if its version is greater than `installed` and it either has no `minFrom` or `installed >= minFrom`. The target is the highest eligible release.
- With no target, return `{ action: "none", version: null, mandatory: false }`.
- `mandatory` is true if any release in the list (eligible or not) is marked mandatory and has a version greater than `installed` and no greater than the target.
- The action is `"blocked"` if `batteryPercent < 40` and not `charging`, otherwise `"update"`. In both cases `version` is the target's version string exactly as given.

Examples:
- `checkFirmware("1.2.0", [{version:"1.3",mandatory:true},{version:"1.4.0",mandatory:false}], 80, false)` → `{action:"update",version:"1.4.0",mandatory:true}`
- `checkFirmware("1.0.0", [{version:"2.0.0",minFrom:"1.5",mandatory:false}], 90, true)` → `{action:"none",version:null,mandatory:false}`
- `checkFirmware("1.9", [{version:"1.10",mandatory:false}], 39, false)` → `{action:"blocked",version:"1.10",mandatory:false}`

## 5. Splitting a payload into frames

`chunkPayload(payload: Uint8Array, mtu: number): Uint8Array[]`

- A frame is at most `mtu - 3` bytes long: a 2-byte header followed by data. So each frame carries up to `mtu - 5` payload bytes, and every frame except the last is full.
- Header byte 0 is the frame's index, starting at 0. Byte 1 is flags: `0x01` set on the first frame, `0x02` on the last (a single frame has `0x03`).
- An empty payload produces one frame with no data.
- Throws `RangeError` if `mtu` is not an integer >= 23, or if more than 256 frames would be needed.

Examples:
- `chunkPayload(Uint8Array.of(9,8,7), 23)` → `[Uint8Array.of(0,3,9,8,7)]`
- `chunkPayload(new Uint8Array(0), 23)` → `[Uint8Array.of(0,3)]`
- A 20-byte payload with `mtu` 23 gives two frames: `[0,1, first 18 bytes]` and `[1,2, last 2 bytes]`.

## 6. Merging device settings

`mergeSettings(base, phone, watch)`, each a `Record<string, string | number | boolean>`. `base` is the last synced copy.

Returns `{ merged: Record<string, string | number | boolean>; conflicts: string[]; toPhone: string[]; toWatch: string[] }`

For each key in any of the three, where a missing key counts as a value of its own ("deleted"), and values compare with `===`:
- if phone and watch agree, take that;
- else if phone equals base, take watch;
- else if watch equals base, take phone;
- else take phone and list the key in `conflicts`.

A deleted result means the key is absent from `merged` (not present with `undefined`). `toPhone` lists the keys whose merged state (value or absence) differs from `phone`; `toWatch` likewise for `watch`. All three lists are sorted in ascending code-unit order.

Examples:
- `mergeSettings({a:1,b:2}, {a:1,b:3}, {a:5,b:2})` → `{merged:{a:5,b:3},conflicts:[],toPhone:["a"],toWatch:["b"]}`
- `mergeSettings({a:1}, {a:2}, {})` → `{merged:{a:2},conflicts:["a"],toPhone:[],toWatch:["a"]}`

## 7. Forwarding a notification

`formatNotification(note, prefs, minuteOfDay): string | null`

- `note`: `{ app: string; title: string; body: string }`
- `prefs`: `{ mutedApps: string[]; priorityApps: string[]; quietStart: number; quietEnd: number; maxBytes: number }`
- `minuteOfDay`, `quietStart`, `quietEnd` are integers from 0 to 1439.

Rules:
- Throws `RangeError` if `maxBytes < 3`, whatever the other inputs.
- Returns null if `app` is in `mutedApps` (exact match).
- Quiet hours run from `quietStart` (inclusive) to `quietEnd` (exclusive), wrapping past midnight if start is greater than end. If they are equal there are no quiet hours. During quiet hours return null unless the app is in `priorityApps`. Muting overrides priority.
- In `title` and `body`, replace each run of whitespace with a single space and trim both ends. Join them with `": "`; if one is empty use only the other; if both are empty return null.
- If the text's UTF-8 length is at most `maxBytes`, return it. Otherwise return the longest prefix made of whole code points which, followed by `"…"` (U+2026, 3 bytes), fits in `maxBytes`, followed by that `"…"`. The prefix is not trimmed again.

Examples (`prefs = { mutedApps: ["ads"], priorityApps: ["phone"], quietStart: 1320, quietEnd: 420, maxBytes: 10 }`):
- `formatNotification({app:"chat",title:" Al ",body:"hi\n there"}, prefs, 600)` → `"Al: hi …"`
- `formatNotification({app:"chat",title:"Al",body:"yo"}, prefs, 0)` → `null`
- `formatNotification({app:"phone",title:"",body:"Mum"}, prefs, 0)` → `"Mum"`
