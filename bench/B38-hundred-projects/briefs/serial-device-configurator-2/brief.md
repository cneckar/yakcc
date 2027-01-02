# Serial device configurator: connection and live-data core

Write the core logic in TypeScript in `src/index.ts` (you may add other files under `src/`). Use only the standard library. Everything is pure: no I/O, no clock, no randomness; time is always passed in (milliseconds). No function may modify its arguments. Export all the functions below from `src/index.ts`.

## 1. Splitting incoming text into lines

`createLineBuffer(): LineBuffer`
`feedLines(buffer: LineBuffer, chunk: string, maxLength: number): { buffer: LineBuffer; lines: string[]; overflows: number }`

`LineBuffer` is a type of your choosing; callers only pass it back in. Text arrives in arbitrary chunks. `lines` holds the lines completed by this chunk, without terminators; `buffer` carries the state to the next call.

- A terminator is `\n`, `\r`, or `\r\n`. `\r\n` is a single terminator even when split across two chunks. A `\r` ends its line at once, without waiting for the next chunk.
- Empty lines are never returned.
- A line may be at most `maxLength` characters long (exactly `maxLength` is fine). A longer line is dropped whole: it is counted once in `overflows`, in the call during which its length first exceeds `maxLength`, and everything up to and including its next terminator is discarded, across as many chunks as it takes. `overflows` counts only this call.
- `maxLength` must be a positive integer, otherwise throw `RangeError`.

Examples (`b0 = createLineBuffer()`):
- `feedLines(b0, "a=1\r\nb=", 10)` gives lines `["a=1"]`, overflows `0`. Feeding `"2\n\n"` to the returned buffer gives lines `["b=2"]`, overflows `0`.
- `feedLines(b0, "abcdef\nok\n", 3)` gives lines `["ok"]`, overflows `1`.

## 2. Ranking serial ports

`rankPorts(ports: PortInfo[], filters: PortFilter[], preferredSerial?: string): PortInfo[]`

`PortInfo = { path: string; vendorId?: string; productId?: string; serialNumber?: string }`
`PortFilter = { vendorId: string; productId?: string }`

- A USB ID is an optional `0x` or `0X` prefix followed by 1 to 4 hex digits. IDs are compared by numeric value, so `"0x0403"`, `"403"` and `"0403"` are equal, and letter case does not matter.
- A malformed ID in any filter throws `TypeError` (even if there are no ports). A malformed ID on a port is treated as absent.
- A port matches a filter when the vendor IDs are equal and, if the filter has a `productId`, the product IDs are equal too. A port lacking a needed ID does not match.
- With a non-empty `filters`, ports matching no filter are left out. With an empty `filters`, all ports are kept.
- Order: first, ports whose `serialNumber` equals `preferredSerial` (only when it is given; it never brings back a left-out port). Then by the index of the first filter the port matches. Then by path in natural order.
- Natural order: cut each path into maximal runs of digits and of non-digits and compare run by run. Two digit runs compare by numeric value; any other pair compares as strings by character code. If all compared runs are equal and one path has fewer runs, it comes first. If the paths are still tied (such as `COM1` and `COM01`), compare the whole paths by character code.

Examples:
- `rankPorts([{path:"COM10"},{path:"COM2"}], [])` gives `[{path:"COM2"},{path:"COM10"}]`.
- With `a = {path:"/dev/ttyUSB0", vendorId:"1a86", productId:"7523"}`, `b = {path:"/dev/ttyUSB1", vendorId:"0403", productId:"6001"}`, `c = {path:"/dev/ttyS0"}`: `rankPorts([c,a,b], [{vendorId:"0x403"},{vendorId:"1A86", productId:"7523"}])` gives `[b, a]`.

## 3. Choosing what to poll

`duePolls(items: PollItem[], now: number, limit: number): string[]`

`PollItem = { id: string; intervalMs: number; lastPolledMs: number | null; priority: number }`

- An item with `intervalMs` of `0` is disabled and never due. Otherwise it is due if it was never polled (`null`), if `now - lastPolledMs >= intervalMs`, or if `lastPolledMs > now` (the clock went backwards).
- Order due items by: higher `priority` first; then never-polled before polled; then greater lateness first, where lateness is `now - lastPolledMs - intervalMs` (`0` for never-polled items and for the clock-went-backwards case); then `id` by character code.
- Return the ids of at most `limit` items in that order.
- Throw `RangeError` if `limit` is not a non-negative integer or any item has a negative `intervalMs`.

Examples:
- `duePolls([{id:"temp",intervalMs:100,lastPolledMs:800,priority:1},{id:"volt",intervalMs:100,lastPolledMs:500,priority:1},{id:"rpm",intervalMs:100,lastPolledMs:950,priority:9}], 1000, 5)` gives `["volt","temp"]`.
- `duePolls([{id:"a",intervalMs:10,lastPolledMs:0,priority:1},{id:"b",intervalMs:10,lastPolledMs:null,priority:1}], 100, 1)` gives `["b"]`.

## 4. Request, timeout and retry

`createRequest(): RequestState`
`stepRequest(state: RequestState, event: RequestEvent, config: RequestConfig): { state: RequestState; action: "none" | "transmit" | "complete" | "give-up" }`

