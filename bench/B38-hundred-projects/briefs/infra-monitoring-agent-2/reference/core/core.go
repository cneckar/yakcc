package core

import (
	"errors"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"
)

type AlertRule struct {
	Trigger, Clear float64
	For, Recover   int
}

type AlertState struct {
	Firing bool
	Count  int
}

func nameChar(r rune, colon bool) bool {
	return r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '_' || colon && r == ':'
}

func valid(s string, colon bool) bool {
	if s == "" || s[0] >= '0' && s[0] <= '9' {
		return false
	}
	for _, r := range s {
		if !nameChar(r, colon) {
			return false
		}
	}
	return true
}

func SanitizeName(name string) (string, error) {
	if name == "" {
		return "", errors.New("empty name")
	}
	s := strings.Map(func(r rune) rune {
		if nameChar(r, true) {
			return r
		}
		return '_'
	}, name)
	if s[0] >= '0' && s[0] <= '9' {
		s = "_" + s
	}
	return s, nil
}

func FormatSample(name string, labels map[string]string, value float64, timestampMs int64) (string, error) {
	if !valid(name, true) {
		return "", errors.New("bad metric name")
	}
	var keys []string
	for k, v := range labels {
		if !valid(k, false) || strings.HasPrefix(k, "__") {
			return "", errors.New("bad label name")
		}
		if v != "" {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	esc := strings.NewReplacer(`\`, `\\`, `"`, `\"`, "\n", `\n`)
	out := name
	if len(keys) > 0 {
		parts := make([]string, len(keys))
		for i, k := range keys {
			parts[i] = k + `="` + esc.Replace(labels[k]) + `"`
		}
		out += "{" + strings.Join(parts, ",") + "}"
	}
	if value == 0 {
		out += " 0"
	} else {
		out += " " + strconv.FormatFloat(value, 'f', -1, 64)
	}
	if timestampMs != 0 {
		out += " " + strconv.FormatInt(timestampMs, 10)
	}
	return out, nil
}

func match(p, s string) bool {
	parts := strings.Split(p, "*")
	if len(parts) == 1 {
		return p == s
	}
	if !strings.HasPrefix(s, parts[0]) {
		return false
	}
	s = s[len(parts[0]):]
	for _, m := range parts[1 : len(parts)-1] {
		i := strings.Index(s, m)
		if i < 0 {
			return false
		}
		s = s[i+len(m):]
	}
	return strings.HasSuffix(s, parts[len(parts)-1])
}

func Allowed(name string, include, exclude []string) bool {
	for _, p := range exclude {
		if match(p, name) {
			return false
		}
	}
	for _, p := range include {
		if match(p, name) {
			return true
		}
	}
	return len(include) == 0
}

func Batch(lines []string, maxLines, maxBytes int) ([]string, []string, error) {
	if maxLines <= 0 || maxBytes <= 0 {
		return nil, nil, errors.New("bad limit")
	}
	var batches, rejected []string
	cur, n := "", 0
	for _, l := range lines {
		if len(l) >= maxBytes {
			rejected = append(rejected, l)
			continue
		}
		if n > 0 && (n == maxLines || len(cur)+len(l)+1 > maxBytes) {
			batches = append(batches, cur)
			cur, n = "", 0
		}
		cur += l + "\n"
		n++
	}
	if n > 0 {
		batches = append(batches, cur)
	}
	return batches, rejected, nil
}

func Enqueue(queue, incoming []string, capacity int) ([]string, int) {
	all := append(append([]string{}, queue...), incoming...)
	drop := max(len(all)-max(capacity, 0), 0)
	return all[drop:], drop
}

func RetryDelay(attempt int, base, maxDelay, retryAfter time.Duration, r float64) (time.Duration, error) {
	if attempt < 1 || base <= 0 || maxDelay < base || retryAfter < 0 || math.IsNaN(r) || r < 0 || r >= 1 {
		return 0, errors.New("bad argument")
	}
	c := base
	for i := 1; i < attempt && c < maxDelay; i++ {
		if c > maxDelay/2 {
			c = maxDelay
		} else {
			c *= 2
		}
	}
	half := c / 2
	d := half + time.Duration(r*float64(c-half))
	return max(d, retryAfter), nil
}

func EvaluateAlert(state AlertState, value float64, rule AlertRule) (AlertState, string, error) {
	if rule.For < 1 || rule.Recover < 1 || math.IsNaN(rule.Trigger) || math.IsNaN(rule.Clear) || rule.Clear > rule.Trigger {
		return state, "", errors.New("bad rule")
	}
	if math.IsNaN(value) {
		return state, "", nil
	}
	hit, need, event := value > rule.Trigger, rule.For, "fired"
	if state.Firing {
		hit, need, event = value < rule.Clear, rule.Recover, "resolved"
	}
	if !hit {
		state.Count = 0
		return state, "", nil
	}
	state.Count++
	if state.Count >= need {
		return AlertState{Firing: !state.Firing}, event, nil
	}
	return state, "", nil
}
