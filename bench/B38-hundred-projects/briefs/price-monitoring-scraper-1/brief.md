# Price monitoring scraper: core logic

Implement the pure logic of a scraper that crawls retailer pages, extracts prices and records changes. Create `src/index.ts` and export the seven functions below from it (other files under `src/` are allowed). Use only the TypeScript/JavaScript standard library. There is no network, file or clock access: times are passed in as numbers (milliseconds). No function may modify its arguments.

## 1. `parsePrice(text: string, decimal: "." | ","): { minor: number; currency: "USD" | "EUR" | "GBP" | null } | null`

Turns the text of a price into an integer number of minor units (cents). `decimal` is the retailer's decimal separator; the other of `.` and `,` is the thousands separator.

- Whitespace around the whole text is ignored. Non-breaking spaces count as whitespace.
- There may be at most one currency marker, either before or after the number, optionally separated from it by whitespace. Markers are `$` or `USD` (USD), `€` or `EUR` (EUR), `£` or `GBP` (GBP). Codes are upper case only. With no marker, `currency` is `null`.
- The integer part is either plain digits (any number of them) or correctly grouped digits: 1 to 3 digits followed by one or more groups of the thousands separator and exactly 3 digits.
- It may be followed by the decimal separator and exactly 1 or 2 digits (`5.5` means 550 minor units).
- Anything else returns `null`: empty text, signs, extra words, two markers, bad grouping, three or more decimals, a separator with no digits after it or before it.

Examples:
- `parsePrice("$1,299.99", ".")` → `{ minor: 129999, currency: "USD" }`
- `parsePrice("1.299,5 €", ",")` → `{ minor: 129950, currency: "EUR" }`
- `parsePrice("12,34.00", ".")` → `null`

## 2. `extractPrice(html: string): string | null`

Finds the raw price text in a page. Three sources are checked, in this order of priority:

1. the `content` attribute of a `<meta>` tag whose `property` is `product:price:amount`;
2. the `content` attribute of any tag whose `itemprop` is `price`;
3. the `data-price` attribute of any tag.

A higher-priority source wins wherever it appears in the page. Within one source, the first tag in the page with a non-empty value wins. Values are trimmed of surrounding whitespace; a value that is then empty is skipped. Entities are not decoded. Returns `null` if nothing is found.

Anything inside HTML comments (`<!-- ... -->`) is ignored. Tag and attribute names are case-insensitive; the values `product:price:amount` and `price` are matched exactly. Attributes may appear in any order, and their values are quoted with either double or single quotes. You may assume attribute values never contain `<` or `>`, comments are always closed, and there are no `<script>` or `<style>` blocks.

Examples:
- `extractPrice('<span itemprop="price" content="10.00"></span><meta property="product:price:amount" content="9.50">')` → `"9.50"`
- `extractPrice("<!-- <b data-price='1'> --><div data-price=' 24,90 '>")` → `"24,90"`

## 3. `normalizeUrl(url: string): string`

Produces a canonical form of a product URL so the same page is not tracked twice. The input is parsed as a standard (WHATWG) URL. Throw a `TypeError` if it is not a valid absolute URL or its protocol is not `http:` or `https:`.

- Scheme and host are lower-cased and a default port is removed (as standard URL parsing does). Path case is preserved.
- Username, password and fragment are removed.
- Trailing slashes are removed from the path, except that the root path stays `/`.
- The query is split on `&`. Empty pieces are dropped. A piece's name is everything before its first `=` (or the whole piece). Pieces whose name starts with `utm_`, or is exactly `gclid` or `fbclid`, are dropped (case-sensitive).
- The remaining pieces are kept as written and sorted by name in plain code-unit order; pieces with the same name keep their relative order. If none remain, there is no `?`.

Examples:
- `normalizeUrl("HTTPS://Shop.Example.com:443/Item/42/?utm_source=x&size=L&color=red#top")` → `"https://shop.example.com/Item/42?color=red&size=L"`
- `normalizeUrl("http://example.com:8080/?gclid=1")` → `"http://example.com:8080/"`

## 4. `detectChange(previous: Observation | null, current: Observation): Change`

```
Observation = { minor: number | null; currency: string }   // minor null = unavailable
Change = { kind: "first" | "unchanged" | "increase" | "decrease" | "unavailable" | "available" | "currency";
           delta: number | null; percent: number | null }
```

