# Core logic for a reverse proxy and load balancer

Implement the decision-making core of a reverse proxy in Go (1.22): pure functions, with no network, files, clock or randomness. Create `core/core.go` (package `core`) in a module named `project`. You may add other files in `core/`. Use only the standard library.

## Shared types

```go
type Route struct {
	Host       string
	PathPrefix string
	Pool       string
}

type Backend struct {
	ID      string
	Weight  int
	Healthy bool
	Active  int // requests currently in flight, never negative
}

type Health struct {
	Healthy   bool
	Successes int
	Failures  int
}

type Bucket struct {
	Tokens float64
	Last   time.Time
}

var ErrNoBackend error
```

## 1. Routing

`func MatchRoute(routes []Route, host, path string) (pool string, ok bool)`

Returns the `Pool` of the best matching route, or `"", false` if none matches.

- The request `host` may be `name`, `name:port`, `[ipv6]` or `[ipv6]:port`. Any port is ignored; brackets stay. Route hosts never carry a port.
- Hosts compare case-insensitively. A route with an empty `Host` matches any host.
- Paths are case-sensitive. A prefix matches on whole segments: `/api` matches `/api` and `/api/users` but not `/apix`. A prefix ending in `/` matches any path that starts with it, so `/api/` does not match `/api`. An empty prefix means `/`.
- Among matching routes, one with a specific host always beats one with an empty host, whatever the prefix lengths. Next, the longer prefix wins. If still tied, the earlier route in the slice wins.

Examples, with routes `{"", "/", "web"}`, `{"", "/api", "api"}`, `{"admin.example.com", "/", "admin"}`:

- `("example.com", "/api/users")` → `"api", true`
- `("Admin.Example.com:8443", "/api")` → `"admin", true`
- `("example.com", "/apix")` → `"web", true`

## 2. Weighted round robin

`func PickWeighted(backends []Backend, counter uint64) (string, error)`

Only backends that are healthy and have `Weight > 0` are eligible. Picture a cycle made by walking the eligible backends in slice order and listing each one's ID `Weight` times in a row. Return the entry at position `counter` (starting at 0), wrapping around the cycle. With no eligible backend, return `""` and an error matching `ErrNoBackend` under `errors.Is`.

Examples:

- `a` (weight 2), `b` (weight 1), both healthy: counters 0, 1, 2, 3 → `a`, `a`, `b`, `a`
- `a` unhealthy, `b` healthy with weight 1: counter 7 → `b`
- empty slice → `""` and `ErrNoBackend`

## 3. Least connections

`func PickLeastConn(backends []Backend) (string, error)`

Eligibility and the error are the same as for weighted round robin. Return the eligible backend with the lowest `Active / Weight` ratio (compared as a fraction, not with integer division). Ties go to the earlier backend in the slice.

Examples (all healthy):

- `a` (weight 1, active 2), `b` (weight 4, active 6) → `b` (1.5 is less than 2)
- `a` (weight 1, active 1), `b` (weight 2, active 2) → `a` (tie)

## 4. Health check state

`func NextHealth(h Health, checkOK bool, failThreshold, riseThreshold int) Health`

Returns the state after one health check. A threshold below 1 counts as 1.

- Healthy backend: a success resets `Failures` to 0. A failure increments `Failures`; when it reaches `failThreshold`, the backend becomes unhealthy.
- Unhealthy backend: a failure resets `Successes` to 0. A success increments `Successes`; when it reaches `riseThreshold`, the backend becomes healthy.
- Whenever the backend changes state, both counters are 0. The counter that does not apply to the current state is always returned as 0.

Examples (`failThreshold` 3, `riseThreshold` 2):

- `{Healthy: true, Failures: 2}`, failure → `{Healthy: false}`
- `{Healthy: false}`, success → `{Healthy: false, Successes: 1}`
- `{Healthy: true, Failures: 2}`, success → `{Healthy: true}`

## 5. Retry policy

`func RetryDelay(method string, status, attempt, maxAttempts int, base, maxDelay time.Duration) (time.Duration, bool)`

