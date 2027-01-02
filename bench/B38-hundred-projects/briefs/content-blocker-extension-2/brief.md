# Content blocker core: site exceptions, element hiding and list upkeep

Implement the pure logic below in TypeScript. Create `src/index.ts` and export the entry points from it (you may add other files under `src/`). Use only the standard library. The functions take values and return values: no network, files, clock or randomness. No function may modify its arguments.

A **hostname** is a string such as `news.example.com`. A hostname is **covered by** a domain `d` if it equals `d` or ends with `"." + d`. So `a.example.com` is covered by `example.com`, but `badexample.com` is not.

## 1. `normalizeSite(input: string): string | null`

Turns what a user typed, or a tab's address, into a site name. Apply these steps in order:

1. Trim surrounding whitespace and lowercase.
2. If the text contains `://`, the part before the first `://` must be `http` or `https` (otherwise return `null`); drop it and the `://`.
3. Cut everything from the first `/`, `?` or `#`.
4. Drop everything up to and including the last `@`.
5. Drop a trailing port (`:` followed by one or more digits).
6. Drop one trailing `.`.
7. Drop one leading `www.`, but only if what remains after dropping it still contains a `.`.

The result must be one or more labels separated by `.`, where each label is non-empty, contains only `a-z`, `0-9` and `-`, and does not start or end with `-`. Otherwise return `null`. A single label such as `localhost` is valid.

Examples:
- `normalizeSite("  HTTPS://me@WWW.Example.com:8080/a?b#c ")` → `"example.com"`
- `normalizeSite("www.com")` → `"www.com"`
- `normalizeSite("ftp://example.com")` → `null`

## 2. `isSiteAllowed(allowlist: readonly string[], site: string): boolean`

The allowlist holds sites on which blocking is turned off. Its entries are already normalized. Normalize `site` with `normalizeSite`; return `true` if the result is covered by any entry. Return `false` otherwise, including when `site` cannot be normalized.

Examples:
- `isSiteAllowed(["example.com"], "https://shop.example.com/cart")` → `true`
- `isSiteAllowed(["shop.example.com"], "example.com")` → `false`

## 3. `setSiteAllowed(allowlist: readonly string[], site: string, allowed: boolean): string[]`

Returns a new allowlist. `site` is normalized with `normalizeSite`; if that gives `null`, throw an `Error`. The input entries are already normalized.

- `allowed === true`: if the site is already covered by an entry, add and remove nothing. Otherwise remove every entry that is covered by the site (its subdomains) and add the site.
- `allowed === false`: remove every entry that covers the site (the site itself and any parent domain) and every entry covered by the site (its subdomains).

In all cases the result has no duplicates and is sorted in default JavaScript string order.

Examples:
- `setSiteAllowed(["z.org", "a.example.com"], "www.example.com", true)` → `["example.com", "z.org"]`
- `setSiteAllowed(["z.org", "example.com"], "a.example.com", false)` → `["z.org"]`

## 4. `parseCosmeticRule(line: string): CosmeticRule | null`

```ts
export interface CosmeticRule {
  selector: string;
  include: string[];
  exclude: string[];
  exception: boolean;
}
```

Parses one filter list line as an element-hiding rule.

- Trim the line. If it is empty or starts with `!`, return `null`.
- The separator is the first (leftmost) occurrence of either `##` (hide, `exception: false`) or `#@#` (exception, `exception: true`). If there is none, return `null`.
- The selector is everything after the separator, trimmed and otherwise unchanged. An empty selector gives `null`.
- Everything before the separator is a comma-separated domain list. If there is nothing before the separator, both arrays are empty. Each item is trimmed and lowercased. An item starting with `~` goes to `exclude` (without the `~`), any other to `include`.
- If any item of a domain list is empty (after removing `~`) or contains a character other than `a-z`, `0-9`, `.` or `-`, the whole line gives `null`.
- Each array keeps first-appearance order, without duplicates.

Examples:
- `parseCosmeticRule("Example.com,~shop.example.com##.ad-box")` → `{ selector: ".ad-box", include: ["example.com"], exclude: ["shop.example.com"], exception: false }`
- `parseCosmeticRule("###banner")` → `{ selector: "#banner", include: [], exclude: [], exception: false }`

