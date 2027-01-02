# URL shortener core logic

Implement the core logic of a URL shortener in TypeScript. Create `src/index.ts` and export the functions below from it (you may add other files under `src/`). Use only the standard library. The code is run directly by Node 22 with type stripping, so use only erasable TypeScript syntax (no `enum`, `namespace` or constructor parameter properties) and include the `.ts` extension in relative imports.

Everything is pure: no network, storage, clock or randomness. The current time is always passed in, in milliseconds since the Unix epoch. No function may modify its arguments. Unless a rule says otherwise, you may assume arguments have the declared types.

## 1. Normalising the target URL

`normalizeUrl(input: string, ownHost: string): string`

Turns what a user typed into the URL to be stored. `ownHost` is the shortener's own hostname, given in lower case (for example `sho.rt`).

Steps and checks, in this order. A failed check throws an `Error` whose `message` is exactly the code shown.

1. Remove leading and trailing whitespace. If nothing is left: `empty`.
2. If the text does not begin with a scheme followed by `://` (a scheme is a letter followed by any number of letters, digits, `+`, `-` or `.`), put `https://` in front of it.
3. Parse it according to the WHATWG URL Standard. If it cannot be parsed: `invalid`.
4. The scheme must be `http` or `https`: otherwise `unsupported_scheme`.
5. It must not contain a username or password: otherwise `credentials`.
6. The parsed hostname must contain a dot that is not its last character: otherwise `invalid_host`.
7. The hostname must not be `ownHost` or a subdomain of it: otherwise `self_reference`.
8. The result is the standard serialisation of the parsed URL (so scheme and host are lower-cased, a default port is dropped, an empty path becomes `/`, and path case, query and fragment are kept). If it is longer than 2048 characters: `too_long`.

Examples (`ownHost` = `"sho.rt"`):

- `"  Example.COM  "` → `"https://example.com/"`
- `"HTTP://Example.com:80/A/b?x=1#Top"` → `"http://example.com/A/b?x=1#Top"`
- `"ftp://example.com"` → throws `unsupported_scheme`
- `"https://www.sho.rt/abc"` → throws `self_reference`

## 2. Short codes

`encodeCode(id: number, minLength?: number): string`
`decodeCode(code: string): number`

A numeric link id is written in base 62 using the digits `0-9`, then `A-Z`, then `a-z` (so `0` is `"0"`, `10` is `"A"`, `36` is `"a"`, `61` is `"z"`, `62` is `"10"`).

`encodeCode` pads the result on the left with `0` until it has at least `minLength` characters (default 1). It never truncates. It throws a `RangeError` if `id` is not a non-negative safe integer.

`decodeCode` is the reverse and is case-sensitive; leading zeros are allowed. It throws a `RangeError` if the string is empty, contains any other character (including whitespace), or stands for a number above `Number.MAX_SAFE_INTEGER`.

Examples:

- `encodeCode(125)` → `"21"`
- `encodeCode(61, 4)` → `"000z"`
- `decodeCode("21")` → `125`
- `decodeCode("00A")` → `10`

## 3. Custom aliases

`validateAlias(alias: string, existing: readonly string[]): { ok: true; alias: string } | { ok: false; reason: AliasError }`

where `AliasError` is `"too_short" | "too_long" | "bad_characters" | "bad_edge" | "reserved" | "taken"`.

Leading and trailing whitespace is removed first; all rules apply to what remains, and on success that trimmed text is returned with its case unchanged. The first failing rule, in this order, gives the reason:

1. `too_short`: fewer than 3 characters.
2. `too_long`: more than 32 characters.
3. `bad_characters`: anything other than ASCII letters, digits, `-` and `_`.
4. `bad_edge`: starts or ends with `-` or `_`.
5. `reserved`: equals, ignoring case, one of `api`, `admin`, `login`, `logout`, `stats`, `health`, `static`.
6. `taken`: equals, ignoring case, an entry of `existing`.

Examples:

- `validateAlias(" My-Link ", [])` → `{ ok: true, alias: "My-Link" }`
- `validateAlias("Promo", ["promo"])` → `{ ok: false, reason: "taken" }`
- `validateAlias("_abc", [])` → `{ ok: false, reason: "bad_edge" }`

## 4. Deciding the redirect

`resolveLink(link: Link | undefined, now: number): Resolution`

```ts
type Link = {
  url: string;
  expiresAt: number | null;  // null: never expires
  maxClicks: number | null;  // null: unlimited
  clicks: number;            // redirects already served
  disabled: boolean;
  permanent: boolean;
};
type Resolution = { status: 301 | 302; location: string } | { status: 404 | 410 };
```

In this order:

