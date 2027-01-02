# Job queue core: schedules, recovery, uniqueness, dependencies and reporting

Implement the pure logic below in TypeScript. Create `src/index.ts` and export every entry point from it (other files under `src/` are allowed). Use only the standard library. Nothing reads the clock: the current time is always passed in.

All times are integers in milliseconds since the Unix epoch; all calendar calculations are in UTC. No function may modify its arguments. Inputs are well-typed; only the errors described here need to be detected. In the examples, `T("2027-01-02T10:00:00Z")` means the epoch milliseconds of that instant.

## 1. `parseCron(expr: string): CronFields`

`CronFields` is `{ minutes: number[]; hours: number[]; daysOfMonth: number[]; months: number[]; daysOfWeek: number[] }`.

- `expr` has exactly five fields, in the order above, separated by one or more whitespace characters. Leading and trailing whitespace is ignored.
- Allowed values: minutes 0–59, hours 0–23, days of month 1–31, months 1–12, days of week 0–6 (0 is Sunday; 7 is not allowed).
- A field is a comma-separated list of items. An item is `*` (every allowed value), a number, or a range `a-b` (inclusive, `a <= b`). `*` and ranges may be followed by `/s` (`s` a positive integer), which keeps the first value of the item and every `s`th value after it. A single number may not take a step.
- Numbers are decimal digits only (leading zeros are fine). Names such as `MON` are not supported.
- Each result array is sorted ascending with no duplicates.
- Anything else throws `RangeError`.

Examples:
- `parseCron("*/20 9-11 1,15 * 1-5")` → `{ minutes: [0,20,40], hours: [9,10,11], daysOfMonth: [1,15], months: [1,2,3,4,5,6,7,8,9,10,11,12], daysOfWeek: [1,2,3,4,5] }`
- `parseCron("5,1-3,2 10-20/5 */10 6 0")` → `{ minutes: [1,2,3,5], hours: [10,15,20], daysOfMonth: [1,11,21,31], months: [6], daysOfWeek: [0] }`

## 2. `nextCronTime(expr: string, after: number): number | null`

Returns the earliest instant strictly after `after` that falls exactly on a minute boundary and matches the expression.

- Minute, hour and month must each be in their parsed sets.
- Day rule: if the day-of-month field and the day-of-week field are both something other than the single character `*`, a day matches when **either** matches. Otherwise it must match both (so the `*` one imposes nothing). A field such as `*/2` counts as something other than `*`.
- Returns `null` if the expression can never match (for example 30 February). Rare but possible dates, such as 29 February, must be found.
- An invalid expression throws `RangeError`, as in `parseCron`.

Examples:
- `nextCronTime("30 9 * * *", T("2027-01-02T09:30:00Z"))` → `T("2027-01-03T09:30:00Z")`
- `nextCronTime("0 0 13 * 5", T("2027-01-02T00:00:00Z"))` → `T("2027-01-08T00:00:00Z")` (a Friday, earlier than the 13th)

## 3. `dueRuns(options): { run: number[]; skipped: number; nextAt: number }`

`options` is `{ anchor: number; every: number; lastRun: number | null; now: number; policy: "all" | "latest" | "none"; maxRuns?: number }`.

A fixed-interval schedule has occurrences at `anchor + k * every` for `k = 0, 1, 2, …` (never before `anchor`). An occurrence is **due** if it is `<= now` and strictly after `lastRun` (if `lastRun` is `null`, every occurrence `<= now` is due). `lastRun` need not be an occurrence.

- `run` lists the due occurrences to execute, oldest first:
  - `"all"`: every due occurrence; if `maxRuns` is given, only the `maxRuns` most recent.
  - `"latest"`: only the most recent due occurrence.
  - `"none"`: nothing.
- `maxRuns` only affects `"all"`; `0` means run nothing.
- `skipped` is the number of due occurrences not in `run`.
- `nextAt` is the first occurrence strictly after `now` (this is `anchor` when `now < anchor`).
- Throws `RangeError` if `every` is not a positive integer, or if `maxRuns` is given and is not a non-negative integer (whatever the policy).

Examples:
- `dueRuns({ anchor: 1000, every: 100, lastRun: 1100, now: 1450, policy: "all", maxRuns: 2 })` → `{ run: [1300,1400], skipped: 1, nextAt: 1500 }`
- `dueRuns({ anchor: 1000, every: 100, lastRun: null, now: 1200, policy: "latest" })` → `{ run: [1200], skipped: 2, nextAt: 1300 }`

## 4. `recoverStalled(jobs, now: number, maxStalls: number): { jobs; requeued: string[]; failed: string[] }`

Each job is `{ id: string; state: "waiting" | "active" | "completed" | "failed"; stalls: number; leaseExpiresAt?: number; error?: string }`. Every active job has a `leaseExpiresAt`.

- An active job is stalled when `leaseExpiresAt <= now`.
- A stalled job's `stalls` goes up by 1 and its `leaseExpiresAt` property is removed entirely. If the new `stalls` is greater than `maxStalls`, its state becomes `"failed"` and `error` becomes `"stalled"`; otherwise its state becomes `"waiting"`.
- All other jobs are returned unchanged.
- The returned `jobs` contains every job in input order. `requeued` and `failed` list the ids of jobs changed by this call, in input order.

