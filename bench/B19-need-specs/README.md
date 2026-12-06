# B19: need-specs, decided by running (#1854)

**Question.** If the need is stated as an executable need-spec (DEC-NEED-SPEC-001), does
`yakcc_find_modules` decide a module that actually does the job?

**Setup.** B14's 13 tasks, over B18's shaved registry (13 packages, 1,837 roots), copied to a temp
directory; nothing persistent is written. For each task the find tool is asked three ways:

| Arm | Asked with |
|---|---|
| prompt | The prompt hook's search on the raw request. Its top candidate (no decision). |
| prose | `need` plus the spec's examples that state a result: decide by running (#1569). |
| spec | The whole need-spec: examples, postconditions, effects (#1854). |

A decided module **does the job** when the task's reference glue, calling it in place of the
target, passes the task's held-out test (B14's scorer). A decided module that fails is a **false
reuse**. No model is called.

`specs.mjs` holds the oracle specs. They were hand-written from the task text, as an engineer would
state the need: the natural signature, example values not taken from the held-out cases, and
postconditions only where a result's value cannot say what matters (identity, mutation).

```bash
node harness/run.mjs --out results/oracle.r2.json
```

## Bars (#1854, stated before any run)

| | Bar |
|---|---|
| **S1 oracle** | With hand-written specs, a module that does the job is decided first for ≥ 12 of 13 tasks, with no false reuse. |
| **S2 producer** | Haiku-written specs reach ≥ 80% of S1's count, with no false reuse. Below that, a tuned spec writer is warranted. |
| **S3 session** | B18 rerun with spec search: a module that does the job is chosen in ≥ 70% of large and medium runs; pass rate ≥ plain − 0.05; small tasks no worse than 1.42×. |

## Results: S1

| Run | What changed | prompt top does the job | prose decided right | spec decided right | false reuse |
|---|---|---|---|---|---|
| r0 | first cut | 5 | 8 | 6 | 0 |
| r1 | date specs allow `time`; recall 40 for a spec; wrapper rule | 5 | 9 | 10 | 0 |
| r2 | boundary adapters | 5 | 11 | **12** | 0 |

**S1: met at r2 (12 of 13, no false reuse). It is not a blind measure.** The r1 and r2 changes were
made after reading r0's and r1's misses on these same 13 tasks:

- **r0 → r1.** The index marks any use of `Date` as `uses time`, so date specs with `effects: []`
  ruled out every date parser. The fix makes the vocabulary explicit (in the tool and in
  `NeedSpec`) and lets the two date specs allow `time`.
- **r0 → r1, recall.** The oracle's deep-copy phrasing ranked `cloneDeep` 25th. A spec search now
  recalls 40 candidates and shows the k best after running.
- **r0 → r1, wrappers.** `set` and `baseSet` both passed. Every other passing candidate calls
  `baseSet`, so the inner one is decided.
- **r1 → r2, adapters.** md5 takes bytes where the need gives a string; base64 returns a
  `Uint8Array` where the need says `number[]`. Each now passes behind a named adapter.

Postconditions alone added one task: deep-copy, where prose with examples has nothing to compare.
Most of the gain over the prompt hook comes from deciding by running, recalling wide, the
adapters, and the wrapper rule.

**The remaining miss is `keep-valid-urls`.** `isURL` needs options (`require_tld`, `protocols`)
that the natural need does not name and no adapter can supply. A spec cannot find a module whose
defaults differ from the need unless it can describe options. That is left open.

## S2: specs written by a model

`harness/produce.mjs` gives the model the task text, as a session would see it, and asks for a
need-spec for the part a module could do. It is one headless Claude Code call, with no tools and
the format plus one worked example on an unrelated need. The spec then goes through the same find
call and the same scoring as the oracle's.

```bash
node harness/produce.mjs --model claude-haiku-5-5 --seeds 3
```

**How S2 is counted (fixed before the run).** A task counts when a majority of its 3 seeds decided
a module that does the job. S2 is met at ≥ 10 of 13 tasks (80% of S1's 12) with 0 false reuse
across all 39 runs. The code and the oracle results are frozen at r2 for this run.

### S2 r1: blind (code at oracle r2, no retry)

| | Haiku 5.5, 3 seeds |
|---|---|
| Tasks where a majority of seeds decided right | **8 of 13** (bar ≥ 10) |
| Runs decided right | 21 of 39 |
| False reuse | **3** (bar 0) |
| Writer cost | $0.022 for all 39 specs |

**S2 r1: not met.** The misses fall into two groups.

*What the tool can fix:*

- **effects.** Specs for date code said `effects: []` and so ruled out date-fns. The index says
  `time` for any use of `Date`, even though the prompt explained that.
- **Argument order.** The UUID specs take `(namespace, name)`; `v5` takes `(name, namespace)`.
- **Result shape.** The ISO-timestamp specs ask for epoch milliseconds, where the parser returns
  a `Date`.
- **Undefined helpers.** Postconditions call helpers they never define (`dist(b, a)`,
  `levenshteinCheck(a, b)`), so they fail on every candidate.

*What only the writer can fix:*

- **Too-weak specs, the false reuses.**
  - deep-copy ×2: nothing checked that nested objects are not shared, so `baseClone` (shallow
    without its flags) passed.
  - spell-suggest ×1: the spec described the distance function, and `distance` was decided. That
    is a different part than the task's reference glue calls, so it counts as false by the rule
    fixed before the run. A session could well have used it.
- **Wrong expected values.** One semver example expects `1.2.3` where `1.3.0-beta.1` is
  correct.
- **A different part than the task's module.** One UUID spec described SHA-1.
- **keep-valid-urls**, as for the oracle.

**Next: S2 and S3, the held-out measures.** The oracle shows a good spec can decide. It does not
show that a model writes good specs.
