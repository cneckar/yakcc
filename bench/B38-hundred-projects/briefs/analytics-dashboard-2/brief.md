# Core logic for a time-series dashboard: ranges, rates, axes, series, breaches and drill-down

Create `src/index.ts` and export six pure functions from it (you may add other files under `src/`). Use only the standard library. No function may read the clock, use randomness, perform I/O or modify its arguments.

## Conventions

- Timestamps are integers: milliseconds since the Unix epoch. All calendar arithmetic is in UTC.
- "Throws" means throwing a `RangeError`.
- Inputs have the declared types. Only the errors listed here need to be detected.
- In the examples, `T("…")` means `Date.parse("…")`.

## 1. `resolveRange(input: { from: string; to: string }, now: number): { from: number; to: number }`

Turns the two expressions of a date-range picker into timestamps. The range is `from` inclusive, `to` exclusive.

Each expression has one of these forms, case-sensitive, with no whitespace:

- `now`
- `now-<N><unit>`: `<N>` is one or more digits (zero is allowed); this is `now` minus N units.
- Either of the above followed by `/<unit>`, which rounds after any subtraction.
- `YYYY-MM-DD`: a calendar date (years 1970–2999).

Units are `s`, `m`, `h`, `d` (24 hours) and `w` (7 days).

Rounding depends on which field the expression is in. In `from`, it goes to the start of the unit containing the instant. In `to`, it goes to the end of that unit, which is the start of the next one; this applies even when the instant is exactly on a boundary. Weeks start on Monday 00:00.

A date in `from` means 00:00 at the start of that day. A date in `to` means 00:00 at the start of the following day, so the whole day is included.

Throws if either expression does not match these forms, if a date does not exist (such as `2023-02-29`), or if the resulting `from` is not strictly less than `to`.

With `now = T("2024-03-13T15:30:45.500Z")` (a Wednesday):

- `{ from: "now-2h", to: "now" }` → `{ from: T("2024-03-13T13:30:45.500Z"), to: T("2024-03-13T15:30:45.500Z") }`
- `{ from: "now-1w/w", to: "now-1w/w" }` → `{ from: T("2024-03-04T00:00:00Z"), to: T("2024-03-11T00:00:00Z") }`
- `{ from: "2024-03-01", to: "2024-03-01" }` → `{ from: T("2024-03-01T00:00:00Z"), to: T("2024-03-02T00:00:00Z") }`

## 2. `counterRates(points: { t: number; v: number }[], maxGapMs: number): { t: number; rate: number | null }[]`

Converts samples of a cumulative counter (such as total requests served) into per-second rates.

The result has one entry for each pair of neighbouring points, in order, with `t` taken from the later point. So zero or one point gives `[]`.

- The rate is the increase divided by the elapsed time in seconds. No rounding.
- If the later value is lower than the earlier one, the counter was reset to zero in between: the increase is the later value.
- If the elapsed time is strictly greater than `maxGapMs`, the rate is `null` (this applies to resets too).

Throws if `maxGapMs` is not greater than 0, if timestamps are not strictly increasing, or if any value is negative.

Examples:

- `counterRates([{t:0,v:100},{t:10000,v:150},{t:20000,v:30}], 60000)` → `[{t:10000,rate:5},{t:20000,rate:3}]`
- `counterRates([{t:0,v:9},{t:2000,v:10},{t:9000,v:17}], 5000)` → `[{t:2000,rate:0.5},{t:9000,rate:null}]`

## 3. `niceTicks(min: number, max: number, maxTicks: number): number[]`

Chooses the y-axis tick values, in ascending order.

- A valid step is 1, 2 or 5 times an integer power of ten (…, 0.1, 0.2, 0.5, 1, 2, 5, 10, …).
- For a given step, the ticks are every multiple of the step from the largest multiple that is ≤ `min` to the smallest multiple that is ≥ `max`.
- Use the smallest valid step for which the number of ticks is at most `maxTicks`.
- If `min` equals `max`, use `min - 1` and `max + 1` in their place.
- Each tick must be the double closest to its exact decimal value (`0.3`, never `0.30000000000000004`), and zero must be `0`, not `-0`. Likewise, a `min` or `max` such as `0.3` counts as an exact multiple of `0.1`.

Throws if `min` or `max` is not finite, if `min > max`, or if `maxTicks` is not an integer of at least 3. Finite inputs are at most 1e9 in magnitude, have at most 6 decimal places, and `max - min` is either 0 or at least 0.001.

Examples:

- `niceTicks(3, 97, 6)` → `[0, 20, 40, 60, 80, 100]`
- `niceTicks(0.1, 0.3, 5)` → `[0.1, 0.15, 0.2, 0.25, 0.3]`
- `niceTicks(7, 7, 5)` → `[6, 6.5, 7, 7.5, 8]`

## 4. `topSeries(series: Series[], n: number, otherLabel?: string): Series[]`

Here `Series = { name: string; points: { t: number; v: number | null }[] }`. Export the `Series` type too.

Keeps the `n` largest series of a chart and merges the rest into one.

- A series' total is the sum of its non-null values (0 if there are none).
- Order by total, largest first; equal totals are ordered by `name` ascending, comparing UTF-16 code units (so `"B"` comes before `"a"`).
- If there are at most `n` series, return them all in that order, with no extra series.
- Otherwise return the first `n`, followed by one merged series named `otherLabel` (default `"Other"`), even if it merges only one series. It is always last, whatever its total.
- Kept series keep their points as given.
- The merged series has one point for every timestamp appearing in any merged series, in ascending order. Its value is the sum of the non-null values at that timestamp, or `null` if there are none.

Within one series timestamps are unique, but they need not be in order. Throws if `n` is not a non-negative integer, or if two input series have the same name. `otherLabel` never matches an input name.

Examples:

- `topSeries([{name:"a",points:[{t:1,v:1}]},{name:"b",points:[{t:1,v:9}]},{name:"c",points:[{t:2,v:null}]}], 1)` → `[{name:"b",points:[{t:1,v:9}]},{name:"Other",points:[{t:1,v:1},{t:2,v:null}]}]`
- `topSeries([{name:"y",points:[{t:1,v:2}]},{name:"x",points:[{t:1,v:2}]}], 5)` → `[{name:"x",points:[{t:1,v:2}]},{name:"y",points:[{t:1,v:2}]}]`

## 5. `findBreaches(points: { t: number; v: number | null }[], options: { threshold: number; direction: "above" | "below"; minDurationMs: number; maxGapMs: number }): { start: number; end: number; peak: number; count: number }[]`

Finds the periods to shade on a chart where a metric crossed a threshold. Points are given in strictly increasing time order.

- A point breaches if its value is strictly above (or, for `"below"`, strictly below) `threshold`.
- A breach period is a maximal run of consecutive breaching points. A non-breaching point or a `null` value ends the run. So does a time difference strictly greater than `maxGapMs` between neighbouring points; the later point can then start a new run.
- `start` and `end` are the timestamps of the run's first and last points, and `count` is its number of points. `peak` is its highest value for `"above"` and its lowest for `"below"`.
- Report only runs with `end - start >= minDurationMs`, in time order. A single point has duration 0.

This function never throws.

Examples, with `p = [{t:0,v:5},{t:10,v:12},{t:20,v:15},{t:30,v:10},{t:40,v:11}]`:

- `findBreaches(p, {threshold:10, direction:"above", minDurationMs:0, maxGapMs:100})` → `[{start:10,end:20,peak:15,count:2},{start:40,end:40,peak:11,count:1}]`
- `findBreaches(p, {threshold:12, direction:"below", minDurationMs:5, maxGapMs:100})` → `[{start:30,end:40,peak:10,count:2}]`

## 6. `drillInto(range: { from: number; to: number }, at: number): { from: number; to: number; unit: "year" | "month" | "day" | "hour" | "minute" } | null`

Zooms in when the user clicks a chart showing `range` (`from` inclusive, `to` exclusive) at time `at`.

- Consider the calendar year, month, day, hour and minute that contain `at`.
- Choose the largest of these whose actual length (months and years vary) is strictly shorter than `to - from`.
- Return that calendar period clipped to `range`: `from` is the later of the two starts and `to` the earlier of the two ends. `unit` names the period chosen.
- If none is shorter (the range is one minute long or less), return `null`.

Throws if `from >= to`, or if `at` is not inside the range (`from <= at < to`). Timestamps fall in the years 1970–2999.

Examples:

- `drillInto({from: T("2024-01-01T00:00:00Z"), to: T("2025-01-01T00:00:00Z")}, T("2024-02-10T12:00:00Z"))` → `{from: T("2024-02-01T00:00:00Z"), to: T("2024-03-01T00:00:00Z"), unit: "month"}`
- `drillInto({from: T("2024-03-05T22:00:00Z"), to: T("2024-03-07T00:00:00Z")}, T("2024-03-05T23:00:00Z"))` → `{from: T("2024-03-05T22:00:00Z"), to: T("2024-03-06T00:00:00Z"), unit: "day"}`
