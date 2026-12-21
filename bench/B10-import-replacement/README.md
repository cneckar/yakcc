# B10 — Import-Replacement Benchmark

**Issue:** [#512](https://github.com/cneckar/yakcc/issues/512)
**Workflow:** `WI-512-B10-IMPORT-BENCH`
**Status:** Slice 3 (FINAL) — 15-task corpus, 12/15 PASS-DIRECTIONAL on dry-run

---

## Purpose

B10 measures the **transitive reachable surface** of npm package imports versus
yakcc atom composition. The central claim it is designed to test:

> "yakcc's atom composition ships ≥90% fewer reachable functions than a natural
> LLM solution that imports a real npm package."

B9 (`bench/B9-min-surface/`) established that yakcc atoms are structurally
minimal *within a single file*. B10 extends the measurement into `node_modules`,
following every `import` statement transitively, so that the full installed
surface of an npm dependency becomes visible.

---

## Headline Results (shave and emit, dry-run, 2026-12-11)

Arm A is no longer written by hand (#1659, DEC-BENCH-B10-SHAVE-EMIT-001). `harness/shave-emit.mjs`
shaves each task's npm package, with its runtime dependencies (#1832), into a registry of its own
with `yakcc shave`, finds the task's root with `yakcc roots`, emits it with
`yakcc emit <root> --target ts`, and checks the emitted root against the package's own export on
the task's inputs before it is measured. Arm A is the emitted closure plus `@yakcc/duc/runtime`,
which it imports. A task whose arm A cannot be made or fails its check is a FAIL. Results:
`results-linux-2026-12-11-shave-emit.json` (linux-x64, Node 22.23.5).

**Bars since 2026-12-16** ([DEC-BENCH-B10-V2-001](../../docs/decisions/DEC-BENCH-B10-V2-001.md)): never more than the package on all 15; within 1.25× of what the root reaches on ≥ 12; ≥ 90% fewer on two thirds of the tasks whose root reaches under half its package. On the 2026-12-14 run: 14 of 15, 15 of 15, 5 of 9. Rooted at the task's own call (the owner, 2026-12-16): 8 of 15, 13 of 15, none counted; with re-export getters as writes (#2158) and an exported object sliced to the keys read, 9 of 15, 13 of 15, 0 of 2. A miss. Since 2026-12-21 Tight leaves the task's own functions out of what is shipped, and Reduction passes a task that leaves out at least 90% of the package functions it does not need (see "Two corrections to the counting" below). The results below were measured against the bar those replace:

**Bar (pre-registered):** ≥ 10 of 15 tasks with ≥ 90% fewer reachable functions.
**Result: 5 of 15. A miss.** Every task's arm A is made and passes its check (15 of 15; 10 on
2026-12-05); what misses is size.

| Task | Library | Arm A fns | Arm B fns | Reduction | Verdict |
|---|---|---:|---:|---:|---|
| validate-rfc5321-email | validator@13.15.35| 34 | 511 | 93.3% | PASS |
| verify-jwt-hs256 | jsonwebtoken@9.0.2| 542 | 148 | −266.2% | WARN |
| decode-jwt-header-claims | jsonwebtoken@9.0.2| 113 | 148 | 23.6% | WARN |
| rate-limit-sliding-window | p-throttle@8.1.0| 36 | 1 | −3500% | WARN |
| parse-rfc3339-datetime | date-fns@4.1.0| 25 | 478 | 94.8% | PASS |
| format-iso-date | date-fns@4.1.0| 12 | 478 | 97.5% | PASS |
| add-business-days | date-fns@4.1.0| 10 | 478 | 97.9% | PASS |
| cycle-safe-deep-clone | lodash@4.17.21| 233 | 692 | 66.3% | WARN |
| semver-range-satisfies | semver@7.8.0| 109 | 119 | 8.4% | WARN |
| bcrypt-verify-constant-time | bcryptjs@2.4.3| 77 | 57 | −35.1% | WARN |
| uuid-v4-generate-validate | uuid@11.1.1| 16 | 29 | 44.8% | WARN |
| nanoid-generate | nanoid@3.3.12| 12 | 1 | −1100% | WARN |
| debounce-with-flush-cancel | lodash@4.17.21| 45 | 692 | 93.5% | PASS |
| validate-string-min-max | zod@3.25.76| 477 | 437 | −9.2% | WARN |
| coerce-semver | semver@7.8.0| 38 | 119 | 68.1% | WARN |

jsonwebtoken's arm B is 148 functions where 2026-05-17 counted 278: it is measured fresh in this
run. Its arm A counts what `verify` reaches in its dependencies too (`jws`, `ms`, `semver`, …),
each stored and emitted whole.

What makes arm A large: modules are stored and emitted whole (a module's every function, not only
the ones the root reaches), in the lifted SSA form. Until #1958 each module also cost emit's own
wrapping: a getter for every binding and two arrows for its `require`, 783 of `cloneDeep`'s 905
functions. A module now runs in its loader, with one shared `require` and a getter only for a name
read from outside it, so `cloneDeep` is 233 functions against the 692-function `lodash.js`. Where
arm B is 1 function (p-throttle, nanoid), its package's one counted function is the whole export,
as in the hand-written slice below.

**Modules sliced (2026-12-12, #1958).** With `YAKCC_SPLIT_MODULES=1` the shave stores each module
as its statements, and emit keeps of each only what the root reads and every statement with an
effect (`YAKCC_SPLIT_MODULES=1 node harness/shave-emit.mjs`, then `run.mjs`; results:
`results-linux-2026-12-12-split.json`). Same bar. **Result: 5 of 15. A miss**, the same tasks;
every arm A still passes its check (15 of 15). What slicing removes is small: `verify-jwt-hs256`
542 → 413, `decode-jwt-header-claims` 113 → 108, `validate-string-min-max` 477 → 471; the other
twelve are unchanged. lodash and date-fns are one function per file already; semver's, uuid's
and bcryptjs's roots reach most of their modules. bcryptjs's arm A (77) is larger than its whole
package (57), so what remains is the emitted form of what a root reaches, not code it does not. The split shave is not the default yet.

**Where arm A's functions come from, and what any lever could reach (2026-12-12, #1997).**

The counter had two bugs, both under-counting arm B; they are fixed (tests T8c and T8d):
- **Type declarations instead of code.** TypeScript's resolution took p-throttle's and nanoid's
  `.d.ts`, which have no function bodies, so their code counted 0. Arm B's 1 for each was the
  task file's own function.
- **Dependencies not found.** Dependencies were looked for from where a package is linked, not
  from where its files are, so under pnpm jsonwebtoken's `jws`, `jwa` and `lodash.*` were not
  found.

jsonwebtoken's arm B is 278 again, as on 2026-05-17; p-throttle 16, nanoid 7, uuid 38, zod 431.
Same arm A, same bar: **5 of 15, a miss**
(`results-linux-2026-12-12-split-counter.json`).

`harness/arm-a-origins.mjs` splits each arm A into three parts, which add up to the counter's
total:
- **(a)** the package's own functions, per source file, at most that file's count;
- **(b)** what the lifted form adds: two closures per `try`, and functions emitted more times than
  their file has them;
- **(c)** emit's loader and `@yakcc/duc/runtime`.

`harness/floor-coverage.mjs` counts the package's functions that run on the check's inputs. That
is the floor under any slicing.

| Task | Arm B | Arm A | (a) | (b) try + duplicated | (c) loaders + runtime | A at (a) | Ran | At that floor |
|---|---:|---:|---:|---|---|---:|---:|---:|
| verify-jwt-hs256 | 278 | 413 | 204 | 124 = 60 + 64 | 85 = 79 + 6 | 26.6% | 81 | 70.9% |
| decode-jwt-header-claims | 278 | 108 | 72 | 8 = 8 + 0 | 28 = 22 + 6 | 74.1% | 63 | 77.3% |
| rate-limit-sliding-window | 16 | 36 | 15 | 11 = 10 + 1 | 10 = 4 + 6 | 6.3% | 6 | 62.5% |
| cycle-safe-deep-clone | 692 | 233 | 99 | 17 = 11 + 6 | 117 = 111 + 6 | 85.7% | 50 | 92.8% |
| semver-range-satisfies | 119 | 109 | 72 | 11 = 10 + 1 | 26 = 20 + 6 | 39.5% | 53 | 55.5% |
| bcrypt-verify-constant-time | 57 | 77 | 51 | 15 = 15 + 0 | 11 = 5 + 6 | 10.5% | 25 | 56.1% |
| uuid-v4-generate-validate | 38 | 16 | 5 | 0 | 11 = 11 + 0 | 86.8% | 2 | 94.7% |
| nanoid-generate | 7 | 12 | 6 | 0 | 6 = 6 + 0 | 14.3% | 2 | 71.4% |
| validate-string-min-max | 431 | 471 | 443 | 9 = 8 + 1 | 19 = 13 + 6 | −2.8% | 37 | 91.4% |
| coerce-semver | 119 | 38 | 18 | 3 = 2 + 1 | 17 = 11 + 6 | 84.9% | 14 | 88.2% |

What this means:
- **Emit and lift levers do not pass any failing task.** Emitting a `try` as a `try`, lifting a
  continuation once instead of into each arm, and hoisting modules into one scope would take arm A
  down to (a). No failing
  task reaches 90% at (a).
- **Slicing has a floor.** Even slicing down to the functions that run passes only 8 of 15.
  - Seven tasks miss even then: their root is most of their package (bcryptjs's compare,
    p-throttle, nanoid, semver's range code, jsonwebtoken's verify and decode, `coerce`).
  - Three would pass at the floor (`cloneDeep`, uuid, zod), but no static slicer can reach it.
    zod's `z` reaches every class through its namespace object.
- **The bar is a finding for the owner, not a target for emit.**
- **verify-jwt-hs256's export is stored as 45 KB and emitted as 1.27 MB.** The lifted graph repeats
  the code after an early return inside a branch in each arm, so its node count doubles with each
  such `if`. Storage shares the repeats; emit writes them out. That is a bug in the lift, whatever
  B10 says (#2006).

**Rooted at the task's own call (2026-12-16, the owner's decision on #2128).** Arm A is now the task's
file, the same one arm B measures, shaved beside its package. Its function is emitted with what it
calls (DEC-BENCH-B10-V2-001, amended; `shave-emit.mjs --root task`, the default). The bars are
unchanged. Results: `results-linux-2026-12-16-task-root.json`.

| Bar | Needs | 2026-12-14 (export root) | 2026-12-16 (export root) | 2026-12-16 (task root) |
|---|---:|---:|---:|---:|
| Never worse | 15 of 15 | 14 | 14 | **8, a miss** |
| Tight | 12 of 15 | 15 | 15 | **13, holds** |
| Reduction | 2/3 of those counted | 5 of 9 | 6 of 9 | **none counted, a miss** |

| Task | Arm B | Arm A, task root | Reached | Arm A, export root |
|---|---:|---:|---:|---:|
| add-business-days | 478 | 1,041 | 1,041 | 3 |
| bcrypt-verify-constant-time | 57 | 55 | 55 | 56 |
| coerce-semver | 119 | 119 | 119 | 18 |
| cycle-safe-deep-clone | 692 | refused | — | 100 |
| debounce-with-flush-cancel | 692 | refused | — | 20 |
| decode-jwt-header-claims | 278 | 274 | 274 | 72 |
| format-iso-date | 478 | 1,041 | 1,041 | 4 |
| nanoid-generate | 7 | 7 | 7 | 6 |
| parse-rfc3339-datetime | 478 | 1,041 | 1,041 | 18 |
| rate-limit-sliding-window | 16 | 16 | 16 | 15 |
| semver-range-satisfies | 119 | 119 | 119 | 76 |
| uuid-v4-generate-validate | 38 | 43 | 43 | 3 |
| validate-rfc5321-email | 511 | 511 | 511 | 23 |
| validate-string-min-max | 431 | 444 | 444 | 443 |
| verify-jwt-hs256 | 278 | 274 | 274 | 206 |

B10 is a miss, and by more than before. Every task that emits passes its check (13 of 13). On
every one of them, arm A is what it reaches (Tight's misses are the two refusals). What changed
is what the root reaches. Each task file imports from its package's main module, which gathers
every export, and nothing yet narrows that module to the keys the task reads:

- **An aggregating module is kept whole.** semver's and jsonwebtoken's `index.js` are
  `module.exports = { …every export… }`, and validator's is `exports.default = { … }` read through a
  default import, so every value of the object is reached. Slicing such an object to the keys the
  task reads is the lever (#2128).
- **A re-export getter counts as an effect.** TypeScript's and Babel's CommonJS write each
  re-export as `Object.defineProperty(exports, "k", { get })`. The shave stores those statements as
  having an effect, so emit keeps every one of them, and the module each one reads. That is uuid's
  43 and date-fns's 1,041.
- **The two arms load different builds.** The task file is an ES module, and Node gives an ES
  `import` the package's `import` build, which arm B's counter follows (date-fns's and uuid's ES
  builds). The shave resolves every specifier with `require` before `import`, so arm A is built
  from the CommonJS build.
- **lodash's main module is refused.** `lodash.js` is one UMD file that reads the AMD global
  `define` (`typeof define == 'function' && define.amd`). Emit refuses a free name it cannot
  link.
- Rooted at the export, as before, zod was the one Never worse miss (443 against 431). Rooted at
  the task, it is 444 against 431: `z` is still the namespace object.

A package shaved in part is shaved, rooted at the task, over what its main module requires
(date-fns's `index.cjs`, 304 files). Since 2026-12-16 it is the module Node's ES `import` of the
package gives, the build the task loads (see below). Emit now narrows an ES module's named import of a CommonJS
module (`import { v4, validate } from "uuid"`) to the keys it imports.

**Need measured by the harness (2026-12-20, #2128).** Until now the need was the 2026-12-14
export-root run, a stand-in. `shave-emit.mjs`, rooted at the task, now also emits the export the task
calls (as `--root export` does), and `run.mjs` counts it with arm A's counter and uses it in the bars.
No emit changed. Bars, stated before the run: the three, as amended. Every task and every need passes
its check. Results: `results-linux-2026-12-20-need.json`.

| Task | Package | Need (12-14) | Need (measured) | Shipped |
|---|---:|---:|---:|---:|
| validate-rfc5321-email | 511 | 23 | 23 | 511 |
| verify-jwt-hs256 | 278 | 206 | 206 | 207 |
| decode-jwt-header-claims | 278 | 72 | 72 | 73 |
| rate-limit-sliding-window | 16 | 15 | 15 | 16 |
| parse-rfc3339-datetime | 478 | 18 | 18 | 19 |
| format-iso-date | 478 | 4 | 4 | 5 |
| add-business-days | 478 | 3 | 3 | 4 |
| cycle-safe-deep-clone | 692 | 100 | 100 | 692 |
| debounce-with-flush-cancel | 692 | 20 | 20 | 692 |
| semver-range-satisfies | 119 | 76 | 76 | 117 |
| coerce-semver | 119 | 18 | 18 | 117 |
| bcrypt-verify-constant-time | 57 | 56 | 56 | 55 |
| uuid-v4-generate-validate | 38 | 5 | **3** | 5 |
| nanoid-generate | 7 | 6 | 6 | 3 |
| validate-string-min-max | 431 | 443 | 443 | 430 |

| Bar (amended) | Needs | Now | |
|---|---:|---:|---|
| Never worse | 15 of 15 | 15 | holds |
| Tight | 12 of 15 | 8 | **miss** (uuid now misses: 5 against 3.75) |
| Reduction | 6 of 9 | 3 | **miss** |

uuid's `v4` needs 3 now (shave and emit have changed since 12-14). Its task calls `v4` and
`validate`; the need rooted at `v4` alone, as the 12-14 run did.

**The load-time purity rules after the held-out census (2026-12-21, #2128).** Every rule of #2250
and #2258 was written from validator's statements. The census (`bench/load-purity-census`) counted
each rule on 20 npm packages B10 does not use, drawn before any was shaved. The ten that fired in
fewer than 2 of them were removed, as fixed before the census ran: the wildcard helper, the table
loop, string `concat` and `+`, `[].concat`, a RegExp's `.source`, `new RegExp`, ECMAScript global
reads, and rule E's two. Four stay: `_interopRequireDefault` on a clean module, `new Set` and
`Object.keys` on literals, and the exports chain. B10 was shaved fresh without the ten:
`results-linux-2026-12-21-census-removals.json`.

| Task | Package | Need | Shipped with the 14 rules | Shipped with the 4 |
|---|---:|---:|---:|---:|
| validate-rfc5321-email | 511 | 23 | 25 | **511** |
| the other 14 tasks | | | unchanged | unchanged |

| Bar | Needs | Now | |
|---|---:|---:|---|
| Never worse | 15 of 15 | 15 | holds |
| Tight | 12 of 15 | 11 | **miss** (validator, cloneDeep, debounce, coerce) |
| Reduction | 7 of 10 | 6 | **miss** (validator 0%, cloneDeep 0%, debounce 0%, coerce 41%) |
| Every check passes | 30 | 30 | holds |

**B10: MISS.** Validator ships its whole package again: some of its modules do something at load
that the four kept rules do not show to have no effect, and its entry requires them all. The
PROVISIONAL marks are gone, since no pass rests on a rule under the census.

**Two corrections to the counting (2026-12-21, the steward, #2128 and #1667, DEC-BENCH-B10-V2-001).**
"A bar a perfect emitter fails measures the bar." **Tight** compares the package's functions shipped
with the need: the task's own functions are left out of both sides (`own`, counted by
`arm-a-origins.mjs` from the task's file; 1 on every task). **Reduction** counts, as before, the tasks
whose need is under half their package, and passes a task when at least 90% of the package functions
it does not need are left out: (package − shipped) ÷ (package − need) ≥ 0.9, package and shipped
counting the package's functions only. A first correction of Reduction, counting only the tasks whose
need is at most a tenth of their package, was withdrawn the same night: it removed cloneDeep and
coerce, the two worst outcomes, from the count. Never worse, 1.25, two thirds, 12 of 15 and the 15
tasks are unchanged. Same arm A as the cause E run, recounted:
`results-linux-2026-12-21-bar-corrections.json`.

| Task | Shipped | Own | Need | Package | Tight, original | Tight, now (less own) | Reduction, original (need < ½; shipped ≤ ⅒ package) | Reduction, withdrawn (need ≤ ⅒) | Reduction, now (need < ½; unneeded left out ≥ 90%) |
|---|---:|---:|---:|---:|---|---|---|---|---|
| validate-rfc5321-email | 25 | 1 | 23 | 511 | pass* | pass* | pass* | pass* | pass* (100%) |
| verify-jwt-hs256 | 207 | 1 | 206 | 278 | pass | pass | not counted | not counted | not counted |
| decode-jwt-header-claims | 73 | 1 | 72 | 278 | pass | pass | **miss** | not counted | pass (100%) |
| rate-limit-sliding-window | 16 | 1 | 15 | 16 | pass | pass | not counted | not counted | not counted |
| parse-rfc3339-datetime | 19 | 1 | 18 | 478 | pass | pass | pass | pass | pass (100%) |
| format-iso-date | 5 | 1 | 4 | 478 | pass | pass | pass | pass | pass (100%) |
| add-business-days | 4 | 1 | 3 | 478 | **miss** | pass | pass | pass | pass (100%) |
| cycle-safe-deep-clone | 692 | 1 | 100 | 692 | **miss** | **miss** | **miss** | not counted | **miss** (0%) |
| semver-range-satisfies | 77 | 1 | 75 | 119 | pass | pass | not counted | not counted | not counted |
| bcrypt-verify-constant-time | 55 | 1 | 60 | 57 | pass | pass | not counted | not counted | not counted |
| uuid-v4-generate-validate | 5 | 1 | 4 | 38 | pass | pass | **miss** | not counted | pass (100%) |
| nanoid-generate | 3 | 1 | 2 | 7 | **miss** | pass | **miss** | not counted | pass (100%) |
| debounce-with-flush-cancel | 692 | 1 | 20 | 692 | **miss** | **miss** | **miss** | **miss** | **miss** (0%) |
| validate-string-min-max | 430 | 1 | 442 | 431 | pass | pass | not counted | not counted | not counted |
| coerce-semver | 78 | 1 | 17 | 119 | **miss** | **miss** | **miss** | not counted | **miss** (41%) |

\* Validator's 25 stands on cause E (#2258), built after the steward's ruling not to build it, and on
rules of #2250 under the held-out census (#2128). Without those rules validator ships its whole package
(511 of 511): never worse, but over Tight and Reduction. So its passes on those two are provisional,
and the harness prints PROVISIONAL beside a bar that holds only on them, with the count without them.

| Bar | Original | Withdrawn (need ≤ ⅒) | Now | Now, without validator's provisional pass |
|---|---|---|---|---|
| Never worse | 15 of 15, holds | 15 of 15, holds | 15 of 15, holds | 15 of 15, holds |
| Tight (12 of 15) | 10, **miss** | 12 | **12, PROVISIONAL** | 11, **miss** |
| Reduction (two thirds of those counted) | 4 of 10 (needs 7), **miss** | 4 of 5 | **7 of 10, PROVISIONAL** | 6 of 10, **miss** |

**B10 is not met.** Both Tight and Reduction hold only on validator's provisional count, so the harness
prints `NOT MET (provisional …)`. Lodash's two tasks ship 692 of 692 and score 0% on Reduction: the
benchmark's worst result, and lane:core's next item after the census (#2128, cause A).

Reduction's count went from 9 to 10 in #2255 because nanoid's need fell from 6 to 2 (its `let nanoid
= (…) => …` is a lone arrow, so its module splits and the need no longer carries the whole module):
2 of 7 is under half, 6 of 7 was not.

**Validator's last two load-time effects (2026-12-20, #2128, cause E; both rules removed by the census of 2026-12-21, see above).** Stated on the issue before
it was built: a call of a function on literal arguments has no effect when the shave reads the
function's whole body from the package's sources (the module's own, or a clean module's export
through Babel's interop helper) and that body only binds locals, computes with `join`, `concat`, `+`
and `new RegExp`, and returns, the shave running it once on the literals (a throw keeps the effect):
isSemVer's `(0, _multilineRegex.default)([…])`. And a parameterless IIFE whose body only binds locals
to literals, loops `for (k in o)` over the module's own literal object, tests `o.hasOwnProperty(k)`,
pushes pure reads onto a local array and returns a local: isCreditCard's `allCards`. Bars, stated
before: validator's task within 1.25 × 23; no other task's shipped count rises; every check passes.
Results: `results-linux-2026-12-20-rule-e.json` (shaved fresh).

| Task | Package | Need | Before | Now |
|---|---:|---:|---:|---:|
| validate-rfc5321-email | 511 | 23 | 34 | **25** |

| Bar | Needs | Now | |
|---|---:|---:|---|
| validator ≤ 1.25 × 23 | ≤ 28 | 25 | **holds** |
| No other shipped count rises | 14 | 14 | holds |
| Every check passes | 30 | 30 | holds |
| B10 Never worse | 15 of 15 | 15 | holds |
| B10 Tight | 12 of 15 | **10** | **miss** |
| B10 Reduction | ⅔ of 10 | 4 | **miss** |

Tight's five misses are now lodash's two (one UMD statement), add-business-days and nanoid (the
task's own function over a need of 3 and 2) and coerce-semver (what semver's modules run at load).

**CommonJS modules of lone arrows (2026-12-20, #2128, cause B).** semver's `functions/parse.js` is
`const SemVer = require(…); const parse = (version, options, throwErrors = false) => {…};
module.exports = parse`. A lone `const f = (…) => …` lifted as its function, so the module was stored
whole, and a module stored whole counts as possibly doing something at load (#2209): index.js kept
every such module. Now any lone `const|let|var f = <arrow or function>` is stored as `…; void 0;` and
the module splits (as an ES module's did), and a root that a statement binds (nanoid's `let nanoid =
(…) => …`, whose `fillPool` assigns `pool`) is read from its module. Bars, stated before the run
(#2128): coerce-semver and semver-range-satisfies ship under 117; every task and need passes its
check; no other task's shipped count rises; a need that changes is reported with its reason.
Results: `results-linux-2026-12-20-cjs-arrows.json` (shaved fresh).

| Task | Package | Need before → now | Shipped before → now |
|---|---:|---:|---:|
| semver-range-satisfies | 119 | 76 → 75 | 117 → **77** |
| coerce-semver | 119 | 18 → 17 | 117 → **78** |
| nanoid-generate | 7 | 6 → **2** | 3 → 3 |
| validate-string-min-max | 431 | 443 → 442 | 430 → 430 |

| Bar | Needs | Now | |
|---|---:|---:|---|
| semver's two under 117 | both | 77, 78 | holds |
| Every check passes | 30 | 30 | holds |
| No other shipped count rises | 13 | 13 | holds |
| B10 Never worse | 15 of 15 | 15 | holds |
| B10 Tight | 12 of 15 | 9 | **miss** (semver-range now holds; nanoid now misses) |
| B10 Reduction | ⅔ of 10 | 4 | **miss** (nanoid now counted) |

The needs moved because the same storage inflated them: nanoid's export root, stored whole, brought
`random`, `customRandom` and `customAlphabet`, which `nanoid` never calls; now it is `nanoid` and
`fillPool`, 2, and the task's own function is the third (cause D, as add-business-days). coerce
ships 78 against 17: semver's index requires every module, and what they run at load (`re.js`'s
tables through `debug.js`, which reads the environment) stays.

**Load-time purity: validator (2026-12-20, #2128).** The proof stated on the issue before it was
built: a CommonJS statement run at load has no effect when it is Babel's interop helper
(`_interopRequireDefault`, `_interopRequireWildcard`, known by their graph) on a module whose exports
can have no accessor, a loop filling the module's own literal tables, a built-in on literals or
computed strings (`new Set([…])`, `Object.keys`, `concat`, `+`, a RegExp's `.source`, `new
RegExp(<string>)` that does not throw), a read of an ECMAScript global, or `var o = exports.o =
<pure>`; anything read must be bound before. The record names the binding the exports are
(`exportsAlias`), and emit keeps that object with the keys read. A lone `var f = function f(…)`
statement now splits. Bars, the steward's: validator's task within 1.25 × its need of 23; nothing
else changes; every task passes its check. Results: `results-linux-2026-12-20-load-purity.json`
(shaved fresh, after the steward's condition: a module is clean only when its exports are what it
makes, never another module's, `new K()` or a call's result, with no reflection named any way; the
numbers did not move).

| Task | Package | Need | Before | Now |
|---|---:|---:|---:|---:|
| validate-rfc5321-email | 511 | 23 | 511 | **34** |

| Bar | Needs | Now | |
|---|---:|---:|---|
| validator ≤ 1.25 × 23 | ≤ 28 | 34 | **miss** |
| Nothing else changes | 14 tasks | 14 | holds |
| Every task passes its check | 15 | 15 | holds |
| Never worse (B10) | 15 of 15 | 15 | holds |
| Tight (B10) | 12 of 15 | 9 | **miss** (validator misses it by 6) |
| Reduction (B10) | 6 of 9 | **4** | **miss** (validator now holds it: 93% fewer) |

The six functions over the bar are the two load-time effects the statement said would stay:
isSemVer's `(0, _multilineRegex.default)([…])`, a call of a module function, and isCreditCard's
`allCards` IIFE with the isLuhnNumber it requires; index.js keeps their `require`s because those
modules run something. semver's `internal/debug.js` reads the environment and stays an effect (117).

**The need rooted at every export a task calls (2026-12-20, #2238).** The steward's answer: a task's
need is what it asks of the package, every export it calls, as one closure (DEC-BENCH-B10-V2-001's
sentence amended). Two tasks change: uuid's task calls `v4` and `validate`, and bcryptjs's calls
`compare`, not `compareSync` (`calls` in `shave-emit.mjs`; each export is checked against the
package's). Arm A is unchanged, and member slicing is off by default from this change on
(`--slice-members`, DEC-EMIT-MEMBER-SLICE-001): it moved no task. Bars, stated before the run: the
three, as amended. Every task and need passes its check. Results:
`results-linux-2026-12-20-need-calls.json`.

| Task | Package | Need before | Need now | Shipped |
|---|---:|---:|---:|---:|
| uuid-v4-generate-validate | 38 | 3 (`v4`) | **4** (`v4`, `validate`) | 5 |
| bcrypt-verify-constant-time | 57 | 56 (`compareSync`) | **60** (`compare`) | 55 |

| Bar (amended) | Needs | Now | |
|---|---:|---:|---|
| Never worse | 15 of 15 | 15 | holds |
| Tight | 12 of 15 | 9 | **miss** (uuid holds again: 5 against 5) |
| Reduction | 6 of 9 | 3 | **miss** |

Tight's misses: validator (511 against 23), add-business-days (4 against 3.75), lodash's two (692
against 100 and 20), semver's two (117 against 76 and 18). Five of the six are a module's load-time
work that cannot be shown unobservable, or a module that is one statement.

**‡ A correction (2026-12-20).** The Tight tallies of 2026-12-18 and 2026-12-20 (#2206, #2209 and
the method calls below) were miscounted by hand, one too many each time; the per-task figures were
right. Recounted from their results files against the 2026-12-14 needs: 9 (written 10), 7 (written 8)
and 9 (written 10). The passes now are verify, decode, rate-limit, parse, format, bcrypt, uuid, nanoid
and zod.

**Class members (2026-12-20, #2128, DEC-EMIT-MEMBER-SLICE-001).** Opt-in since the steward's read of
the same day (`yakcc emit --slice-members`, `shave-emit.mjs --slice-members`): it moved no task. With
it, emit leaves out a class's
method, getter or setter that no reached code reads by name, where no instance or prototype of the
class may meet a computed read with an unknown key, reflection, code outside the closure or a
class not in the closure; anything it cannot show keeps every member. Bars, stated before the run
(the steward's go of 12-17): the three, as amended; coerce-semver and zod before and after.
Results: `results-linux-2026-12-20-members.json`. It changes no task:

| Task | Before | Now | Why |
|---|---:|---:|---|
| coerce-semver | 117 | 117 | with #2209 all of semver runs, and something reads every `SemVer` method's name |
| validate-string-min-max | 430 | 430 | refused: a computed read whose key is not known |

Measured with #2209's gap, coerce-semver went 19 → 14 (`SemVer`'s `compare`, `compareMain`,
`comparePre`, `compareBuild` and `inc` left out); that run is not a result. B10 is unchanged:
Tight 9 of 15, Reduction 3 of 9.

**A method call on a default import (2026-12-20, #2128).** `jwt.decode(t)` passes `jwt` as `this`, so
every key of jsonwebtoken's exports was kept. The key is now kept alone where what the exports give
under it is a function whose own graph never reads `this` (no `this`, no `eval`), found through
`require`; and a CommonJS module whose one statement sets `module.exports` (jsonwebtoken's
`index.js`, `{ decode: require("./decode"), … }`) splits, so it is sliced by key. Bars, stated
before the run: the three, as amended. Every task passes its check. Results:
`results-linux-2026-12-20-jwt-methods.json`; the other 13 tasks are unchanged.

| Task | Package | Need | Before | Now |
|---|---:|---:|---:|---:|
| decode-jwt-header-claims | 278 | 72 | 274 | **73** |
| verify-jwt-hs256 | 278 | 206 | 274 | **207** |

| Bar (amended) | Needs | Now | |
|---|---:|---:|---|
| Never worse | 15 of 15 | 15 | holds |
| Tight | 12 of 15 | 9 ‡ | **miss** (both jsonwebtoken tasks now hold it) |
| Reduction | 6 of 9 | 3 | **miss** (jsonwebtoken's needs are over a tenth of the package) |

validator (511, need 23) was still whole then: `validator.isEmail` is read off `exports.default`, an
object the method proof did not follow, and each `_interopRequireDefault(require(…))` in its index was
not shown to have no effect. Both are done since (load-time purity, above): 34.

**A required module's load-time effects (2026-12-20, #2209).** † marks the semver figures recorded
from 2026-12-16 until this change: they were measured with a gap. With modules stored as their
statements, `collectClosure` ignored a statement's `runs`, so an unread `var a = require("./b")` was
dropped with `b`'s load-time effects. semver's `internal/re.js` builds its tables at load through
`debug(...)`, and `internal/debug.js` reads `process.env.NODE_DEBUG`: with `NODE_DEBUG=semver`,
requiring semver prints, and the emitted closure did not. A statement is now kept when a module it
runs may do something (an effect statement in it or one it runs, or a module stored whole). The
steward's decision (#2209): record semver as it is. Every task passes its check. Results:
`results-linux-2026-12-20-runs.json`; every other task is unchanged.

| Task | Package | Need | Before | Now |
|---|---:|---:|---:|---:|
| coerce-semver | 119 | 18 | 19 † | **117** |
| semver-range-satisfies | 119 | 76 | 77 † | **117** |

| Bar (amended) | Needs | Now | |
|---|---:|---:|---|
| Never worse | 15 of 15 | 15 | holds |
| Tight | 12 of 15 | 7 ‡ | **miss** (both semver tasks now miss it) |
| Reduction | 6 of 9 | 3 | **miss** |

The way back to a small semver closure is a proof that a module's load-time work cannot be
observed (no environment read, no global write, no I/O); `debug.js` does not qualify.

**An import through a package's entry (2026-12-18, #2128).** Under the amended decision (#2204):
need is arm A rooted at the export the task calls, shipped is arm A rooted at the task. The change:
with modules stored as their statements (`YAKCC_SPLIT_MODULES=1`, as the recorded runs), an ES
module keeps a binding it exports only when an import reads it, so `import { addDays } from
"date-fns"` keeps `addDays` and what it reaches; every module the entry requests still runs, with
its statements that have an effect. The shave now stores an ES module with imports as its
statements too (its imports and `export default <name>` are its record's), and reading,
constructing or calling what an import gives is no effect where the package's own sources show it
(DEC-SHAVE-ES-PURITY-001: an import outside a cycle, a class whose fields and constructor chain are
pure, a function that only returns pure values); a property set on the module's own function
(`v3.DNS = DNS`) is a write to it; and a lone `const f = (…) => …` is stored as a statement. A
default import of a CommonJS module reads the keys its uses read. Bars, stated before the run: the
three, as amended.
Need below is the 2026-12-14 export-root run (the harness measures it since 2026-12-20, above). Results:
`results-linux-2026-12-18-entry-import.json`; every task passes its check (15 of 15).

| Task | Package | Need (export, 12-14) | Shipped before (task, 12-17) | Shipped now |
|---|---:|---:|---:|---:|
| add-business-days | 478 | 3 | 478 | **4** |
| format-iso-date | 478 | 4 | 478 | **5** |
| parse-rfc3339-datetime | 478 | 18 | 478 | **19** |
| uuid-v4-generate-validate | 38 | 5 | 26 | **5** |
| semver-range-satisfies | 119 | 76 | 119 | **77** † |
| coerce-semver | 119 | 18 | 19 | 19 † |
| debounce-with-flush-cancel | 692 | 20 | 692 | 692 |
| cycle-safe-deep-clone | 692 | 100 | 692 | 692 |
| validate-rfc5321-email | 511 | 23 | 511 | 511 |
| decode-jwt-header-claims | 278 | 72 | 274 | 274 |
| verify-jwt-hs256 | 278 | 206 | 274 | 274 |
| bcrypt-verify-constant-time | 57 | 56 | 55 | 55 |
| nanoid-generate | 7 | 6 | 7 | **3** |
| rate-limit-sliding-window | 16 | 15 | 16 | 16 |
| validate-string-min-max | 431 | 443 | 431 | 430 |

| Bar (amended) | Needs | Now | |
|---|---:|---:|---|
| Never worse | 15 of 15 | 15 | holds |
| Tight (shipped ≤ 1.25 × need) | 12 of 15 | 9 ‡ | **miss** |
| Reduction (≥ 90% under the package, of the 9 whose need is under half) | 6 of 9 | 3 (the date-fns tasks) | **miss** |

B10 is a miss. What each package still ships, and why (refused, not guessed):

- **date-fns (4, 5, 19 against 3, 4, 18).** Reduction holds on all three and Tight on two: what is
  shipped is what the export needs plus the task's own function. add-business-days misses Tight by
  that one function (4 against 3.75).
- **uuid (5 against 5).** Tight holds; Reduction cannot, since the need itself is 13% of the
  package.
- **lodash (692).** `lodash.js` is one UMD statement; there is nothing to slice by statement. It
  would take slicing inside `runInContext`'s body, and showing that `mixin(lodash, …)` and
  `baseForOwn(lodash, …)` (which copy every function onto the wrapper's prototype by key) cannot
  reach a computed read the task makes.
- **validator, jsonwebtoken (511, 274).** The task calls `validator.isEmail(s)` and `jwt.decode(t)`:
  a method call passes the object as `this`, so every key is kept. It would take showing that the
  called function never reads `this`.
- **coerce-semver (19 against 18) †.** Within Tight; Reduction needs 11. Class-member slicing
  (parked behind this, #2128) takes it to 14.

**lodash in one scope (2026-12-16, #2128).** The emit's test for a `var` in a module, which keeps
it in a loader function, read inside strings, and its test for a free `require` read
`freeModule.require`: lodash's template source (`"var __t, __p = ''"`) and its `util` probe kept
both lodash tasks on loaders, 5 functions of scaffolding over the package's 692. Both tests now
read the module's code, its strings left out. Bar, stated before the run: the three bars as
above. Results: `results-linux-2026-12-16-one-scope-lodash.json`. Every task passes its check
(15 of 15).

| Bar | Needs | Before | Now | |
|---|---:|---:|---:|---|
| Never worse | 15 of 15 | 13 | **15** | holds |
| Tight | 12 of 15 | 15 | **15** | holds |
| Reduction | 2/3 of those counted | 0 of 1 | **0 of 1** | miss: coerce-semver, 84% fewer † |

B10 is still a miss, on Reduction alone. lodash is now exactly the package (692 of 692): its one
defining function is kept whole. The rate-limit check now asks whether the calls waited for the
window at 40 ms, not 50: a timer of 50 ms can fire when `Date.now()` has moved 49, and one run
failed that way with byte-identical emitted code.

**Both arms on the build the task imports (2026-12-16, #2128).** The shave of a package shaved
in part now starts from the module Node's ES `import` of the package resolves to
(`import.meta.resolve`), the build arm B's counter follows, not the one `require` resolves to.
Arm B's reference run of the task file falls back to what TypeScript compiles it to (CommonJS
with `esModuleInterop`) where Node's ES loader cannot name a CommonJS module's export: lodash's
UMD `lodash.js`, which `import { cloneDeep } from "lodash"` reads. Before that, the lodash checks
could not run at all. Measured on main with lane:core's #2180 (a fall-through `switch` lifted,
`export default <expression>` recorded). Bar, stated before the run: the three bars as above.
Results: `results-linux-2026-12-16-es-entry.json`. Every task passes its check (15 of 15).

| Bar | Needs | export-object run | Now | |
|---|---:|---:|---:|---|
| Never worse | 15 of 15 | 9 | **13** | miss: the two lodash tasks |
| Tight | 12 of 15 | 13 | **15** | holds |
| Reduction | 2/3 of those counted | 0 of 2 | **0 of 1** | miss: coerce-semver, 84% fewer † |

| Task | Arm B | Arm A | |
|---|---:|---:|---|
| cycle-safe-deep-clone | 692 | 697 | was refused; 5 worse |
| debounce-with-flush-cancel | 692 | 697 | was refused; 5 worse |
| uuid-v4-generate-validate | 38 | **26** | was 43, worse |

- **lodash** emits now, and whole: `lodash.js` is one function that defines every export, and
  nothing yet slices inside it. Its 5 extra functions are the emit's own module scaffolding
  (`__yk_require` and its closure, with an empty require table; a loader function per module; the
  export's getter): the next lever, lane:native's.
- **coerce-semver** † keeps 19 of semver's 119 (84% fewer; the bar is 90%): SemVer's class methods,
  which a returned instance can call.

**An exported object sliced to the keys read (2026-12-16, #2128).** Where a module's exports are
read by constant keys alone, emit keeps of `module.exports = { k: v, … }` only the properties
read, and leaves out a property whose value is a name, a literal, a function expression or
`require("<specifier>")` (one that leaves out no effect; an unread `require` is left out as an
unread `require` binding is). Bar, stated before the run: the three bars as above; the lever's own
target, the two semver tasks below arm B's 119. Results:
`results-linux-2026-12-16-export-object.json`, measured on main with #2158 (a re-export getter is
a write of that export, lane:core). The target is met, and B10 is still a miss: Never worse 9 of
15, Tight 13 of 15 (holds), Reduction 0 of 2 counted (coerce-semver 84% fewer, uuid 82%; the bar
is 90%).

| Task | Arm B | Arm A, task root | Now | By |
|---|---:|---:|---:|---|
| coerce-semver | 119 | 119 | **19** † | the object sliced |
| semver-range-satisfies | 119 | 119 | **77** † | the object sliced |
| uuid-v4-generate-validate | 38 | 43 | **7** | #2158 |

The other tasks are unchanged. date-fns's `index.cjs` re-exports in a loop over each module's keys
(`Object.keys(_x).forEach(…)`), which writes keys not known to emit, so all of them are kept. The jsonwebtoken tasks `import jwt from 'jsonwebtoken'` and call
`jwt.verify(…)`: a default import of a CommonJS module reads its exports whole, and so does a
method call, which passes them as `this`, so jsonwebtoken's object (`decode: require("./decode")`,
…) is kept whole. validator's `exports.default = { … }` is read through a default import too. The
next levers: narrow a default import of a CommonJS module to the keys its importer reads, and
treat a method call as a key read when the function does not read `this`.

**Exports read by key (2026-12-16, #2128 item 1).** Where every read of a module's exports is by a
constant key (`(0, stringify_js_1.unsafeStringify)(x)`), emit keeps only the writes of those keys
and what they reach; any other use (a method call, the object passed whole, a computed key) keeps
them all. Results: `results-linux-2026-12-16-keys.json`, the three bars of DEC-BENCH-B10-V2-001
as `run.mjs` reports them. Every task passes its check (15 of 15).

| Bar | Needs | 2026-12-14 | 2026-12-16 | |
|---|---:|---:|---:|---|
| Never worse | 15 of 15 | 14 | 14 | miss: zod |
| Tight | 12 of 15 | 15 | 15 | holds |
| Reduction | 6 of 9 | 5 | **6** | holds |

- uuid's `v4` is 3 functions (was 5; package 38): `stringify` and `validate.js` were kept only by
  `stringify.js`'s `exports.default = stringify`, which `v4` does not read. 92.1% fewer, a pass.
- jsonwebtoken's `decode` is unchanged (72): `decode.js` calls `jws.decode(…)` as a method, which
  passes `jws` as `this`, so all of `jws`'s exports may be read; kept whole.
- `coerce` (18) and `cloneDeep` (100) keep class and prototype methods (SemVer's `compare`, `inc`;
  `Stack`'s and `MapCache`'s), which a returned instance can call: item 2 of #2128.
- zod's root is `z`, the namespace itself: every class is its value. B10 is still a miss, on Never
  worse alone.

**One scope, and a `try` as a `try` (2026-12-14, #2124 items 1 and 2).** The TypeScript emit now
writes a lifted `try` as a TypeScript `try` statement, not two closures passed to `__yakccTry`. It
writes each module as a block of one scope where its first `require` runs it, not as a loader
function behind a `require` table. Getters are kept only for a name reassigned after it is
exported. A module that only a function reads runs inside a function of its own, once, at the first
read, as its loader ran it. A `require` that may run later or more than once keeps the loaders.
Results: `results-linux-2026-12-14-one-scope.json`.

Bars from #2124 (stated there before the run): arm A at most arm B on all 15 tasks, and within
1.25× of the package's own functions that the root reaches, column (a), on at least 12.

| Task | Arm B (package) | Arm A (emitted) | (a) reached | (b) | (c) | Arm A ÷ (a) |
|---|---:|---:|---:|---:|---:|---:|
| add-business-days | 478 | 3 | 3 | 0 | 0 | 1.00 |
| bcrypt-verify-constant-time | 57 | 56 | 56 | 0 | 0 | 1.00 |
| coerce-semver | 119 | 18 | 18 | 0 | 0 | 1.00 |
| cycle-safe-deep-clone | 692 | 100 | 100 | 0 | 0 | 1.00 |
| debounce-with-flush-cancel | 692 | 20 | 20 | 0 | 0 | 1.00 |
| decode-jwt-header-claims | 278 | 72 | 72 | 0 | 0 | 1.00 |
| format-iso-date | 478 | 4 | 4 | 0 | 0 | 1.00 |
| nanoid-generate | 7 | 6 | 6 | 0 | 0 | 1.00 |
| parse-rfc3339-datetime | 478 | 18 | 18 | 0 | 0 | 1.00 |
| rate-limit-sliding-window | 16 | 15 | 15 | 0 | 0 | 1.00 |
| semver-range-satisfies | 119 | 76 | 76 | 0 | 0 | 1.00 |
| uuid-v4-generate-validate | 38 | 5 | 5 | 0 | 0 | 1.00 |
| validate-rfc5321-email | 511 | 23 | 23 | 0 | 0 | 1.00 |
| validate-string-min-max | 431 | 443 | 443 | 0 | 0 | 1.00 |
| verify-jwt-hs256 | 278 | 206 | 206 | 0 | 0 | 1.00 |

- **At most the package: 14 of 15, a miss.** zod's arm A is 443 against 431. All 443 are zod's own
  functions: `z` reaches every class through its namespace object, and arm B counts what the task
  file reaches of the package.
- uuid's `v4` is the same atom in `dist/cjs/v4.js` and `dist/cjs-browser/v4.js`, so its hash does
  not say which module's names it reads, and emit refuses it ("which one … reads is not known").
  The harness now names such a root by its catalog id in the file `require("uuid")` reaches
  (`uuid@11.1.1/dist/cjs/v4.js#v4`, recorded as `root_id`).
- **Within 1.25× of (a): 15 of 15, a pass.** On every task, arm A is (a): the lift and
  the loader add nothing, (b) and (c) are 0, and no runtime is imported. verify-jwt-hs256 is 206,
  down from 413.
- **The 90% bar: 5 of 15, a miss**, the same five tasks as before. What is left is the package's
  own code that the root reaches, which only slicing can cut.

Since 2026-12-05 (1 of 15, five tasks failing): a function root reading its module's names
(bcryptjs's `compareSync`), a root its module binds, and a module whose export is anonymous
(jsonwebtoken's `decode.js`, `ms`) emit (#1832, lane:native); the harness shaves a package's
dependencies, so jsonwebtoken's `require("jws")` links; validator's and zod's roots emit; and
emit's wrapping of a module shrinks (#1958), 1 of 15 to 5 of 15.

The measurement also had a resolver bug, fixed with this run: a `package.json#exports` subpath
whose target is a path (`"./runtime": "./dist/runtime.js"`) was not followed, so arm A's runtime
went uncounted (test T8b).

The hand-written slice below is kept for history; it does not measure the pipeline.

## Headline Results (Slice 3, hand-written arm A, dry-run, 2026-05-17)

12/15 PASS-DIRECTIONAL | 3/15 WARN-DIRECTIONAL

| Task | Library | Arm A fns | Arm B fns | Reduction | Verdict |
|---|---|---:|---:|---:|---|
| validate-rfc5321-email | validator@13.15.35 | 6 | 511 | 98.8% | PASS-DIRECTIONAL |
| verify-jwt-hs256 | jsonwebtoken@9.0.2 | 6 | 278 | 97.8% | PASS-DIRECTIONAL |
| decode-jwt-header-claims | jsonwebtoken@9.0.2 | 5 | 278 | 98.2% | PASS-DIRECTIONAL |
| rate-limit-sliding-window | p-throttle@8.1.0 | 7 | 1 | -600% | WARN-DIRECTIONAL |
| parse-rfc3339-datetime | date-fns@4.1.0 | 5 | 478 | 99.0% | PASS-DIRECTIONAL |
| format-iso-date | date-fns@4.1.0 | 5 | 478 | 99.0% | PASS-DIRECTIONAL |
| add-business-days | date-fns@4.1.0 | 3 | 478 | 99.4% | PASS-DIRECTIONAL |
| cycle-safe-deep-clone | lodash@4.17.21 | 11 | 692 | 98.4% | PASS-DIRECTIONAL |
| semver-range-satisfies | semver@7.8.0 | 9 | 119 | 92.4% | PASS-DIRECTIONAL |
| bcrypt-verify-constant-time | bcryptjs@2.4.3 | 5 | 57 | 91.2% | PASS-DIRECTIONAL [GAP] |
| uuid-v4-generate-validate | uuid@11.1.1 | 5 | 29 | 82.8% | WARN-DIRECTIONAL |
| nanoid-generate | nanoid@3.3.12 | 3 | 1 | -200% | WARN-DIRECTIONAL |
| debounce-with-flush-cancel | lodash@4.17.21 | 10 | 692 | 98.6% | PASS-DIRECTIONAL |
| validate-string-min-max | zod@3.25.76 | 4 | 437 | 99.1% | PASS-DIRECTIONAL [GAP] |
| coerce-semver | semver@7.8.0 | 4 | 119 | 96.6% | PASS-DIRECTIONAL |

**[GAP]**: engine-gap-disclosed — arm-a is hand-authored reference, not real atom composition via production CLI path (see `corpus-spec.json` `engine_gap_disclosure` fields).

**WARN notes:**
- `rate-limit-sliding-window`: p-throttle is pure-ESM single-export module; resolver sees 1 fn. Arm A (7 fns) is therefore larger. Low-fn packages are a known resolver edge-case; this task still proves the zero-npm-import guarantee.
- `nanoid-generate`: nanoid CJS bundle resolves to 1 fn. Same edge-case as p-throttle.
- `uuid-v4-generate-validate`: uuid@11.1.1 is a small package (29 fns); 82.8% reduction is below 90% target.

**Acceptance bar:** ≥10/15 PASS-DIRECTIONAL. Result: **12/15 PASS-DIRECTIONAL. BAR MET.**

---

## Metric Methodology

**Primary axis: `reachable_functions` (transitive import closure)**

The resolver performs a BFS walk from the emit file, following every static
`import` and `export … from` declaration into `node_modules`. At each file it
counts body-bearing function nodes (`FunctionDeclaration`, `FunctionExpression`,
`ArrowFunction`, `MethodDeclaration`, `Constructor`, `GetAccessor`,
`SetAccessor`). The total across all traversed files is `reachable_functions`.

This count represents "the code that ships when you `npm install` this package
and import it" — the un-tree-shaken installed surface.

**`@decision DEC-IRT-B10-METRIC-001`** — full methodology, exclusion lists,
conservative-bias direction, and dynamic-import handling are documented in the
`@decision` block at the top of
`bench/B10-import-replacement/harness/measure-transitive-surface.mjs`.

**Secondary axes (also in every measurement result):**

| Field | Meaning |
|---|---|
| `reachable_bytes` | sum of on-disk byte sizes of all traversed files |
| `reachable_files` | unique source files traversed |
| `unique_non_builtin_imports` | count of distinct non-builtin import specifiers |
| `builtin_imports` | `node:*` / Node builtin import count (excluded from traversal) |
| `call_graph_from_entry` | B9-comparable call-graph BFS from a named entry (if `--entry` given) |
| `npm_audit.cve_pattern_matches` | advisory DB matches over traversed packages |

**Exclusion lists (never traversed, never counted):**

- TypeScript stdlib: `lib.*.d.ts` files and `typescript/lib/` paths — prevents
  `JSON.parse` from resolving into `lib.es5.d.ts` and inflating the count
  (U4 mitigation)
- Node.js builtins: `node:*` specifiers and the standard builtin module list
- `@types/*` packages: pure type packages

**Conservative bias direction:** unresolvable imports → counted as 0 (under-counts
Arm B). Non-literal dynamic imports → not traversed (under-counts Arm B). This
makes the "≥90% reduction" claim hard to game.

---

## CVE Secondary Metric

`fixtures/npm-audit-db/advisories.json` is a **real pinned snapshot** captured
via `npm audit --json` on 2026-05-17 against the 11 covered packages.

**Packages with known advisories (as of 2026-05-17):**

| Package | Advisory | Severity |
|---|---|---|
| lodash@4.17.21 | GHSA-xxjr-mmjv-4gpg | moderate |
| lodash@4.17.21 | GHSA-r5fr-rjxr-66jc | high |
| lodash@4.17.21 | GHSA-f23m-r3pf-42rh | moderate |

**Packages with 0 advisories:**
semver@7.8.0, uuid@11.1.1, nanoid@3.3.12, date-fns@4.1.0, jsonwebtoken@9.0.2,
bcryptjs@2.4.3, zod@3.25.76, p-throttle@8.1.0, ms@2.1.3, validator@13.15.35.

The DB is pinned (not auto-refreshed in CI) for determinism. See
`DEC-BENCH-B10-SLICE3-CVE-METRIC-001` in `harness/measure-transitive-surface.mjs`.

---

## Arms

| Arm | Description |
|---|---|
| **Arm A** | yakcc atom composition emit. S1: B9 reference `.mjs` files (zero npm imports — valid lower bound). S2+: `tasks/<task>/arm-a/{fine,medium,coarse}.mjs` emits hand-translated from WI-510 atom subgraphs (S3 production CLI path not yet wired — see `DEC-BENCH-B10-SLICE3-ARMA-FALLBACK-001`). |
| **Arm B** | LLM baseline (claude-sonnet-4-6, N=3 reps, temperature=1.0). Dry-run reads `fixtures/<task>/arm-b-response.json`. Live run calls the Anthropic API. |

---

## How to Run

### Dry-run (offline, reads fixtures — CI default, zero API cost)

```
pnpm bench:import-replacement:dry
# or:
node bench/B10-import-replacement/harness/run.mjs --dry-run
```

Writes `bench/B10-import-replacement/test/smoke-fixture-<sha>.json`.
The committed fixture is the S1 smoke result proving U4 mitigation on real B9 inputs.

### Arm A from shave and emit (#1659)

Build the repository first (`pnpm build`), then shave and emit each task's package, then measure:

```
node bench/B10-import-replacement/harness/shave-emit.mjs --out /tmp/b10
node bench/B10-import-replacement/harness/run.mjs --dry-run --arm-a=/tmp/b10 --tasks=<all 15 ids> --output=results.json
```

`--reuse` keeps the registries already shaved into `--out`; shaving the packages is the slow part.

Arm A is rooted at the task's own call by default: each task's file (`fixtures/<task>/arm-b-response.json`) is
shaved beside its package and its function emitted. `--root export` roots it at the package's export instead,
as runs before 2026-12-16 did. Set `YAKCC_SPLIT_MODULES=1` to shave each module as its statements, as the
recorded runs do.

Rooted at the task, each task also emits what it needs: every export of the package it calls (`calls`), as `--root
export` emits it (the package shaved over its entries, in `registries/<pkg>.export`, or whole), into
`<task>/need/closure.ts`, checked against the package's export.

With `--arm-a`, `run.mjs` also reports B10's three bars (DEC-BENCH-B10-V2-001): Never worse, Tight
and Reduction, each with its misses, and the tasks Reduction counts (those whose *reached* is under
half their package). Rooted at the task, *reached* is the need, counted with arm A's counter (a need
that was not made or fails its check is unknown: a Tight miss, and Reduction unmeasured); rooted at
the export, it is column (a) of `harness/arm-a-origins.mjs`. The results file carries them as
`bars`, with each task's *reached* and what it is (`bars.reached_is`; `harness/bars.mjs`, tested in
`test/bars.test.mjs`).

### No-network (skips Arm B entirely)

```
pnpm bench:import-replacement:no-network
# or:
node bench/B10-import-replacement/harness/run.mjs --no-network
```

### Live run (requires `ANTHROPIC_API_KEY`)

```
pnpm bench:import-replacement
# or:
node bench/B10-import-replacement/harness/run.mjs
```

Results written to `tmp/B10-import-replacement/results-<platform>-<date>.json`.

### Measure a single emit file

```
node bench/B10-import-replacement/harness/measure-transitive-surface.mjs \
  --emit path/to/emit.mjs \
  [--entry myFunction] \
  [--audit] \
  [--json]
```

---

## Air-Gap Note

Dry-run and no-network modes are fully offline (zero external calls). Live Arm B
mode calls the Anthropic Messages API — this **exits the B6 air-gap by design**,
identical to B9's documented behavior (`bench/B9-min-surface/README.md`).
Do not run live mode inside an air-gapped CI environment without an explicit
`ANTHROPIC_API_KEY` override.

---

## Test Suite

```
node --test bench/B10-import-replacement/test/*.test.mjs
```

| Test | What it proves |
|---|---|
| T1–T11 | Exact-count assertions on synthetic fixtures: cycle guard, dev-dep cutoff, re-export dedup, type-only exclusion, dynamic imports, builtin/stdlib exclusion, exports-map resolution, unresolvable imports, function-counting unit, npm-audit |
| T-CVE-DB-1 | Real pinned advisories.json (not synthetic placeholder) |
| S1–S10 | Harness smoke: run.mjs exits 0, artifact well-formed, all 6 B9 tasks present, U4 mitigation proven on real inputs |
| T-DETERMINISTIC-DRYRUN-1 | Two consecutive dry-runs produce identical verdict lines |
| T-CLASSIFIER-CVE-1 | summarizeSuite total_cve_matches aggregation |
| T-CLASSIFIER-1a–d | Classifier: PENDING/PASS/WARN/INCONCLUSIVE paths |
| Per-task (14×) | T-CORPUS-1, T-A-1, T-A-2, T-B-1, T-RESOLVER-DELTA-1, T-SMOKE-RUN-1 for each of the 14 S3 tasks |

---

## Decision Log

| DEC ID | Title | File |
|---|---|---|
| `DEC-IRT-B10-METRIC-001` | Transitive-reachable-surface methodology | `harness/measure-transitive-surface.mjs` |
| `DEC-B10-S1-LAYOUT-001` | Mirror B9 layout; no shared harness code | `harness/run.mjs` |
| `DEC-BENCH-B10-SLICE1-COST-001` | Slice 1 cost cap $25 | `harness/run.mjs` |
| `DEC-B10-ARM-A-S1-001` | Arm A emit resolver — B9 reference fallback | `harness/arm-a-emit.mjs` |
| `DEC-B10-LLM-BASELINE-001` | Arm B prompt — same vanilla prompt as B9/B4 | `harness/llm-baseline.mjs` |
| `DEC-B10-CLASSIFY-ARM-B-001` | Arm B classifier — aggregate across N reps | `harness/classify-arm-b.mjs` |
| `DEC-B10-AXIS1-STRUCT-001` | B10 single-file structural metric | `harness/measure-axis1.mjs` |
| `DEC-B10-RUN-SMOKE-001` | run.mjs smoke test | `test/run.test.mjs` |
| `DEC-BENCH-B10-SLICE2-DEMO-LIBRARY-001` | Demo library: validator@13.15.35 / isEmail | `test/validate-rfc5321-email.test.mjs` |
| `DEC-BENCH-B10-SLICE3-TASK-CORPUS-SELECTION-001` | 14 S3 tasks across 11 WI-510 libraries | `corpus-spec.json`, all S3 spec.yak files |
| `DEC-BENCH-B10-SLICE3-ARMA-FALLBACK-001` | Arm A S3 hand-translation fallback (12 tasks) | all S3 arm-a/*.mjs |
| `DEC-BENCH-B10-SLICE3-ARMA-ENGINE-GAP-DISCLOSED-001` | Arm A S3 engine-gap-disclosed (bcryptjs, zod) | bcrypt/zod arm-a/*.mjs |
| `DEC-BENCH-B10-SLICE3-CVE-METRIC-001` | CVE secondary metric: real pinned advisory DB | `harness/measure-transitive-surface.mjs`, `fixtures/npm-audit-db/advisories.json` |
| `DEC-BENCH-B10-SLICE3-COST-001` | S3 cost cap $25 | `harness/run.mjs` |
| `DEC-BENCH-B10-SHAVE-EMIT-001` | Arm A from the real pipeline: shave, roots, emit, checked against the package | `harness/shave-emit.mjs`, `harness/run.mjs --arm-a` |

Cross-bench references: `DEC-V0-MIN-SURFACE-002` (B9 axis-1, single-file walk —
B10 extends into node_modules); `DEC-V0-MIN-SURFACE-003` (B9/B4 prompt, reused verbatim).

---

## Directory Layout

```
bench/B10-import-replacement/
├── README.md                              # This file
├── package.json                           # Bench-local deps (NOT in pnpm workspace)
├── corpus-spec.json                       # 15 tasks (S1 empty + S2 email + S3 14 tasks)
├── harness/
│   ├── run.mjs                            # Orchestrator
│   ├── measure-transitive-surface.mjs     # BFS import-closure resolver (primary metric)
│   ├── measure-axis1.mjs                  # Single-file structural census
│   ├── arm-a-emit.mjs                     # Arm A emit path resolver
│   ├── llm-baseline.mjs                   # Arm B (Anthropic API / dry-run fixture)
│   └── classify-arm-b.mjs                 # Verdict aggregation across N reps
├── fixtures/
│   ├── npm-audit-db/
│   │   ├── advisories.json                # Real pinned advisory DB (2026-05-17 snapshot)
│   │   └── advisories-meta.json           # Provenance/generation metadata
│   ├── validate-rfc5321-email/arm-b-response.json
│   └── <task-id>/arm-b-response.json      # 14 S3 task fixtures
├── tasks/
│   ├── validate-rfc5321-email/            # S2 task (READ-ONLY)
│   └── <task-id>/                         # 14 S3 tasks, each with:
│       ├── spec.yak                       #   Task spec (sha256-locked in corpus-spec.json)
│       └── arm-a/{fine,medium,coarse}.mjs #   Arm A granularity strategies
│           oracle.test.mjs                #   Oracle unit tests
└── test/
    ├── measure-transitive-surface.test.mjs   # T1–T11 + T-CVE-DB-1
    ├── measure-transitive-surface.fixtures/  # Synthetic node_modules trees
    ├── run.test.mjs                          # S1–S10 + T-DETERMINISTIC-DRYRUN-1
    ├── classify-arm-b.test.mjs               # T-CLASSIFIER-1a–d + T-CLASSIFIER-CVE-1
    ├── validate-rfc5321-email.test.mjs       # S2 task tests
    ├── <task-id>.test.mjs                    # 14 S3 per-task test files
    └── smoke-fixture-<sha>.json              # Committed S1 smoke result
```

## Slice Roadmap

| Slice | Status | Deliverable |
|---|---|---|
| **S1** | landed | Harness + resolver + B9 smoke validation |
| **S2** | landed | First import-heavy task (`validate-rfc5321-email`) + dry-run validation |
| **S3** | landed (#512) | Full 15-task corpus (14 new + S2) + 12/15 PASS-DIRECTIONAL + real CVE DB |