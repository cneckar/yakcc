# Core logic for an infrastructure monitoring agent

Implement the pure logic at the heart of a host monitoring agent: turning raw readings into metrics, filtering them, formatting them, alerting on them and timing retries.

Create `core/core.go` (package `core`, module `project`, Go 1.22). You may add other files in `core/`. Use only the standard library. Nothing here reads files, the network, the clock or a random source: every input is an argument. No function modifies its arguments.

Errors are exported variables, named below. A returned error must match the named variable with `errors.Is`. When a function returns an error, the values of its other results do not matter.

## 1. CPU usage

```
type CPUTimes struct { User, Nice, System, Idle, IOWait, IRQ, SoftIRQ, Steal uint64 }
func CPUUsage(prev, cur CPUTimes) (float64, error)
```

Each field is a cumulative tick counter. The result is the percentage (0 to 100, not rounded) of ticks between the two samples that were busy. The total is the sum of the increases of all eight fields. Idle time is the increase of `Idle` plus that of `IOWait`. Busy is total minus idle.

- If any field of `cur` is lower than in `prev`, return `ErrCounterReset`.
- Otherwise, if the total increase is zero, return `ErrNoElapsed`.

Examples (unlisted fields are zero):
- prev `{User:100, System:50, Idle:800}`, cur `{User:130, System:60, Idle:860}` → `40`
- prev `{}`, cur `{Steal:1, Idle:1, IOWait:2}` → `25`

## 2. Counter rate

```
func CounterRate(prev, cur uint64, elapsedSeconds float64, max uint64) (float64, error)
```

Returns the per-second increase of a cumulative counter (network bytes, disk operations). `max` is the largest value the counter can hold before it wraps to 0; `max == 0` means unknown.

- `elapsedSeconds` that is zero, negative, NaN or infinite → `ErrInterval`. This is checked first.
- If `max > 0` and either `prev` or `cur` exceeds `max` → `ErrRange`.
- If `cur >= prev`, the increase is `cur - prev`.
- If `cur < prev` and `max > 0`, the counter wrapped once: the increase counts every step from `prev` up to `max`, one step from `max` to 0, and then up to `cur`.
- If `cur < prev` and `max == 0`, the counter was reset to 0: the increase is `cur`.

Examples:
- `(1000, 4000, 10, 0)` → `300`
- `(250, 5, 2, 255)` → `5.5` (11 steps)
- `(900, 100, 4, 0)` → `25`

## 3. Memory information

```
type Memory struct { Total, Available, Used uint64; UsedPercent float64 }
func ParseMemInfo(text string) (Memory, error)
```

Parses text in the style of Linux `/proc/meminfo`, one `Key: value unit` entry per line. The key is everything before the first colon, matched exactly and case-sensitively. Only `MemTotal`, `MemAvailable`, `MemFree`, `Buffers` and `Cached` matter. All other lines, including lines without a colon, are ignored whatever they contain.

- After the colon, a line for one of those five keys must have one or two whitespace-separated fields: an unsigned base-10 integer, optionally followed by exactly `kB`. With `kB` the number is multiplied by 1024; without it, it is already in bytes. Anything else → `ErrMalformed`, even if that key would not have been needed.
- If a key appears more than once, the last occurrence wins.
- `MemTotal` absent or zero → `ErrMissing`.
- Available is `MemAvailable` if present. Otherwise it is `MemFree + Buffers + Cached`, where `MemFree` is required (`ErrMissing` if absent) and absent `Buffers` or `Cached` count as 0.
- Available is capped at Total. `Used = Total - Available`. `UsedPercent = 100 * Used / Total`, not rounded. All sizes are in bytes.

Examples:
- `"MemTotal: 1000 kB\nMemFree: 100 kB\nMemAvailable: 250 kB\n"` → `{Total:1024000, Available:256000, Used:768000, UsedPercent:75}`
- `"MemTotal: 2000\nMemFree: 300\nCached: 200\n"` → `{Total:2000, Available:500, Used:1500, UsedPercent:75}`

## 4. Name filtering

```
func FilterNames(names, include, exclude []string) []string
```

