# Core logic for a content blocker extension

Implement the pure logic of an ad and tracker blocker in TypeScript. Create `src/index.ts` and export the functions below from it (you may add other files under `src/`). Use only the standard library. Nothing may read files, the network, the clock or randomness, and no function may modify its arguments.

## Shared types and definitions

```ts
type ResourceType = "script" | "image" | "stylesheet" | "xmlhttprequest" | "subdocument" | "font" | "other";

interface NetworkRule {
  raw: string;                    // the trimmed source line
  pattern: string;                // without the "@@" prefix and without the options
  exception: boolean;
  types: ResourceType[];          // included types; empty means no restriction
  excludedTypes: ResourceType[];
  thirdParty: boolean | null;     // null means no restriction
  include: string[];              // page domains from domain=
  exclude: string[];              // page domains from domain=~
}

interface CosmeticRule {
  selector: string;
  exception: boolean;
  include: string[];
  exclude: string[];
}

interface BlockRequest {
  url: string;       // absolute http, https, ws or wss URL, without user name or password
  type: ResourceType;
  pageHost: string;  // hostname (no port) of the page making the request
}
```

**Domain matching.** A hostname *falls under* a domain if it equals the domain or ends with `"."` followed by the domain. So `a.example.com` falls under `example.com`, but `badexample.com` does not.

**Domain restrictions** (used by both rule kinds): a rule with `include` and `exclude` lists applies on a page host if the host falls under no `exclude` entry, and either `include` is empty or the host falls under at least one `include` entry. Exclusion always wins. The page host is compared case-insensitively.

## 1. `parseFilterList(text: string): { network: NetworkRule[]; cosmetic: CosmeticRule[]; invalid: number[] }`

Parses a filter list. Lines are separated by `\n`; each line is trimmed of surrounding whitespace (so `\r\n` endings work). Empty lines and lines starting with `!` or `[` are ignored. Rules keep their order of appearance. A malformed line produces no rule; its 1-based line number (counting every line) is added to `invalid`. The function never throws.

**Cosmetic lines** are lines containing `##` or `#@#`. Split at the first occurrence of either; `#@#` makes it an exception. The part after the separator, trimmed, is the selector. The part before is either empty (no domain restriction) or a comma-separated list of domains. Each entry is trimmed and lowercased; a leading `~` puts the rest into `exclude`, otherwise it goes into `include`. The line is malformed if the selector is empty, or any entry is empty or just `~`.

**All other lines are network rules.** A leading `@@` marks an exception and is removed. If what remains contains `$`, split at the **last** `$`: the pattern is before it, the comma-separated options after it. The pattern is stored as written (case preserved). The line is malformed if the pattern is empty or any option is empty or unrecognised. The recognised options (case-sensitive, no surrounding spaces) are:

- a resource type name, added to `types`; or `~` plus a type name, added to `excludedTypes`. Each list keeps first-appearance order without duplicates.
- `third-party` (sets `thirdParty` to `true`) and `~third-party` (sets it to `false`). If both appear, the last one wins.
- `domain=` followed by a `|`-separated list of domains, each lowercased, with `~` meaning exclude. An empty entry or a bare `~` makes the line malformed. If `domain=` appears more than once, the entries accumulate.

## 2. `matchesPattern(pattern: string, url: string): boolean`

Tests a network pattern against a URL. Matching ignores letter case. The pattern may match any substring of the URL, subject to these special characters:

- `||` at the start: the match must begin at the start of the URL's hostname, or immediately after a `.` inside the hostname. (The hostname starts after `://` and ends before the first `:`, `/`, `?` or `#`, or at the end of the URL.) The match may continue past the hostname.
- `|` at the start (when not `||`): the match must begin at the start of the URL.
- `|` at the end: the match must finish at the end of the URL.
- `*`: any run of characters, including none.
- `^`: one *separator* character, meaning any character other than an ASCII letter, a digit, `_`, `-`, `.` or `%`. A `^` may also match the end of the URL, consuming nothing.

Every other character, including a `|` elsewhere, is literal.

## 3. `matchesRequest(rule: NetworkRule, request: BlockRequest): boolean`

True only if all of the following hold. Whether the rule is an exception does not matter here.

- The rule's pattern matches `request.url` (as in section 2).
- `types` is empty or contains `request.type`, and `excludedTypes` does not contain it.
- `thirdParty` is `null`, or equals whether the request is third-party. A request is third-party when the *site* of the URL's hostname differs from the *site* of `pageHost` (ignoring case). The site of a hostname is its last two dot-separated labels; for a single-label hostname or an IPv4 address (four dot-separated groups of digits) it is the whole hostname.
- The rule's domain restrictions apply on `pageHost`.

