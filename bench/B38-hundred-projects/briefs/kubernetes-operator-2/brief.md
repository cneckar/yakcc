# Operator core: selectors, ownership, finalizers, rollouts, work queue, revision history

Implement the core logic of a Kubernetes-style operator as pure Go code. There is no cluster, network, disk or clock: every input is passed as an argument.

Create `go.mod` (module `project`, `go 1.22`) and `core/core.go` (package `core`). You may add other files in `core/`. Only the Go standard library may be used.

General rules: no function may modify the slices or maps passed to it. Where a result is an empty list, either a nil or an empty slice is acceptable. When a function returns a non-nil error, its other results do not matter unless stated otherwise.

## 1. Label selectors

```go
type Requirement struct {
	Key      string
	Operator string
	Values   []string
}
type Selector struct {
	MatchLabels      map[string]string
	MatchExpressions []Requirement
}
func Matches(sel Selector, labels map[string]string) (bool, error)
```

A label set matches when **every** entry of `MatchLabels` and **every** requirement holds. An empty selector matches everything. `labels` may be nil.

- A `MatchLabels` entry holds when the key is present with exactly that value (an empty value still requires the key to be present).
- `In`: the key is present and its value is one of `Values`.
- `NotIn`: the key is absent, or its value is not one of `Values`.
- `Exists`: the key is present. `DoesNotExist`: the key is absent.

Operators are case-sensitive. A requirement is invalid if its key is empty, its operator is none of the four above, `In`/`NotIn` has no values, or `Exists`/`DoesNotExist` has any values. If any requirement is invalid, return `false` and an error, even if some other part of the selector already fails to match.

Examples:
- `{MatchLabels: {app: web}, MatchExpressions: [{tier, In, [fe, be]}]}` against `{app: web, tier: be}` → `true, nil`
- `{MatchExpressions: [{env, NotIn, [prod]}]}` against `{}` → `true, nil`
- `{MatchExpressions: [{env, Exists, [x]}]}` against `{env: x}` → `false, error`

## 2. Claiming child objects

```go
type Owner struct {
	UID      string
	Deleting bool
}
type Child struct {
	Name          string
	Labels        map[string]string
	ControllerUID string // "" means the child has no controller
	Deleting      bool
}
type Claim struct {
	Keep, Adopt, Release []string // child names
}
func ClaimChildren(owner Owner, sel Selector, children []Child) (Claim, error)
```

Return an error if `owner.UID` is empty, if the selector is invalid (as in section 1, even when there are no children), or if the selector is completely empty (no `MatchLabels` and no `MatchExpressions`), because it would claim everything. Child names are unique.

Each child falls into at most one list:
- Controlled by this owner and matching: `Keep` (even if the child or the owner is being deleted).
- Controlled by this owner and not matching: `Release`, unless the owner is being deleted, in which case it is in no list. Whether the child is being deleted does not matter.
- No controller and matching: `Adopt`, but only if neither the owner nor the child is being deleted.
- Anything else, including any child controlled by a different UID: no list.

Each list is sorted by name in ascending byte order.

Examples, with owner `{UID: u1}` and selector `{MatchLabels: {app: web}}`:
- children `b` (controller u1, app=web), `a` (no controller, app=web), `c` (controller u1, app=db) → `Keep [b]`, `Adopt [a]`, `Release [c]`
- children `x` (controller u2, app=web), `y` (no controller, app=db) → all three lists empty

## 3. Finalizer handling

```go
func Finalize(finalizers []string, name string, deleting, cleanupDone bool) (action string, updated []string, err error)
```

Decides the next step for an object, given its finalizer list and the operator's finalizer `name`. An empty `name` is an error. `updated` is the finalizer list the object should have after this step.

| deleting | `name` in list | cleanupDone | action | updated |
|---|---|---|---|---|
| false | no | any | `"add"` | the list with `name` appended at the end |
| false | yes | any | `"none"` | unchanged |
| true | yes | false | `"cleanup"` | unchanged |
| true | yes | true | `"remove"` | every occurrence of `name` removed, others in their original order |
| true | no | any | `"done"` | unchanged |

Examples:
- `(["other"], "ex.io/f", false, false)` → `"add", ["other", "ex.io/f"], nil`
- `(["a", "ex.io/f", "b"], "ex.io/f", true, true)` → `"remove", ["a", "b"], nil`

## 4. Rolling update step

```go
type Group struct{ Total, Ready int }
type Step struct{ NewTarget, OldTarget int }
func RolloutStep(desired int, maxSurge, maxUnavailable string, old, new Group) (Step, error)
```

`old` describes the replicas of previous versions and `new` those of the current version. The result is the replica count each group should be scaled to now.

`maxSurge` and `maxUnavailable` are each either a non-negative integer (`"2"`) or a percentage of `desired` (`"25%"`): one or more ASCII digits, optionally followed by a single `%`. Anything else (signs, spaces, decimals, empty string) is an error. Percentages may exceed 100. A percentage for surge rounds **up**; for unavailable it rounds **down**. If both resolve to 0, unavailable is treated as 1.

