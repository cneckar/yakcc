# Reverse proxy core: headers, client address, routing and retries

Create `core/core.go` (package `core`) in a Go module named `project` (`go 1.22`). You may add other files in `core/`. Use only the standard library.

All functions are pure: they do no I/O, never read the clock, and must not modify their arguments.

Headers are `map[string][]string`. Header names are case-insensitive. The canonical form of a name has the first letter and every letter after a hyphen in upper case and all others in lower case (`x-forwarded-for` → `X-Forwarded-For`, `TE` → `Te`). Header names given to you are always valid.

## 1. `func CleanHeaders(h map[string][]string) map[string][]string`

Returns a new, non-nil map without hop-by-hop headers.

- Always removed: `Connection`, `Keep-Alive`, `Proxy-Connection`, `Proxy-Authenticate`, `Proxy-Authorization`, `TE`, `Trailer`, `Transfer-Encoding`, `Upgrade`.
- Also removed: every header named in any `Connection` value. Each value is a comma-separated list; ignore surrounding spaces and empty items.
- All matching ignores case. Output keys are canonical. If several input keys differ only in case, their values are concatenated, ordered by the original keys sorted ascending (byte order).

Examples:
- `{"connection": ["close, X-Trace"], "x-trace": ["1"], "accept": ["*/*"]}` → `{"Accept": ["*/*"]}`
- `{"TE": ["trailers"], "x-a": ["2"], "X-A": ["1"]}` → `{"X-A": ["1", "2"]}` (`"X-A"` sorts before `"x-a"`)

## 2. `func ForwardHeaders(h map[string][]string, peerIP, host, proto string) map[string][]string`

Builds the headers to send to a backend.

- First apply the `CleanHeaders` rules.
- `X-Forwarded-For` becomes a single value: the existing values (after cleaning), in order, skipping those that are empty or only spaces, followed by `peerIP`, joined with `", "`. Existing non-blank values are kept as they are.
- `X-Forwarded-Host` is replaced by the single value `host`, and `X-Forwarded-Proto` by the single value `proto`. Client-supplied values are discarded. If `host` (or `proto`) is empty, that header is absent from the result.
- `peerIP` is always a non-empty address.

Examples:
- `ForwardHeaders({"X-Forwarded-For": ["1.1.1.1"], "X-Forwarded-Host": ["evil"]}, "10.0.0.1", "a.com", "https")` → `{"X-Forwarded-For": ["1.1.1.1, 10.0.0.1"], "X-Forwarded-Host": ["a.com"], "X-Forwarded-Proto": ["https"]}`
- `ForwardHeaders({"Upgrade": ["h2c"]}, "10.0.0.1", "", "http")` → `{"X-Forwarded-For": ["10.0.0.1"], "X-Forwarded-Proto": ["http"]}`

## 3. `func ClientIP(peer string, xff []string, trusted []string) (string, error)`

Finds the real client address.

- `peer` is an IPv4 or IPv6 address, optionally with a port (`10.0.0.1`, `10.0.0.1:443`, `::1`, `[::1]:80`).
- Each entry of `trusted` is an address or a CIDR range (`10.0.0.0/8`).
- Return an error (and `""`) if `peer` or any `trusted` entry cannot be parsed. All `trusted` entries are checked, whatever the peer is.
- `xff` holds the `X-Forwarded-For` header values. Each may be a comma-separated list; together they form one list, in order. Surrounding spaces are ignored and empty items are skipped.
- If the peer is not trusted, return the peer.
- Otherwise examine the list from right to left. An untrusted address is the answer. A trusted address is accepted and the search continues. An item that is not a bare address (including one with a port) stops the search, and the answer is the last accepted address (the peer if none). If the list runs out, the answer is the last accepted address.
- The result has no port and is in standard short form (`2001:DB8:0:0::1` → `2001:db8::1`). An IPv4-mapped IPv6 address (`::ffff:10.0.0.1`) is treated, for matching and output, as the IPv4 address. Zone identifiers need not be handled.

