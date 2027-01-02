package core

import (
	"errors"
	"fmt"
	"math"
	"testing"
	"time"
)

func check(t *testing.T, label string, got, want any) {
	t.Helper()
	// fmt prints nil and empty slices alike.
	if g, w := fmt.Sprintf("%+v", got), fmt.Sprintf("%+v", want); g != w {
		t.Errorf("%s: got %s, want %s", label, g, w)
	}
}

func TestSetCondition(t *testing.T) {
	got, ch := SetCondition(nil, Condition{Type: "Ready", Status: "False", LastTransitionTime: 99}, 10)
	check(t, "append", []any{got, ch}, []any{[]Condition{{Type: "Ready", Status: "False", LastTransitionTime: 10}}, true})

	in := []Condition{{Type: "Ready", Status: "False", LastTransitionTime: 10}, {Type: "Other", Status: "True", LastTransitionTime: 5}}
	got, ch = SetCondition(in, Condition{Type: "Ready", Status: "True", Reason: "ok", Message: "m", ObservedGeneration: 3}, 20)
	check(t, "transition", []any{got, ch}, []any{[]Condition{{Type: "Ready", Status: "True", Reason: "ok", Message: "m", ObservedGeneration: 3, LastTransitionTime: 20}, in[1]}, true})
	check(t, "input untouched", in[0].Status, "False")

	got, ch = SetCondition(in, Condition{Type: "Ready", Status: "False", LastTransitionTime: 77}, 30)
	check(t, "no change", []any{got, ch}, []any{in, false})
	got, ch = SetCondition(in, Condition{Type: "Ready", Status: "False", ObservedGeneration: 2}, 30)
	check(t, "generation only", []any{got[0].LastTransitionTime, got[0].ObservedGeneration, ch}, []any{10, 2, true})
}

func TestMatchesSelector(t *testing.T) {
	labels := map[string]string{"app": "web", "e": ""}
	req := func(k, op string, v ...string) Selector {
		return Selector{MatchExpressions: []Requirement{{Key: k, Operator: op, Values: v}}}
	}
	var got, want []string
	for i, c := range []struct {
		sel  Selector
		want bool
	}{
		{Selector{}, true},
		{Selector{MatchLabels: map[string]string{"app": "web", "e": ""}}, true},
		{Selector{MatchLabels: map[string]string{"missing": ""}}, false},
		{req("app", "In", "db", "web"), true},
		{req("tier", "In", ""), false},
		{req("tier", "NotIn", "db"), true},
		{req("app", "NotIn", "web"), false},
		{req("e", "Exists"), true},
		{req("app", "DoesNotExist"), false},
	} {
		ok, err := MatchesSelector(labels, c.sel)
		got = append(got, fmt.Sprint(i, ok, err == nil))
		want = append(want, fmt.Sprint(i, c.want, true))
	}
	check(t, "valid selectors", got, want)

	failing := req("app", "Exists", "x")
	failing.MatchLabels = map[string]string{"app": "db"}
	got, want = nil, nil
	for i, s := range []Selector{failing, req("", "Exists"), req("app", "in", "web"), req("app", "In"), req("app", "NotIn"), req("app", "DoesNotExist", "x")} {
		ok, err := MatchesSelector(labels, s)
		got = append(got, fmt.Sprint(i, ok, err != nil))
		want = append(want, fmt.Sprint(i, false, true))
	}
	check(t, "invalid selectors", got, want)

	ok, err := MatchesSelector(nil, req("a", "DoesNotExist"))
	check(t, "nil labels", []any{ok, err}, []any{true, nil})
}

func TestFinalizers(t *testing.T) {
	got, ch := AddFinalizer([]string{"a"}, "b")
	check(t, "add", []any{got, ch}, []any{[]string{"a", "b"}, true})
	got, ch = AddFinalizer([]string{"a", "b"}, "a")
	check(t, "add existing", []any{got, ch}, []any{[]string{"a", "b"}, false})
	in := []string{"a", "x", "b", "x"}
	got, ch = RemoveFinalizer(in, "x")
	check(t, "remove", []any{got, ch}, []any{[]string{"a", "b"}, true})
	check(t, "input untouched", in, []string{"a", "x", "b", "x"})
	got, ch = RemoveFinalizer([]string{"a"}, "x")
	check(t, "remove absent", []any{got, ch}, []any{[]string{"a"}, false})
}

func TestNextStep(t *testing.T) {
	f := []string{"f"}
	check(t, "add", NextStep(false, nil, "f", true), "add-finalizer")
	check(t, "sync", NextStep(false, f, "f", true), "sync")
	check(t, "cleanup", NextStep(true, f, "f", false), "cleanup")
	check(t, "remove", NextStep(true, f, "f", true), "remove-finalizer")
	check(t, "none", NextStep(true, []string{"g"}, "f", false), "none")
}

