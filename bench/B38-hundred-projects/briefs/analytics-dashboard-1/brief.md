# Core logic for a time-series analytics dashboard

Create `src/index.ts` (TypeScript) and export the seven functions below from it. Other files under `src/` are allowed. Use only the language's standard library. All logic is pure: nothing reads the clock, and inputs must not be modified.

## Shared definitions

```
type Point = { timestamp: number; value: number; dimensions: Record<string, string> }
type Range = { from: number; to: number }
type Granularity = "hour" | "day" | "week" | "month"
```

- Timestamps are milliseconds since the Unix epoch. All calendar arithmetic is in **UTC**, whatever the machine's time zone.
- A `Range` is half-open: it includes `from` and excludes `to`.
- A **bucket** is one calendar hour, day, week or month. Hours start at minute 0, days at 00:00, weeks on Monday at 00:00, months on the 1st at 00:00.
- In the examples, `T("2024-03-15T10:30")` means the number of milliseconds for that UTC moment, and `T("2024-03-15")` means that day at 00:00 UTC. 15 March 2024 is a Friday.

## 1. `resolveRange(preset: string, now: number): Range`

Turns a date-range preset into a range.

- `"last24h"`: from exactly 24 hours before `now`, to `now`.
- `"last7d"`: 7 whole calendar days ending with the day containing `now`. `to` is the start of the following day.
- `"last30d"`: the same with 30 days.
- `"monthToDate"`: from the start of the month containing `now`, to the start of the day after the one containing `now`.
- `"previousMonth"`: the whole calendar month before the one containing `now`.
- Any other preset throws a `RangeError`.

Examples:
- `resolveRange("last7d", T("2024-03-15T10:30"))` → `{ from: T("2024-03-09"), to: T("2024-03-16") }`
- `resolveRange("previousMonth", T("2024-03-15T10:30"))` → `{ from: T("2024-02-01"), to: T("2024-03-01") }`

## 2. `previousPeriod(range: Range): Range`

Returns the comparison range: it has the same length in milliseconds as `range` and ends where `range` begins. No calendar adjustment is made.

Examples:
- `previousPeriod({ from: T("2024-03-09"), to: T("2024-03-16") })` → `{ from: T("2024-03-02"), to: T("2024-03-09") }`
- `previousPeriod({ from: 5000, to: 8000 })` → `{ from: 2000, to: 5000 }`

## 3. `bucketSeries(points: Point[], range: Range, granularity: Granularity, aggregation: "sum" | "avg" | "min" | "max" | "count"): { start: number; value: number | null }[]`

Builds the series to chart.

- The result has one entry for every bucket that overlaps `range`, in ascending order, including buckets with no data. `start` is the bucket's calendar start, so the first `start` may be earlier than `range.from`. A bucket that begins at or after `range.to` is not included.
- Only points with `range.from <= timestamp < range.to` count, even if other points fall inside the first or last bucket.
- Points may arrive in any order.
- Points whose `value` is not finite (`NaN`, `Infinity`, `-Infinity`) are ignored by every aggregation, including `count`.
- `count` is the number of points. `avg` is the arithmetic mean, not rounded.
- A bucket with no counted points has value `0` for `sum` and `count`, and `null` for `avg`, `min` and `max`.
- If `range.from === range.to` the result is `[]`. If `range.from > range.to`, throw a `RangeError`.

Examples (`p(t, v)` is a point at `T(t)` with value `v` and no dimensions):
- `bucketSeries([p("2024-03-01T05:00", 2), p("2024-03-01T20:00", 3), p("2024-03-03T00:00", 7)], { from: T("2024-03-01"), to: T("2024-03-04") }, "day", "sum")` → `[{ start: T("2024-03-01"), value: 5 }, { start: T("2024-03-02"), value: 0 }, { start: T("2024-03-03"), value: 7 }]`
- `bucketSeries([p("2024-03-12", 100), p("2024-03-15", 4), p("2024-03-16", 8)], { from: T("2024-03-13"), to: T("2024-03-19") }, "week", "avg")` → `[{ start: T("2024-03-11"), value: 6 }, { start: T("2024-03-18"), value: null }]`

## 4. `filterPoints(points: Point[], filters: Record<string, string[]>): Point[]`

Applies the dashboard's dimension filters.

