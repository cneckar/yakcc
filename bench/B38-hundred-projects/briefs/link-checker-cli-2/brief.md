# Broken link checker: crawl policy and reporting core

Create `src/index.ts` (TypeScript) exporting the seven functions below. Use only the standard library (the built-in `URL` class is fine). Every function is pure: no network, files, clock or randomness. Do not modify the arguments.

"String order" below means plain comparison by UTF-16 code units (what `<` does), not locale order.

## 1. Ignore patterns

`isIgnored(url: string, patterns: string[]): boolean`

Decides whether a link is excluded from checking.

- Each pattern is trimmed first. Empty patterns and patterns starting with `#` are skipped.
- A pattern starting with `!` is a negation: the rest of it is the pattern, and a match means "do not ignore".
- A pattern must match the whole URL, case-sensitively. A single `*` matches any run of characters (including none) except `/`. Two or more consecutive `*` match any run of characters, including `/`. Every other character, including `.` and `?`, is literal.
- The last pattern that matches decides. If none matches, the URL is not ignored.

Examples:
- `isIgnored("https://a.com/docs/x", ["https://a.com/*"])` → `false`
- `isIgnored("https://a.com/docs/x", ["https://a.com/**"])` → `true`
- `isIgnored("https://a.com/keep", ["https://a.com/*", "!https://a.com/keep"])` → `false`

## 2. robots.txt

`isAllowedByRobots(robotsTxt: string, userAgent: string, path: string): boolean`

- Lines end with `\n` or `\r\n`. `#` starts a comment running to the end of the line. A line is `field: value`; field names are case-insensitive, and field and value are trimmed. Lines without `:` are ignored.
- A group is one or more `User-agent` lines followed by `Allow` / `Disallow` rules. A `User-agent` line that comes after a rule starts a new group. Blank lines, comments and other fields (such as `Sitemap` or `Crawl-delay`) do not end a group. Rules before the first `User-agent` line are ignored.
- The groups that apply are all those naming an agent equal to `userAgent` (case-insensitive, whole string). If there are none, all groups naming `*` apply. The rules of all applying groups are combined.
- A rule with an empty value matches nothing (it still counts as a rule, so a following `User-agent` line starts a new group, and its group still counts as naming its agents).
- A rule value matches if it matches the beginning of `path` (case-sensitive). In a value, `*` matches any run of characters (including `/`), and a `$` as the last character means the match must reach the end of `path`. Other characters are literal.
- Among matching rules, the one with the longest value (number of characters as written, including `*` and `$`) wins. On equal length, `Allow` wins. If no rule matches, the path is allowed.

Examples:
- `isAllowedByRobots("User-agent: *\nDisallow: /private\nAllow: /private/ok", "bot", "/private/ok/1")` → `true`
- `isAllowedByRobots("User-agent: *\nDisallow: /private", "bot", "/private-x")` → `false`

## 3. Redirect tracing

```ts
traceRedirects(
  start: string,
  responses: Record<string, { status: number; location?: string }>,
  maxRedirects: number
): { outcome: "ok" | "broken" | "loop" | "too-many"; finalUrl: string; status: number | null; chain: string[] }
```

`responses` says what requesting each URL returns. `start` and the keys are absolute URLs in the form `new URL(x).href`, without fragments. Begin at `start`; `chain` lists every URL requested, in order, starting with `start`.

At the current URL:
- Not in `responses`: `broken`, status `null`.
- Status 200–299: `ok`.
- Status 301, 302, 303, 307 or 308 with a non-empty `location`: resolve `location` against the current URL and drop any fragment; this is the next URL.
  - If the next URL is already in `chain`: `loop`, with `finalUrl` the next (repeated) URL and `status` that of the current response. It is not appended to `chain` again.
  - Otherwise, if `maxRedirects` redirects have already been followed: `too-many`, with `finalUrl` and `status` those of the current URL.
  - Otherwise follow it.
- Anything else, including a redirect status without a `location`: `broken`.

Unless stated otherwise, `finalUrl` is the current URL and `status` is its status.

Examples:
- `traceRedirects("https://a.com/x", {"https://a.com/x": {status: 301, location: "/y"}, "https://a.com/y": {status: 200}}, 5)` → `{outcome: "ok", finalUrl: "https://a.com/y", status: 200, chain: ["https://a.com/x", "https://a.com/y"]}`
- `traceRedirects("https://a.com/x", {"https://a.com/x": {status: 302, location: "#top"}}, 5)` → `{outcome: "loop", finalUrl: "https://a.com/x", status: 302, chain: ["https://a.com/x"]}`

## 4. Retry delay

```ts
retryDelay(
  attempt: { attempt: number; status: number | null; retryAfter?: string; now: number },
  options?: { maxAttempts?: number; baseMs?: number; maxMs?: number }
): number | null
```

Returns how many milliseconds to wait before trying again, or `null` for "do not retry". `attempt.attempt` is the number of attempts already made (1 or more), `status` is `null` for a network error, and `now` is in epoch milliseconds. Defaults, applied per option: `maxAttempts` 3, `baseMs` 500, `maxMs` 30000.