1. No link, or a disabled link: 404.
2. `expiresAt` is set and `now` is at or after it: 410.
3. `maxClicks` is set and `clicks` is at least `maxClicks`: 410.
4. Otherwise redirect to `url`. The status is 301 only if the link is `permanent` and has neither an expiry nor a click limit; in every other case it is 302.

A 404 or 410 result has no `location` property at all.

Examples, with `link = { url: "https://example.com/", expiresAt: null, maxClicks: null, clicks: 0, disabled: false, permanent: false }`:

- `resolveLink(link, 1000)` → `{ status: 302, location: "https://example.com/" }`
- `resolveLink({ ...link, expiresAt: 1000 }, 1000)` → `{ status: 410 }`
- `resolveLink(undefined, 1000)` → `{ status: 404 }`

## 5. Classifying the visitor's device

`classifyUserAgent(userAgent: string | undefined): "bot" | "tablet" | "mobile" | "desktop" | "unknown"`

A missing, empty or all-whitespace value is `unknown`. Otherwise look for these substrings, ignoring case; the first matching rule wins:

1. `bot`: contains `bot`, `crawler`, `spider`, `curl` or `wget`.
2. `tablet`: contains `ipad` or `tablet`, or contains `android` but not `mobi`.
3. `mobile`: contains `mobi`, `iphone` or `android`.
4. `desktop`: contains `windows`, `macintosh`, `linux` or `cros`.
5. Otherwise `unknown`.

Examples:

- `"Mozilla/5.0 (Windows NT 10.0; Win64; x64)"` → `"desktop"`
- `"Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148"` → `"mobile"`
- `"Googlebot/2.1"` → `"bot"`

## 6. Click statistics

`summarizeClicks(clicks: readonly Click[], topN?: number): Summary`

```ts
type Click = { timestamp: number; visitorId: string; referrer: string | null };
type Summary = {
  total: number;
  uniqueVisitors: number;
  byDay: { date: string; count: number }[];
  topReferrers: { referrer: string; count: number }[];
};
```

- `total` is the number of clicks; `uniqueVisitors` is the number of distinct `visitorId` values.
- Clicks may arrive in any order.
- `byDay` groups by UTC calendar day, `date` written `YYYY-MM-DD`, oldest first. It has one entry for every day from the earliest click to the latest, including days with a count of 0.
- Each click's referrer is reduced to a name: the hostname of the referrer URL, lower-cased, with one leading `www.` removed. If the referrer is `null`, empty, not parseable as an absolute URL, or not `http`/`https`, the name is `direct`.
- `topReferrers` counts clicks per name (`direct` competes like any other), sorted by count, highest first, ties by name in ascending character-code order. Only the first `topN` entries are kept (default 5; `topN` is a non-negative integer).
- With no clicks: both counts are 0 and both lists are empty.

Examples:

- `summarizeClicks([])` → `{ total: 0, uniqueVisitors: 0, byDay: [], topReferrers: [] }`
- `summarizeClicks([{ timestamp: Date.UTC(2026, 0, 3, 1), visitorId: "a", referrer: "https://www.Google.com/search" }, { timestamp: Date.UTC(2026, 0, 1, 23), visitorId: "a", referrer: null }])` →
  `{ total: 2, uniqueVisitors: 1, byDay: [{ date: "2026-01-01", count: 1 }, { date: "2026-01-02", count: 0 }, { date: "2026-01-03", count: 1 }], topReferrers: [{ referrer: "direct", count: 1 }, { referrer: "google.com", count: 1 }] }`

## 7. Rate limiting link creation

`checkRateLimit(history: readonly number[], now: number, limit: number, windowMs: number): { allowed: boolean; remaining: number; retryAfterMs: number; history: number[] }`

A sliding-window limit for one client. `history` holds the times of that client's earlier accepted requests, in any order, none later than `now`. `limit` and `windowMs` are positive integers.

- An entry `t` still counts only while `now - t < windowMs`; older entries are dropped from the returned `history`.
- If fewer than `limit` entries count, the request is allowed: `now` is added to the returned history, `remaining` is how many further requests would be allowed at this same instant, and `retryAfterMs` is 0.
- Otherwise it is rejected: `now` is not added, `remaining` is 0, and `retryAfterMs` is the smallest number of milliseconds to wait after which a request would be allowed. The history may hold more than `limit` counting entries (for instance after the limit was lowered).
- The returned `history` is sorted ascending.

Examples:

- `checkRateLimit([], 5000, 2, 1000)` → `{ allowed: true, remaining: 1, retryAfterMs: 0, history: [5000] }`
- `checkRateLimit([4800, 4500, 3000], 5000, 2, 1000)` → `{ allowed: false, remaining: 0, retryAfterMs: 500, history: [4500, 4800] }`