Decides whether to retry a failed request and how long to wait. `attempt` is the number of attempts already made (at least 1), and `maxAttempts` is the total allowed, including the first. `base` and `maxDelay` are positive.

Retry only if all of these hold; otherwise return `0, false`:

- `attempt < maxAttempts`
- the method, compared case-insensitively, is GET, HEAD, OPTIONS, TRACE, PUT or DELETE
- `status` is 0 (meaning a connection error), 502, 503 or 504

The delay is `base` doubled once for each attempt after the first (`base`, `2*base`, `4*base`, ...), never more than `maxDelay`. Very large attempt numbers must not overflow.

Examples (`base` 100ms, `maxDelay` 1s):

- `("GET", 503, 1, 3)` → `100ms, true`
- `("PUT", 0, 3, 5)` → `400ms, true`
- `("POST", 503, 1, 3)` → `0, false`

## 6. Rate limiting (token bucket)

`func Allow(b Bucket, now time.Time, rate, burst float64) (next Bucket, allowed bool, retryAfter time.Duration)`

`rate` is tokens added per second, `burst` is the capacity (at least 1). Each allowed request costs one token.

- A bucket whose `Last` is the zero time is new: it starts with `burst` tokens, and `next.Last` is `now`.
- Otherwise add `elapsed * rate` tokens (fractions count) for the time from `Last` to `now`, capped at `burst`, and set `next.Last` to `now`. If `now` is before `Last`, add nothing and keep `Last` unchanged.
- If at least 1 token is available, subtract 1 and return `allowed = true`, `retryAfter = 0`.
- If not, return `allowed = false`, keeping the refilled (unspent) tokens in `next`. `retryAfter` is the time needed to reach 1 token at `rate`, accurate to within a microsecond. If `rate` is 0 or less, nothing is ever added and `retryAfter` is 0.

Examples (`rate` 2, `burst` 3, `t` any non-zero time):

- `Bucket{}` at `t` → `{Tokens: 2, Last: t}`, `true`, `0`
- `{Tokens: 0, Last: t}` at `t+250ms` → `{Tokens: 0.5, Last: t+250ms}`, `false`, `250ms`

## 7. Forwarded headers

`func ForwardHeaders(in http.Header, clientAddr, host, proto string) http.Header`

Returns the headers to send to the backend. `in` must not be modified, including its value slices. Header keys in `in` are in canonical form (as produced by `http.Header`'s methods), and the result is too.

- Remove the hop-by-hop headers: `Connection`, `Keep-Alive`, `Proxy-Authenticate`, `Proxy-Authorization`, `Proxy-Connection`, `Te`, `Trailer`, `Transfer-Encoding`, `Upgrade`.
- Also remove every header named in any `Connection` value. Each value is a comma-separated list; ignore surrounding spaces and letter case.
- Then set `X-Forwarded-For` to a single value: any remaining existing values followed by the client IP, joined with `", "`. `clientAddr` is `ip:port`, `[ipv6]:port`, or a bare IP; only the IP is used, without brackets. If `clientAddr` is empty, leave `X-Forwarded-For` as it is.
- Set `X-Forwarded-Host` to `host` and `X-Forwarded-Proto` to `proto`, replacing any existing values.
- All other headers are copied with all their values.

Examples:

- `{Connection: ["X-Secret"], X-Secret: ["1"], Accept: ["*/*"]}`, `"10.0.0.1:5000"`, `"a.com"`, `"https"` → `{Accept: ["*/*"], X-Forwarded-For: ["10.0.0.1"], X-Forwarded-Host: ["a.com"], X-Forwarded-Proto: ["https"]}`
- `{X-Forwarded-For: ["1.1.1.1", "2.2.2.2"]}`, `"[::1]:80"`, `"b.com"`, `"http"` → `{X-Forwarded-For: ["1.1.1.1, 2.2.2.2, ::1"], X-Forwarded-Host: ["b.com"], X-Forwarded-Proto: ["http"]}`