Chooses which interfaces, disks or mount points to report. In a pattern, `*` matches any run of characters (including none, and including `/`), `?` matches exactly one character (Unicode code point), and every other character matches only itself. A pattern must match the whole name, case-sensitively.

A name is kept if `include` is empty (or nil) or at least one include pattern matches it, **and** no exclude pattern matches it. Kept names stay in input order; a name that appears several times is returned only once, at its first position. If nothing is kept, return an empty, non-nil slice.

Examples:
- names `["eth0","lo","eth1","veth9"]`, include `["eth*"]`, exclude `["eth1"]` → `["eth0"]`
- names `["/","/var/lib/docker/x","/home","/"]`, include nil, exclude `["/var/*"]` → `["/","/home"]`

## 5. Exposition line

```
func FormatMetric(name string, labels map[string]string, value float64, timestampMs int64) (string, error)
```

Produces one line in the Prometheus text style: `name{k1="v1",k2="v2"} value timestamp`, with no trailing newline.

- The metric name must match `[a-zA-Z_:][a-zA-Z0-9_:]*` and every label name `[a-zA-Z_][a-zA-Z0-9_]*`, in full; otherwise return `ErrName`. This applies to all labels, including those with empty values.
- Labels are ordered by name, ascending byte order. Labels with an empty value are omitted. If no labels remain, there are no braces.
- In label values, a backslash is written as `\\`, a double quote as `\"` and a newline as `\n` (backslash followed by `n`). Other characters are unchanged.
- The value is written in plain decimal notation, never with an exponent, using the fewest digits that parse back to the same `float64`. Special values are `NaN`, `+Inf` and `-Inf`. Negative zero is written `0`.
- The timestamp, preceded by a space, is omitted when `timestampMs` is 0.

Examples:
- `("up", nil, 1, 0)` → `up 1`
- `("disk_used_bytes", {"mount":"/","dev":"sda1"}, 2500000, 1700000000000)` → `disk_used_bytes{dev="sda1",mount="/"} 2500000 1700000000000`

## 6. Threshold alerts

```
type AlertEvent struct { Index int; Firing bool }
func EvaluateAlert(samples []float64, threshold, clear float64, forCount int) ([]AlertEvent, error)
```

Runs an alert with hysteresis over samples in time order and returns each change of state. The alert starts not firing.

- While not firing, it starts firing once `forCount` consecutive samples are strictly greater than `threshold`. Emit `{Index, true}`, where `Index` is the position of the sample that completed the run.
- While firing, it resolves once `forCount` consecutive samples are strictly less than `clear`. Emit `{Index, false}` in the same way.
- A sample that does not satisfy the current condition restarts the run from zero. After a change of state, the new run starts from zero.
- A NaN sample is a missing reading: it neither extends nor breaks a run. It still occupies its index.
- `forCount < 1`, a NaN `threshold` or `clear`, or `clear > threshold` → `ErrRule`.
- With no changes, return a slice of length 0 (nil or not).

Examples:
- `([50, 91, 92, 85, 70, 70], 90, 80, 2)` → `[{2,true}, {5,false}]`
- `([5, 1, 5], 4, 2, 1)` → `[{0,true}, {1,false}, {2,true}]`

## 7. Retry backoff

```
func Backoff(attempt int, base, max time.Duration, jitter float64) (time.Duration, error)
```

Gives the wait before retry number `attempt` (the first retry is 1) when shipping metrics fails. The ceiling `d` is `base` doubled `attempt - 1` times, limited to `max`; very large attempt numbers must give `max`, not overflow. `jitter` is a random number supplied by the caller. With `half = d / 2` (integer division of nanoseconds), the result is `half + jitter * (d - half)`, truncated to whole nanoseconds.

`attempt < 1`, `base <= 0`, `max < base`, or `jitter` outside `[0, 1]` (or NaN) → `ErrBackoff`.

Examples:
- `(1, time.Second, time.Minute, 1)` → `1s`
- `(3, time.Second, time.Minute, 0.5)` → `3s`
- `(100, time.Second, time.Minute, 0)` → `30s`
