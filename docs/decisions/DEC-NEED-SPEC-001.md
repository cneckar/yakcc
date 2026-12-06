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
   adapters: UTF-8 bytes in; a plain array or lowercase hex out. If it passes that way, the result
   names the adapter, and the caller writes that one line. A candidate that passes as it is beats
   one that needs an adapter.
4. **Wrappers of the same behavior.** Several candidates may pass where every other one calls one
   of them (`set` calls `baseSet`). These are one behavior on the need as stated, so the inner one
   is decided: it is the least code. The others are listed as `equivalent`.
5. **Decisions are unchanged otherwise** (DEC-V3-DISCOVERY-D4-001). A candidate is reused only
   when it is the one that passes every check, with at least two examples.
6. **Specs are scored by running.** A spec is good when a module that does the job passes it and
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
measures are #1854's S2 (specs written by a model) and S3 (real sessions). The remaining miss is
`isURL`: it needs an options argument (`require_tld`, `protocols`) that no shape adapter can
supply.
