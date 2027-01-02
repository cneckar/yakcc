package core

import (
	"reflect"
	"testing"
	"time"
)

type H = map[string][]string

func eq(t *testing.T, got, want any) {
	t.Helper()
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %#v, want %#v", got, want)
	}
}

func client(t *testing.T, peer string, xff []string, want string) {
	t.Helper()
	got, err := ClientIP(peer, xff, []string{"10.0.0.0/8", "::1"})
	if err != nil || got != want {
		t.Errorf("ClientIP(%q, %q) = %q, %v; want %q", peer, xff, got, err, want)
	}
}

func TestCleanHeaders(t *testing.T) {
	in := H{"connection": {"close, x-trace,, X-Two"}, "X-Trace": {"1"}, "x-two": {"2"}, "accept": {"*/*"}}
	eq(t, CleanHeaders(in), H{"Accept": {"*/*"}})
	eq(t, len(in), 4)
	eq(t, CleanHeaders(H{"Keep-Alive": {"1"}, "proxy-connection": {"1"}, "Proxy-Authenticate": {"1"}, "Proxy-Authorization": {"1"}, "TE": {"1"}, "Trailer": {"1"}, "transfer-encoding": {"1"}, "Upgrade": {"1"}}), H{})
	eq(t, CleanHeaders(H{"x-a": {"2"}, "X-A": {"1"}}), H{"X-A": {"1", "2"}})
}

func TestForwardHeaders(t *testing.T) {
	eq(t, ForwardHeaders(H{"x-forwarded-for": {"1.1.1.1, 2.2.2.2", "  ", "3.3.3.3"}, "X-Forwarded-Host": {"evil"}, "x-forwarded-proto": {"ftp"}}, "10.0.0.1", "a.com", "https"),
		H{"X-Forwarded-For": {"1.1.1.1, 2.2.2.2, 3.3.3.3, 10.0.0.1"}, "X-Forwarded-Host": {"a.com"}, "X-Forwarded-Proto": {"https"}})
	eq(t, ForwardHeaders(H{"X-Forwarded-Host": {"evil"}, "X-Forwarded-Proto": {"x"}, "Upgrade": {"h2c"}}, "10.0.0.1", "", ""), H{"X-Forwarded-For": {"10.0.0.1"}})
	eq(t, ForwardHeaders(H{"Connection": {"X-Forwarded-For"}, "X-Forwarded-For": {"9.9.9.9"}}, "10.0.0.1", "", ""), H{"X-Forwarded-For": {"10.0.0.1"}})
}

func TestClientIP(t *testing.T) {
	client(t, "10.0.0.1:5000", []string{"6.6.6.6, 2.2.2.2", "10.0.0.2, "}, "2.2.2.2")
	client(t, "3.3.3.3:80", []string{"1.1.1.1"}, "3.3.3.3")
	client(t, "10.0.0.1", []string{"1.1.1.1, junk, 10.0.0.2"}, "10.0.0.2")
	client(t, "10.0.0.1", []string{"1.1.1.1:90"}, "10.0.0.1")
	client(t, "[::1]:80", []string{"10.0.0.3, 10.0.0.2"}, "10.0.0.3")
	client(t, "::ffff:10.0.0.1", []string{"2001:DB8:0:0::1"}, "2001:db8::1")
	_, err := ClientIP("nope", nil, nil)
	eq(t, err != nil, true)
	got, err := ClientIP("3.3.3.3", nil, []string{"10.0.0.0/8", "bad"})
	eq(t, []any{got, err != nil}, []any{"", true})
}

func TestMatchRoute(t *testing.T) {
	r := []Route{{"", "/"}, {"*.a.com", "/"}, {"x.a.com", "/api/"}, {"*.b.a.com", ""}, {"", "/static"}, {"", "/static/"}}
	eq(t, MatchRoute(r, "X.A.com:8080", "/api/users"), 2)
	eq(t, MatchRoute(r, "x.a.com", "/apix"), 1)
	eq(t, MatchRoute(r, "c.b.a.com", "/"), 3)
	eq(t, MatchRoute(r, "q.com", "/static/a"), 4)
	eq(t, MatchRoute(r, "y.a.com", "/static"), 1)
	eq(t, MatchRoute(r, "a.com", "/Static"), 0)
	eq(t, MatchRoute([]Route{{"a.com", "/x"}}, "a.com", "/y"), -1)
}

func TestRewritePath(t *testing.T) {
	eq(t, RewritePath("/api/users/", "/api", "v2//"), "/v2/users/")
	eq(t, RewritePath("/apix", "/api", "/v2"), "/v2/apix")
	eq(t, RewritePath("", "/", "/"), "/")
	eq(t, RewritePath("/api//a", "/api", ""), "//a")
	eq(t, RewritePath("/api", "/api/", "/v2/"), "/v2")
}

func TestShouldRetry(t *testing.T) {
	eq(t, ShouldRetry("delete", false, 0, 2, 3), true)
	eq(t, ShouldRetry("POST", false, 503, 1, 3), false)
	eq(t, ShouldRetry("POST", true, 504, 1, 3), true)
	eq(t, ShouldRetry("PATCH", false, 429, 1, 3), true)
	eq(t, ShouldRetry("GET", true, 500, 1, 3), false)
	eq(t, ShouldRetry("get", true, 429, 3, 3), false)
}

func TestRetryDelay(t *testing.T) {
	now := time.Date(2026, 1, 2, 15, 4, 0, 0, time.UTC)
	ms, s := time.Millisecond, time.Second
	f := func(a int, ra string) time.Duration { return RetryDelay(a, 100*ms, 10*s, ra, now) }
	eq(t, f(0, "-5"), 100*ms)
	eq(t, f(1000, ""), 10*s)
	eq(t, f(1, " 2 "), 2*s)
	eq(t, f(1, "99999999999999999999999"), 10*s)
	eq(t, f(1, "Fri, 02 Jan 2026 15:04:05 GMT"), 5*s)
	eq(t, f(2, "Fri, 02 Jan 2026 15:00:00 GMT"), 200*ms)
	eq(t, f(6, "1"), 3200*ms)
}
