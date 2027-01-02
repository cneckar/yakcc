# Core reconciliation logic for a Kubernetes operator

Implement the pure decision logic an operator uses while reconciling a custom resource. Nothing here talks to a cluster: every function takes values and returns values.

## What to deliver

- `go.mod`: module `project`, `go 1.22`.
- `core/core.go`: package `core`, exporting everything listed below. You may add other files in `core/`.

Use only the Go standard library.

General rules: no function may modify the slices or maps passed to it. Wherever a result list is empty, either a nil or an empty slice is acceptable.

## Types

```go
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

var ErrInvalidOwner error
var ErrAlreadyOwned error
```

The two error variables must be distinct, non-nil errors.

## 1. Status conditions

`func SetCondition(conditions []Condition, next Condition, now int64) ([]Condition, bool)`

Inserts or updates the condition whose `Type` equals `next.Type` (types are unique within the input). It returns the new list and whether anything changed.

- `next.LastTransitionTime` is always ignored.
- If the type is absent, `next` is appended at the end with `LastTransitionTime = now`, and the result is `true`.
- If it is present, it stays in the same position and takes `Status`, `Reason`, `Message` and `ObservedGeneration` from `next`. `LastTransitionTime` becomes `now` only if `Status` differs; otherwise the old time is kept.
- The boolean is `true` only if at least one stored field is different from before.

Examples (fields not shown are zero):

- `SetCondition(nil, {Type:"Ready", Status:"False", LastTransitionTime:99}, 10)` → `[{Type:"Ready", Status:"False", LastTransitionTime:10}]`, `true`
- `SetCondition([{Type:"Ready", Status:"False", Reason:"A", LastTransitionTime:10}], {Type:"Ready", Status:"False", Reason:"B"}, 20)` → `[{Type:"Ready", Status:"False", Reason:"B", LastTransitionTime:10}]`, `true`

## 2. Label selectors

`func MatchesSelector(labels map[string]string, sel Selector) (bool, error)`

Every entry of `MatchLabels` (key present with exactly that value) and every requirement in `MatchExpressions` must hold. A selector with neither matches everything. `labels` may be nil. A label with an empty value counts as present.

Operators (case-sensitive):

- `In`: the key is present and its value is one of `Values`.
- `NotIn`: the key is absent, or its value is not one of `Values`.
- `Exists`: the key is present.
- `DoesNotExist`: the key is absent.

A requirement is invalid if its `Key` is empty, its operator is none of the four, `In`/`NotIn` has no values, or `Exists`/`DoesNotExist` has any values. If any requirement is invalid, return `false` and a non-nil error, even if some other part of the selector already fails to match.

Examples:

- labels `{"app":"web"}`, selector `MatchLabels {"app":"web"}` → `true`, nil
- labels `{"app":"web"}`, expression `{Key:"tier", Operator:"NotIn", Values:["db"]}` → `true`, nil
- labels `{"app":"web"}`, expression `{Key:"app", Operator:"Exists", Values:["x"]}` → `false`, error

## 3. Finalizers

`func AddFinalizer(finalizers []string, name string) ([]string, bool)`

Appends `name` at the end if it is not already there. The boolean reports whether the list changed; if it did not, the returned list has the same elements as the input.

- `AddFinalizer(["a"], "b")` → `["a","b"]`, `true`
- `AddFinalizer(["a","b"], "a")` → `["a","b"]`, `false`

`func RemoveFinalizer(finalizers []string, name string) ([]string, bool)`

Removes every occurrence of `name`, keeping the order of the rest. The boolean reports whether anything was removed.

- `RemoveFinalizer(["a","x","b","x"], "x")` → `["a","b"]`, `true`
- `RemoveFinalizer(["a"], "x")` → `["a"]`, `false`

## 4. Lifecycle step

`func NextStep(deleting bool, finalizers []string, name string, cleanupDone bool) string`

Decides what the reconciler does next for a resource, where `name` is the operator's finalizer.