It is also an error if `desired` or any count is negative, or if a group's `Ready` exceeds its `Total`.

**NewTarget**
- If `new.Total > desired`, it is `desired`.
- Otherwise the new group grows from `new.Total` towards `desired`, but only as far as keeps `old.Total` plus the new group at or below `desired + surge`. It never shrinks in this case, even if that limit is already exceeded.

**OldTarget** is computed from the input state only (not from `NewTarget`).
- All unready old replicas are removed.
- The minimum number of ready replicas is `desired - unavailable`, but not below 0. Ready old replicas are removed as far as the ready replicas of both groups together stay at or above that minimum. If they are already at or below it, no ready old replica is removed.

Examples:
- `(10, "25%", "25%", old{10,10}, new{0,0})` → `{NewTarget: 3, OldTarget: 8}` (surge 3, unavailable 2)
- `(4, "1", "0", old{3,3}, new{2,1})` → `{NewTarget: 2, OldTarget: 3}`
- `(3, "0", "0", old{3,2}, new{0,0})` → `{NewTarget: 0, OldTarget: 2}`

## 5. Work queue

```go
func NewQueue(base, max time.Duration) *Queue
func (q *Queue) Add(key string)
func (q *Queue) AddAfter(key string, now time.Time, delay time.Duration)
func (q *Queue) AddRateLimited(key string, now time.Time)
func (q *Queue) Forget(key string)
func (q *Queue) Failures(key string) int
func (q *Queue) Get(now time.Time) (key string, ok bool)
func (q *Queue) Done(key string)
func (q *Queue) Len() int
```

Callers pass `0 < base <= max`. Concurrency safety is not required. A key can be *ready* (waiting in a first-in, first-out line), *processing* (handed out by `Get`, not yet `Done`), and/or have a *delayed* entry with a due time.

- `Add`: if the key is already ready, nothing changes (it keeps its place). If it is processing, it is remembered and joins the back of the line when `Done` is called (once, however many times it was added). Otherwise it joins the back of the line. `Add` does not affect a delayed entry.
- `AddAfter`: a `delay <= 0` behaves exactly like `Add`. Otherwise the key gets a delayed entry due at `now + delay`. A key has at most one delayed entry; if one exists, the earlier due time wins. A delayed entry can coexist with the key being ready or processing.
- `Get`: first, every delayed entry with due time at or before `now` is removed and its key is treated as by `Add`, in order of due time, ties by key ascending. Then the key at the front of the line is removed, marked processing and returned with `true`. If the line is empty, return `"", false`. Delayed entries are only released by `Get`.
- `Done`: ends processing of the key. It does nothing for a key that is not processing.
- `AddRateLimited`: with `n` the key's current failure count, requests a delay of `min(base * 2^n, max)` as in `AddAfter`, then increments the count (even if an earlier delayed entry wins). This must stay correct for large `n`.
- `Forget`: resets the key's failure count to 0. It changes nothing else.
- `Failures`: the key's failure count.
- `Len`: the number of ready keys (delayed entries and processing keys are not counted, even if a delayed entry is overdue).

Examples:
- `Add("a"); Add("b"); Add("a")` → `Len()` is 2; `Get(t)` returns `"a", true`. Then `Add("a")` leaves `Len()` at 1; after `Done("a")`, `Len()` is 2, and the next `Get` calls return `"b"` then `"a"`.
- With `base = 1s`, `max = 10s`: after `AddRateLimited("k", t)`, `Get(t)` returns `"", false` and `Get(t+1s)` returns `"k", true`. After `Done("k")`, `AddRateLimited("k", t+1s)` is due at `t+3s`, and `Failures("k")` is 2.

## 6. Revision history pruning

```go
type Revision struct {
	Name   string
	Number int
	InUse  bool
}
func PruneRevisions(revs []Revision, current string, limit int) (remove []string, next int, err error)
```

A revision is *live* if `InUse` is true or its name equals `current`. Live revisions are never removed and do not count towards `limit`. Of the others, keep the `limit` newest and remove the rest. Newer means a higher `Number`; between equal numbers, the greater name (byte order) is newer.

`remove` holds the names to delete, oldest first. `next` is the number for the next revision: one more than the highest `Number` of all input revisions (live or not, removed or not), or 1 if there are none. Numbers are positive. The input may be in any order. `current` need not match any revision. It is an error if `limit` is negative or two revisions share a name.

Examples:
- revisions `(r3,3) (r1,1) (r2,2) (r4,4)`, none in use, `current = "r4"`, `limit = 1` → `["r1", "r2"], 5, nil`
- revisions `(a,1,InUse) (b,2) (c,3)`, `current = "c"`, `limit = 0` → `["b"], 4, nil`