Examples:
- `ClientIP("10.0.0.1:5000", ["6.6.6.6, 2.2.2.2", "10.0.0.2"], ["10.0.0.0/8"])` → `"2.2.2.2"`
- `ClientIP("3.3.3.3:80", ["1.1.1.1"], ["10.0.0.0/8"])` → `"3.3.3.3"`
- `ClientIP("10.0.0.1", ["1.1.1.1, junk, 10.0.0.2"], ["10.0.0.0/8"])` → `"10.0.0.2"`

## 4. `func MatchRoute(routes []Route, host, path string) int`

```go
type Route struct {
	Host       string
	PathPrefix string
}
```

Returns the index of the best matching route, or `-1`.

- `host` is a domain name or IPv4 address, optionally followed by `:port`; the port is ignored. Hosts compare without regard to case.
- `Route.Host` is empty (matches any host), an exact name, or `*.suffix`, which matches any host that has one or more labels before `.suffix` (not `suffix` itself).
- `PathPrefix` matches whole path segments, case-sensitively: `/api` matches `/api` and `/api/x`, not `/apix`. Trailing slashes on the prefix are ignored. `""` and `"/"` match every path.
- Among matching routes, host specificity decides first: exact beats wildcard, a wildcard with a longer suffix beats a shorter one, and any wildcard beats empty. Then the longer prefix (ignoring trailing slashes) wins. Then the lowest index.

Examples, with `routes = [{"", "/"}, {"*.a.com", "/"}, {"x.a.com", "/api"}]`:
- `MatchRoute(routes, "X.A.com:8080", "/api/users")` → `2`
- `MatchRoute(routes, "x.a.com", "/apix")` → `1`
- `MatchRoute(routes, "a.com", "/")` → `0`

## 5. `func RewritePath(path, stripPrefix, basePath string) string`

Produces the backend request path.

- `path` starts with `/`; an empty `path` counts as `/`.
- If `stripPrefix` matches `path` by the segment rule of section 4 (trailing slashes on the prefix ignored), remove it; otherwise keep the whole path. `""` and `"/"` remove nothing.
- Trim all trailing slashes from `basePath`; if anything remains and it lacks a leading `/`, add one.
- The result is that base followed by what is left of the path. If both are empty, the result is `/`. Nothing else is changed: a trailing slash or repeated slashes in the remaining path stay.

Examples:
- `RewritePath("/api/users/", "/api", "v2/")` → `"/v2/users/"`
- `RewritePath("/api", "/api/", "")` → `"/"`
- `RewritePath("/apix", "/api", "/v2")` → `"/v2/apix"`

## 6. `func ShouldRetry(method string, hasIdempotencyKey bool, status, attempt, maxAttempts int) bool`

Decides whether to try again. `attempt` is the number of attempts already made; `status` is the backend's status code, or `0` if the connection failed with no response.

- Never retry if `attempt >= maxAttempts`.
- Status `429` is retried for any method.
- Statuses `0`, `502`, `503`, `504` are retried only if the method is `GET`, `HEAD`, `OPTIONS`, `TRACE`, `PUT` or `DELETE` (any case), or `hasIdempotencyKey` is true.
- No other status is retried.

Examples:
- `ShouldRetry("get", false, 503, 1, 3)` → `true`
- `ShouldRetry("POST", false, 502, 1, 3)` → `false`

## 7. `func RetryDelay(attempt int, base, max time.Duration, retryAfter string, now time.Time) time.Duration`

How long to wait before the next attempt. `base` and `max` are positive.

- Backoff is `base` for attempt 1 and doubles with each further attempt, never exceeding `max` (even for very large `attempt`; no overflow). An `attempt` below 1 counts as 1.
- `retryAfter`, with surrounding spaces ignored, is either a whole number of seconds (digits only, possibly very large) or an HTTP date such as `Fri, 02 Jan 2026 15:04:05 GMT`, meaning the time from `now` until then (zero if past). Anything else, including `""`, is ignored.
- The result is the larger of the backoff and the `retryAfter` wait, capped at `max`.

Examples:
- `RetryDelay(3, 100*time.Millisecond, 10*time.Second, "", now)` → `400ms`
- `RetryDelay(1, 100*time.Millisecond, 10*time.Second, "2", now)` → `2s`
- `RetryDelay(1, time.Second, 10*time.Second, "120", now)` → `10s`