## 5. `selectorsForHost(rules: readonly CosmeticRule[], host: string): string[]`

`host` is a lowercase hostname, used as given (no normalization, so `www.` is not removed).

A rule **applies** if `include` is empty or the host is covered by one of its entries, **and** the host is not covered by any `exclude` entry. This holds for hide and exception rules alike.

Return the selectors of the applying hide rules, minus every selector named by an applying exception rule (wherever that exception appears in the list). Selectors are compared as exact strings. No duplicates; order is that of first appearance among the applying hide rules.

Examples, with `rules` parsed from `##.ad`, `example.com##.promo`, `shop.example.com#@#.ad`:
- `selectorsForHost(rules, "example.com")` → `[".ad", ".promo"]`
- `selectorsForHost(rules, "shop.example.com")` → `[".promo"]`

## 6. `buildStylesheet(selectors: readonly string[], chunkSize: number): string`

Splits the selectors, in order, into groups of at most `chunkSize`, filling each group before starting the next. Each group becomes its selectors joined with `",\n"`, followed by ` { display: none !important; }`. Groups are joined with `"\n"`, with no trailing newline. No selectors gives `""`. If `chunkSize` is not an integer of at least 1, throw a `RangeError` (even when there are no selectors).

Examples:
- `buildStylesheet([".a", ".b", ".c"], 2)` → `".a,\n.b { display: none !important; }\n.c { display: none !important; }"`
- `buildStylesheet(["#x"], 10)` → `"#x { display: none !important; }"`

## 7. `parseListMetadata(text: string): { title: string | null; version: string | null; expiresHours: number }`

Reads the header of a filter list. Lines end with `\n` or `\r\n`. The header is the run of lines from the start that, once trimmed, are empty, start with `!`, or start with `[`. The first other line ends it, and nothing from there on is read.

A metadata line is a `!` line of the form `! Key: value`: the key is the text between `!` and the first `:`, the value is everything after that colon, both trimmed. Keys are case-insensitive. The keys used are `Title`, `Version` and `Expires`. An empty or invalid value is ignored, and for each key the first valid value wins.

`title` and `version` are `null` when absent. A valid `Expires` value is a positive whole number, optional whitespace, then one of the units `d`, `day`, `days`, `h`, `hour`, `hours` (case-insensitive), followed by either the end of the value or whitespace and any other text. Convert it to hours (1 day = 24) and then limit it to the range 1 to 336. With no valid value, `expiresHours` is `120`.

Examples:
- `parseListMetadata("[Adblock Plus 2.0]\n! Title: My List\n! Expires: 4 days (update frequency)\n##.ad")` → `{ title: "My List", version: null, expiresHours: 96 }`
- `parseListMetadata("! Version: 12\n! Expires: 12h")` → `{ title: null, version: "12", expiresHours: 12 }`

## 8. `isListDue(lastUpdatedMs: number | null, expiresHours: number, nowMs: number): boolean`

Says whether a list should be downloaded again. It is due if it was never updated (`null`), if `lastUpdatedMs` is later than `nowMs` (the clock moved backwards), or if at least `expiresHours` hours have passed since the update.

Examples:
- `isListDue(0, 1, 3600000)` → `true`
- `isListDue(0, 1, 3599999)` → `false`

## 9. `formatBadge(count: number): string`

Formats the blocked-request count for the toolbar badge. If `count` is not a non-negative integer, throw a `RangeError`. All rounding is downwards.

| count | result |
|---|---|
| 0 | `""` |
| 1 to 999 | the number |
| 1,000 to 9,999 | thousands with one decimal and `k`; a `.0` is dropped |
| 10,000 to 999,999 | whole thousands and `k` |
| 1,000,000 to 9,999,999 | millions with one decimal and `m`; a `.0` is dropped |
| 10,000,000 and up | whole millions and `m` |

Examples:
- `formatBadge(1999)` → `"1.9k"`
- `formatBadge(25700)` → `"25k"`