- Each key of `filters` is a dimension name with a list of allowed values. A point is kept only if it satisfies **every** key; a key is satisfied if the point's value for that dimension equals **any** listed value.
- Matching is exact and case-sensitive.
- A key with an empty list places no restriction.
- A point lacking a dimension fails a non-empty filter on it.
- The original order is preserved. The result is always a new array, even when `filters` is `{}`.

Examples, with `a = { timestamp: 1, value: 1, dimensions: { country: "CZ", device: "mobile" } }` and `b = { timestamp: 2, value: 2, dimensions: { country: "DE" } }`:
- `filterPoints([a, b], { country: ["CZ", "DE"], device: ["mobile"] })` → `[a]`
- `filterPoints([a, b], { device: [] })` → `[a, b]`

## 5. `breakdown(points: Point[], dimension: string, limit: number): { key: string; total: number; share: number; isOther: boolean }[]`

Splits the total by one dimension, keeping the largest groups.

- Points are grouped by their value for `dimension`; points lacking it go in the group `"(none)"`. Points with a non-finite `value` are ignored entirely (they do not create a group).
- `total` is the sum of the group's values.
- Rows are sorted by `total`, largest first; equal totals are sorted by `key` ascending in plain code-unit order (so `"Z"` comes before `"a"`).
- If there are more than `limit` groups, only the first `limit` are kept and all the rest are combined into one extra row with `key: "Other"` and `isOther: true`. That row is always last, however large it is. All other rows have `isOther: false`, including a real group that happens to be named `"Other"`, which is treated like any other group.
- `share` is the row's `total` divided by the sum of all counted values, as a fraction (not rounded). If that sum is `0`, every `share` is `0`.
- `limit` must be a positive integer, otherwise throw a `RangeError`.
- With no counted points the result is `[]`.

Examples (`q(c, v)` is a point with value `v` and dimensions `{ country: c }`):
- `breakdown([q("CZ", 5), q("DE", 3), q("AT", 1), q("PL", 1)], "country", 2)` → `[{ key: "CZ", total: 5, share: 0.5, isOther: false }, { key: "DE", total: 3, share: 0.3, isOther: false }, { key: "Other", total: 2, share: 0.2, isOther: true }]`
- `breakdown([q("b", 1), q("a", 1)], "country", 5)` → `[{ key: "a", total: 1, share: 0.5, isOther: false }, { key: "b", total: 1, share: 0.5, isOther: false }]`

## 6. `drillDown(bucketStart: number, granularity: Granularity, range: Range): { range: Range; granularity: Granularity } | null`

Computes what to show when the user clicks a bucket in the chart.

- The next granularity is: `month` → `day`, `week` → `day`, `day` → `hour`.
- The new range is the part of the clicked bucket that lies inside the currently selected `range`.
- Returns `null` if `granularity` is `"hour"`, or if the bucket and `range` do not overlap (merely touching does not count).
- `bucketStart` must be the exact start of a bucket of the given granularity, otherwise throw a `RangeError`. This check applies first, also for `"hour"`.

Examples:
- `drillDown(T("2024-02-01"), "month", { from: T("2024-01-01"), to: T("2024-04-01") })` → `{ range: { from: T("2024-02-01"), to: T("2024-03-01") }, granularity: "day" }`
- `drillDown(T("2024-03-11"), "week", { from: T("2024-03-13"), to: T("2024-03-16") })` → `{ range: { from: T("2024-03-13"), to: T("2024-03-16") }, granularity: "day" }`

## 7. `formatMetric(value: number | null, unit: "number" | "currency" | "percent"): string`

Formats a figure for a stat tile or axis.

- `null` and non-finite values give `"—"` (an em dash, U+2014).
- All results have at most one decimal place, rounded with halves going away from zero. A trailing `.0` is dropped. There are no thousands separators.
- `percent`: the value is already in percentage points. It is rounded and followed by `%`, and never abbreviated.
- `number`: values whose magnitude is below 1000 are shown as they are (rounded). Larger magnitudes are divided by 1000, 1000000 or 1000000000 and suffixed `K`, `M` or `B`. If rounding would show `1000` or more in one unit, the next unit is used instead. `B` is the largest unit, so larger values show as, for example, `1500B`.
- `currency`: as `number`, with `$` before the digits.
- A negative value has a leading `-`, before any `$`. A result that rounds to zero never has a minus sign.

Examples:
- `formatMetric(1250, "number")` → `"1.3K"`
- `formatMetric(-2000000, "currency")` → `"-$2M"`
- `formatMetric(12.34, "percent")` → `"12.3%"`
