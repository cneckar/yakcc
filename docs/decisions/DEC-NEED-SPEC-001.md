# DEC-NEED-SPEC-001: search is decided by an executable need-spec; prose only recalls

**Status:** Accepted (2026-12-06, #1854).
**Governs:** `NeedSpec` and `validateNeedSpec` in `@yakcc/contracts`; `yakcc_find_modules({ spec })`
(postconditions, effects, boundary adapters, wide recall); the B19 benchmark.

---

## Why

Prose cannot tell near modules apart. lodash's `cloneDeep` and `baseClone` read alike, and
`baseClone(v)` without its flags shares nested objects. semver's `maxSatisfying` and `satisfies` both
"match ranges", but one returns a version and the other a boolean. In real sessions (B18) the raw
request ranked merge and flat-copy helpers above both clone functions. The prompt hook's top
candidate did the job for 5 of B14's 13 tasks (B19).

What separates such modules is behavior, so the need is stated as behavior, in a form a candidate
can be checked against. The project owner's direction is an intermediate spec language that
states the intended behavior tightly. General LLMs may not write such specs willingly, so the spec
writer is pluggable: the coding model, or a dedicated, possibly tuned, model.

## The decision

1. **A need-spec is a checkable subset of SpecYak.** It holds:
   - `need`: one or two sentences, used for recall only.
   - `inputs` and `output`: TypeScript types.
   - `effects`: allowed host APIs, using the index's own names: `time` (any use of `Date`),
     `random`, `io`, `timers`, `node:<builtin>`. `[]` means none; unstated means any.
   - `examples`: `{ args, returns }`, `{ args, throws: true }`, or `{ args }` alone when
     postconditions speak for it.
   - `postconditions`: JavaScript function expressions `(out, ...args) => boolean`.
   Unstated parts mean "don't care".
2. **Recall wide, decide by running, show narrow.** A spec search recalls 40 candidates by the
   `need` prose. Each candidate is run on every example and postcondition in its own sandbox.
   Postconditions see the very objects passed and returned, so `out.a !== v.a` holds only for a
   real deep copy. A candidate whose host APIs fall outside `effects` is not run. Only the best k
   candidates are shown.
3. **Boundary adapters.** A candidate that fails as it is gets tried behind the usual shape
   adapters: UTF-8 bytes in; a plain array, lowercase hex, epoch milliseconds, or the string form of
   an object whose class has its own `toString` out (semver `coerce` returns a `SemVer` where a
   need asks for `"1.2.3"`, B20). If it passes that way, the result
   names the adapter, and the caller writes that one line. A candidate that passes as it is beats
   one that needs an adapter.
4. **Wrappers: the entry point is decided.** Several candidates may pass where one of them calls
   every other (`cloneDeep` calls `baseClone`, `set` calls `baseSet`). Then the outer one is
   decided, and the others are listed as `equivalent`. Its defaults are its documented behavior,
   and a spec that does not pin them cannot tell which defaults matter. The first cut decided the
   inner one, as the least code. With Haiku's weak deep-copy specs that gave `baseClone`, which is
   shallow without its flags: 4 false reuses (B19 S2). An inner helper is decided only when the
   spec itself fails the wrapper, or when the need names it and not the wrapper (#1885): "compare
   two semantic version strings" names semver's `compare`, and `compareLoose`, which calls it with
   a flag the need did not ask for, is listed as equivalent. A name is said when every word of it,
   of three letters or more, is a word of the need. It decides among candidates that pass; it does
   not rank. As a third ranking channel it lifted zod's `_email`, `_url` and `uuid` over
   `normalizeEmail`, `isURL` and `v5` for needs that say those words (B19 oracle, prompt top: 7 of
   13 to 5). Examples, like a spec, decide by running, so a need with examples recalls as wide as a
   spec does: semver's cards read alike, and `compare` ranked 11th for that need.
5. **Two time zones.** The sandbox shares the machine's zone. A candidate that passes in UTC is
   run again in America/St_Johns (a negative, half-hour offset). If its results change, it is
   marked: a candidate whose results do not depend on the zone is preferred, and a decision for
   a marked one carries a `caveat`. It is not ruled out. In B18's S3 run r1854c, date-fns
   `formatISO`, which writes the local offset, was decided on a UTC machine for a need that asks
   for UTC with `Z`. Ruling such candidates out also ruled out `parseISO` for a sort, which does
   not care (B19 oracle r5: 10 of 13); marking them keeps 12 (r6).
6. **Specs as models write them** (B18 S3 r1854c, 9 spec searches that decided none). The swap
   adapter swaps the first two arguments at any arity (lodash `set(object, path, value)` for a
   need of `(path, object, value)`). Three list adapters run a per-item module over a list the
   need takes: filter (`isURL` for "keep the valid URLs"), map, and map keeping the first of each
   result (`normalizeEmail` for "canonicalize and dedupe the emails"). A "none" names the checks
   that every candidate that ran fails, when at least three ran (`suspect`): a check no module
   passes is more often a wrong spec, such as a postcondition that does not hold on an example
   it was not written for, than a missing module.
7. **Decisions are unchanged otherwise** (DEC-V3-DISCOVERY-D4-001). A candidate is reused only
   when it is the one that passes every check, with at least two examples.
8. **Specs are scored by running.** A spec is good when a module that does the job passes it and
   the wrong candidates fail it. That needs no hand labels, so spec writers (the coding model,
   Haiku in one call, a tuned model) can be compared, and trained, on the corpus.

## Evidence (B19)

Oracle specs were hand-written from the task text for B14's 13 tasks, over B18's registry. A
decided module counts only if the task's reference glue, calling it, passes the held-out test.

| Run | Change | Spec decided right | False reuse |
|---|---|---|---|
| r0 | first cut | 6 | 0 |
| r1 | date specs allow `time`; recall 40; wrapper rule | 10 | 0 |
| r2 | boundary adapters | **12** | 0 |

The prompt hook's top candidate does the job for 5 of 13. The r1 and r2 changes were made after
looking at r0's and r1's misses on these same tasks, so r2 is not a blind measure. The held-out
measures are #1854's S2 (specs written by a model) and S3 (real sessions).

S2 tested specs written by Haiku 5.5 from the task text, 3 seeds each, about $0.0006 a spec.

- **Blind run.** A majority of seeds decided right on 8 of 13 tasks, with 3 false reuses.
- **The same specs through the current tool**, with `time` allowed, two more adapters, undefined
  postcondition names refused, and the entry-point rule: 10 of 13 tasks, with 1 false reuse.
- **The bar is not met.** It needs 0 false reuse. The one left is a spec of a different part
  (`distance` for `closest`).
- **The remaining gaps are the writer's:** weak specs, the wrong granularity, wrong expected
  values. The remaining miss is
`isURL`: it needs an options argument (`require_tld`, `protocols`) that no shape adapter can
supply.
