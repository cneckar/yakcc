package core

import (
	"math"
	"slices"
	"testing"
	"time"
)

func TestSanitizeName(t *testing.T) {
	for _, c := range [][2]string{
		{"disk.used-percent", "disk_used_percent"},
		{"9p..io", "_9p__io"},
		{"node:cpu_é", "node:cpu__"},
	} {
		got, err := SanitizeName(c[0])
		if err != nil || got != c[1] {
			t.Errorf("%q: %q %v", c[0], got, err)
		}
	}
	if _, err := SanitizeName(""); err == nil {
		t.Error("empty")
	}
}

func TestFormatSample(t *testing.T) {
	check := func(name string, l map[string]string, v float64, ts int64, want string) {
		t.Helper()
		got, err := FormatSample(name, l, v, ts)
		if err != nil || got != want {
			t.Errorf("got %q %v want %q", got, err, want)
		}
	}
	check("up", nil, 1, 0, "up 1")
	check("m", map[string]string{"z": "1", "a": "2", "e": ""}, 0.25, 1700000000000, `m{a="2",z="1"} 0.25 1700000000000`)
	check("m", map[string]string{"p": "a\\b\"c\nd"}, 1e21, 0, `m{p="a\\b\"c\nd"} 1000000000000000000000`)
	check("m", map[string]string{"e": ""}, math.Inf(1), -5, "m +Inf -5")
	check("a:b", nil, math.Inf(-1), 0, "a:b -Inf")
	check("m", nil, math.NaN(), 0, "m NaN")
	check("m", nil, math.Copysign(0, -1), 0, "m 0")
	check("m", nil, 1.5e-7, 0, "m 0.00000015")
	accepted := 0
	for _, c := range []struct {
		n string
		l map[string]string
	}{
		{"1m", nil},
		{"a.b", nil},
		{"m", map[string]string{"a:b": "x"}},
		{"m", map[string]string{"__x": "y"}},
		{"m", map[string]string{"bad-name": ""}},
	} {
		if _, err := FormatSample(c.n, c.l, 1, 0); err == nil {
			accepted++
		}
	}
	if accepted != 0 {
		t.Error("invalid names accepted:", accepted)
	}
}

func TestAllowed(t *testing.T) {
	for _, c := range []struct {
		name     string
		inc, exc []string
		want     bool
	}{
		{"cpu_user", nil, nil, true},
		{"cpu_user", []string{"mem_*", "cpu_*"}, nil, true},
		{"cpu_user", []string{"cpu"}, nil, false},
		{"cpu_user", []string{"*"}, []string{"*_user"}, false},
		{"net.eth0.rx", []string{"net.*.rx*"}, nil, true},
		{"netXeth0", []string{"net.*"}, nil, false},
		{"aba", []string{"ab*ba"}, nil, false},
		{"a?", []string{"a?"}, []string{"ab"}, true},
	} {
		if got := Allowed(c.name, c.inc, c.exc); got != c.want {
			t.Errorf("%v: %v", c, got)
		}
	}
}

func TestBatch(t *testing.T) {
	check := func(in []string, n, b int, want, rej []string) {
		t.Helper()
		got, r, err := Batch(in, n, b)
		if err != nil || !slices.Equal(got, want) || !slices.Equal(r, rej) {
			t.Errorf("%v: %q %q %v", in, got, r, err)
		}
	}
	check([]string{"a", "b", "c"}, 2, 100, []string{"a\nb\n", "c\n"}, nil)
	check([]string{"aaa", "bbb", "c"}, 10, 8, []string{"aaa\nbbb\n", "c\n"}, nil)
	check([]string{"a", "toolong", "b"}, 10, 4, []string{"a\nb\n"}, []string{"toolong"})
	check([]string{"abcd", "abc"}, 10, 4, []string{"abc\n"}, []string{"abcd"})
	check(nil, 1, 1, nil, nil)
	_, _, e1 := Batch(nil, 0, 10)
	_, _, e2 := Batch(nil, 1, -1)
	if e1 == nil || e2 == nil {
		t.Error("bad limits accepted")
	}
}

