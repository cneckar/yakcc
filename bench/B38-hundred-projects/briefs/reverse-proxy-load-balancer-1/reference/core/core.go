package core

import (
	"errors"
	"math"
	"net"
	"net/http"
	"strings"
	"time"
)

type Route struct{ Host, PathPrefix, Pool string }

type Backend struct {
	ID      string
	Weight  int
	Healthy bool
	Active  int
}

type Health struct {
	Healthy             bool
	Successes, Failures int
}

type Bucket struct {
	Tokens float64
	Last   time.Time
}

var ErrNoBackend = errors.New("no backend available")

func MatchRoute(routes []Route, host, path string) (string, bool) {
	if i := strings.LastIndex(host, ":"); i >= 0 && i > strings.LastIndex(host, "]") {
		host = host[:i]
	}
	best, bestLen, bestHost := -1, 0, false
	for i, r := range routes {
		p := r.PathPrefix
		if p == "" {
			p = "/"
		}
		if r.Host != "" && !strings.EqualFold(r.Host, host) {
			continue
		}
		if !strings.HasPrefix(path, p) || !(len(path) == len(p) || strings.HasSuffix(p, "/") || path[len(p)] == '/') {
			continue
		}
		h := r.Host != ""
		if best < 0 || (h && !bestHost) || (h == bestHost && len(p) > bestLen) {
			best, bestLen, bestHost = i, len(p), h
		}
	}
	if best < 0 {
		return "", false
	}
	return routes[best].Pool, true
}

func eligible(b Backend) bool { return b.Healthy && b.Weight > 0 }

func PickWeighted(backends []Backend, counter uint64) (string, error) {
	var total uint64
	for _, b := range backends {
		if eligible(b) {
			total += uint64(b.Weight)
		}
	}
	if total == 0 {
		return "", ErrNoBackend
	}
	n := counter % total
	for _, b := range backends {
		if !eligible(b) {
			continue
		}
		if n < uint64(b.Weight) {
			return b.ID, nil
		}
		n -= uint64(b.Weight)
	}
	return "", ErrNoBackend
}

func PickLeastConn(backends []Backend) (string, error) {
	var best *Backend
	for i := range backends {
		b := &backends[i]
		if eligible(*b) && (best == nil || b.Active*best.Weight < best.Active*b.Weight) {
			best = b
		}
	}
	if best == nil {
		return "", ErrNoBackend
	}
	return best.ID, nil
}

func NextHealth(h Health, ok bool, fail, rise int) Health {
	if h.Healthy {
		if ok {
			return Health{Healthy: true}
		}
		n := h.Failures + 1
		if n >= max(fail, 1) {
			return Health{}
		}
		return Health{Healthy: true, Failures: n}
	}
	if !ok {
		return Health{}
	}
	n := h.Successes + 1
	if n >= max(rise, 1) {
		return Health{Healthy: true}
	}
	return Health{Successes: n}
}

func RetryDelay(method string, status, attempt, maxAttempts int, base, maxDelay time.Duration) (time.Duration, bool) {
	switch strings.ToUpper(method) {
	case "GET", "HEAD", "OPTIONS", "TRACE", "PUT", "DELETE":
	default:
		return 0, false
	}
	if attempt >= maxAttempts || (status != 0 && status != 502 && status != 503 && status != 504) {
		return 0, false
	}
	d := base
	for i := 1; i < attempt && d < maxDelay; i++ {
		if d > maxDelay/2 {
			d = maxDelay
		} else {
			d *= 2
		}
	}
	return min(d, maxDelay), true
}

func Allow(b Bucket, now time.Time, rate, burst float64) (Bucket, bool, time.Duration) {
	if b.Last.IsZero() {
		b = Bucket{Tokens: burst, Last: now}
	} else if now.After(b.Last) {
		if rate > 0 {
			b.Tokens = math.Min(burst, b.Tokens+now.Sub(b.Last).Seconds()*rate)
		}
		b.Last = now
	}
	if b.Tokens >= 1 {
		b.Tokens--
		return b, true, 0
	}
	if rate <= 0 {
		return b, false, 0
	}
	return b, false, time.Duration(math.Ceil((1 - b.Tokens) / rate * 1e9))
}

func ForwardHeaders(in http.Header, clientAddr, host, proto string) http.Header {
	out := in.Clone()
	if out == nil {
		out = http.Header{}
	}
	for _, v := range in["Connection"] {
		for _, n := range strings.Split(v, ",") {
			out.Del(strings.TrimSpace(n))
		}
	}
	for _, n := range []string{"Connection", "Keep-Alive", "Proxy-Authenticate", "Proxy-Authorization", "Proxy-Connection", "Te", "Trailer", "Transfer-Encoding", "Upgrade"} {
		out.Del(n)
	}
	if clientAddr != "" {
		ip, _, err := net.SplitHostPort(clientAddr)
		if err != nil {
			ip = clientAddr
		}
		all := append(append([]string{}, out["X-Forwarded-For"]...), ip)
		out.Set("X-Forwarded-For", strings.Join(all, ", "))
	}
	out.Set("X-Forwarded-Host", host)
	out.Set("X-Forwarded-Proto", proto)
	return out
}