| deleting | finalizer present | cleanupDone | result |
|---|---|---|---|
| false | no | any | `"add-finalizer"` |
| false | yes | any | `"sync"` |
| true | yes | false | `"cleanup"` |
| true | yes | true | `"remove-finalizer"` |
| true | no | any | `"none"` |

- `NextStep(false, nil, "f", false)` → `"add-finalizer"`
- `NextStep(true, ["f"], "f", false)` → `"cleanup"`

## 5. Controller ownership

`func SetControllerOwner(refs []OwnerReference, owner OwnerReference) ([]OwnerReference, error)`

Makes `owner` the controlling owner. The stored entry is `owner` with `Controller` set to `true`, whatever value was passed. UIDs are unique within the input, and at most one input entry is a controller.

Checks, in this order:

1. If `owner.UID` is empty, fail with `ErrInvalidOwner`.
2. If an entry with a different UID has `Controller == true`, fail with `ErrAlreadyOwned`.

On failure the returned list is nil and the error must satisfy `errors.Is` with the named variable. Otherwise, an entry with the same UID is replaced in place (all its fields); if there is none, the new entry is appended. Other entries are unchanged.

- `SetControllerOwner(nil, {Name:"db", UID:"u1"})` → `[{Name:"db", UID:"u1", Controller:true}]`, nil
- `SetControllerOwner([{UID:"u2", Controller:true}], {UID:"u1"})` → nil, `ErrAlreadyOwned`

## 6. Child resource plan

`func PlanChildren(ownerUID string, desired, actual []Child) (Plan, error)`

Compares the children that should exist with those that do, matching by `Name`. `ownerUID` is non-empty. An actual child is *owned* if its `OwnerUID` equals `ownerUID`. The `OwnerUID` of desired children is ignored. Names in `actual` are unique.

- Desired name not in `actual`: goes in `Create`.
- Desired name in `actual` but not owned: goes in `Conflict` (whether or not it differs).
- Desired name in `actual` and owned: goes in `Update` if it has drifted, otherwise nowhere. It has drifted if `Spec` is not exactly equal (same keys and values; nil equals empty), or if any desired label is missing from the actual labels or has a different value. Extra actual labels are not drift.
- Actual name not in `desired`: goes in `Delete` if owned, otherwise it is ignored.

Each list holds names in ascending byte order. If any desired name is empty or appears twice, return the zero `Plan` and a non-nil error.

- desired `[{Name:"b"}, {Name:"a"}]`, actual `[{Name:"z", OwnerUID:"u"}]`, owner `"u"` → `Create ["a","b"]`, `Delete ["z"]`, nil
- desired `[{Name:"a", Spec:{"r":"2"}}]`, actual `[{Name:"a", OwnerUID:"u", Spec:{"r":"1"}}]`, owner `"u"` → `Update ["a"]`, nil

## 7. Retry backoff

`func Backoff(failures int, base, max time.Duration) (time.Duration, error)`

Returns how long to wait before retrying. If `base <= 0` or `max < base`, return 0 and a non-nil error (this check comes first). If `failures <= 0`, return 0. Otherwise the delay is `base` for the first failure and doubles with each further one, never exceeding `max`. It must stay correct for very large `failures` and very large `max`.

- `Backoff(3, time.Second, time.Minute)` → `4s`, nil
- `Backoff(10, time.Second, time.Minute)` → `1m0s`, nil

## 8. Readiness

`func Readiness(generation, observedGeneration int64, desired, updated, ready int) (status, reason string)`

Summarises a workload's rollout. Replica counts are never negative. Apply the first rule that fits:

1. `observedGeneration < generation` → `"Unknown"`, `"Stale"`
2. `updated < desired` → `"False"`, `"Updating"`
3. `ready < desired` → `"False"`, `"Unavailable"`
4. otherwise → `"True"`, `"Ready"`

- `Readiness(2, 1, 3, 3, 3)` → `"Unknown"`, `"Stale"`
- `Readiness(2, 2, 3, 3, 2)` → `"False"`, `"Unavailable"`