- `null` if `attempt >= maxAttempts`.
- Only `null`, 408, 429, 500, 502, 503 and 504 are retried; other statuses give `null`.
- `retryAfter`, trimmed, is understood in two forms: a non-negative whole number of seconds (digits only), or an HTTP date like `Sun, 06 Nov 1994 08:49:37 GMT` (delay is that time minus `now`, but not less than 0). If it is understood, that delay is the result, unless it exceeds `maxMs`, in which case the result is `null`.
- If `retryAfter` is absent or in any other form, the delay is `baseMs × 2^(attempt − 1)`, capped at `maxMs`.

Examples:
- `retryDelay({attempt: 2, status: 503, now: 0})` → `1000`
- `retryDelay({attempt: 1, status: 429, retryAfter: "7", now: 0})` → `7000`
- `retryDelay({attempt: 1, status: 404, now: 0})` → `null`

## 5. Crawl planning

```ts
planCrawl(
  start: string,
  links: Record<string, string[]>,
  options: { maxDepth: number; maxPages: number }
): { visit: { url: string; depth: number; internal: boolean }[]; skipped: string[] }
```

Works out which URLs a breadth-first crawl requests. `links` maps a page URL (in `new URL(x).href` form, no fragment) to the raw link strings found on it, in page order. A page with no entry has no links.

- `start` is an absolute http(s) URL; it is normalized like any link and has depth 0.
- Each link is resolved against the URL of the page it is on, and its fragment is dropped; the result is in `new URL(x).href` form. Links that cannot be parsed, or whose scheme is not `http` or `https`, are ignored.
- A URL is internal if it has the same origin as `start`. Only internal pages have their links followed; external URLs are still listed in `visit`.
- Pages are processed in the order they were added to `visit`. A link's depth is its page's depth plus 1. The links of a page whose depth is `maxDepth` are not followed.
- Each URL appears at most once.
- `visit` holds at most `maxPages` entries (`maxPages` ≥ 1), including `start`. Further URLs that would have been added go to `skipped`, each once, in the order found.

Examples:
- `planCrawl("https://a.com/", {"https://a.com/": ["b#x", "mailto:me@a.com", "https://z.org/"]}, {maxDepth: 3, maxPages: 10})` → `{visit: [{url: "https://a.com/", depth: 0, internal: true}, {url: "https://a.com/b", depth: 1, internal: true}, {url: "https://z.org/", depth: 1, internal: false}], skipped: []}`
- `planCrawl("https://a.com/", {"https://a.com/": ["b", "c"]}, {maxDepth: 3, maxPages: 2})` → `{visit: [{url: "https://a.com/", depth: 0, internal: true}, {url: "https://a.com/b", depth: 1, internal: true}], skipped: ["https://a.com/c"]}`

## 6. Baseline comparison

```ts
compareReports(previous: BrokenLink[], current: BrokenLink[]):
  { added: BrokenLink[]; fixed: BrokenLink[]; remaining: BrokenLink[] }
// BrokenLink = { source: string; target: string; status: number | null }
```

Also export the type `BrokenLink`.

- Two entries are the same broken link if they have equal `source` and equal `target`; `status` does not matter.
- If one list repeats a link, only its first occurrence counts.
- `added`: in `current` only. `fixed`: in `previous` only. `remaining`: in both, using the entry from `current`.
- Each output list is sorted by `source`, then `target`, in string order.

Examples:
- `compareReports([{source: "a", target: "x", status: 404}], [{source: "a", target: "x", status: 500}])` → `{added: [], fixed: [], remaining: [{source: "a", target: "x", status: 500}]}`
- `compareReports([{source: "a", target: "x", status: 404}], [{source: "b", target: "x", status: null}])` → `{added: [{source: "b", target: "x", status: null}], fixed: [{source: "a", target: "x", status: 404}], remaining: []}`

## 7. "Did you mean" suggestion

`suggestPath(missing: string, existing: string[], maxDistance?: number): string | null`

Suggests a replacement for a missing `/`-separated path. `maxDistance` defaults to 2. The *distance* between two paths is the Levenshtein distance (insertions, deletions and substitutions, each costing 1; swapping two adjacent characters therefore costs 2) between their lower-cased forms.

Apply the first rule that finds a candidate:
1. If `missing` itself is in `existing`, return it.
2. Paths equal to `missing` ignoring case: return the first in string order.
3. Paths whose last segment (after the final `/`, or the whole path if there is none) is exactly the same as that of `missing` (a moved file): return the one with the smallest distance, ties by string order. `maxDistance` does not apply.
4. Paths within distance `maxDistance` (inclusive): return the one with the smallest distance, ties by string order.

Otherwise return `null`.

Examples:
- `suggestPath("docs/instal.md", ["docs/install.md", "docs/usage.md"])` → `"docs/install.md"`
- `suggestPath("docs/api.md", ["reference/v2/api.md"])` → `"reference/v2/api.md"`
- `suggestPath("abc.md", ["zzzzzz.txt"])` → `null`
