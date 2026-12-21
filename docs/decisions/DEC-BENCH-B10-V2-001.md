# DEC-BENCH-B10-V2-001: B10 has three bars, each for one thing "less code" means

**Status:** Accepted. Decided by the owner on 2026-12-16. Amended 2026-12-16, 2026-12-17, 2026-12-20 and 2026-12-21.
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

## What Reduction counts (amended 2026-12-17, decided by the steward for the owner, #2128)

The Reduction bar counted "the tasks whose *reached* is under half their package", with *reached*
taken from arm A's own closure at the same root. Rooted at the task's call, arm A's closure of a
task that imports a package's entry is the whole package, so *reached* is the whole package and the
task is not counted. On the 2026-12-16 runs that left one task counted, and two bars holding on
closures that are the package itself:

| Task | Package | Arm A, rooted at the export (12-14) | Arm A, rooted at the task (12-16) |
|---|---:|---:|---:|
| add-business-days (date-fns) | 478 | 3 | 478 |
| format-iso-date (date-fns) | 478 | 4 | 478 |
| parse-rfc3339-datetime (date-fns) | 478 | 18 | 478 |
| debounce-with-flush-cancel (lodash) | 692 | 20 | 692 |
| cycle-safe-deep-clone (lodash) | 692 | 100 | 692 |
| validate-rfc5321-email (validator) | 511 | 23 | 511 |
| decode-jwt-header-claims (jsonwebtoken) | 278 | 72 | 274 |
| uuid-v4-generate-validate (uuid) | 38 | 5 | 26 |

A bar whose denominator shrinks as the product gets worse measures nothing. So:

- **What a task needs is measured apart from what arm A ships.** A task is counted by Reduction
  when its *need* is under half its package, where *need* is arm A's closure rooted at every
  export of the package the task calls, as one closure (`--root export`; uuid's task calls `v4` and
  `validate`, bcryptjs's calls `compare`). What is compared with the package is still arm A rooted
  at the task (`--root task`), the program a user gets. (Amended 2026-12-20 by the steward, #2238:
  this read "the package's export the task calls", written with one export in mind; a task's need
  is what it asks of the package. The B10 harness measures it since then.)
- **Tight compares with the need too:** emitted (task root) ≤ 1.25 × need (export root).
- Never worse, the thresholds (90%, two thirds, 1.25, 12 of 15), the 15 tasks and the counter are
  unchanged.
- **Reduction is B10's headline.** Never worse and Tight are guards: neither is reported as "B10
  holds" without it.

Under these, the 2026-12-16 task-root runs are a miss on Tight and on Reduction, by a wide margin:
the import of a package's entry is not sliced to the names the task reads. That is #2128's work.
This amendment was written after those runs, and says so; any later run is measured against it.

## Two corrections to the counting (amended 2026-12-21, decided by the steward, #2128)

In the steward's words (#2128, 22:45 UTC 12-20), with the reason: **a bar a perfect emitter fails
measures the bar.**

- **Tight compares the package's functions shipped with the need** (the task's own functions are
  left out of both sides). *Need* counts the package's functions the export reaches; *shipped* also
  counted the task's own function, so a need of 3 could never pass (4 > 3.75) however exact the
  emit. The harness counts the task's own functions as what the emitted closure has from the task's
  file (`own` in `harness/arm-a-origins.mjs`); Tight is emitted − own ≤ 1.25 × need.
- **Reduction counts the tasks whose need is at most a tenth of their package**, the ones where
  leaving out 90% is possible; the threshold stays two thirds of those. A task whose need is over a
  tenth of its package (jwt 72/278, uuid 4/38, nanoid 2/7) fails with a perfect emit.
- Never worse, 1.25, 90%, two thirds, 12 of 15, the 15 tasks: unchanged. Never worse and Reduction
  still compare the whole of what is shipped with the package.

These were stated after the runs of 2026-12-20 and before lodash's one-statement module (#2128,
cause A) is built, and say so. On the 2026-12-20 arm A (cause E, recounted,
`results-linux-2026-12-21-bar-corrections.json`; every task under both countings in the B10
README): Never worse 15 of 15; Tight 10 → 12 of 15 (add-business-days and nanoid now pass);
Reduction 4 of 10 → 4 of 5. Validator's pass in both is provisional, standing on a rule (#2258)
built against a steward ruling and under the held-out census; without it Tight is 11 of 15 and
Reduction 3 of 5, both misses. The ruling expected Reduction to count 7 tasks; cloneDeep (100 of
692) and coerce (17 of 119) need more than a tenth of their package, so 5 are counted. B10 is not
reported as met on this run.

## Consequences

- B2's 90% size bar, held pending this decision (DEC-BENCH-B9-B2-DESIGN-001), follows the same
  split when B2 is next run; until then it stays held.
- "Less attack surface" is carried by the Reduction bar.
