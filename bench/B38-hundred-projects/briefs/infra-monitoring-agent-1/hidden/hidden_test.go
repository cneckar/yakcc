package core

import (
	"errors"
	"math"
	"reflect"
	"testing"
	"time"
)

func num(t *testing.T, got float64, err error, want float64) {
	t.Helper()
	if err != nil || math.Abs(got-want) > 1e-9 {
		t.Errorf("got %v, %v; want %v", got, err, want)
	}
}

func is(t *testing.T, err, want error) {
	t.Helper()
	if !errors.Is(err, want) {
		t.Errorf("got error %v; want %v", err, want)
	}
}

func eq(t *testing.T, got any, err error, want any) {
	t.Helper()
	if err != nil || !reflect.DeepEqual(got, want) {
		t.Errorf("got %#v, %v; want %#v", got, err, want)
	}
}

func TestCPUUsage(t *testing.T) {
	v, err := CPUUsage(CPUTimes{User: 100, System: 50, Idle: 800}, CPUTimes{User: 130, System: 60, Idle: 860})
	num(t, v, err, 40)
	v, err = CPUUsage(CPUTimes{}, CPUTimes{Nice: 1, IRQ: 1, SoftIRQ: 1, Steal: 1, Idle: 2, IOWait: 2})
	num(t, v, err, 50)
	_, err = CPUUsage(CPUTimes{User: 5, Idle: 5}, CPUTimes{User: 4, Idle: 50})
	is(t, err, ErrCounterReset)
	_, err = CPUUsage(CPUTimes{User: 5}, CPUTimes{User: 5})
	is(t, err, ErrNoElapsed)
}

func TestCounterRate(t *testing.T) {
	v, err := CounterRate(1000, 4000, 10, 0)
	num(t, v, err, 300)
	v, err = CounterRate(250, 5, 2, 255)
	num(t, v, err, 5.5)
	v, err = CounterRate(900, 100, 4, 0)
	num(t, v, err, 25)
	for _, el := range []float64{0, -1, math.NaN(), math.Inf(1)} {
		_, err = CounterRate(300, 1, el, 255)
		is(t, err, ErrInterval)
	}
	_, err = CounterRate(1, 256, 0, 255)
	is(t, err, ErrInterval)
	_, err = CounterRate(1, 256, 1, 255)
	is(t, err, ErrRange)
}

func TestParseMemInfo(t *testing.T) {
	m, err := ParseMemInfo("MemTotal: 1000 kB\nMemFree: 100 kB\nMemAvailable: 250 kB\nHugePages: x y z\njunk\n")
	eq(t, m, err, Memory{1024000, 256000, 768000, 75})
	m, err = ParseMemInfo("MemTotal: 2000\nMemFree: 1\nMemFree:   300\nCached: 200\n")
	eq(t, m, err, Memory{2000, 500, 1500, 75})
	m, err = ParseMemInfo("MemTotal: 100\nMemAvailable: 500\n")
	eq(t, m, err, Memory{100, 100, 0, 0})
	for _, bad := range []string{"Buffers: 1 MB", "Cached: -1", "MemFree:", "MemFree: 1 kB x"} {
		_, err = ParseMemInfo("MemTotal: 100\nMemAvailable: 50\n" + bad + "\n")
		is(t, err, ErrMalformed)
	}
	_, err = ParseMemInfo("MemTotal: 100\nBuffers: 50\n")
	is(t, err, ErrMissing)
	_, err = ParseMemInfo("memtotal: 5\nMemAvailable: 0\n")
	is(t, err, ErrMissing)
}

