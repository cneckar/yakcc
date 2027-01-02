# News feed aggregator: core logic

Implement the pure logic of a news feed aggregator in TypeScript. Create `src/index.ts` and export the six functions below from it (you may add other files under `src/`). Use only the standard library. There is no network, storage, clock or randomness: every function takes values and returns values, and must not modify its arguments.

```
canonicalizeUrl(url: string): string | null
cleanText(input: string): string
parseDate(value: string): number | null
dedupeArticles(articles: Article[]): Article[]
categorize(article: { title: string; summary: string }, rules: Rule[], options?: { maxCategories?: number }): string[]
nextPollDelay(input: PollInput, bounds: { minSec: number; maxSec: number }): number

Article   = { id: string; url: string; title: string; publishedAt: number | null; sources: string[] }
Rule      = { category: string; keywords: string[] }
PollInput = { previousIntervalSec: number; outcome: "new" | "unchanged" | "error"; consecutiveErrors: number; retryAfterSec?: number }
```

## 1. canonicalizeUrl

Turns an article link into a comparable form. Surrounding whitespace is ignored. Parsing follows the standard WHATWG URL rules (as the built-in `URL` does). Return `null` if the input is not an absolute URL or its scheme is not `http` or `https`. Otherwise:

- the scheme becomes `https`;
- the host is lowercased and one leading `www.` is removed;
- ports 80 and 443 are removed (whatever the original scheme); other ports are kept;
- user name, password and fragment are removed;
- all trailing slashes are removed from the path, except that an empty path is written as `/`;
- the query is split on `&`. Empty pieces are dropped, as are tracking parameters: those whose name (the text before the first `=`) is, ignoring case, `fbclid` or `gclid` or starts with `utm_`. The remaining pieces keep their text as parsed and are sorted by name in plain code-unit order; pieces with the same name keep their relative order. If none remain there is no `?`.

Examples:
- `"HTTP://WWW.Example.com:80/News/?utm_source=x&b=2&a=1#top"` → `"https://example.com/News?a=1&b=2"`
- `"https://example.com"` → `"https://example.com/"`
- `"ftp://example.com/a"` → `null`

## 2. cleanText

Turns a feed's HTML fragment into plain text, in this order:

1. Every tag is replaced by one space. A tag starts with `<` immediately followed by an ASCII letter, `/` or `!`, and ends at the next `>`. A `<` that does not start such a tag, or has no later `>`, is ordinary text.
2. Character references are decoded in a single pass (so `&amp;lt;` becomes `&lt;`): `&amp;` `&lt;` `&gt;` `&quot;` `&apos;` `&nbsp;` (names are case-sensitive), decimal such as `&#233;` and hexadecimal such as `&#xE9;` or `&#XE9;`. Anything else, including a number above 0x10FFFF or in the range 0xD800–0xDFFF, is left as written.
3. Every run of whitespace (including non-breaking spaces) becomes one space, and the ends are trimmed.

Examples:
- `"<p>Fish &amp; <b>chips</b></p>"` → `"Fish & chips"`
- `"1 < 2 &amp;lt; &#x41;&#66; &copy;"` → `"1 < 2 &lt; AB &copy;"`

## 3. parseDate

Returns the instant as milliseconds since the Unix epoch, or `null` if the value is not valid. Surrounding whitespace is ignored. Exactly two families of format are accepted.

**ISO style:** `YYYY-MM-DD`, optionally followed by a time: `T` or one space, `HH:MM`, optionally `:SS`, optionally (only after seconds) `.` and one or more fraction digits, then optionally a zone: `Z`, `+HH:MM`, `-HH:MM`, `+HHMM` or `-HHMM`. A missing time is midnight; a missing zone is UTC. Fraction digits beyond milliseconds are discarded.

