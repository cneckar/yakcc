package core

import (
	"errors"
	"net/netip"
	"net/textproto"
	"slices"
	"strconv"
	"strings"
	"time"
)

var canon = textproto.CanonicalMIMEHeaderKey

func CleanHeaders(h map[string][]string) map[string][]string {
	keys := make([]string, 0, len(h))
	for k := range h {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	drop := map[string]bool{}
	for _, n := range []string{"Connection", "Keep-Alive", "Proxy-Connection", "Proxy-Authenticate", "Proxy-Authorization", "Te", "Trailer", "Transfer-Encoding", "Upgrade"} {
		drop[n] = true
	}
	for _, k := range keys {
		if canon(k) == "Connection" {
			for _, v := range h[k] {
				for _, n := range strings.Split(v, ",") {
					drop[canon(strings.TrimSpace(n))] = true
				}
			}
		}
	}
	out := map[string][]string{}
	for _, k := range keys {
		if c := canon(k); !drop[c] {
			out[c] = append(out[c], h[k]...)
		}
	}
	return out
}

func ForwardHeaders(h map[string][]string, peerIP, host, proto string) map[string][]string {
	out := CleanHeaders(h)
	var l []string
	for _, v := range out["X-Forwarded-For"] {
		if strings.TrimSpace(v) != "" {
			l = append(l, v)
		}
	}
	out["X-Forwarded-For"] = []string{strings.Join(append(l, peerIP), ", ")}
	for k, v := range map[string]string{"X-Forwarded-Host": host, "X-Forwarded-Proto": proto} {
		delete(out, k)
		if v != "" {
			out[k] = []string{v}
		}
	}
	return out
}

func ClientIP(peer string, xff []string, trusted []string) (string, error) {
	var nets []netip.Prefix
	for _, t := range trusted {
		if p, err := netip.ParsePrefix(t); err == nil {
			nets = append(nets, p)
		} else if a, err := netip.ParseAddr(t); err == nil {
			a = a.Unmap()
			nets = append(nets, netip.PrefixFrom(a, a.BitLen()))
		} else {
			return "", errors.New("bad trusted entry")
		}
	}
	cur, err := netip.ParseAddr(peer)
	if err != nil {
		ap, err := netip.ParseAddrPort(peer)
		if err != nil {
			return "", errors.New("bad peer")
		}
		cur = ap.Addr()
	}
	cur = cur.Unmap()
	isTrusted := func(a netip.Addr) bool {
		return slices.ContainsFunc(nets, func(p netip.Prefix) bool { return p.Contains(a) })
	}
	if !isTrusted(cur) {
		return cur.String(), nil
	}
	items := strings.Split(strings.Join(xff, ","), ",")
	for i := len(items) - 1; i >= 0; i-- {
		s := strings.TrimSpace(items[i])
		if s == "" {
			continue
		}
		a, err := netip.ParseAddr(s)
		if err != nil {
			break
		}
		cur = a.Unmap()
		if !isTrusted(cur) {
			break
		}
	}
	return cur.String(), nil
}

type Route struct {
	Host       string
	PathPrefix string
}

func hasPrefix(path, prefix string) bool {
	return prefix == "" || path == prefix || strings.HasPrefix(path, prefix+"/")
}

func MatchRoute(routes []Route, host, path string) int {
	host, _, _ = strings.Cut(strings.ToLower(host), ":")
	best, bh, bp := -1, -1, -1
	for i, r := range routes {
		h := strings.ToLower(r.Host)
		score := 0
		switch {
		case h == "":
		case strings.HasPrefix(h, "*."):
			if !strings.HasSuffix(host, h[1:]) || len(host) <= len(h[1:]) {
				continue
			}
			score = len(h)
		case h == host:
			score = 1 << 30
		default:
			continue
		}
		p := strings.TrimRight(r.PathPrefix, "/")
		if !hasPrefix(path, p) {
			continue
		}
		if score > bh || score == bh && len(p) > bp {
			best, bh, bp = i, score, len(p)
		}
	}
	return best
}

func RewritePath(path, stripPrefix, basePath string) string {
	if path == "" {
		path = "/"
	}
	if p := strings.TrimRight(stripPrefix, "/"); hasPrefix(path, p) {
		path = path[len(p):]
	}
	b := strings.TrimRight(basePath, "/")
	if b != "" && !strings.HasPrefix(b, "/") {
		b = "/" + b
	}
	if b+path == "" {
		return "/"
	}
	return b + path
}

func ShouldRetry(method string, hasIdempotencyKey bool, status, attempt, maxAttempts int) bool {
	if attempt >= maxAttempts {
		return false
	}
	switch status {
	case 429:
		return true
	case 0, 502, 503, 504:
		switch strings.ToUpper(method) {
		case "GET", "HEAD", "OPTIONS", "TRACE", "PUT", "DELETE":
			return true
		}
		return hasIdempotencyKey
	}
	return false
}

func RetryDelay(attempt int, base, max time.Duration, retryAfter string, now time.Time) time.Duration {
	d := min(base, max)
	for i := 1; i < attempt && d < max; i++ {
		if d > max/2 {
			d = max
		} else {
			d *= 2
		}
	}
	s := strings.TrimSpace(retryAfter)
	var wait time.Duration
	if s != "" && strings.Trim(s, "0123456789") == "" {
		n, err := strconv.ParseInt(s, 10, 64)
		if err != nil || n > int64(max/time.Second) {
			wait = max
		} else {
			wait = time.Duration(n) * time.Second
		}
	} else if t, err := time.Parse("Mon, 02 Jan 2006 15:04:05 GMT", s); err == nil {
		wait = t.Sub(now)
	}
	if wait > d {
		d = wait
	}
	return min(d, max)
}
