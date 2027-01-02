// Package core holds the pure logic of a monitoring agent.
package core

import (
	"errors"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

var (
	ErrCounterReset = errors.New("counter reset")
	ErrNoElapsed    = errors.New("no elapsed ticks")
	ErrInterval     = errors.New("invalid interval")
	ErrRange        = errors.New("counter out of range")
	ErrMalformed    = errors.New("malformed line")
	ErrMissing      = errors.New("missing field")
	ErrName         = errors.New("invalid name")
	ErrRule         = errors.New("invalid rule")
	ErrBackoff      = errors.New("invalid backoff arguments")
)

type CPUTimes struct{ User, Nice, System, Idle, IOWait, IRQ, SoftIRQ, Steal uint64 }

func (c CPUTimes) fields() [8]uint64 {
	return [8]uint64{c.User, c.Nice, c.System, c.Idle, c.IOWait, c.IRQ, c.SoftIRQ, c.Steal}
}

func CPUUsage(prev, cur CPUTimes) (float64, error) {
	p, c := prev.fields(), cur.fields()
	var total uint64
	for i := range p {
		if c[i] < p[i] {
			return 0, ErrCounterReset
		}
		total += c[i] - p[i]
	}
	if total == 0 {
		return 0, ErrNoElapsed
	}
	idle := (cur.Idle - prev.Idle) + (cur.IOWait - prev.IOWait)
	return 100 * float64(total-idle) / float64(total), nil
}

func CounterRate(prev, cur uint64, elapsedSeconds float64, max uint64) (float64, error) {
	if !(elapsedSeconds > 0) || math.IsInf(elapsedSeconds, 1) {
		return 0, ErrInterval
	}
	if max > 0 && (prev > max || cur > max) {
		return 0, ErrRange
	}
	var d uint64
	switch {
	case cur >= prev:
		d = cur - prev
	case max > 0:
		d = max - prev + cur + 1
	default:
		d = cur
	}
	return float64(d) / elapsedSeconds, nil
}

type Memory struct {
	Total, Available, Used uint64
	UsedPercent            float64
}

func ParseMemInfo(text string) (Memory, error) {
	v := map[string]uint64{}
	for _, line := range strings.Split(text, "\n") {
		key, rest, ok := strings.Cut(line, ":")
		if !ok {
			continue
		}
		switch key {
		case "MemTotal", "MemAvailable", "MemFree", "Buffers", "Cached":
		default:
			continue
		}
		f := strings.Fields(rest)
		if len(f) < 1 || len(f) > 2 || (len(f) == 2 && f[1] != "kB") {
			return Memory{}, ErrMalformed
		}
		n, err := strconv.ParseUint(f[0], 10, 64)
		if err != nil {
			return Memory{}, ErrMalformed
		}
		if len(f) == 2 {
			n *= 1024
		}
		v[key] = n
	}
	total := v["MemTotal"]
	if total == 0 {
		return Memory{}, ErrMissing
	}
	avail, ok := v["MemAvailable"]
	if !ok {
		free, ok := v["MemFree"]
		if !ok {
			return Memory{}, ErrMissing
		}
		avail = free + v["Buffers"] + v["Cached"]
	}
	avail = min(avail, total)
	used := total - avail
	return Memory{total, avail, used, 100 * float64(used) / float64(total)}, nil
}

func match(pattern, name string) bool {
	q := regexp.QuoteMeta(pattern)
	q = strings.ReplaceAll(q, `\*`, `.*`)
	q = strings.ReplaceAll(q, `\?`, `.`)
	return regexp.MustCompile(`(?s)^` + q + `$`).MatchString(name)
}

func FilterNames(names, include, exclude []string) []string {
	out := []string{}
	seen := map[string]bool{}
	for _, n := range names {
		m := func(p string) bool { return match(p, n) }
		if seen[n] || (len(include) > 0 && !slices.ContainsFunc(include, m)) || slices.ContainsFunc(exclude, m) {
			continue
		}
		seen[n] = true
		out = append(out, n)
	}
	return out
}

var (
	metricRe = regexp.MustCompile(`^[a-zA-Z_:][a-zA-Z0-9_:]*$`)
	labelRe  = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_]*$`)
	escaper  = strings.NewReplacer(`\`, `\\`, `"`, `\"`, "\n", `\n`)
)

func FormatMetric(name string, labels map[string]string, value float64, timestampMs int64) (string, error) {
	if !metricRe.MatchString(name) {
		return "", ErrName
	}
	var keys []string
	for k, v := range labels {
		if !labelRe.MatchString(k) {
			return "", ErrName
		}
		if v != "" {
			keys = append(keys, k)
		}
	}
	slices.Sort(keys)
	var parts []string
	for _, k := range keys {
		parts = append(parts, k+`="`+escaper.Replace(labels[k])+`"`)
	}
	s := name
	if len(parts) > 0 {
		s += "{" + strings.Join(parts, ",") + "}"
	}
	if value == 0 {
		s += " 0"
	} else {
		s += " " + strconv.FormatFloat(value, 'f', -1, 64)
	}
	if timestampMs != 0 {
		s += " " + strconv.FormatInt(timestampMs, 10)
	}
	return s, nil
}

type AlertEvent struct {
	Index  int
	Firing bool
}

func EvaluateAlert(samples []float64, threshold, clear float64, forCount int) ([]AlertEvent, error) {
	if forCount < 1 || math.IsNaN(threshold) || math.IsNaN(clear) || clear > threshold {
		return nil, ErrRule
	}
	var out []AlertEvent
	firing, run := false, 0
	for i, v := range samples {
		if math.IsNaN(v) {
			continue
		}
		if (!firing && v > threshold) || (firing && v < clear) {
			run++
		} else {
			run = 0
		}
		if run == forCount {
			firing, run = !firing, 0
			out = append(out, AlertEvent{i, firing})
		}
	}
	return out, nil
}

func Backoff(attempt int, base, max time.Duration, jitter float64) (time.Duration, error) {
	if attempt < 1 || base <= 0 || max < base || !(jitter >= 0 && jitter <= 1) {
		return 0, ErrBackoff
	}
	d := base
	for i := 1; i < attempt && d < max; i++ {
		if d > max/2 {
			d = max
		} else {
			d *= 2
		}
	}
	half := d / 2
	return half + time.Duration(jitter*float64(d-half)), nil
}
