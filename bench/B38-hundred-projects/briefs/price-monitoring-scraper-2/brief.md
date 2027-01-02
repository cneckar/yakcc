# Price monitor core: crawl politely, schedule checks, keep price history

Create `src/index.ts`. It is TypeScript run directly by Node's type stripping, so use only erasable syntax (no `enum`, `namespace` or parameter properties). Only the standard library may be used. All functions are pure: no network, files, clock or randomness. They must not mutate their arguments. Times are integer milliseconds and prices are integer cents. Export the six functions below.

## 1. `canonicalizeUrl(input: string, dropParams: string[]): string`

Gives one spelling to each product page.

- `input` is parsed as the built-in `URL` class parses an absolute URL (so scheme and host are lowercased, default ports removed, `.`/`..` segments resolved). If it cannot be parsed, or its scheme is not `http` or `https`, throw a `TypeError`.
- Remove the fragment and any username and password.
- Remove every query parameter whose decoded name starts with `utm_` or equals an entry of `dropParams`. Both comparisons ignore case.
- Sort the remaining parameters by decoded name in plain code-unit order (so `B` comes before `a`). Parameters with the same name keep their original relative order.
- The query is written the way `URLSearchParams` serializes it (e.g. a space becomes `+`, `?a` becomes `?a=`). With no parameters left there is no `?`.
- Remove all trailing slashes from the path, except that the root path is `/`.

Examples:

- `canonicalizeUrl("HTTPS://Shop.Example.com:443/p/42/?utm_source=x&size=L&color=red#reviews", [])` → `"https://shop.example.com/p/42?color=red&size=L"`
- `canonicalizeUrl("http://u:pw@example.com:8080//?Ref=abc&q=a%20b", ["ref"])` → `"http://example.com:8080/?q=a+b"`

## 2. `isPathAllowed(robotsTxt: string, userAgent: string, path: string): boolean`

Decides whether a robots.txt file lets the crawler fetch `path`.

- Lines end with `\n` or `\r\n`. Everything from `#` to the end of a line is a comment. A line is split at its first `:` into field and value, both trimmed; field names ignore case.
- Only `User-agent`, `Allow` and `Disallow` matter. All other lines (blank, no colon, other fields) are ignored completely and do not end a group.
- A group is a run of one or more `User-agent` lines followed by rules. A `User-agent` line that comes after a rule starts a new group. Rules before the first `User-agent` line are ignored.
- A group applies by name if one of its agent values equals `userAgent`, ignoring case. If any groups apply by name, the rules of all of them are combined and `*` groups are ignored. Otherwise the rules of all `*` groups are combined.
- A rule with an empty value matches nothing (it still counts as a rule for where a group ends).
- A rule value is a pattern matched against the start of `path`, case-sensitively and without any percent-decoding. `*` matches any run of characters, including none. A `$` as the last character of the pattern means the path must end there. Every other character, including a `$` elsewhere, is literal.
- Among matching rules, the one with the longest value (number of characters, counting `*` and `$`) wins; on a tie, `Allow` wins. If no rule matches, the path is allowed.

Examples, with `robots` being `"User-agent: *\nDisallow: /cart\nAllow: /cart/help\nDisallow: /*.pdf$"`:

- `isPathAllowed(robots, "pricebot", "/cart/items")` → `false`
- `isPathAllowed(robots, "pricebot", "/cart/help")` → `true`
- `isPathAllowed(robots, "pricebot", "/docs/a.pdf?x=1")` → `true`

## 3. `scheduleNext(state, result, now: number, config)`

Decides when a page is checked again.

- `state`: `{ intervalMs: number; failures: number }`
- `result`: `"changed" | "unchanged" | "error"`
- `config`: `{ minIntervalMs: number; maxIntervalMs: number; retryBaseMs: number; maxFailures: number }`
- returns `{ intervalMs: number; failures: number; nextRunAt: number | null }`

Rules:

- Throw a `RangeError` if `minIntervalMs > maxIntervalMs`.
- `changed`: the new interval is half the old one, rounded down. `unchanged`: it is 1.5 times the old one, rounded down. In both cases it is then limited to the range `minIntervalMs`..`maxIntervalMs`, `failures` becomes 0, and `nextRunAt` is `now` plus the new interval.
- `error`: `failures` goes up by 1 and `intervalMs` is returned unchanged. If the new `failures` is at least `maxFailures`, `nextRunAt` is `null` (give up). Otherwise `nextRunAt` is `now` plus `retryBaseMs × 2^(failures − 1)`, using the new `failures`, with that delay capped at `maxIntervalMs` (`minIntervalMs` does not apply to retries).

Examples, with `config = { minIntervalMs: 1000, maxIntervalMs: 10000, retryBaseMs: 500, maxFailures: 4 }`:

- `scheduleNext({ intervalMs: 5001, failures: 2 }, "changed", 100, config)` → `{ intervalMs: 2500, failures: 0, nextRunAt: 2600 }`
- `scheduleNext({ intervalMs: 4000, failures: 1 }, "error", 100, config)` → `{ intervalMs: 4000, failures: 2, nextRunAt: 1100 }`

## 4. `planBatch(jobs, lastStartByHost, now: number, options): { id: string; startAt: number }[]`

Picks the next pages to fetch without hammering any retailer.

- `jobs`: array of `{ id: string; url: string; dueAt: number; priority: number }` (URLs are valid absolute `http`/`https` URLs)
- `lastStartByHost`: `Record<string, number>`, the latest start time already used for each host. A host is the `host` of the parsed URL (hostname plus any non-default port).
- `options`: `{ perHostDelayMs: number; limit: number }`, both non-negative integers

Rules:

- Only jobs with `dueAt <= now` are eligible.
- Eligible jobs are ranked by higher `priority`, then earlier `dueAt`, then `id` in code-unit order. Only the first `limit` are selected.
- In rank order, each selected job gets the earliest `startAt` that is at least `now` and at least `perHostDelayMs` after the previous start on its host (from `lastStartByHost` or from a job planned before it). A host with no previous start can start at `now`.
- The result is ordered by `startAt`; equal times keep rank order.

Examples, with jobs `a` = `{ id: "a", url: "https://x.test/1", dueAt: 0, priority: 1 }`, `b` = `{ id: "b", url: "https://x.test/2", dueAt: 0, priority: 2 }`, `c` = `{ id: "c", url: "https://y.test/1", dueAt: 5, priority: 0 }`:

- `planBatch([a, b, c], {}, 10, { perHostDelayMs: 100, limit: 5 })` → `[{ id: "b", startAt: 10 }, { id: "c", startAt: 10 }, { id: "a", startAt: 110 }]`
- `planBatch([a, b, c], { "x.test": 0 }, 10, { perHostDelayMs: 100, limit: 1 })` → `[{ id: "b", startAt: 100 }]`

## 5. `recordPrice(history, observation): { history, change }`

Records one crawl result in a compact history.

- `history`: array of segments `{ price: number | null; firstSeen: number; lastSeen: number }`, oldest first. `price: null` means out of stock.
- `observation`: `{ price: number | null; at: number }`

Rules:

- Empty history: the result has one segment with that price and `firstSeen` and `lastSeen` equal to `at`, and `change` is `{ kind: "first" }`.
- If `at` is not later than the last segment's `lastSeen`, the observation is stale: the returned history has the same contents and `change` is `null`.
- Same price as the last segment (including both `null`): that segment's `lastSeen` becomes `at`; `change` is `null`.
- Different price: a new segment is appended with `firstSeen` and `lastSeen` equal to `at`; the earlier segments are unchanged. `change` is:
  - `{ kind: "drop", from, to }` or `{ kind: "rise", from, to }` between two numbers;
  - `{ kind: "sold-out", from }` from a number to `null`;
  - `{ kind: "restocked", to }` from `null` to a number.

Examples:

- `recordPrice([], { price: 999, at: 5 })` → `{ history: [{ price: 999, firstSeen: 5, lastSeen: 5 }], change: { kind: "first" } }`
- `recordPrice([{ price: 999, firstSeen: 5, lastSeen: 5 }], { price: 899, at: 9 })` → `{ history: [{ price: 999, firstSeen: 5, lastSeen: 5 }, { price: 899, firstSeen: 9, lastSeen: 9 }], change: { kind: "drop", from: 999, to: 899 } }`

## 6. `summarizeWindow(history, from: number, to: number): { min: number; max: number; average: number } | null`

Summarizes the price over the time window from `from` to `to`. `history` is as above.

- Throw a `RangeError` if `to <= from`.
- A segment's price holds from its `firstSeen` until the next segment's `firstSeen`. The last segment holds only until its `lastSeen`.
- Only time that lies inside the window counts. Segments with no positive amount of time inside it, and out-of-stock time, are left out entirely.
- `min` and `max` are over the remaining prices. `average` is weighted by time inside the window and rounded to the nearest integer, halves rounding up.
- If nothing remains, return `null`.

Examples, with `h = [{ price: 1000, firstSeen: 0, lastSeen: 50 }, { price: 700, firstSeen: 100, lastSeen: 200 }]`:

- `summarizeWindow(h, 0, 200)` → `{ min: 700, max: 1000, average: 850 }`
- `summarizeWindow(h, 100, 500)` → `{ min: 700, max: 700, average: 700 }`
- `summarizeWindow(h, 200, 300)` → `null`
