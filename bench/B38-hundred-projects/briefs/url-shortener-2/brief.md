# URL shortener: link rules and click hygiene

Implement the logic below in TypeScript in `src/index.ts` (other files under `src/` are allowed). Use only the standard library. Everything is pure: no network, storage, clock or randomness. Export each function by name. Inputs are well typed; no validation is needed beyond what is stated. No function may modify its arguments. "Lowercase" and "letters" refer to ASCII.

## 1. `checkAlias(alias: string, taken: string[]): "ok" | "length" | "chars" | "separator" | "reserved" | "taken"`

Judges a custom alias requested by a user. The alias is judged exactly as given (no trimming). Return the first failure in this order:

- `"length"`: fewer than 3 or more than 30 characters.
- `"chars"`: contains anything other than ASCII letters, digits, `-` and `_`.
- `"separator"`: starts or ends with `-` or `_`, or has two of these next to each other (any mix).
- `"reserved"`: equals, ignoring case, one of `api`, `admin`, `login`, `static`, `health`.
- `"taken"`: collides with an entry of `taken`. Two aliases collide if they are equal after lowercasing and removing every `-` and `_`.

Otherwise return `"ok"`.

Examples:
- `checkAlias("My-Link", [])` → `"ok"`
- `checkAlias("my_link", ["MyLink"])` → `"taken"`
- `checkAlias("a--b", [])` → `"separator"`

## 2. `isBlockedHost(host: string, blocklist: string[]): boolean`

Says whether a destination hostname is blocked. Before comparing, both the host and each entry are lowercased and have one trailing `.` removed, if present.

- A plain entry such as `evil.com` blocks that host and all its subdomains at any depth.
- An entry starting with `*.`, such as `*.example.org`, blocks only subdomains (any depth), not `example.org` itself.
- Matching is on whole dot-separated labels: `evil.com` does not block `notevil.com`.

Examples:
- `isBlockedHost("a.b.Evil.com.", ["evil.com"])` → `true`
- `isBlockedHost("example.org", ["*.example.org"])` → `false`

## 3. `mergeQuery(destination: string, incoming: string): string`

Forwards the query string of a short link visit to the destination URL. `incoming` is a query string with or without a leading `?`.

- The destination's fragment runs from the first `#` (inclusive) to the end. In the part before the fragment, the first `?` separates the base (before it) from the query (after it).
- Both queries are split on `&`; empty segments are dropped. A segment's key is the text before its first `=`, or the whole segment if it has none. Keys are compared exactly (case-sensitive, no percent-decoding).
- The destination wins: an incoming segment whose key occurs in the destination query is dropped. All other incoming segments are kept, including repeated keys.
- The result is the base, then, if any segments remain, `?` and the destination segments followed by the kept incoming ones (each group in its original order) joined with `&`, then the fragment. Segments and base are copied unchanged (no encoding or normalising).

Examples:
- `mergeQuery("https://x.io/p?a=1#top", "?a=2&b=3")` → `"https://x.io/p?a=1&b=3#top"`
- `mergeQuery("https://x.io/p?", "")` → `"https://x.io/p"`

## 4. `classifyUserAgent(ua: string): "bot" | "tablet" | "mobile" | "desktop"`

All tests are case-insensitive substring checks, applied in this order:

1. `"bot"` if the string is empty or whitespace only, or contains `bot`, `crawler`, `spider` or `preview`.
2. `"tablet"` if it contains `ipad` or `tablet`, or contains `android` but not `mobi`.
3. `"mobile"` if it contains `mobi` or `iphone`.
4. Otherwise `"desktop"`.

Examples:
- `classifyUserAgent("Mozilla/5.0 (Linux; Android 13; SM-X700)")` → `"tablet"`
- `classifyUserAgent("Twitterbot/1.0")` → `"bot"`

## 5. `referrerSource(referrer: string): string`

Turns a Referer header into the source name shown in statistics.

- If it does not start with `http://` or `https://` (any case), or the hostname is empty, return `"direct"`. This covers the empty string.
- The hostname is the text after `://` up to the first `/`, `?` or `#` (or the end), with anything up to and including the last `@` removed, then anything from the first `:` removed. It is lowercased, and one leading `www.` is removed. (IPv6 literals need not be handled.)
- Then map: `t.co`, `twitter.com`, `x.com` → `"twitter"`; `facebook.com`, `m.facebook.com`, `l.facebook.com` → `"facebook"`; a hostname that starts with `google.` → `"google"`. Any other hostname is returned as is.

Examples:
- `referrerSource("https://www.Google.co.uk/search?q=a")` → `"google"`
- `referrerSource("http://user@blog.example.com:8080/x")` → `"blog.example.com"`

## 6. `countUniqueClicks(clicks: { visitor: string; at: number }[], windowMs: number): number`

Counts clicks, ignoring repeats by the same visitor. The input may be in any order; process it by ascending `at` (milliseconds). A visitor's first click counts. A later click counts only if it is at least `windowMs` after that visitor's last **counted** click; ignored clicks do not restart the window. Visitors are independent. An empty list gives 0.

Examples:
- `countUniqueClicks([{visitor:"a",at:0},{visitor:"a",at:60},{visitor:"a",at:100}], 100)` → `2`
- `countUniqueClicks([{visitor:"a",at:5},{visitor:"b",at:5}], 100)` → `2`

## 7. `checkRateLimit(history: number[], now: number, limit: number, windowMs: number): { allowed: boolean; remaining: number; retryAfterMs: number }`

Sliding-window limit on link creation. `history` holds the times of earlier requests, in any order, none later than `now`. `limit` is a positive integer. A time `t` is active if `now - t < windowMs`.

- If fewer than `limit` times are active: `allowed` is true, `remaining` is `limit - active - 1` (what is left after this request), and `retryAfterMs` is 0.
- Otherwise: `allowed` is false, `remaining` is 0, and `retryAfterMs` is the smallest wait after which a request would be allowed, assuming no other requests. There may be more than `limit` active times.

Examples:
- `checkRateLimit([0, 500], 1000, 3, 2000)` → `{ allowed: true, remaining: 0, retryAfterMs: 0 }`
- `checkRateLimit([900, 100], 1000, 2, 1000)` → `{ allowed: false, remaining: 0, retryAfterMs: 100 }`