The first matching rule decides `kind`:
1. `previous` is `null` → `first`.
2. Both `minor` are `null` → `unchanged` (whatever the currencies).
3. Only current `minor` is `null` → `unavailable`.
4. Only previous `minor` is `null` → `available`.
5. Currencies differ → `currency`.
6. Otherwise `increase`, `decrease` or `unchanged` by comparing `minor`.

`delta` (current minus previous) and `percent` are numbers only when rule 6 applies; otherwise both are `null`. `percent` is `delta` relative to the previous price, times 100, rounded to 2 decimals with halves rounded away from zero. It is `null` if the previous price is 0. A result that rounds to zero is `0`, not `-0`.

Examples:
- `detectChange({ minor: 3000, currency: "USD" }, { minor: 2000, currency: "USD" })` → `{ kind: "decrease", delta: -1000, percent: -33.33 }`
- `detectChange({ minor: 500, currency: "EUR" }, { minor: null, currency: "EUR" })` → `{ kind: "unavailable", delta: null, percent: null }`

## 5. `recordObservation(history: Entry[], observation: { at: number; minor: number | null; currency: string }): Entry[]`

`Entry = { minor: number | null; currency: string; firstSeenAt: number; lastSeenAt: number }`

Returns a new history, oldest entry first. If the history is non-empty and its last entry has the same `minor` and `currency` as the observation, that entry's `lastSeenAt` becomes `at`. Otherwise a new entry is appended with `firstSeenAt` and `lastSeenAt` equal to `at`. Only the last entry is compared, so a price that returns to an earlier value gets a new entry. Throw a `RangeError` if `at` is less than the last entry's `lastSeenAt` (equal is allowed).

Examples:
- `recordObservation([], { at: 100, minor: 999, currency: "USD" })` → `[{ minor: 999, currency: "USD", firstSeenAt: 100, lastSeenAt: 100 }]`
- `recordObservation([{ minor: 999, currency: "USD", firstSeenAt: 100, lastSeenAt: 100 }], { at: 200, minor: 999, currency: "USD" })` → `[{ minor: 999, currency: "USD", firstSeenAt: 100, lastSeenAt: 200 }]`

## 6. `nextRunAt(job: Schedule, now: number): number`

`Schedule = { lastRunAt: number | null; intervalMs: number; failures: number; maxBackoffMs: number }`

When a page should next be crawled. A job that has never run (`lastRunAt` is `null`) gets `now`. Otherwise the result is `lastRunAt + delay` (which may be in the past), where `delay` is `intervalMs` doubled once per consecutive failure, capped at the larger of `maxBackoffMs` and `intervalMs`. Throw a `RangeError` if `intervalMs` or `maxBackoffMs` is not a positive integer, or `failures` is not a non-negative integer (even for a job that never ran).

Examples:
- `nextRunAt({ lastRunAt: 1000, intervalMs: 100, failures: 3, maxBackoffMs: 10000 }, 5000)` → `1800`
- `nextRunAt({ lastRunAt: null, intervalMs: 100, failures: 0, maxBackoffMs: 10000 }, 5000)` → `5000`

## 7. `selectDueJobs(jobs: Job[], now: number, limit: number, maxPerHost: number): string[]`

`Job = Schedule & { id: string; url: string }`

Returns the ids of the jobs to crawl now. A job is due if its `nextRunAt` is less than or equal to `now`. Due jobs are ordered: never-run jobs first, then by `nextRunAt` ascending; ties are broken by `id` in plain code-unit order. Walking that order, a job is skipped if `maxPerHost` jobs with the same host have already been selected; selection stops at `limit` jobs. The host is the URL's host including any non-default port, case-insensitive; different subdomains are different hosts. Throw a `RangeError` if `limit` or `maxPerHost` is not a positive integer. Job URLs are valid `http`/`https` URLs and ids are unique.

For the examples, let `j(id, url, lastRunAt)` stand for `{ id, url, lastRunAt, intervalMs: 100, failures: 0, maxBackoffMs: 1000 }` and let `jobs` be `[j("a", "https://x.com/1", 500), j("b", "https://x.com/2", null), j("c", "https://y.com/1", 300), j("d", "https://y.com/2", 950)]`:
- `selectDueJobs(jobs, 1000, 10, 1)` → `["b", "c"]`
- `selectDueJobs(jobs, 1000, 10, 5)` → `["b", "c", "a"]`
