package core

import (
	"errors"
	"net/http"
	"reflect"
	"testing"
	"time"
)

func route(t *testing.T, rs []Route, host, path, want string) {
	t.Helper()
	if got, ok := MatchRoute(rs, host, path); got != want || ok != (want != "") {
		t.Errorf("%s %s: got %q %v, want %q", host, path, got, ok, want)
	}
}

var routes = []Route{{"", "/", "web"}, {"", "/api", "api"}, {"admin.example.com", "", "admin"}, {"", "/s/", "static"}, {"", "/api", "dup"}, {"[::1]", "/", "v6"}}

func TestRouteSegmentsAndTies(t *testing.T) {
	route(t, routes, "example.com", "/api", "api")
	route(t, routes, "example.com", "/apix", "web")
	route(t, routes, "example.com", "/API", "web")
	route(t, routes, "example.com", "/s", "web")
	route(t, routes, "example.com", "/s/a.css", "static")
}

func TestRouteHosts(t *testing.T) {
	route(t, routes, "Admin.Example.com:8443", "/api/x", "admin")
	route(t, routes, "[::1]:8080", "/api", "v6")
	route(t, routes[1:2], "x", "/other", "")
}

var weighted = []Backend{{"a", 2, true, 0}, {"x", 5, false, 0}, {"z", 0, true, 0}, {"b", 1, true, 0}}

func TestPickWeighted(t *testing.T) {
	for i, want := range []string{"a", "b", "a"} {
		if got, err := PickWeighted(weighted, uint64(i+1)); got != want || err != nil {
			t.Errorf("counter %d: %q %v, want %q", i+1, got, err, want)
		}
	}
}

func TestPickWeightedNone(t *testing.T) {
	for _, in := range [][]Backend{weighted[1:3]} {
		if got, err := PickWeighted(in, 0); got != "" || !errors.Is(err, ErrNoBackend) {
			t.Errorf("want ErrNoBackend, got %q %v", got, err)
		}
	}
}

func TestPickLeastConn(t *testing.T) {
	for _, c := range []struct {
		in   []Backend
		want string
	}{
		{[]Backend{{"a", 1, true, 1}, {"b", 2, true, 2}}, "a"},
		{[]Backend{{"a", 2, true, 3}, {"b", 3, true, 4}}, "b"},
		{[]Backend{{"x", 1, false, 0}, {"z", 0, true, 0}, {"b", 1, true, 9}}, "b"},
	} {
		if got, err := PickLeastConn(c.in); got != c.want || err != nil {
			t.Errorf("%v: %q %v, want %q", c.in, got, err, c.want)
		}
	}
	if got, err := PickLeastConn([]Backend{{"x", 1, false, 0}}); got != "" || !errors.Is(err, ErrNoBackend) {
		t.Errorf("want ErrNoBackend, got %q %v", got, err)
	}
}

func TestNextHealth(t *testing.T) {
	for _, c := range []struct {
		in         Health
		ok         bool
		fail, rise int
		want       Health
	}{
		{Health{true, 0, 2}, false, 3, 2, Health{}},
		{Health{true, 0, 2}, true, 3, 2, Health{Healthy: true}},
		{Health{}, true, 3, 2, Health{Successes: 1}},
		{Health{Successes: 1}, true, 3, 2, Health{Healthy: true}},
		{Health{Successes: 1}, false, 3, 2, Health{}},
		{Health{Healthy: true}, false, 0, 2, Health{}},
	} {
		if got := NextHealth(c.in, c.ok, c.fail, c.rise); got != c.want {
			t.Errorf("%+v ok=%v: got %+v, want %+v", c.in, c.ok, got, c.want)
		}
	}
}

