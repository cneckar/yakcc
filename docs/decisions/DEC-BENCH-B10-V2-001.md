# DEC-BENCH-B10-V2-001: B10 has three bars, each for one thing "less code" means

**Status:** Accepted. Decided by the owner on 2026-12-16.
**Issues:** #1997 (why the old bar could not be met), #2124 (the overhead removed), #2128 (what a root reaches)
**Amends:** B10's registered bar, "≥ 10 of 15 tasks with ≥ 90% fewer reachable functions"
**Code:** `bench/B10-import-replacement` (`harness/run.mjs`, `harness/arm-a-origins.mjs`)

---

## Why

The old bar asked every task for 90% fewer functions than importing its package. That is a fair
ask where a task uses a small part of a large package, and those tasks pass (validator, date-fns,
lodash's `debounce`). It cannot be met where the task is most of its package (bcryptjs's compare,
nanoid, p-throttle, semver's range code): there is nothing to leave out. #1997 showed that no
lever reaches 10 of 15, and that even keeping only the functions that run passes 8.

Meanwhile the one bar hid a defect it should have named: on five tasks the emitted code was larger
than the package it came from. #2124 fixed that.

## Decision

Same 15 tasks, same counter, same arms. Three bars, each a separate claim:

| Bar | Claim | Measure | Passes when |
|---|---|---|---|
| **Never worse** | Using atoms never brings more code than importing the package. | emitted functions ≤ the package's | on all 15 tasks |
| **Tight** | What is emitted is what the root needs, with little added. | emitted ≤ 1.25 × *reached*, the package's own functions the root reaches | on ≥ 12 of 15 tasks |
| **Reduction** | Where a root needs a small part of its package, most of the package is left out. | ≥ 90% fewer functions than the package | on at least two thirds of the tasks whose *reached* is under half their package |

B10 passes when all three do. Each is reported by itself, a miss as a miss.

*Reached* is column (a) of `harness/arm-a-origins.mjs`. The set of tasks the Reduction bar counts
is computed from each run's own *reached*, and listed with the result.

## Where it stands, said plainly

These bars were set after the run of 2026-12-14 (`results-linux-2026-12-14-one-scope.json`), not
before it. On that run: **Never worse 14 of 15** (a miss: zod emits 443 against 431), **Tight 15
of 15** (holds), **Reduction 5 of 9** (a miss against 6: `coerce`, `cloneDeep`, jsonwebtoken's
`decode` and uuid reach 13–26% of their packages and fall short of 90%). So B10 is still a miss.
What moves it is what a root reaches (#2128), not how it is emitted.

Any later run is measured against these bars as written here.

## The root (amended 2026-12-16, decided by the owner, #2128)

Both arms start from the task's own entry. Arm B is the task's file importing the package
(`fixtures/<task>/arm-b-response.json`). Arm A is that same file shaved beside the package, and
its function emitted with what it calls (`harness/shave-emit.mjs`, the default `--root task`). A
method of a returned instance that the task never calls is therefore not part of the program.
Where the task's function passes such an instance out, it is kept. What is dropped is only what
the whole program provably never reads. *Reached* is counted from the same root. Before this
amendment arm A was rooted at the package's export the task needs (`--root export`, the runs up
to 2026-12-16). The three bars, their thresholds and the counter are unchanged.

## Consequences

- B2's 90% size bar, held pending this decision (DEC-BENCH-B9-B2-DESIGN-001), follows the same
  split when B2 is next run; until then it stays held.
- "Less attack surface" is carried by the Reduction bar.
