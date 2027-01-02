# Core logic for a background job queue

Create `src/index.ts` (TypeScript; you may add other files under `src/`). Use only the standard library. Export the seven functions below, along with any types you like.

The code is pure: no timers, no clock, no randomness, no I/O. The current time and any random number are passed in. No function may mutate its arguments. All times are integer milliseconds since the Unix epoch, and all durations are integer milliseconds. "Integer" below means a whole finite number.

## Shared shapes

```
Backoff = { type: "fixed" | "exponential", baseMs: number, maxMs?: number, jitter?: number }

Job = {
  id: string, type: string, payload: unknown, priority: number,
  state: "pending" | "active" | "completed" | "failed",
  attempts: number,      // how many times the job has been started
  maxAttempts: number,
  backoff: Backoff,
  createdAt: number, runAt: number,
  startedAt: number | null, finishedAt: number | null,
  lastError: string | null
}
```

Functions that take jobs may assume they are well formed and have unique ids. When a function returns an updated job, every field not mentioned keeps its value.

## 1. `backoffDelay(backoff: Backoff, attempt: number, random?: number): number`

The delay to wait after failed attempt number `attempt` (the first attempt is 1).

- `fixed`: the raw delay is `baseMs`. `exponential`: it is `baseMs × 2^(attempt − 1)`.
- If `maxMs` is given, the raw delay is limited to at most `maxMs` (for both types).
- `jitter` (default 0) shortens the capped delay `d` randomly: the result is `d − d × jitter × random`, rounded down. When `jitter` is 0, `random` is ignored and may be omitted.

Throws `RangeError` if: `type` is neither of the two; `baseMs` is not an integer ≥ 0; `maxMs` is given and is not an integer ≥ 0; `jitter` is given and is not a number from 0 to 1 inclusive; `attempt` is not an integer ≥ 1; or `jitter` > 0 and `random` is missing or not in the range 0 ≤ random < 1.

Examples:
- `backoffDelay({type:"exponential", baseMs:1000}, 4)` → `8000`
- `backoffDelay({type:"exponential", baseMs:1000, maxMs:5000, jitter:0.5}, 4, 0.5)` → `3750`
- `backoffDelay({type:"fixed", baseMs:200}, 9)` → `200`

## 2. `createJob(input, now: number): Job`

`input` is `{ id, type, payload?, priority?, maxAttempts?, backoff?, delayMs?, runAt? }`. A property whose value is `undefined` counts as omitted.

Returns a new job with `state: "pending"`, `attempts: 0`, `createdAt: now`, and `startedAt`, `finishedAt`, `lastError` all `null`. Defaults: `payload` `null`, `priority` `0`, `maxAttempts` `3`, `backoff` `{type:"exponential", baseMs:1000, maxMs:60000}`. A supplied `backoff` replaces the default entirely (no merging) and is stored as given. `runAt` is `input.runAt` if given, otherwise `now + delayMs` if given, otherwise `now`. A `runAt` in the past is allowed. The returned job has exactly the fields of `Job` (no `delayMs`).

Throws `RangeError` if: `id` or `type` is empty or only whitespace (otherwise they are stored unchanged); `priority` is not an integer (negative is fine); `maxAttempts` is not an integer ≥ 1; `delayMs` or `runAt` is not an integer ≥ 0; both `delayMs` and `runAt` are given; or `backoff` breaks any of the `type`, `baseMs`, `maxMs`, `jitter` rules in section 1.

Examples:
- `createJob({id:"a", type:"email"}, 5000)` → `{id:"a", type:"email", payload:null, priority:0, state:"pending", attempts:0, maxAttempts:3, backoff:{type:"exponential", baseMs:1000, maxMs:60000}, createdAt:5000, runAt:5000, startedAt:null, finishedAt:null, lastError:null}`
- `createJob({id:"b", type:"report", priority:5, delayMs:250, maxAttempts:1, backoff:{type:"fixed", baseMs:10}}, 1000)` → `{id:"b", type:"report", payload:null, priority:5, state:"pending", attempts:0, maxAttempts:1, backoff:{type:"fixed", baseMs:10}, createdAt:1000, runAt:1250, startedAt:null, finishedAt:null, lastError:null}`

## 3. `selectJobs(jobs: Job[], now: number, options: { concurrency: number, typeLimits?: Record<string, number> }): { jobs: Job[], claimed: Job[] }`

Decides which jobs start now.

- Eligible jobs are `pending` with `runAt <= now`.
- They are considered in this order: higher `priority` first, then earlier `runAt`, then earlier `createdAt`, then smaller `id` (plain string comparison with `<`, not locale-aware).
- `concurrency` is the maximum number of active jobs overall, and jobs already `active` count towards it. If they already meet or exceed it, nothing is claimed.
- `typeLimits[type]` is the maximum number of active jobs of that type, again counting those already active. A job whose type is full is skipped without using up a slot, and later jobs are still considered. Types not listed have no limit of their own.
- A claimed job gets `state: "active"`, `attempts` increased by 1, `startedAt: now`.

`claimed` holds the updated claimed jobs in the order they were claimed. `jobs` holds all input jobs in their original order, with claimed ones updated.

Throws `RangeError` if `concurrency` or any value in `typeLimits` is not an integer ≥ 0.

