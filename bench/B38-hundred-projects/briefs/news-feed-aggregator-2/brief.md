# News feed aggregator core: polling, ingestion and the reading timeline

Create `src/index.ts` (TypeScript) exporting the seven functions below. You may add other files under `src/`. Use only the standard library. Everything is pure: no network, files or clock; the current time is always passed in as `now`. Functions must not modify their arguments.

General conventions:
- All times and durations are whole numbers of seconds.
- "By id ascending" means plain string comparison (`<`, by UTF-16 code units), not locale-aware.
- "Whitespace" means what `\s` matches in a JavaScript regular expression.
- `RangeError` cases are thrown as instances of `RangeError`.

## 1. `nextPoll(state, outcome, now, config)`

- `state`: `{ intervalSec: number; failures: number }`
- `outcome`: `{ kind: "updated" }`, `{ kind: "unchanged" }` or `{ kind: "error"; retryAfterSec?: number }`
- `config`: `{ minSec: number; maxSec: number }`
- Returns `{ intervalSec: number; failures: number; nextPollAt: number }`

"Clamp" means limit a value to the range `minSec`..`maxSec` inclusive. Throw `RangeError` if `minSec <= 0` or `minSec > maxSec`.

- `updated`: `failures` becomes 0; `intervalSec` becomes half the old interval, rounded down, then clamped. `nextPollAt = now + new intervalSec`.
- `unchanged`: `failures` becomes 0; `intervalSec` becomes 1.5 times the old interval, rounded down, then clamped. `nextPollAt = now + new intervalSec`.
- `error`: `failures` increases by 1; `intervalSec` is returned unchanged (not even clamped). The delay is `intervalSec × 2^(new failures)`, clamped. If `retryAfterSec` is given and is larger than that clamped delay, the delay is `retryAfterSec` instead (even if it exceeds `maxSec`). `nextPollAt = now + delay`.

Example 1: `nextPoll({intervalSec: 900, failures: 2}, {kind: "updated"}, 1000, {minSec: 300, maxSec: 86400})` → `{intervalSec: 450, failures: 0, nextPollAt: 1450}`

Example 2: `nextPoll({intervalSec: 900, failures: 1}, {kind: "error"}, 1000, {minSec: 300, maxSec: 86400})` → `{intervalSec: 900, failures: 2, nextPollAt: 4600}`

## 2. `selectDueFeeds(feeds, now, options)`

- `feeds`: array of `{ id: string; url: string; nextPollAt: number; priority: number }`
- `options`: `{ limit: number; perHost: number }`
- Returns an array of feed ids (`string[]`), in selection order.

A feed is due when `nextPollAt <= now`. Due feeds are considered by `priority` (higher first), then `nextPollAt` (earlier first), then id ascending. Take them in that order, skipping any feed whose host already has `perHost` selected feeds, until `limit` feeds are selected or none remain.

The host is the hostname of the URL as parsed by the standard `URL` class: case-insensitive, port ignored, and different subdomains are different hosts. A feed whose `url` cannot be parsed by `URL` is never selected.

Throw `RangeError` if `limit` is not an integer `>= 0`, or `perHost` is not an integer `>= 1`.

Example 1: with `now = 100`, `{limit: 10, perHost: 1}` and feeds
`a` (`https://x.com/1`, nextPollAt 50, priority 0), `b` (`https://X.com:8080/2`, nextPollAt 10, priority 0), `c` (`https://y.com/`, nextPollAt 100, priority 5), `d` (`https://z.com/`, nextPollAt 101, priority 9)
→ `["c", "b"]`

Example 2: same feeds and `now`, `{limit: 1, perHost: 2}` → `["c"]`

## 3. `makeExcerpt(html, maxLength)`

Turns an HTML fragment into a plain-text excerpt (`string`). Throw `RangeError` if `maxLength` is not an integer `>= 1`.

Apply these steps in order:
1. Remove HTML comments (`<!--` through the next `-->`).
2. Remove `script` and `style` elements including their contents (tag names case-insensitive). If the closing tag is missing, remove everything from the opening tag to the end.
3. Handle tags. A tag is a `<` immediately followed by an ASCII letter, `/` or `!`, through the next `>`. Opening, closing and self-closing tags named `p`, `br`, `div`, `li`, `ul`, `ol`, `h1`–`h6`, `blockquote` or `tr` (case-insensitive) are replaced by a space. All other tags are removed with nothing in their place. Any other `<` (including one with no later `>`) is ordinary text.
4. Decode character references, in a single pass (so `&amp;lt;` becomes `&lt;`): `&amp;` `&lt;` `&gt;` `&quot;` `&apos;` `&nbsp;` (a space), decimal `&#N;` and hexadecimal `&#xH;` (`x` and hex digits in either case). The named ones are case-sensitive. Anything else stays as written, as does a numeric reference to 0, to a surrogate (U+D800–U+DFFF) or above U+10FFFF.
5. Collapse each run of whitespace to one space and trim both ends.
6. Truncate. Lengths here count Unicode code points. If the text has at most `maxLength` code points, return it as is. Otherwise take the first `maxLength - 1` code points. If the code point right after them is not a space and the taken part contains a space, cut the taken part back to before its last space (so a word is not split, unless there is no space to cut back to). Then remove any trailing spaces and any of `, ; : . -` from the end (repeatedly), and append `…` (U+2026).

Example 1: `makeExcerpt("<p>Fish &amp; <b>chip</b>s</p><p>Today</p>", 50)` → `"Fish & chips Today"`

Example 2: `makeExcerpt("Hello, wonderful world", 12)` → `"Hello…"`

