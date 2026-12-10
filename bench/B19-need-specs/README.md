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

### S2 r2: after the tool changes, with one retry

Changes made from r1's misses:

- `time` never rules a module out.
- New adapters: swapped arguments, and a Date result as epoch milliseconds.
- A postcondition that reads an undefined name is refused, and the message names it.
- The writer gets one retry with the refusal, as a session gets a tool's error.

The oracle holds at 12 of 13 with no false reuse (`results/oracle.r3.json`).

| | r1 (blind) | r2 (new specs, retry) |
|---|---|---|
| Tasks, majority right | 8 of 13 | 8 of 13 |
| Runs right | 21 of 39 | 21 of 39 |
| False reuse | 3 | 5 |

The tool changes did not move the writer's numbers. Seeds vary as much as the changes do.

**The wrapper rule caused the deep-copy false reuses.** In 4 of the 4 deep-copy false reuses,
both `cloneDeep` and `baseClone` passed. The weak specs never checked nested identity, and the
rule then decided the inner `baseClone`, which is shallow without its flags. The rule now decides
the outer module, the one that calls every other passing candidate. Its defaults are its
documented behavior, and a spec that does not pin them cannot tell which defaults matter. The
inner one is decided only when the spec fails the outer one. With this rule the oracle decides
`set` and `cloneDeep` and holds at 12 of 13 (`results/oracle.r4.json`).

The stored specs were run again through the current tool, with no new model calls
(`--rescore`):

| | r1 specs, rescored | r2 specs, rescored |
|---|---|---|
| Tasks, majority right | **10 of 13** | 9 of 13 |
| False reuse | 1 | 3 |

**S2 is not met: false reuse is above 0.** Every remaining false reuse is spell-suggest. Haiku
spec'd the edit-distance function, and `distance` was decided, where the task's reference glue
calls `closest`. A session that asked for `distance` could loop over it correctly, but by the
rule fixed before the run it counts.

**What S2 says about the spec writer.** On these tasks a general model's specs reach 9 to 10 of
13, at about $0.0006 a spec. The oracle reaches 12. Three gaps remain, and none of them is the
tool's:

- **Weak specs.** No postcondition separates near modules.
- **Granularity.** The spec describes a different part than the one that does the task.
- **Wrong expected values.** Semver prereleases; date-only strings parsed as local time.

All three can be scored by running, with no hand labels. That is the case #1854 set for step 4,
a dedicated spec writer, tuned or prompted, measured here against the oracle.

### Two time zones (after B18 S3 r1854c)

In a real session the spec search decided date-fns `formatISO` for iso-utc-string, and the model
declined it, rightly: `formatISO` writes the machine's local offset, and passes UTC examples only
on a UTC machine. The oracle's target for that task is `formatISO` as well; it does the job on
the harness's UTC machine and nowhere else. The tool now runs a candidate that passes in UTC
again in America/St_Johns.

| Run | Change | Spec decided right | False reuse |
|---|---|---|---|
| r5 | a candidate whose results change with the zone is ruled out | 10 | 0 |
| r6 | it is marked instead: preferred less, its decision carries a caveat | **12** | 0 |

r5 lost `parseISO` for sort-iso-timestamps, as well as `formatISO`. `parseISO` reads a date
without an offset as local time; the oracle's expected values say UTC midnight, and a sort does
not care. r6 keeps both and decides them with a caveat (`results/oracle.r6.json`). The
iso-utc-string target stays as fixed before the run; read its 12th as "decided, with a caveat
that says why it may not do the job".

### Step 4: writer v2 (a dedicated prompt and one revision round)

`node harness/produce.mjs --writer v2` adds two things to v1:

- **The rules B18 S3's failed specs showed:**
  - a postcondition must hold on every example;
  - spec one item, not the list;
  - `throws` only when sure;
  - dates with an offset;
  - the library's usual argument order.
- **One revision round on the search's answer**, when it decided nothing.

Not blind: the rules come from session transcripts on these same 13 tasks. Bars as S2's.

| | v1 r1 (rescored, 6e) | **v2 r1** | Bar |
|---|---|---|---|
| Tasks, majority right | 10 of 13 | **9 of 13** | ≥ 10: **not met** |
| Runs that decided a module doing the job | 26 of 39 | **28 of 39** | |
| False reuse | 1 | **5** | 0: **not met** |
| Cost | $0.022 | $0.057 | |

- **Gained:** best-compatible-version (`maxSatisfying`), deep-copy, apply-path-updates and canonical-emails, each 3 of 3.
- **Lost to the granularity rule:** "one item, not the list" pushed the writer to spec a step inside the operation. It spec'd `sha1` for name-based-uuid (2 false reuses) and `distance` for spell-suggest (3).
- **Tuning stops here.** A rule that names those two cases would fit the prompt to these 13 tasks. The next measure of a writer needs tasks it was not shaped on (`results/producer.claude-haiku-5-5.v2.r1.json`).

**Next: S3**, real sessions with spec search, and step 4 for the writer. The oracle shows a good spec can decide. It does not
show that a model writes good specs.