## 4. `decideRequest(rules: NetworkRule[], request: BlockRequest, allowedSites: string[]): { action: "allow" | "block"; rule: string | null }`

Decides what happens to a request.

1. If `pageHost` is allowed by `allowedSites` (section 8), return `{ action: "allow", rule: null }`.
2. If no non-exception rule matches the request, return `{ action: "allow", rule: null }`, even if an exception rule matches.
3. Otherwise, if any exception rule matches (wherever it is in the list), return `"allow"` with the `raw` of the first matching exception rule.
4. Otherwise return `"block"` with the `raw` of the first matching non-exception rule.

## 5. `getCosmeticSelectors(rules: CosmeticRule[], pageHost: string): string[]`

Returns the selectors to hide on a page. Only rules whose domain restrictions apply on `pageHost` count. Take the selectors of the non-exception rules, remove every selector that is identical to the selector of an applicable exception rule (wherever it appears), and remove duplicates. Order is that of first appearance among the applicable non-exception rules.

## 6. `normalizeSite(input: string): string`

Turns what a user typed into a site name for the exception list. Apply in this order:

1. Trim whitespace and lowercase.
2. Remove a leading scheme followed by `://`, if present (a scheme is a letter followed by letters, digits, `+`, `-` or `.`).
3. Remove everything from the first `/`, `?` or `#`.
4. Remove a trailing port (`:` followed by digits).
5. Remove one trailing `.`.
6. Remove one leading `www.`.

The result must be one or more non-empty labels separated by `.`, each made only of `a-z`, `0-9` and `-`. Otherwise throw an `Error`.

## 7. `toggleSite(sites: string[], input: string): string[]`

`sites` is a list of already normalized site names. Normalize `input` with `normalizeSite` (its error propagates). If the result is in the list, remove every occurrence; otherwise add it. Return a new array without duplicates, sorted in ascending code-unit order. Only exact entries are removed: toggling `a.example.com` when the list holds `example.com` adds `a.example.com`.

## 8. `isSiteAllowed(sites: string[], host: string): boolean`

True if `host`, lowercased and with one trailing `.` removed, falls under any entry of `sites` (entries are already normalized).

## Examples

```
parseFilterList("! title\n||ads.example.com^$script,third-party\r\n##.banner")
→ { network: [{ raw: "||ads.example.com^$script,third-party", pattern: "||ads.example.com^",
       exception: false, types: ["script"], excludedTypes: [], thirdParty: true, include: [], exclude: [] }],
    cosmetic: [{ selector: ".banner", exception: false, include: [], exclude: [] }],
    invalid: [] }

parseFilterList("@@/ok.js$~image,domain=A.com|~b.a.com\nfoo$popup\nx.com,~y.x.com#@#.ad")
→ { network: [{ raw: "@@/ok.js$~image,domain=A.com|~b.a.com", pattern: "/ok.js",
       exception: true, types: [], excludedTypes: ["image"], thirdParty: null, include: ["a.com"], exclude: ["b.a.com"] }],
    cosmetic: [{ selector: ".ad", exception: true, include: ["x.com"], exclude: ["y.x.com"] }],
    invalid: [2] }

matchesPattern("||example.com^", "https://sub.example.com/a")     → true
matchesPattern("||example.com^", "https://example.com.evil.net/") → false

// rule = parseFilterList("/track*.gif$image").network[0]
matchesRequest(rule, { url: "https://x.com/track/p.gif", type: "image", pageHost: "x.com" })       → true
// rule = parseFilterList("/track*.gif$third-party").network[0]
matchesRequest(rule, { url: "https://cdn.x.com/track.gif", type: "image", pageHost: "www.x.com" }) → false

// rules = parseFilterList("||ads.net^\n@@||ads.net/ok^").network
decideRequest(rules, { url: "https://ads.net/a.js", type: "script", pageHost: "news.com" }, [])
→ { action: "block", rule: "||ads.net^" }
decideRequest(rules, { url: "https://ads.net/ok/a.js", type: "script", pageHost: "news.com" }, [])
→ { action: "allow", rule: "@@||ads.net/ok^" }

// rules = parseFilterList("##.ad\nx.com##.promo\nx.com#@#.ad").cosmetic
getCosmeticSelectors(rules, "x.com")     → [".promo"]
getCosmeticSelectors(rules, "other.org") → [".ad"]

normalizeSite(" HTTPS://www.Example.com:8080/path?q=1 ") → "example.com"
normalizeSite("not a site")                              → throws Error

toggleSite(["b.com"], "www.a.com")      → ["a.com", "b.com"]
toggleSite(["a.com", "b.com"], "A.com") → ["b.com"]

isSiteAllowed(["example.com"], "news.example.com") → true
isSiteAllowed(["example.com"], "badexample.com")   → false
```
