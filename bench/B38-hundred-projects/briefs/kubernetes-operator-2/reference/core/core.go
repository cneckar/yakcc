// Package core holds the operator's pure logic.
package core

import (
	"errors"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

type Requirement struct {
	Key      string
	Operator string
	Values   []string
}

type Selector struct {
	MatchLabels      map[string]string
	MatchExpressions []Requirement
}

func validate(sel Selector) error {
	for _, r := range sel.MatchExpressions {
		ok := r.Key != ""
		switch r.Operator {
		case "In", "NotIn":
			ok = ok && len(r.Values) > 0
		case "Exists", "DoesNotExist":
			ok = ok && len(r.Values) == 0
		default:
			ok = false
		}
		if !ok {
			return errors.New("invalid requirement")
		}
	}
	return nil
}

func Matches(sel Selector, labels map[string]string) (bool, error) {
	if err := validate(sel); err != nil {
		return false, err
	}
	for k, v := range sel.MatchLabels {
		if got, ok := labels[k]; !ok || got != v {
			return false, nil
		}
	}
	for _, r := range sel.MatchExpressions {
		v, present := labels[r.Key]
		in := present && slices.Contains(r.Values, v)
		var ok bool
		switch r.Operator {
		case "In":
			ok = in
		case "NotIn":
			ok = !in
		case "Exists":
			ok = present
		case "DoesNotExist":
			ok = !present
		}
		if !ok {
			return false, nil
		}
	}
	return true, nil
}

type Owner struct {
	UID      string
	Deleting bool
}

type Child struct {
	Name          string
	Labels        map[string]string
	ControllerUID string
	Deleting      bool
}

type Claim struct {
	Keep, Adopt, Release []string
}

func ClaimChildren(owner Owner, sel Selector, children []Child) (Claim, error) {
	var c Claim
	if owner.UID == "" || len(sel.MatchLabels)+len(sel.MatchExpressions) == 0 {
		return c, errors.New("owner UID and selector are required")
	}
	if err := validate(sel); err != nil {
		return c, err
	}
	for _, ch := range children {
		m, _ := Matches(sel, ch.Labels)
		switch {
		case ch.ControllerUID == owner.UID && m:
			c.Keep = append(c.Keep, ch.Name)
		case ch.ControllerUID == owner.UID && !owner.Deleting:
			c.Release = append(c.Release, ch.Name)
		case ch.ControllerUID == "" && m && !owner.Deleting && !ch.Deleting:
			c.Adopt = append(c.Adopt, ch.Name)
		}
	}
	slices.Sort(c.Keep)
	slices.Sort(c.Adopt)
	slices.Sort(c.Release)
	return c, nil
}

func Finalize(finalizers []string, name string, deleting, cleanupDone bool) (string, []string, error) {
	if name == "" {
		return "", nil, errors.New("empty finalizer name")
	}
	out := slices.Clone(finalizers)
	has := slices.Contains(out, name)
	switch {
	case !deleting && !has:
		return "add", append(out, name), nil
	case !deleting:
		return "none", out, nil
	case !has:
		return "done", out, nil
	case !cleanupDone:
		return "cleanup", out, nil
	}
	return "remove", slices.DeleteFunc(out, func(s string) bool { return s == name }), nil
}

type Group struct{ Total, Ready int }

type Step struct{ NewTarget, OldTarget int }

func resolve(s string, desired int, up bool) (int, error) {
	num, pct := strings.CutSuffix(s, "%")
	n, err := strconv.ParseUint(num, 10, 31)
	if err != nil {
		return 0, errors.New("bad value")
	}
	if !pct {
		return int(n), nil
	}
	v := int(n) * desired
	if up {
		v += 99
	}
	return v / 100, nil
}

func RolloutStep(desired int, maxSurge, maxUnavailable string, old, new Group) (Step, error) {
	bad := func(g Group) bool { return g.Total < 0 || g.Ready < 0 || g.Ready > g.Total }
	if desired < 0 || bad(old) || bad(new) {
		return Step{}, errors.New("bad counts")
	}
	surge, err := resolve(maxSurge, desired, true)
	if err != nil {
		return Step{}, err
	}
	un, err := resolve(maxUnavailable, desired, false)
	if err != nil {
		return Step{}, err
	}
	if surge == 0 && un == 0 {
		un = 1
	}
	s := Step{NewTarget: desired}
	if new.Total <= desired {
		s.NewTarget = new.Total + max(0, min(desired-new.Total, desired+surge-old.Total-new.Total))
	}
	spare := old.Ready + new.Ready - max(0, desired-un)
	s.OldTarget = old.Ready - max(0, min(spare, old.Ready))
	return s, nil
}

type Queue struct {
	base, max         time.Duration
	ready             []string
	processing, dirty map[string]bool
	delayed           map[string]time.Time
	failures          map[string]int
}

func NewQueue(base, max time.Duration) *Queue {
	return &Queue{base: base, max: max,
		processing: map[string]bool{}, dirty: map[string]bool{},
		delayed: map[string]time.Time{}, failures: map[string]int{}}
}

func (q *Queue) Add(key string) {
	if q.processing[key] {
		q.dirty[key] = true
		return
	}
	if !slices.Contains(q.ready, key) {
		q.ready = append(q.ready, key)
	}
}

func (q *Queue) AddAfter(key string, now time.Time, delay time.Duration) {
	if delay <= 0 {
		q.Add(key)
		return
	}
	due := now.Add(delay)
	if cur, ok := q.delayed[key]; !ok || due.Before(cur) {
		q.delayed[key] = due
	}
}

func (q *Queue) AddRateLimited(key string, now time.Time) {
	d := q.base
	for i := 0; i < q.failures[key] && d < q.max; i++ {
		if d > q.max/2 {
			d = q.max
		} else {
			d *= 2
		}
	}
	q.failures[key]++
	q.AddAfter(key, now, d)
}

func (q *Queue) Forget(key string)       { delete(q.failures, key) }
func (q *Queue) Failures(key string) int { return q.failures[key] }
func (q *Queue) Len() int                { return len(q.ready) }

func (q *Queue) Get(now time.Time) (string, bool) {
	var due []string
	for k, t := range q.delayed {
		if !t.After(now) {
			due = append(due, k)
		}
	}
	sort.Slice(due, func(i, j int) bool {
		a, b := q.delayed[due[i]], q.delayed[due[j]]
		if !a.Equal(b) {
			return a.Before(b)
		}
		return due[i] < due[j]
	})
	for _, k := range due {
		delete(q.delayed, k)
		q.Add(k)
	}
	if len(q.ready) == 0 {
		return "", false
	}
	k := q.ready[0]
	q.ready = q.ready[1:]
	q.processing[k] = true
	return k, true
}

func (q *Queue) Done(key string) {
	if !q.processing[key] {
		return
	}
	delete(q.processing, key)
	if q.dirty[key] {
		delete(q.dirty, key)
		q.Add(key)
	}
}

type Revision struct {
	Name   string
	Number int
	InUse  bool
}

func PruneRevisions(revs []Revision, current string, limit int) ([]string, int, error) {
	if limit < 0 {
		return nil, 0, errors.New("negative limit")
	}
	seen := map[string]bool{}
	next := 1
	var dead []Revision
	for _, r := range revs {
		if seen[r.Name] {
			return nil, 0, errors.New("duplicate name")
		}
		seen[r.Name] = true
		next = max(next, r.Number+1)
		if !r.InUse && r.Name != current {
			dead = append(dead, r)
		}
	}
	sort.Slice(dead, func(i, j int) bool {
		if dead[i].Number != dead[j].Number {
			return dead[i].Number < dead[j].Number
		}
		return dead[i].Name < dead[j].Name
	})
	var remove []string
	for i := 0; i < len(dead)-limit; i++ {
		remove = append(remove, dead[i].Name)
	}
	return remove, next, nil
}