func TestRetryDelay(t *testing.T) {
	const ms = time.Millisecond
	for _, c := range []struct {
		m               string
		status, att, mx int
		want            time.Duration
		ok              bool
	}{
		{"GET", 503, 1, 3, 100 * ms, true},
		{"PUT", 0, 3, 5, 400 * ms, true},
		{"delete", 502, 2, 5, 200 * ms, true},
		{"OPTIONS", 503, 100, 200, time.Second, true},
		{"POST", 503, 1, 3, 0, false},
		{"GET", 500, 1, 3, 0, false},
		{"GET", 503, 3, 3, 0, false},
	} {
		got, ok := RetryDelay(c.m, c.status, c.att, c.mx, 100*ms, time.Second)
		if got != c.want || ok != c.ok {
			t.Errorf("%s %d %d: got %v %v", c.m, c.status, c.att, got, ok)
		}
	}
}

func TestAllow(t *testing.T) {
	t0 := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)
	ms := time.Millisecond
	check := func(name string, in Bucket, now time.Time, rate, tokens float64, last time.Time, ok bool, wait time.Duration) {
		b, a, w := Allow(in, now, rate, 3)
		d, dw := b.Tokens-tokens, w-wait
		if d > 1e-6 || d < -1e-6 || !b.Last.Equal(last) || a != ok || dw > time.Microsecond || dw < -time.Microsecond {
			t.Errorf("%s: got %+v %v %v", name, b, a, w)
		}
	}
	check("new", Bucket{}, t0, 2, 2, t0, true, 0)
	check("partial", Bucket{0, t0}, t0.Add(250*ms), 2, 0.5, t0.Add(250*ms), false, 250*ms)
	check("exactly one", Bucket{0, t0}, t0.Add(500*ms), 2, 0, t0.Add(500*ms), true, 0)
	check("cap", Bucket{1, t0}, t0.Add(time.Hour), 2, 2, t0.Add(time.Hour), true, 0)
	check("backwards", Bucket{0, t0}, t0.Add(-time.Second), 2, 0, t0, false, 500*ms)
	check("zero rate", Bucket{0.5, t0}, t0.Add(time.Hour), 0, 0.5, t0.Add(time.Hour), false, 0)
}

func TestForwardHeaders(t *testing.T) {
	in := http.Header{
		"Connection": {"x-secret , X-Other", "X-Third"}, "X-Secret": {"1"}, "X-Other": {"2"}, "X-Third": {"3"},
		"Keep-Alive": {"1"}, "Proxy-Authenticate": {"1"}, "Proxy-Authorization": {"1"}, "Proxy-Connection": {"1"},
		"Te": {"1"}, "Trailer": {"1"}, "Transfer-Encoding": {"1"}, "Upgrade": {"1"},
		"Accept": {"a", "b"}, "X-Forwarded-Host": {"old"}, "X-Forwarded-Proto": {"old"},
		"X-Forwarded-For": {"1.1.1.1", "2.2.2.2"},
	}
	orig := in.Clone()
	want := http.Header{"Accept": {"a", "b"}, "X-Forwarded-For": {"1.1.1.1, 2.2.2.2, ::1"}, "X-Forwarded-Host": {"b.com"}, "X-Forwarded-Proto": {"http"}}
	if got := ForwardHeaders(in, "[::1]:80", "b.com", "http"); !reflect.DeepEqual(got, want) {
		t.Errorf("got %v", got)
	}
	if !reflect.DeepEqual(in, orig) {
		t.Errorf("input modified: %v", in)
	}
}

func TestForwardClientAddr(t *testing.T) {
	for addr, ip := range map[string]string{"10.0.0.1:5000": "10.0.0.1", "2001:db8::1": "2001:db8::1"} {
		if got := ForwardHeaders(http.Header{}, addr, "a", "https").Get("X-Forwarded-For"); got != ip {
			t.Errorf("%s: got %q", addr, got)
		}
	}
	got := ForwardHeaders(http.Header{"X-Forwarded-For": {"9.9.9.9"}}, "", "a", "https")
	if !reflect.DeepEqual(got["X-Forwarded-For"], []string{"9.9.9.9"}) {
		t.Errorf("empty addr: %v", got)
	}
}