**RSS (RFC 822) style:** optionally a weekday (`Mon` … `Sun`) with a comma, then `D Mon YYYY HH:MM`, optionally `:SS`, then a **required** zone. The day has one or two digits. Parts are separated by whitespace (one or more characters; it is optional after the weekday's comma). Weekday and month names are the English three-letter forms in any case; the weekday is not checked against the date. The zone is `GMT`, `UT`, `UTC`, `Z` (all meaning UTC), `+HHMM`, `-HHMM`, or one of these, with their offsets in hours: `EST` −5, `EDT` −4, `CST` −6, `CDT` −5, `MST` −7, `MDT` −6, `PST` −8, `PDT` −7. Zone names are uppercase.

In both styles years have four digits (only 1000–9999 need be supported), and out-of-range parts give `null`: a month or day that does not exist (leap years count), hour above 23, minute or second above 59, offset hours above 23 or offset minutes above 59.

Examples:
- `"2024-03-05T10:30:00+02:00"` → `1709627400000`
- `"Tue, 5 Mar 2024 08:30:00 GMT"` → `1709627400000`
- `"2024-02-30"` → `null`

## 4. dedupeArticles

Merges articles that are the same story. Two articles are directly duplicates if either:

- both URLs canonicalize (section 1) to the same non-null value; or
- they have the same non-empty **title key**, both have a non-null `publishedAt`, and the two times differ by at most 48 hours (inclusive).

The title key is the title lowercased, with every run of characters that are not Unicode letters or numbers turned into one space, then trimmed. Titles are used as given (no HTML cleaning).

Duplication is transitive: if A matches B and B matches C, all three form one group. Each group yields one article. Its `id`, `url` (unchanged, not canonicalized), `title` and `publishedAt` come from the member with the earliest non-null `publishedAt` (a null time counts as latest; ties go to the member first in the input). Its `sources` is the union of all members' sources, without repeats, sorted in plain code-unit order (this also applies to groups of one). Groups are returned in the order in which their first member appears in the input.

Examples (times in ms):
- `[{id:"a", url:"http://www.x.com/1/", title:"One", publishedAt:2000, sources:["s2"]}, {id:"b", url:"https://x.com/1", title:"Other", publishedAt:1000, sources:["s1"]}]` → `[{id:"b", url:"https://x.com/1", title:"Other", publishedAt:1000, sources:["s1","s2"]}]`
- `[{id:"a", url:"https://x.com/1", title:"Big News!", publishedAt:null, sources:["s2","s1","s2"]}, {id:"b", url:"https://y.com/2", title:"big news", publishedAt:1000, sources:["s3"]}]` → `[{id:"a", url:"https://x.com/1", title:"Big News!", publishedAt:null, sources:["s1","s2"]}, {id:"b", url:"https://y.com/2", title:"big news", publishedAt:1000, sources:["s3"]}]`

## 5. categorize

A **word** is a maximal run of Unicode letters or numbers; comparison ignores case. A keyword is one or more words, and occurs wherever those words appear consecutively, as whole words, within the title or within the summary (never spanning both). Punctuation between words does not matter. Every occurrence counts, including overlapping ones: 3 points in the title, 1 in the summary. Keywords of one rule that consist of the same words count only once; keywords with no words are ignored. A category's score is the sum over its keywords. Category names are unique across rules.

Return the names of categories with a score above zero, highest score first, ties in the order of `rules`, at most `maxCategories` of them (default 3). If none score, return `["uncategorized"]`. A `maxCategories` that is not a positive integer throws `RangeError`.

Examples, with `rules = [{category:"tech", keywords:["AI","open source"]}, {category:"business", keywords:["market"]}]`:
- `{title:"Market rallies", summary:"Open-source AI leads"}` → `["business","tech"]` (3 points against 2)
- `{title:"Said the marketer", summary:""}` → `["uncategorized"]`

## 6. nextPollDelay

Returns the number of seconds to wait before polling a feed again.

- `"new"`: half of `previousIntervalSec`, rounded down.
- `"unchanged"`: one and a half times `previousIntervalSec`, rounded down.
- `"error"`: `minSec × 2^consecutiveErrors`, where `consecutiveErrors` counts the failure just seen. `previousIntervalSec` is not used.

The result is then limited to the range `minSec`…`maxSec`. Finally, if `retryAfterSec` is given and is larger than that result, return `retryAfterSec` instead (even above `maxSec`).

Throw `RangeError` if `minSec` is not greater than 0, if `maxSec` is less than `minSec`, or if the outcome is `"error"` and `consecutiveErrors` is less than 1. `consecutiveErrors` is ignored for other outcomes. All numbers given are integers.

Examples, with bounds `{minSec:60, maxSec:3600}`:
- `{previousIntervalSec:601, outcome:"new", consecutiveErrors:0}` → `300`
- `{previousIntervalSec:600, outcome:"error", consecutiveErrors:3}` → `480`