func TestEnqueue(t *testing.T) {
	check := func(q, in []string, c int, want []string, d int) {
		t.Helper()
		got, n := Enqueue(q, in, c)
		if !slices.Equal(got, want) || n != d {
			t.Errorf("%q %d", got, n)
		}
	}
	check([]string{"a", "b"}, []string{"c", "d"}, 3, []string{"b", "c", "d"}, 1)
	check([]string{"a"}, []string{"b", "c", "d"}, 2, []string{"c", "d"}, 2)
	check([]string{"a"}, []string{"b"}, -1, nil, 2)
	q := make([]string, 1, 5)
	q[0] = "a"
	got, _ := Enqueue(q, []string{"b"}, 5)
	if len(got) > 0 {
		got[0] = "x"
	}
	if q[0] != "a" || q[:2][1] != "" {
		t.Error("input modified or shared")
	}
}

func TestRetryDelay(t *testing.T) {
	s := time.Second
	for _, c := range []struct {
		a                int
		base, max, after time.Duration
		r                float64
		want             time.Duration
	}{
		{1, s, 60 * s, 0, 0, s / 2},
		{4, s, 60 * s, 0, 0.5, 6 * s},
		{1000, s, 60 * s, 0, 0, 30 * s},
		{2, s, 60 * s, 90 * s, 0, 90 * s},
		{3, s, 60 * s, s, 0, 2 * s},
		{1, 5, 5, 0, 0.5, 3},
	} {
		got, err := RetryDelay(c.a, c.base, c.max, c.after, c.r)
		if err != nil || got != c.want {
			t.Errorf("%v: %v %v", c, got, err)
		}
	}
	errOf := func(_ time.Duration, err error) error { return err }
	accepted := 0
	for _, e := range []error{
		errOf(RetryDelay(0, s, s, 0, 0)),
		errOf(RetryDelay(1, 0, s, 0, 0)),
		errOf(RetryDelay(1, 2*s, s, 0, 0)),
		errOf(RetryDelay(1, s, s, -1, 0)),
		errOf(RetryDelay(1, s, s, 0, 1)),
		errOf(RetryDelay(1, s, s, 0, math.NaN())),
	} {
		if e == nil {
			accepted++
		}
	}
	if accepted != 0 {
		t.Error("invalid arguments accepted:", accepted)
	}
}

func TestEvaluateAlert(t *testing.T) {
	rule := AlertRule{Trigger: 90, Clear: 80, For: 2, Recover: 2}
	s := AlertState{}
	var bad []int
	for i, c := range []struct {
		v     float64
		f     bool
		n     int
		event string
	}{
		{95, false, 1, ""},
		{90, false, 0, ""},
		{91, false, 1, ""},
		{math.NaN(), false, 1, ""},
		{92, true, 0, "fired"},
		{70, true, 1, ""},
		{80, true, 0, ""},
		{79, true, 1, ""},
		{10, false, 0, "resolved"},
	} {
		next, ev, err := EvaluateAlert(s, c.v, rule)
		if err != nil || next != (AlertState{c.f, c.n}) || ev != c.event {
			bad = append(bad, i)
		}
		s = next
	}
	if len(bad) != 0 {
		t.Error("wrong alert steps:", bad)
	}
	in := AlertState{false, 1}
	accepted := 0
	for _, r := range []AlertRule{{90, 91, 1, 1}, {90, 80, 0, 1}, {90, 80, 1, 0}, {math.NaN(), 80, 1, 1}} {
		got, ev, err := EvaluateAlert(in, math.NaN(), r)
		if err == nil || got != in || ev != "" {
			accepted++
		}
	}
	if accepted != 0 {
		t.Error("bad rules mishandled:", accepted)
	}
}