Examples:
- `recoverStalled([{ id: "a", state: "active", stalls: 0, leaseExpiresAt: 50 }], 50, 1)` → `{ jobs: [{ id: "a", state: "waiting", stalls: 1 }], requeued: ["a"], failed: [] }`
- `recoverStalled([{ id: "b", state: "active", stalls: 1, leaseExpiresAt: 10 }], 50, 1)` → `{ jobs: [{ id: "b", state: "failed", stalls: 2, error: "stalled" }], requeued: [], failed: ["b"] }`

## 5. `enqueueUnique(jobs, incoming, mode, now: number): { jobs; outcome; id: string }`

A job is `{ id: string; key?: string; state: "delayed" | "waiting" | "active" | "completed" | "failed"; runAt: number; payload: unknown }`. `incoming` is the same without `state`. `mode` is `"ignore" | "replace" | "debounce"`; `outcome` is `"added" | "ignored" | "replaced" | "debounced"`.

- First, if any existing job (in any state) has `incoming.id`, throw `Error`.
- A **match** is the first existing job with the same `key` whose state is `delayed`, `waiting` or `active`. If `incoming` has no `key`, there is no match.
- No match: append the incoming job at the end; outcome `"added"`.
- A match, and either mode is `"ignore"` or the match is `active`: nothing changes; outcome `"ignored"`.
- Otherwise the match keeps its `id`, `key` and position, and takes the incoming `payload`. With `"replace"` it takes the incoming `runAt` (outcome `"replaced"`); with `"debounce"` its `runAt` becomes the later of its own and the incoming one (outcome `"debounced"`).
- A job that is added, replaced or debounced has state `"delayed"` if its resulting `runAt > now`, else `"waiting"`.
- The returned `id` is that of the match if there is one, otherwise `incoming.id`.

Examples (with `J = [{ id: "1", key: "k", state: "delayed", runAt: 500, payload: "old" }]`):
- `enqueueUnique(J, { id: "2", key: "k", runAt: 300, payload: "new" }, "debounce", 100)` → `{ jobs: [{ id: "1", key: "k", state: "delayed", runAt: 500, payload: "new" }], outcome: "debounced", id: "1" }`
- `enqueueUnique(J, { id: "2", key: "z", runAt: 100, payload: 7 }, "ignore", 100)` → `{ jobs: [J[0], { id: "2", key: "z", state: "waiting", runAt: 100, payload: 7 }], outcome: "added", id: "2" }`

## 6. `resolveDependencies(jobs): { jobs; unblocked: string[]; cancelled: string[] }`

A job is `{ id: string; dependsOn: string[]; state: "blocked" | "waiting" | "active" | "completed" | "failed" | "cancelled" }`. Ids are unique. Only `blocked` jobs ever change; the `dependsOn` of other jobs is ignored.

A blocked job ends up:
- `"cancelled"` if any of its dependencies is `failed`, `cancelled`, missing from the list, or is itself cancelled by this call (so cancellation spreads down chains of any length, whatever the list order);
- `"cancelled"` if it is part of a dependency cycle among blocked jobs (including depending on itself);
- otherwise `"waiting"` if all its dependencies are `completed` (also when it has none);
- otherwise it stays `"blocked"`. A job that becomes `waiting` in this call is not `completed`, so its dependents stay blocked.

The returned `jobs` contains every job in input order; `unblocked` and `cancelled` list the ids changed by this call, in input order.

Examples:
- `resolveDependencies([{ id: "a", dependsOn: [], state: "completed" }, { id: "b", dependsOn: ["a"], state: "blocked" }, { id: "c", dependsOn: ["b"], state: "blocked" }])` → jobs with states `completed, waiting, blocked`, `unblocked: ["b"]`, `cancelled: []`
- `resolveDependencies([{ id: "y", dependsOn: ["x"], state: "blocked" }, { id: "x", dependsOn: ["gone"], state: "blocked" }])` → jobs with states `cancelled, cancelled`, `unblocked: []`, `cancelled: ["y","x"]`

## 7. `queueReport(jobs, now: number, windowMs: number): Report`

A job is `{ state: "delayed" | "waiting" | "active" | "completed" | "failed"; enqueuedAt: number; startedAt?: number; finishedAt?: number }`. Completed and failed jobs have `startedAt` and `finishedAt`.

`Report` is `{ counts: { delayed, waiting, active, completed, failed }; oldestWaitingAge: number | null; failureRate: number | null; p95Duration: number | null }`.

- `counts` covers all jobs regardless of time; all five keys are always present.
- `oldestWaitingAge` is the largest `now - enqueuedAt` among `waiting` jobs, or `null` if there are none.
- A finished job (completed or failed) is **in the window** when `now - windowMs < finishedAt <= now`.
- `failureRate` is failed ÷ (completed + failed) over jobs in the window, rounded to 4 decimal places, or `null` if there are none.
- `p95Duration` uses `finishedAt - startedAt` of **completed** jobs in the window: sort ascending and take the value at 1-based position `ceil(0.95 * n)`. It is `null` if `n` is 0.

Examples:
- `queueReport([], 1000, 100)` → `{ counts: { delayed: 0, waiting: 0, active: 0, completed: 0, failed: 0 }, oldestWaitingAge: null, failureRate: null, p95Duration: null }`
- `queueReport([{ state: "waiting", enqueuedAt: 400 }, { state: "completed", enqueuedAt: 0, startedAt: 920, finishedAt: 950 }, { state: "failed", enqueuedAt: 0, startedAt: 960, finishedAt: 990 }], 1000, 100)` → `{ counts: { delayed: 0, waiting: 1, active: 0, completed: 1, failed: 1 }, oldestWaitingAge: 600, failureRate: 0.5, p95Duration: 30 }`
