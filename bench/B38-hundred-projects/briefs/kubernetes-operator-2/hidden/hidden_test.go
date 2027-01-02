package core

import (
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"
)

type m = map[string]string

func expr(k, op string, v ...string) Selector {
	return Selector{MatchExpressions: []Requirement{{k, op, v}}}
}

func TestMatches(t *testing.T) {
	both := Selector{MatchLabels: m{"app": "web"}, MatchExpressions: []Requirement{{"tier", "In", []string{"fe", "be"}}}}
	for i, c := range []struct {
		sel    Selector
		labels m
		want   bool
	}{
		{both, m{"app": "web", "tier": "be"}, true},
		{Selector{}, nil, true},
		{Selector{MatchLabels: m{"a": ""}}, m{}, false},
		{expr("env", "NotIn", "prod"), nil, true},
		{expr("env", "NotIn", "prod"), m{"env": "prod"}, false},
		{expr("env", "DoesNotExist"), m{"env": ""}, false},
	} {
		got, err := Matches(c.sel, c.labels)
		if err != nil || got != c.want {
			t.Errorf("case %d: got %v,%v want %v", i, got, err, c.want)
		}
	}
}

func TestMatchesInvalid(t *testing.T) {
	for _, s := range []Selector{
		expr("env", "Exists", "x"),
		expr("env", "in", "x"),
		{MatchLabels: m{"a": "b"}, MatchExpressions: []Requirement{{"k", "In", nil}}},
	} {
		if got, err := Matches(s, m{"env": "x"}); err == nil || got {
			t.Errorf("%v: got %v,%v want false,error", s, got, err)
		}
	}
}

var web = Selector{MatchLabels: m{"app": "web"}}

func TestClaim(t *testing.T) {
	w, d := m{"app": "web"}, m{"app": "db"}
	kids := []Child{
		{"k2", w, "u1", false}, {"a2", w, "", false}, {"r2", d, "u1", false},
		{"k1", w, "u1", true}, {"a1", w, "", false}, {"r1", d, "u1", true},
		{"other", w, "u2", false}, {"nomatch", d, "", false}, {"dying", w, "", true},
	}
	for _, c := range []struct {
		deleting bool
		want     string
	}{
		{false, "[k1 k2] [a1 a2] [r1 r2]"},
		{true, "[k1 k2] [] []"},
	} {
		got, err := ClaimChildren(Owner{"u1", c.deleting}, web, kids)
		if s := fmt.Sprint(got.Keep, got.Adopt, got.Release); err != nil || s != c.want {
			t.Errorf("deleting=%v: got %s,%v want %s", c.deleting, s, err, c.want)
		}
	}
}

func TestClaimErrors(t *testing.T) {
	for _, c := range []struct {
		uid string
		sel Selector
	}{{"", web}, {"u", Selector{}}, {"u", expr("a", "In")}} {
		if _, err := ClaimChildren(Owner{UID: c.uid}, c.sel, nil); err == nil {
			t.Errorf("%+v: no error", c)
		}
	}
}

func TestFinalize(t *testing.T) {
	for _, c := range []struct {
		in         []string
		del, clean bool
		action     string
		want       []string
	}{
		{[]string{"o"}, false, true, "add", []string{"o", "f"}},
		{[]string{"f", "o"}, false, false, "none", []string{"f", "o"}},
		{[]string{"f"}, true, false, "cleanup", []string{"f"}},
		{[]string{"a", "f", "b", "f"}, true, true, "remove", []string{"a", "b"}},
		{[]string{"o"}, true, false, "done", []string{"o"}},
	} {
		orig := slices.Clone(c.in)
		a, got, err := Finalize(c.in, "f", c.del, c.clean)
		if err != nil || a != c.action || !slices.Equal(got, c.want) || !slices.Equal(c.in, orig) {
			t.Errorf("%v: got %q %v %v, input now %v", orig, a, got, err, c.in)
		}
	}
	if _, _, err := Finalize(nil, "", false, false); err == nil {
		t.Error("empty name: no error")
	}
}

func TestRollout(t *testing.T) {
	for _, c := range []struct {
		d        int
		s, u     string
		old, new Group
		want     Step
	}{
		{10, "25%", "25%", Group{10, 10}, Group{0, 0}, Step{3, 8}},
		{4, "1", "0", Group{3, 3}, Group{2, 1}, Step{2, 3}},
		{3, "0", "0%", Group{3, 3}, Group{0, 0}, Step{0, 2}},
		{3, "1", "1", Group{2, 0}, Group{5, 5}, Step{3, 0}},
		{4, "0", "1", Group{8, 2}, Group{1, 0}, Step{1, 2}},
		{2, "200%", "150%", Group{2, 2}, Group{0, 0}, Step{2, 0}},
	} {
		got, err := RolloutStep(c.d, c.s, c.u, c.old, c.new)
		if err != nil || got != c.want {
			t.Errorf("%+v: got %+v,%v", c, got, err)
		}
	}
}