func TestFilterNames(t *testing.T) {
	eq(t, FilterNames([]string{"eth0", "lo", "eth1", "veth9"}, []string{"eth*"}, []string{"eth1"}), nil, []string{"eth0"})
	eq(t, FilterNames([]string{"/", "/var/lib/docker/x", "/home", "/"}, nil, []string{"/var/*"}), nil, []string{"/", "/home"})
	eq(t, FilterNames([]string{"sda", "sda1", "Sdb", "sd[a]", "sdé"}, []string{"sd?", "sd[a]"}, nil), nil, []string{"sda", "sd[a]", "sdé"})
	eq(t, FilterNames([]string{"lo"}, []string{"e*"}, nil), nil, []string{})
}

func TestFormatMetric(t *testing.T) {
	s, err := FormatMetric("up", nil, 1, 0)
	eq(t, s, err, "up 1")
	s, err = FormatMetric("disk_used_bytes", map[string]string{"mount": "/", "dev": "sda1", "x": ""}, 2500000, 1700000000000)
	eq(t, s, err, `disk_used_bytes{dev="sda1",mount="/"} 2500000 1700000000000`)
	s, err = FormatMetric("a:b", map[string]string{"p": "a\\b\"c\nd"}, 0.25, 0)
	eq(t, s, err, `a:b{p="a\\b\"c\nd"} 0.25`)
	for want, v := range map[string]float64{"m +Inf": math.Inf(1), "m -Inf": math.Inf(-1), "m NaN": math.NaN()} {
		s, err = FormatMetric("m", map[string]string{"e": ""}, v, 0)
		eq(t, s, err, want)
	}
	s, err = FormatMetric("m", nil, math.Copysign(0, -1), 5)
	eq(t, s, err, "m 0 5")
	s, err = FormatMetric("m", nil, 1e-7, 0)
	eq(t, s, err, "m 0.0000001")
	_, err = FormatMetric("1up", nil, 1, 0)
	is(t, err, ErrName)
	_, err = FormatMetric("up", map[string]string{"a:b": ""}, 1, 0)
	is(t, err, ErrName)
}

func TestEvaluateAlert(t *testing.T) {
	e, err := EvaluateAlert([]float64{50, 91, 92, 85, 70, 70}, 90, 80, 2)
	eq(t, e, err, []AlertEvent{{2, true}, {5, false}})
	e, err = EvaluateAlert([]float64{5, 1, 5}, 4, 2, 1)
	eq(t, e, err, []AlertEvent{{0, true}, {1, false}, {2, true}})
	n := math.NaN()
	e, err = EvaluateAlert([]float64{11, n, 11, 1, 10, 1, n, 1}, 10, 5, 2)
	eq(t, e, err, []AlertEvent{{2, true}, {7, false}})
	e, err = EvaluateAlert([]float64{11, 10, 11}, 10, 10, 2)
	if err != nil || len(e) != 0 {
		t.Errorf("got %v, %v; want no events", e, err)
	}
	for _, r := range [][2]float64{{1, 2}, {math.NaN(), 1}, {1, math.NaN()}} {
		_, err = EvaluateAlert(nil, r[0], r[1], 1)
		is(t, err, ErrRule)
	}
	_, err = EvaluateAlert(nil, 2, 1, 0)
	is(t, err, ErrRule)
}

func TestBackoff(t *testing.T) {
	d, err := Backoff(1, time.Second, time.Minute, 1)
	eq(t, d, err, time.Second)
	d, err = Backoff(3, time.Second, time.Minute, 0.5)
	eq(t, d, err, 3*time.Second)
	d, err = Backoff(100, time.Second, time.Minute, 0)
	eq(t, d, err, 30*time.Second)
	d, err = Backoff(1, 5, 10, 0.5)
	eq(t, d, err, time.Duration(3))
	for _, c := range []struct {
		attempt   int
		base, max time.Duration
		jitter    float64
	}{
		{0, 1, 2, 0}, {1, 0, 2, 0}, {1, 2, 1, 0},
		{1, 1, 2, 1.5}, {1, 1, 2, -0.1}, {1, 1, 2, math.NaN()},
	} {
		_, err = Backoff(c.attempt, c.base, c.max, c.jitter)
		is(t, err, ErrBackoff)
	}
}
