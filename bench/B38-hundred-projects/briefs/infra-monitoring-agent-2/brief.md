# Monitoring agent: metric shipping and alerting core

Implement the pure logic an infrastructure monitoring agent uses between collecting a value and delivering it. Create `go.mod` (module `project`, `go 1.22`) and `core/core.go` (package `core`, exporting everything below; other files in `core/` are allowed). Use only the Go standard library. No I/O, clock or randomness: everything arrives as arguments.

Where a function returns a non-nil error, its message is free and the other return values do not matter (except where stated). Where an expected list is empty, nil and an empty slice are both fine.

## 1. `SanitizeName(name string) (string, error)`

Turns an arbitrary string into a metric name.

- Every character (Unicode code point) other than ASCII letters, ASCII digits, `_` and `:` is replaced by one `_`. Runs are not collapsed.
- If the result starts with a digit, prefix it with `_`.
- An empty input is an error.

Examples:
- `"disk.used-percent"` → `"disk_used_percent"`
- `"9p..io"` → `"_9p__io"`
- `"node:cpu_é"` → `"node:cpu__"`

## 2. `FormatSample(name string, labels map[string]string, value float64, timestampMs int64) (string, error)`

Renders one sample as a text line with no trailing newline: `name{k1="v1",k2="v2"} value timestamp`.

- `name` is not sanitized. It must be non-empty, use only ASCII letters, digits, `_`, `:`, and not start with a digit; otherwise it is an error.
- Label names follow the same rule but may not contain `:` and may not start with `__`; otherwise it is an error. Every label name is checked, even if its value is empty.
- Labels with an empty value are omitted. The rest are sorted by name in ascending byte order. If none remain (or `labels` is nil), write no braces.
- In label values, backslash becomes `\\`, double quote becomes `\"`, and a newline becomes the two characters `\n`. Nothing else is escaped.
- The value is written in plain decimal notation (never with an exponent), using the fewest digits that parse back to the same float64. Special values are `NaN`, `+Inf`, `-Inf`. Negative zero is written `0`.
- The timestamp is omitted (along with its space) when `timestampMs` is 0; any other value, including a negative one, is written as an integer.

Examples:
- `("up", nil, 1, 0)` → `up 1`
- `("m", {"z":"1","a":"2","e":""}, 0.25, 1700000000000)` → `m{a="2",z="1"} 0.25 1700000000000`
- `("m", nil, 1.5e-7, 0)` → `m 0.00000015`

## 3. `Allowed(name string, include, exclude []string) bool`

Decides whether a metric is shipped.

- A pattern must match the whole name. `*` matches any sequence of characters, including an empty one and including dots. Every other character, including `?`, `.` and `[`, is literal.
- The literal parts of a pattern must match separate, non-overlapping stretches of the name (`ab*ba` does not match `aba`).
- If any `exclude` pattern matches, the result is false.
- Otherwise the result is true if `include` is empty or any `include` pattern matches, and false if not.

Examples:
- `("cpu_user", ["mem_*","cpu_*"], nil)` → `true`
- `("cpu_user", ["*"], ["*_user"])` → `false`
- `("cpu_user", ["cpu"], nil)` → `false`

## 4. `Batch(lines []string, maxLines, maxBytes int) (batches []string, rejected []string, err error)`

Packs lines into request payloads.

- Each batch is a single string in which every line is followed by `"\n"`. A batch holds at most `maxLines` lines and is at most `maxBytes` bytes long, newlines included.
- Lines keep their order. Each batch is filled with as many of the next lines as fit before a new one is started. No batch is empty.
- A line that cannot fit even alone (its length plus the newline exceeds `maxBytes`) is put in `rejected`, unchanged and in order. It does not end the current batch.
- `maxLines <= 0` or `maxBytes <= 0` is an error.

Examples:
- `(["a","b","c"], 2, 100)` → batches `["a\nb\n", "c\n"]`, rejected empty
- `(["a","toolong","b"], 10, 4)` → batches `["a\nb\n"]`, rejected `["toolong"]`

## 5. `Enqueue(queue, incoming []string, capacity int) (result []string, dropped int)`

A bounded send buffer, oldest item first.

- The result is `queue` followed by `incoming`. If that is longer than `capacity`, items are discarded from the front until it fits; `dropped` is the number discarded (which may include incoming items).
- A `capacity` of zero or less discards everything.
- Neither input slice may be modified, including spare room in its backing array, and the result must not share memory with either.

Examples:
- `(["a","b"], ["c","d"], 3)` → `["b","c","d"]`, `1`
- `(["a"], ["b"], -1)` → empty, `2`

## 6. `RetryDelay(attempt int, base, max, retryAfter time.Duration, r float64) (time.Duration, error)`

How long to wait before resending. `attempt` is 1 for the first retry; `r` is a random number supplied by the caller.

- The ceiling is `base × 2^(attempt−1)`, capped at `max`. Very large attempt numbers must not overflow.
- With `half` = ceiling / 2 in whole nanoseconds (rounded down), the delay is `half + r × (ceiling − half)`, with the product rounded down to whole nanoseconds.
- `retryAfter` is a minimum requested by the server (0 means none). If it is larger than the computed delay, return it instead, even if it exceeds `max`.
- Errors: `attempt < 1`, `base <= 0`, `max < base`, `retryAfter < 0`, or `r` outside `[0, 1)` (NaN is outside).

Examples:
- `(1, 1s, 60s, 0, 0)` → `500ms`
- `(4, 1s, 60s, 0, 0.5)` → `6s`
- `(2, 1s, 60s, 90s, 0)` → `90s`

## 7. `EvaluateAlert(state AlertState, value float64, rule AlertRule) (AlertState, string, error)`

Advances a threshold alert by one sample. Define exactly these types (field order matters):

- `AlertRule`: `Trigger float64`, `Clear float64`, `For int`, `Recover int`
- `AlertState`: `Firing bool`, `Count int`

Rules:
- While not firing, a value strictly above `Trigger` adds 1 to `Count`; any other value resets it to 0. When `Count` reaches `For`, the new state is firing with `Count` 0 and the event is `"fired"`.
- While firing, a value strictly below `Clear` adds 1 to `Count`; any other value resets it to 0. When `Count` reaches `Recover`, the new state is not firing with `Count` 0 and the event is `"resolved"`.
- Otherwise the event is `""`.
- A NaN `value` is a missing sample: the state is returned unchanged with event `""`.
- Errors: `For < 1`, `Recover < 1`, `Trigger` or `Clear` is NaN, or `Clear > Trigger`. The rule is checked even when `value` is NaN. On error, return the input state unchanged and event `""`.

Examples, with rule `{Trigger: 90, Clear: 80, For: 2, Recover: 2}`:
- state `{false, 1}`, value `92` → `{true, 0}`, `"fired"`
- state `{true, 1}`, value `80` → `{true, 0}`, `""`