func TestRolloutErrors(t *testing.T) {
	var accepted []string
	for _, v := range []string{"", "-1", "+1", " 1", "1.5", "%", "5%%"} {
		_, e1 := RolloutStep(3, v, "1", Group{}, Group{})
		_, e2 := RolloutStep(3, "1", v, Group{}, Group{})
		if e1 == nil || e2 == nil {
			accepted = append(accepted, v)
		}
	}
	if len(accepted) > 0 {
		t.Errorf("accepted %q", accepted)
	}
	for _, c := range []struct {
		d        int
		old, new Group
	}{{-1, Group{}, Group{}}, {1, Group{1, 2}, Group{}}, {1, Group{}, Group{-1, -1}}} {
		if _, err := RolloutStep(c.d, "1", "1", c.old, c.new); err == nil {
			t.Errorf("%+v: no error", c)
		}
	}
}

var t0 = time.Date(2030, 1, 1, 0, 0, 0, 0, time.UTC)

func at(s int) time.Time { return t0.Add(time.Duration(s) * time.Second) }

type trace struct {
	q   *Queue
	log []string
}

func newTrace() *trace { return &trace{q: NewQueue(time.Second, 10*time.Second)} }

func (r *trace) get(sec int) {
	k, ok := r.q.Get(at(sec))
	if !ok {
		k += "-"
	}
	r.log = append(r.log, k)
}

func (r *trace) num(n int) { r.log = append(r.log, fmt.Sprint(n)) }

func (r *trace) check(t *testing.T, want string) {
	t.Helper()
	if got := strings.Join(r.log, " "); got != want {
		t.Errorf("got  %s\nwant %s", got, want)
	}
}

func TestQueueFIFO(t *testing.T) {
	r := newTrace()
	q := r.q
	q.Add("a")
	q.Add("b")
	q.Add("a")
	r.num(q.Len())
	r.get(0)
	q.Add("a")
	q.Add("a")
	r.num(q.Len())
	q.Done("a")
	q.Done("zzz")
	r.num(q.Len())
	r.get(0)
	r.get(0)
	r.get(0)
	r.check(t, "2 a 1 2 b a -")
}

func TestQueueDelayed(t *testing.T) {
	r := newTrace()
	q := r.q
	q.AddAfter("c", at(0), 5*time.Second)
	q.AddAfter("c", at(0), 9*time.Second)
	q.AddAfter("b", at(0), 5*time.Second)
	q.AddAfter("z", at(0), 8*time.Second)
	q.AddAfter("z", at(0), 2*time.Second)
	r.get(1)
	r.num(q.Len())
	q.Add("x")
	r.get(5)
	r.get(5)
	r.get(5)
	r.get(5)
	r.get(20)
	q.AddAfter("n", at(0), -time.Second)
	r.num(q.Len())
	r.check(t, "- 0 x z b c - 1")
}

func TestQueueDelayedWhileProcessing(t *testing.T) {
	r := newTrace()
	q := r.q
	q.Add("a")
	q.AddAfter("a", at(0), time.Second)
	r.get(0)
	r.get(2)
	q.Done("a")
	r.get(2)
	r.check(t, "a - a")
}

func TestQueueBackoff(t *testing.T) {
	r := newTrace()
	q := r.q
	q.AddRateLimited("k", at(0))
	r.get(0)
	r.get(1)
	q.Done("k")
	q.AddRateLimited("k", at(1))
	r.get(2)
	r.get(3)
	q.Done("k")
	r.num(q.Failures("k"))
	for i := 0; i < 100; i++ {
		q.AddRateLimited("big", at(0))
	}
	r.get(1) // earliest due time wins
	q.Done("big")
	q.AddRateLimited("big", at(100))
	r.get(109)
	r.get(110)
	r.num(q.Failures("big"))
	q.AddRateLimited("f", at(200))
	q.Forget("f")
	r.num(q.Failures("f"))
	r.get(201)
	r.check(t, "- k - k 2 big - big 101 0 f")
}

func TestPrune(t *testing.T) {
	for _, c := range []struct {
		revs  []Revision
		cur   string
		limit int
		want  []string
		next  int
	}{
		{[]Revision{{"r3", 3, false}, {"r1", 1, false}, {"r2", 2, false}, {"r4", 4, false}}, "r4", 1, []string{"r1", "r2"}, 5},
		{[]Revision{{"a", 1, true}, {"b", 2, false}, {"c", 3, false}}, "c", 0, []string{"b"}, 4},
		{[]Revision{{"b", 2, false}, {"a", 2, false}, {"z", 9, true}}, "none", 1, []string{"a"}, 10},
		{nil, "", 0, nil, 1},
	} {
		orig := slices.Clone(c.revs)
		got, next, err := PruneRevisions(c.revs, c.cur, c.limit)
		if err != nil || next != c.next || !slices.Equal(got, c.want) || !slices.Equal(c.revs, orig) {
			t.Errorf("%v: got %v,%d,%v want %v,%d", orig, got, next, err, c.want, c.next)
		}
	}
	if _, _, err := PruneRevisions(nil, "", -1); err == nil {
		t.Error("negative limit: no error")
	}
	if _, _, err := PruneRevisions([]Revision{{"a", 1, false}, {"a", 2, true}}, "", 1); err == nil {
		t.Error("duplicate name: no error")
	}
}