## 4. `mergeArticles(existing, incoming, now)`

- `existing`: array of stored articles `{ id: string; title: string; content: string; publishedAt: number | null; firstSeenAt: number; updatedAt: number; revision: number; read: boolean }` (ids unique)
- `incoming`: array of `{ id: string; title: string; content: string; publishedAt: number | null }`
- Returns `{ articles: StoredArticle[]; added: string[]; updated: string[] }`

If an id occurs several times in `incoming`, only its last occurrence's data is used, but for ordering it sits where it first occurred.

- **New id:** stored with the incoming `title`, `content` and `publishedAt` as given, `firstSeenAt = updatedAt = now`, `revision = 1`, `read = false`. Its id is listed in `added`.
- **Known id, changed:** it is changed if the title or content differs after collapsing whitespace runs to one space and trimming. Then both `title` and `content` are replaced by the incoming values as given, `updatedAt = now`, `revision` increases by 1, and the id is listed in `updated`. If the title changed (by the same comparison), `read` becomes `false`; if only the content changed, `read` is kept.
- **Known id, not changed:** the stored title, content, `updatedAt`, `revision` and `read` are kept.
- **`publishedAt` for known ids:** a stored non-null value is never replaced. A stored `null` is filled from a non-null incoming value; this alone does not count as a change.

`articles` holds all existing articles in their original order (including those absent from `incoming`), followed by the new ones in incoming order. `added` and `updated` are in incoming order.

Example 1: `mergeArticles([], [{id: "a", title: "T", content: "C", publishedAt: null}], 500)` →
`{articles: [{id: "a", title: "T", content: "C", publishedAt: null, firstSeenAt: 500, updatedAt: 500, revision: 1, read: false}], added: ["a"], updated: []}`

Example 2: with existing `[{id: "a", title: "T", content: "C", publishedAt: null, firstSeenAt: 100, updatedAt: 100, revision: 1, read: true}]`, incoming `[{id: "a", title: "T", content: "C2", publishedAt: 90}]` and `now = 500` →
`{articles: [{id: "a", title: "T", content: "C2", publishedAt: 90, firstSeenAt: 100, updatedAt: 500, revision: 2, read: true}], added: [], updated: ["a"]}`

## 5. `pruneArticles(articles, now, policy)`

- `articles`: array of `{ id: string; feedId: string; publishedAt: number | null; firstSeenAt: number; read: boolean; starred: boolean }`
- `policy`: `{ maxAgeSec: number; maxPerFeed: number }`
- Returns the articles that are kept, in their original order.

Throw `RangeError` if `maxAgeSec < 0`, or `maxPerFeed` is not an integer `>= 0`.

An article's date is `publishedAt`, except that `firstSeenAt` is used when `publishedAt` is `null` or later than `now`. Its age is `now - date`.

1. Starred articles are always kept and do not count toward any limit.
2. A read article is removed if its age is greater than `maxAgeSec`. An unread one is removed if its age is greater than `2 × maxAgeSec`.
3. Of the unstarred articles surviving step 2, each feed keeps only the `maxPerFeed` with the latest dates (ties: id ascending wins), read or not.

Example 1: with `now = 1000`, `{maxAgeSec: 100, maxPerFeed: 5}` and these unstarred articles of feed `f`: `a` (publishedAt 850, read), `b` (publishedAt 850, unread), `c` (publishedAt 900, read) → `b` and `c` are kept.

Example 2: same `now` and articles, `{maxAgeSec: 100, maxPerFeed: 1}` → only `c` is kept.

## 6. `buildTimeline(articles, options)`

- `articles`: array of `{ id: string; feedId: string; publishedAt: number }`
- `options`: `{ maxConsecutive: number }`
- Returns all the articles, reordered, so that one busy feed does not fill the screen.

Throw `RangeError` if `maxConsecutive` is not an integer `>= 1`.

First order the articles newest first (ties: id ascending). Then build the result one article at a time: choose the earliest remaining article in that order that would not create a run of more than `maxConsecutive` adjacent articles from the same feed. If every remaining article would, choose the earliest remaining one.

Example 1: `a1` (feed A, publishedAt 50), `a2` (A, 40), `a3` (A, 30), `b1` (B, 20), with `{maxConsecutive: 2}` → order `a1, a2, b1, a3`

Example 2: same articles, `{maxConsecutive: 1}` → order `a1, b1, a2, a3`

## 7. `pageAfter(articles, cursor, limit)`

- `articles`: array of `{ id: string; publishedAt: number }`, in any order; ids are unique and non-empty, `publishedAt` is a non-negative integer
- `cursor`: `string | null`
- `limit`: number
- Returns `{ ids: string[]; nextCursor: string | null }`

Articles are ordered newest first (ties: id ascending). A cursor is `"<publishedAt>:<id>"` and marks a position in that order: the page contains the first `limit` articles that come strictly after that position. The article named by the cursor need not still exist. A `null` cursor starts at the beginning. Ids may themselves contain `:`.

`nextCursor` is the cursor of the last article on the page if more articles follow it, otherwise `null` (also when the page is empty).

Throw `RangeError` if `limit` is not an integer `>= 1`. Throw an `Error` if a non-null cursor is not one or more ASCII digits, then `:`, then at least one character.

Example 1: articles `a` (publishedAt 10), `b` (20), `c` (10): `pageAfter(articles, null, 2)` → `{ids: ["b", "a"], nextCursor: "10:a"}`

Example 2: same articles: `pageAfter(articles, "10:a", 2)` → `{ids: ["c"], nextCursor: null}`
