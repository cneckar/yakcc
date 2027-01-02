# Log parsing and aggregation core

Create `src/index.ts` (TypeScript, standard library only; you may add other files under `src/`). It parses server access logs into records and computes rollups. All functions are pure: they do no I/O, read no clock and must not modify their arguments.

## Types

Export these types:

```ts
interface LogRecord {
  timestamp: number;   // milliseconds since the Unix epoch, UTC
  ip: string;
  method: string;
  path: string;        // without the query string
  query: string;       // without the leading "?", or "" if there is none
  status: number;
  bytes: number;
  durationMs: number;
}
interface ParseResult { records: LogRecord[]; errors: { line: number; text: string }[]; }
interface Filter { from?: number; to?: number; method?: string; statusClass?: number; pathPrefix?: string; }
interface Bucket { start: number; count: number; errorCount: number; bytes: number; p95Ms: number | null; }
interface EndpointStat { endpoint: string; count: number; errorRate: number; avgMs: number; }
```

An **error** record, in the rollups below, is one with status 500 or higher. A 4xx status is not an error.

## 1. `parseLine(line: string): LogRecord | null`

A line has exactly seven fields, separated by one or more spaces or tabs. Leading and trailing whitespace is ignored. The fields are, in order:

`timestamp ip method target status bytes duration`

Return `null` (never throw) if the field count is wrong or any field is invalid:

- **timestamp**: `YYYY-MM-DDTHH:MM:SSZ`, optionally with exactly three fraction digits (`...SS.sssZ`). No other offsets or forms. The year is 1970 or later. It must be a real UTC date and time (month 01–12, a day that exists in that month including leap years, hour 00–23, minute and second 00–59).
- **ip**: IPv4 only: four groups of 1–3 digits separated by dots, each with value 0–255. Kept as written.
- **method**: exactly one of `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS` (uppercase).
- **target**: must start with `/`. It is split at the first `?` into `path` and `query`.
- **status**: exactly three digits, 100–599.
- **bytes**: one or more digits, or `-`, which means 0.
- **duration**: milliseconds, as digits with an optional decimal part (`12`, `0.5`). No sign, exponent, unit, or leading or trailing dot.

Examples:

- `parseLine("2024-03-01T12:00:00Z 10.0.0.1 GET /users/42?full=1 200 512 12.5")` returns
  `{ timestamp: 1709294400000, ip: "10.0.0.1", method: "GET", path: "/users/42", query: "full=1", status: 200, bytes: 512, durationMs: 12.5 }`
- `parseLine("  1970-01-01T00:00:01.250Z\t192.168.0.255  POST /a 503 - 7  ")` returns
  `{ timestamp: 1250, ip: "192.168.0.255", method: "POST", path: "/a", query: "", status: 503, bytes: 0, durationMs: 7 }`
- `parseLine("garbage")` returns `null`.

## 2. `parseLog(text: string): ParseResult`

Splits `text` into lines on `\n`, removing one trailing `\r` from each line. Lines that are empty or only whitespace, and lines whose first non-whitespace character is `#`, are skipped. Every other line is parsed as in `parseLine`: successes go into `records`, failures into `errors` as `{ line, text }`. `line` is the 1-based line number, counting all lines including skipped ones. `text` is the line as it was (without the `\r`, otherwise untrimmed). Both arrays keep input order.

Examples:

- `parseLog("# log\r\n\r\n bad line \r\n1970-01-01T00:00:00Z 1.2.3.4 GET / 200 1 1\r\n")` returns
  `{ records: [{ timestamp: 0, ip: "1.2.3.4", method: "GET", path: "/", query: "", status: 200, bytes: 1, durationMs: 1 }], errors: [{ line: 3, text: " bad line " }] }`
- `parseLog("")` returns `{ records: [], errors: [] }`.

## 3. `normalizePath(path: string): string`

Turns a concrete path into a route pattern for grouping:

- Anything from the first `?` or `#` onwards is dropped.
- Empty segments are removed, so repeated and trailing slashes disappear.
- A segment made only of digits becomes `:id`.
- A segment that is a UUID (hex groups of 8-4-4-4-12, either case) becomes `:uuid`.
- All other segments are unchanged.

The result starts with `/`. If no segments remain, it is `/`.

Examples:

- `normalizePath("/users/42/orders/7/?x=1")` returns `"/users/:id/orders/:id"`
- `normalizePath("//files//123E4567-e89b-12d3-a456-426614174000#top")` returns `"/files/:uuid"`
- `normalizePath("/v2/item42")` returns `"/v2/item42"`
- `normalizePath("")` returns `"/"`

## 4. `filterRecords(records: LogRecord[], filter: Filter): LogRecord[]`

Returns the records, in their original order, that satisfy every condition present in `filter`. An absent condition matches everything.

- `from`: timestamp >= `from`.
- `to`: timestamp < `to`.
- `method`: equal to the record's method, ignoring case.
- `statusClass`: the first digit of the status (for example `4` matches 400–499).
- `pathPrefix`: matches whole segments of the record's `path` as stored (not normalized). Trailing slashes on the prefix are ignored. The path must equal the prefix or start with the prefix followed by `/`. So `/api` matches `/api` and `/api/x` but not `/apix`. The prefix `/` matches every path.

Examples, with records A (timestamp 1000, GET, `/api/users`, 200) and B (timestamp 2000, POST, `/apix`, 404):

- `filterRecords([A, B], { pathPrefix: "/api/" })` returns `[A]`
- `filterRecords([A, B], { from: 1000, to: 2000 })` returns `[A]`
- `filterRecords([A, B], { method: "post", statusClass: 4 })` returns `[B]`

## 5. `percentile(values: number[], p: number): number | null`

Nearest-rank percentile. With the values sorted numerically ascending and `n` of them, the result is the value at 1-based rank `ceil(p × n / 100)`; `p = 0` gives the smallest value. No interpolation. Returns `null` for an empty array. Throws `RangeError` if `p` is not a number from 0 to 100 inclusive (including `NaN`), even when the array is empty.

Examples:

- `percentile([100, 9, 20, 3], 50)` returns `9`
- `percentile([100, 9, 20, 3], 95)` returns `100`
- `percentile([], 50)` returns `null`

## 6. `rollupByTime(records: LogRecord[], bucketMs: number): Bucket[]`

Groups records into fixed windows of `bucketMs` milliseconds aligned to the Unix epoch. A window includes its start and excludes its end. For each window: `start`, `count`, `errorCount`, total `bytes`, and `p95Ms`, the 95th percentile of `durationMs` as in `percentile`.

Records may arrive in any order. The result is ascending by `start` and covers every window from the earliest record's to the latest record's; windows in between with no records have zero counts and bytes and `p95Ms: null`. No records gives `[]`. Throws `RangeError` if `bucketMs` is not a positive integer.

Examples (showing only the relevant record fields):

- Records (timestamp, status, bytes, durationMs) `(2500, 500, 20, 8)`, `(100, 200, 10, 5)`, `(999, 404, 1, 50)` with `bucketMs = 1000` return
  `[{ start: 0, count: 2, errorCount: 0, bytes: 11, p95Ms: 50 }, { start: 1000, count: 0, errorCount: 0, bytes: 0, p95Ms: null }, { start: 2000, count: 1, errorCount: 1, bytes: 20, p95Ms: 8 }]`
- `rollupByTime([], 1000)` returns `[]`

## 7. `topEndpoints(records: LogRecord[], limit: number): EndpointStat[]`

Groups records by endpoint: the method, one space, then `normalizePath(path)`, for example `GET /users/:id`. For each group: `count`, `errorRate` (errors divided by count, rounded to 4 decimal places) and `avgMs` (mean `durationMs`, rounded to 2 decimal places).

Sort by `count` descending, then by `endpoint` ascending in plain code-unit order (not locale-aware). Return at most `limit` entries. Throws `RangeError` if `limit` is not a non-negative integer; `0` gives `[]`.

Examples (method, path, status, durationMs), for records `(GET, /u/1, 200, 10)`, `(GET, /u/2, 500, 11)`, `(GET, /u/3, 200, 11)`, `(POST, /u, 201, 4)`:

- `topEndpoints(records, 10)` returns
  `[{ endpoint: "GET /u/:id", count: 3, errorRate: 0.3333, avgMs: 10.67 }, { endpoint: "POST /u", count: 1, errorRate: 0, avgMs: 4 }]`
- `topEndpoints(records, 1)` returns only the first of those entries.