`RequestState = { status: "idle" | "waiting" | "backoff" | "done" | "failed"; attempts: number; deadlineMs: number | null }`
`RequestEvent = { type: "send" | "tick" | "ack"; now: number } | { type: "nak"; now: number; reason: "busy" | "invalid" }`
`RequestConfig = { timeoutMs: number; maxAttempts: number; retryDelayMs: number }`

A new request is `{status:"idle", attempts:0, deadlineMs:null}`. The reply timeout for attempt number n is `timeoutMs * 2^(n-1)`. "Starting an attempt" means: `attempts` goes up by one, status becomes `waiting`, `deadlineMs` becomes `now` plus that attempt's timeout, action `transmit`.

- `idle` + `send`: start an attempt.
- `waiting` + `tick` with `now >= deadlineMs`: start another attempt if `attempts < maxAttempts`, else fail.
- `waiting` or `backoff` + `ack`: status `done`, action `complete` (even if the deadline has passed).
- `waiting` + `nak` `invalid`: fail.
- `waiting` + `nak` `busy`: if `attempts < maxAttempts`, status `backoff`, `deadlineMs = now + retryDelayMs`, action `none`; else fail.
- `backoff` + `tick` with `now >= deadlineMs`: start an attempt.
- Every other combination leaves the state unchanged with action `none`.

"Fail" means status `failed`, action `give-up`. `done` and `failed` have `deadlineMs: null`; `attempts` is kept. `stepRequest` throws `RangeError` if `timeoutMs <= 0`, `maxAttempts` is not a positive integer, or `retryDelayMs < 0`.

Examples, with `cfg = {timeoutMs:100, maxAttempts:3, retryDelayMs:50}`:
- `stepRequest(createRequest(), {type:"send", now:1000}, cfg)` gives `{state:{status:"waiting",attempts:1,deadlineMs:1100}, action:"transmit"}`.
- `stepRequest({status:"waiting",attempts:1,deadlineMs:1100}, {type:"tick", now:1100}, cfg)` gives `{state:{status:"waiting",attempts:2,deadlineMs:1300}, action:"transmit"}`.

## 5. Planning setting writes

`planWrites(defs: SettingDef[], current: Record<string, number>, desired: Record<string, number>): { writes: { id: string; value: number }[]; rebootRequired: boolean; errors: { id: string; code: "unknown" | "read-only" | "out-of-range" }[] }`

`SettingDef = { id: string; min: number; max: number; readOnly?: boolean; requiresReboot?: boolean; after?: string[] }` (ids in `defs` are unique).

Each key of `desired` is checked in this order:
1. No definition with that id: error `unknown`.
2. Value equals the one in `current`: nothing to do, no error (even if read-only or out of range).
3. Setting is read-only: error `read-only`.
4. Value is not finite, or outside `min`..`max` (both inclusive): error `out-of-range`.
5. Otherwise it is written. A key missing from `current` counts as changed.

- `errors` is sorted by `id` by character code. If there is any error, `writes` is empty and `rebootRequired` is `false`.
- Order of writes: a setting is written after every setting in its `after` list that is also being written (ids in `after` that are not being written are ignored, and impose nothing indirectly). Build the order one write at a time: among the settings whose prerequisites are all already placed, take one without `requiresReboot` before one with it, and otherwise the one appearing first in `defs`.
- If no order is possible because of a cycle among the settings being written, throw `Error`. (With errors present, return them and do not check for cycles.)
- `rebootRequired` is `true` if any write has `requiresReboot`.

Examples, with `defs = [{id:"baud",min:1,max:8,requiresReboot:true},{id:"gain",min:0,max:10,after:["mode"]},{id:"mode",min:0,max:3}]`:
- `planWrites(defs, {baud:1,gain:0,mode:0}, {baud:2,gain:5,mode:1})` gives `{writes:[{id:"mode",value:1},{id:"gain",value:5},{id:"baud",value:2}], rebootRequired:true, errors:[]}`.
- `planWrites(defs, {gain:0}, {gain:11, zz:1})` gives `{writes:[], rebootRequired:false, errors:[{id:"gain",code:"out-of-range"},{id:"zz",code:"unknown"}]}`.

## 6. Summarising live values

`summarizeSamples(samples: { t: number; value: number }[], now: number, windowMs: number, staleMs: number): { count: number; min: number | null; max: number | null; mean: number | null; latest: number | null; stale: boolean }`

- Samples may be in any order. Samples whose `value` is not finite, or whose `t` is greater than `now`, are ignored entirely.
- The window is `now - windowMs <= t <= now`. `count`, `min`, `max`, `mean` (plain arithmetic mean, not rounded) and `latest` describe the samples in the window; with none, `count` is `0` and the other four are `null`.
- `latest` is the value with the greatest `t`; among equal `t`, the one later in the array.
- `stale` is `true` if there are no usable samples at all, or if `now` minus the greatest usable `t` is more than `staleMs`. It does not depend on the window.
- Negative `windowMs` or `staleMs` throws `RangeError`.

Examples:
- `summarizeSamples([{t:900,value:4},{t:700,value:2},{t:100,value:50}], 1000, 500, 200)` gives `{count:2,min:2,max:4,mean:3,latest:4,stale:false}`.
- `summarizeSamples([{t:100,value:7}], 1000, 500, 200)` gives `{count:0,min:null,max:null,mean:null,latest:null,stale:true}`.