func TestSetControllerOwner(t *testing.T) {
	in := []OwnerReference{{UID: "a"}, {UID: "u1", Name: "old", Kind: "K"}, {UID: "b"}}
	got, err := SetControllerOwner(in, OwnerReference{UID: "u1", Name: "new"})
	check(t, "replace", []any{got, err}, []any{[]OwnerReference{{UID: "a"}, {UID: "u1", Name: "new", Controller: true}, {UID: "b"}}, nil})
	check(t, "input untouched", in[1].Name, "old")
	got, err = SetControllerOwner([]OwnerReference{{UID: "a"}}, OwnerReference{UID: "u1"})
	check(t, "append", []any{got, err}, []any{[]OwnerReference{{UID: "a"}, {UID: "u1", Controller: true}}, nil})
	held := []OwnerReference{{UID: "u2", Controller: true}}
	got, err = SetControllerOwner(held, OwnerReference{UID: "u1"})
	check(t, "owned", []any{got == nil, errors.Is(err, ErrAlreadyOwned)}, []any{true, true})
	got, err = SetControllerOwner(held, OwnerReference{})
	check(t, "invalid first", []any{got == nil, errors.Is(err, ErrInvalidOwner), errors.Is(err, ErrAlreadyOwned)}, []any{true, true, false})
	_, err = SetControllerOwner(held, OwnerReference{UID: "u2"})
	check(t, "same controller", err, nil)
}

func TestPlanChildren(t *testing.T) {
	m := func(k, v string) map[string]string { return map[string]string{k: v} }
	desired := []Child{
		{Name: "new2"}, {Name: "New1"},
		{Name: "spec", Spec: m("r", "2")},
		{Name: "label", Labels: m("a", "")},
		{Name: "same", OwnerUID: "ignored", Spec: map[string]string{}, Labels: m("a", "1")},
		{Name: "foreign"},
	}
	actual := []Child{
		{Name: "spec", OwnerUID: "u", Spec: m("r", "1")},
		{Name: "label", OwnerUID: "u"},
		{Name: "same", OwnerUID: "u", Labels: map[string]string{"a": "1", "extra": "y"}},
		{Name: "foreign", OwnerUID: "v", Spec: m("r", "9")},
		{Name: "z", OwnerUID: "u"}, {Name: "c", OwnerUID: "u"}, {Name: "other"},
	}
	p, err := PlanChildren("u", desired, actual)
	check(t, "err", err, nil)
	check(t, "create", p.Create, []string{"New1", "new2"})
	check(t, "update", p.Update, []string{"label", "spec"})
	check(t, "delete", p.Delete, []string{"c", "z"})
	check(t, "conflict", p.Conflict, []string{"foreign"})
	p, err = PlanChildren("u", []Child{{Name: "a"}, {Name: "a"}}, actual)
	check(t, "duplicate", []any{p, err != nil}, []any{Plan{}, true})
	p, err = PlanChildren("u", []Child{{Name: ""}}, actual)
	check(t, "empty name", []any{p, err != nil}, []any{Plan{}, true})
}

func TestBackoff(t *testing.T) {
	s := time.Second
	var got, want []string
	for _, c := range []struct {
		n         int
		base, max time.Duration
		want      time.Duration
	}{
		{-1, s, s, 0}, {0, s, 60 * s, 0}, {1, s, 60 * s, s}, {3, s, 60 * s, 4 * s},
		{7, s, 60 * s, 60 * s}, {1000000, s, 60 * s, 60 * s}, {200, s, math.MaxInt64, math.MaxInt64},
	} {
		d, err := Backoff(c.n, c.base, c.max)
		got = append(got, fmt.Sprint(c.n, d, err))
		want = append(want, fmt.Sprint(c.n, c.want, error(nil)))
	}
	check(t, "delays", got, want)
	for _, c := range [][2]time.Duration{{0, s}, {-s, s}, {2 * s, s}} {
		d, err := Backoff(0, c[0], c[1])
		check(t, "bad bounds", []any{d, err != nil}, []any{time.Duration(0), true})
	}
}

func TestReadiness(t *testing.T) {
	var got, want []string
	for _, c := range []struct {
		g, o    int64
		d, u, r int
		want    string
	}{
		{2, 1, 3, 0, 0, "Unknown Stale"},
		{2, 2, 3, 2, 1, "False Updating"},
		{2, 2, 3, 3, 2, "False Unavailable"},
		{2, 3, 3, 3, 3, "True Ready"},
		{1, 1, 0, 0, 0, "True Ready"},
	} {
		s, r := Readiness(c.g, c.o, c.d, c.u, c.r)
		got = append(got, s+" "+r)
		want = append(want, c.want)
	}
	check(t, "rollout", got, want)
}
