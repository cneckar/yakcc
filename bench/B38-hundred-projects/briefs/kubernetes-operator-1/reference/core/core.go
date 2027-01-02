// Package core holds the operator's pure reconciliation logic.
package core

import (
	"errors"
	"maps"
	"slices"
	"time"
)

type Condition struct {
	Type, Status, Reason, Message string
	ObservedGeneration            int64
	LastTransitionTime            int64
}

type Requirement struct {
	Key, Operator string
	Values        []string
}

type Selector struct {
	MatchLabels      map[string]string
	MatchExpressions []Requirement
}

type OwnerReference struct {
	APIVersion, Kind, Name, UID string
	Controller                  bool
}

type Child struct {
	Name, OwnerUID string
	Spec, Labels   map[string]string
}

type Plan struct {
	Create, Update, Delete, Conflict []string
}

var (
	ErrInvalidOwner = errors.New("owner has no UID")
	ErrAlreadyOwned = errors.New("already controlled by another owner")
)

func SetCondition(conditions []Condition, next Condition, now int64) ([]Condition, bool) {
	out := slices.Clone(conditions)
	for i, c := range out {
		if c.Type != next.Type {
			continue
		}
		next.LastTransitionTime = c.LastTransitionTime
		if c.Status != next.Status {
			next.LastTransitionTime = now
		}
		out[i] = next
		return out, c != next
	}
	next.LastTransitionTime = now
	return append(out, next), true
}

func MatchesSelector(labels map[string]string, sel Selector) (bool, error) {
	match := true
	for k, v := range sel.MatchLabels {
		if got, ok := labels[k]; !ok || got != v {
			match = false
		}
	}
	for _, r := range sel.MatchExpressions {
		v, ok := labels[r.Key]
		var holds, needsValues bool
		switch r.Operator {
		case "In":
			holds, needsValues = ok && slices.Contains(r.Values, v), true
		case "NotIn":
			holds, needsValues = !ok || !slices.Contains(r.Values, v), true
		case "Exists":
			holds = ok
		case "DoesNotExist":
			holds = !ok
		default:
			return false, errors.New("unknown operator")
		}
		if r.Key == "" || needsValues != (len(r.Values) > 0) {
			return false, errors.New("invalid requirement")
		}
		match = match && holds
	}
	return match, nil
}

func AddFinalizer(finalizers []string, name string) ([]string, bool) {
	out := slices.Clone(finalizers)
	if slices.Contains(out, name) {
		return out, false
	}
	return append(out, name), true
}

func RemoveFinalizer(finalizers []string, name string) ([]string, bool) {
	out := slices.DeleteFunc(slices.Clone(finalizers), func(s string) bool { return s == name })
	return out, len(out) != len(finalizers)
}

func NextStep(deleting bool, finalizers []string, name string, cleanupDone bool) string {
	has := slices.Contains(finalizers, name)
	switch {
	case !deleting && !has:
		return "add-finalizer"
	case !deleting:
		return "sync"
	case !has:
		return "none"
	case cleanupDone:
		return "remove-finalizer"
	}
	return "cleanup"
}

func SetControllerOwner(refs []OwnerReference, owner OwnerReference) ([]OwnerReference, error) {
	if owner.UID == "" {
		return nil, ErrInvalidOwner
	}
	for _, r := range refs {
		if r.Controller && r.UID != owner.UID {
			return nil, ErrAlreadyOwned
		}
	}
	owner.Controller = true
	out := slices.Clone(refs)
	for i := range out {
		if out[i].UID == owner.UID {
			out[i] = owner
			return out, nil
		}
	}
	return append(out, owner), nil
}

func PlanChildren(ownerUID string, desired, actual []Child) (Plan, error) {
	have := map[string]Child{}
	for _, c := range actual {
		have[c.Name] = c
	}
	var p Plan
	seen := map[string]bool{}
	for _, d := range desired {
		if d.Name == "" || seen[d.Name] {
			return Plan{}, errors.New("empty or duplicate desired name")
		}
		seen[d.Name] = true
		a, ok := have[d.Name]
		switch {
		case !ok:
			p.Create = append(p.Create, d.Name)
		case a.OwnerUID != ownerUID:
			p.Conflict = append(p.Conflict, d.Name)
		case drifted(d, a):
			p.Update = append(p.Update, d.Name)
		}
	}
	for _, a := range actual {
		if !seen[a.Name] && a.OwnerUID == ownerUID {
			p.Delete = append(p.Delete, a.Name)
		}
	}
	for _, l := range [][]string{p.Create, p.Update, p.Delete, p.Conflict} {
		slices.Sort(l)
	}
	return p, nil
}

func drifted(d, a Child) bool {
	if !maps.Equal(d.Spec, a.Spec) {
		return true
	}
	for k, v := range d.Labels {
		if got, ok := a.Labels[k]; !ok || got != v {
			return true
		}
	}
	return false
}

func Backoff(failures int, base, max time.Duration) (time.Duration, error) {
	if base <= 0 || max < base {
		return 0, errors.New("invalid backoff bounds")
	}
	if failures <= 0 {
		return 0, nil
	}
	d := base
	for i := 1; i < failures && d < max; i++ {
		if d > max/2 {
			return max, nil
		}
		d *= 2
	}
	return d, nil
}

func Readiness(generation, observedGeneration int64, desired, updated, ready int) (status, reason string) {
	switch {
	case observedGeneration < generation:
		return "Unknown", "Stale"
	case updated < desired:
		return "False", "Updating"
	case ready < desired:
		return "False", "Unavailable"
	}
	return "True", "Ready"
}