Examples, where `P(id, priority)` is a pending job of type `"t"` with `runAt` and `createdAt` 0 and `attempts` 0:
- `selectJobs([P("a",1), P("b",5), P("c",5)], 10, {concurrency:2})` → `claimed` has ids `["b","c"]`, each `active` with `attempts` 1 and `startedAt` 10; `jobs` has ids `["a","b","c"]`, with `a` unchanged.
- `selectJobs([P("a",1), P("b",5)], 10, {concurrency:5, typeLimits:{t:0}})` → `claimed` is `[]` and `jobs` equals the input.

## 4. `failJob(job: Job, error: string, now: number, options?: { random?: number, retryable?: boolean }): Job`

Records that an active job's current attempt failed. `retryable` defaults to `true`.

- If `retryable` is true and `attempts < maxAttempts`, the job is retried: `state: "pending"`, `runAt: now + backoffDelay(job.backoff, job.attempts, options.random)`, `startedAt: null`, `finishedAt: null`, `lastError: error`.
- Otherwise it fails for good: `state: "failed"`, `finishedAt: now`, `lastError: error` (`runAt` and `startedAt` are kept).

Throws `Error` if the job is not `active`. If a retry needs a random number (its backoff has `jitter` > 0) and none valid is given, the `RangeError` from section 1 is thrown; a job that fails for good needs none.

Examples, with an active job having `attempts:2, maxAttempts:3, backoff:{type:"exponential", baseMs:100}, runAt:0, startedAt:50`:
- `failJob(job, "boom", 1000)` → the job with `state:"pending", runAt:1200, startedAt:null, finishedAt:null, lastError:"boom"`
- `failJob(job, "bad input", 1000, {retryable:false})` → the job with `state:"failed", finishedAt:1000, lastError:"bad input"`

## 5. `recoverStalled(jobs: Job[], now: number, timeoutMs: number): { jobs: Job[], retriedIds: string[], failedIds: string[] }`

Handles jobs whose worker disappeared. A job is stalled if it is `active`, `startedAt` is not `null`, and `now − startedAt >= timeoutMs`.

- A stalled job with `attempts < maxAttempts` becomes `pending` with `runAt: now` (no backoff), `startedAt: null`, `lastError: "stalled"`.
- Any other stalled job becomes `failed` with `finishedAt: now`, `lastError: "stalled"`.

`jobs` holds all jobs in their original order. `retriedIds` and `failedIds` list the affected ids in input order. Throws `RangeError` if `timeoutMs` is not an integer ≥ 1.

Examples, with job `x` active, `startedAt:1000, attempts:1, maxAttempts:2`:
- `recoverStalled([x], 6000, 5000)` → `retriedIds:["x"]`, `failedIds:[]`, and `x` is `pending` with `runAt:6000`
- `recoverStalled([x], 5999, 5000)` → `{jobs:[x], retriedIds:[], failedIds:[]}`

## 6. `nextCronTime(expression: string, after: number): number`

Returns the next run time of a daily schedule, in **UTC**: the smallest time **strictly greater** than `after` that falls exactly on a whole minute (zero seconds and milliseconds) whose hour and minute both match the expression.

The expression is two fields, `minute hour`, separated by one or more whitespace characters; leading and trailing whitespace is ignored. Minutes are 0–59, hours 0–23. Each field is a comma-separated list of items, and matches a value if any item does. An item is one of:

- `*`: every value
- `*/s`: every s-th value starting from the field's minimum (0)
- `n`: that value
- `a-b`: every value from a to b inclusive
- `a-b/s`: a, a+s, a+2s, … not exceeding b

Numbers are decimal digits only (leading zeros allowed). `s` must be at least 1, and `a <= b`.

Throws `RangeError` for any other expression (wrong number of fields, empty item, out-of-range value, `n/s`, and so on), or if `after` is not an integer ≥ 0.

Examples:
- `nextCronTime("*/15 *", 0)` → `900000`
- `nextCronTime("30 2", 0)` → `9000000`
- `nextCronTime("30 2", 9000000)` → `95400000`

## 7. `summarizeJobs(jobs: Job[], now: number)`

Returns a status report:

```
{
  total: number,
  counts: { ready, delayed, active, completed, failed },  // all numbers, 0 when none
  oldestReadyAgeMs: number | null,
  nextRunAt: number | null,
  failureRate: number | null,
  byType: Record<string, number>
}
```

- `ready` is pending with `runAt <= now`; `delayed` is pending with `runAt > now`.
- `oldestReadyAgeMs` is `now` minus the smallest `runAt` among ready jobs, or `null` if there are none.
- `nextRunAt` is the smallest `runAt` among delayed jobs, or `null`.
- `failureRate` is `failed / (completed + failed)` rounded to 4 decimal places, or `null` if both are zero.
- `byType` counts all jobs of each type, whatever their state. Only types that occur appear.

Examples:
- `summarizeJobs([], 100)` → `{total:0, counts:{ready:0, delayed:0, active:0, completed:0, failed:0}, oldestReadyAgeMs:null, nextRunAt:null, failureRate:null, byType:{}}`
- For jobs (type, state, runAt) `("a","pending",40)`, `("a","pending",500)`, `("b","completed",0)`, `("b","completed",0)`, `("b","failed",0)` with `now` 100 → `{total:5, counts:{ready:1, delayed:1, active:0, completed:2, failed:1}, oldestReadyAgeMs:60, nextRunAt:500, failureRate:0.3333, byType:{a:2, b:3}}`
