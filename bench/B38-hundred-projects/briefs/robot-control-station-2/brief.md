# Robot control station: link and safety core

Implement the logic a control station uses to talk to a machine reliably and safely: framing bytes, measuring packet loss, judging link health, retrying commands, raising telemetry alarms and deciding which operator is in control.

Create `src/index.ts` (TypeScript; you may add other files under `src/`) and export the functions below from it. Use only the standard library. Everything is pure: no I/O, no clock, no randomness. Times are numbers in milliseconds, passed in as arguments. No function may modify its arguments. "Throws `RangeError`" means an instance of `RangeError`. Inputs not described as errors can be assumed well formed.

## 1. Framing

```ts
encodeFrame(type: number, seq: number, payload: number[]): number[]
decodeFrames(bytes: number[]): { frames: { type: number; seq: number; payload: number[] }[]; rest: number[]; dropped: number }
```

A frame is the bytes `0xAA, length, type, seq, ...payload, checksum`. `length` is the number of payload bytes. `checksum` is the sum of `length`, `type`, `seq` and all payload bytes, modulo 256 (the start byte is not included).

`encodeFrame` throws `RangeError` if `type`, `seq` or any payload element is not an integer from 0 to 255, or if the payload has more than 255 elements.

`decodeFrames` reads a buffer of received bytes (all integers 0–255) from the front:

- A byte that is not `0xAA` where a frame should start is discarded and counted in `dropped`.
- At a `0xAA`, if the buffer does not yet hold the whole frame (including the case where the length byte is missing), decoding stops, and `rest` is everything from that `0xAA` to the end. This applies even if a complete frame could be found further inside those bytes.
- If the whole frame is there but the checksum is wrong, only the `0xAA` is discarded (adding 1 to `dropped`), and scanning resumes at the very next byte.
- Otherwise the frame is added to `frames` and scanning resumes after its checksum. A `0xAA` inside a valid frame has no special meaning.

`rest` is `[]` when nothing is left over.

Examples:

- `encodeFrame(1, 2, [10, 20])` → `[170, 2, 1, 2, 10, 20, 35]`
- `encodeFrame(200, 100, [])` → `[170, 0, 200, 100, 44]`
- `decodeFrames([7, 170, 0, 1, 5, 6, 170, 1])` → `{ frames: [{ type: 1, seq: 5, payload: [] }], rest: [170, 1], dropped: 1 }`
- `decodeFrames([170, 0, 1, 5, 99])` → `{ frames: [], rest: [], dropped: 5 }`

## 2. Packet loss

```ts
trackSequence(seqs: number[]): { received: number; lost: number; duplicates: number; late: number; lossRatio: number }
```

`seqs` are the sequence numbers of packets in arrival order. They count 0–255 and then wrap to 0. Throws `RangeError` if any element is not an integer from 0 to 255.

Each packet is placed on an unbounded, non-wrapping timeline of positions. The first packet sets the highest position. For each later packet, let `d = (seq - seq of the highest position + 256) % 256`:

- `d` from 1 to 127: the packet is `d` positions ahead. It becomes the new highest, and the `d - 1` positions skipped over become missing.
- `d` equal to 0: a duplicate.
- `d` from 128 to 255: the packet is `256 - d` positions behind the highest. If that position is currently missing, it counts in `late` and is no longer missing. Otherwise it counts as a duplicate (this includes positions before the first packet).

`received` counts the distinct packets accepted: the first, every one that moved the highest position, and every late one. `lost` is the number of positions still missing at the end. `lossRatio` is `lost / (received + lost)`, unrounded, and 0 for empty input.

Examples:

- `trackSequence([254, 255, 2, 0, 2])` → `{ received: 4, lost: 1, duplicates: 1, late: 1, lossRatio: 0.2 }`
- `trackSequence([10, 13])` → `{ received: 2, lost: 2, duplicates: 0, late: 0, lossRatio: 0.5 }`

## 3. Link health

```ts
linkStatus(heartbeats: number[], now: number, options: { degradedAfterMs: number; lostAfterMs: number; recoveryCount: number }):
  { status: "never" | "ok" | "degraded" | "lost"; ageMs: number | null }
```

`heartbeats` are arrival times, in any order. Times later than `now` are ignored. Equal times count as separate heartbeats.

- No heartbeats left: `"never"`, with `ageMs: null`.
- Otherwise `ageMs` is `now` minus the latest heartbeat. If `ageMs >= lostAfterMs`, the status is `"lost"`; else if `ageMs >= degradedAfterMs`, it is `"degraded"`.
- Otherwise the link is fresh. If there has ever been a gap of at least `lostAfterMs` between two consecutive heartbeats, then at least `recoveryCount` heartbeats are needed since the most recent such gap (counting the one that ended it); with fewer, the status is `"degraded"`. In all other cases it is `"ok"`.

Throws `RangeError` unless `0 < degradedAfterMs < lostAfterMs` and `recoveryCount` is an integer of at least 1.

Examples, with `o = { degradedAfterMs: 500, lostAfterMs: 2000, recoveryCount: 3 }`:

- `linkStatus([0, 100], 700, o)` → `{ status: "degraded", ageMs: 600 }`
- `linkStatus([0, 5000, 5100], 5200, o)` → `{ status: "degraded", ageMs: 100 }`
- `linkStatus([0, 5000, 5100, 5200], 5200, o)` → `{ status: "ok", ageMs: 0 }`

## 4. Command retries

```ts
stepCommands(
  pending: { id: string; sentAt: number; attempts: number }[],
  event: { type: "send"; id: string; now: number } | { type: "ack"; id: string } | { type: "tick"; now: number },
  config: { timeoutMs: number; maxAttempts: number },
): { pending: { id: string; sentAt: number; attempts: number }[]; transmit: string[]; failed: string[] }
```

Applies one event to the list of unacknowledged commands. `transmit` lists the ids to put on the wire now; `failed` lists the ids given up on now. `timeoutMs` is positive and `maxAttempts` is an integer of at least 1.

- `send`: appends `{ id, sentAt: now, attempts: 1 }` and transmits the id. Throws an `Error` if that id is already pending.
- `ack`: removes the id. An unknown id is ignored.
- `tick`: a command is due when `now - sentAt >= timeoutMs * 2^(attempts - 1)` (the wait doubles after each attempt). A due command with `attempts < maxAttempts` gets `attempts + 1` and `sentAt: now`, and is transmitted. A due command that has used all its attempts is removed and reported in `failed`. Others are unchanged.

The order of `pending`, `transmit` and `failed` follows the order of the input list.

Examples, with `c = { timeoutMs: 100, maxAttempts: 2 }`:

- `stepCommands([], { type: "send", id: "a", now: 0 }, c)` → `{ pending: [{ id: "a", sentAt: 0, attempts: 1 }], transmit: ["a"], failed: [] }`
- `stepCommands([{ id: "a", sentAt: 0, attempts: 2 }, { id: "b", sentAt: 100, attempts: 1 }], { type: "tick", now: 200 }, c)` → `{ pending: [{ id: "b", sentAt: 200, attempts: 2 }], transmit: ["b"], failed: ["a"] }`

## 5. Telemetry alarms

```ts
evaluateAlarm(
  samples: { t: number; value: number }[],
  rule: { direction: "above" | "below"; trigger: number; clear: number; holdMs: number },
): { t: number; active: boolean }[]
```

`samples` are in time order. The alarm starts inactive, and the result lists only its changes of state, each stamped with the time of the sample that caused it.

- A sample breaches when `value >= trigger` (`"above"`) or `value <= trigger` (`"below"`).
- While inactive: a run of consecutive breaching samples starts at its first sample. The alarm becomes active at the first sample in the run with `t - runStart >= holdMs`. A non-breaching sample ends the run.
- While active: the alarm clears at the first sample with `value < clear` (`"above"`) or `value > clear` (`"below"`), with no hold time. A new run must then start from scratch.
- Samples whose value is not finite (`NaN`, `±Infinity`) are ignored completely: they neither start, end nor break a run, and do not clear the alarm.

Throws `RangeError` if `holdMs` is negative, if `direction` is `"above"` and `clear > trigger`, or if it is `"below"` and `clear < trigger`.

Examples:

- `evaluateAlarm([{t:0,value:80},{t:50,value:85},{t:100,value:82},{t:200,value:75},{t:300,value:69}], { direction: "above", trigger: 80, clear: 70, holdMs: 100 })` → `[{ t: 100, active: true }, { t: 300, active: false }]`
- `evaluateAlarm([{t:0,value:10},{t:10,value:12}], { direction: "below", trigger: 10, clear: 11, holdMs: 0 })` → `[{ t: 0, active: true }, { t: 10, active: false }]`

## 6. Operator control

```ts
resolveControl(
  events: ({ t: number; operator: string; action: "claim"; priority: number }
         | { t: number; operator: string; action: "release" | "input" })[],
  now: number,
  idleTimeoutMs: number,
): { holder: string | null; rejected: number[] }
```

At most one operator holds control. `events` are in time order; those with `t > now` are ignored entirely. Before each event, and once more at `now` after the last one, a holder whose last accepted `claim` or `input` is `idleTimeoutMs` or more in the past loses control.

- `claim` is accepted if nobody holds control, if the claimant already holds it (their priority is replaced by the new one, which may be lower), or if its priority is strictly higher than the holder's. The claimant becomes the holder.
- `release` and `input` are accepted only from the current holder. `release` frees control.

Every accepted `claim` or `input` restarts the holder's idle timer. Rejected events change nothing; `rejected` holds their indices in `events`, ascending. Throws `RangeError` if `idleTimeoutMs` is not positive.

Examples:

- `resolveControl([{t:0,operator:"ann",action:"claim",priority:1},{t:10,operator:"bob",action:"claim",priority:1},{t:20,operator:"bob",action:"input"}], 100, 1000)` → `{ holder: "ann", rejected: [1, 2] }`
- `resolveControl([{t:0,operator:"ann",action:"claim",priority:1}], 1000, 1000)` → `{ holder: null, rejected: [] }`
