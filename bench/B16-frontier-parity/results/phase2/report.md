# B16 phase 2: results (#1655)

Run on 2026-12-03 under `PHASE2-PROPOSAL.md` and `PROTOCOL.md` §6. Here is what was run:

- **Fresh Haiku arms.** `R`, `T`, `P`, `F`, `A` and `O-haiku` on all 42 tasks, 5 seeds, using the v5 index. That is 1,260 attempts.
- **Frontier scratch arms.** Sonnet 5.5, Opus 5.5 and Fable 5.2 on the 12 hard tasks, 5 seeds, effort `high`, 32k output tokens. That is 180 attempts.

The cost was **$61.9 against an $80 cap**:

| Part | Cost |
|---|---|
| Frontier arms | $58.70 |
| Haiku arms | $2.54 |
| Attempts lost and re-run (see Deviations) | about $0.6 |

The tables come from four analyses of the same rows:

```sh
for P in R-haiku T-haiku P-haiku F-haiku; do
  B16_PRIMARY=$P node harness/analyze.mjs --run phase1-scratch --run phase2
done
```

Each analysis is kept in full in `report-<arm>.md` and `report-<arm>.json`.

## Decisions

The preregistered primary is `R-haiku`. The other three arms were registered as further analyses before any frontier data existed. Every row is reported, and none was picked after the fact.

| Analysis | H1 parity | H2 cost | H3 no harm | H5 lift |
|---|---|---|---|---|
| **`R-haiku` (primary)** | **fails**: −0.24 [−0.45, −0.04] | **holds**: 0.012 [0.007, 0.024] | **holds**: −0.01 pass, 0.89× cost | **holds**: +0.67 [0.42, 0.91] |
| `T-haiku` (standards rule) | fails, narrowly: −0.05 [−0.11, 0.00] | holds: 0.020 [0.009, 0.051] | holds: −0.01, 1.11× | holds: +0.85 |
| `P-haiku` (confidence first) | fails: −0.05 [−0.18, 0.04] | holds: 0.036 [0.016, 0.089] | fails on cost: 1.51× | holds: +0.85 |
| `F-haiku` (forced search) | **holds**: −0.04 [−0.09, 0.00] | holds: 0.035 [0.014, 0.096] | fails on cost: 2.22× | holds: +0.87 |

What each column measures:

- **H1** is the mean pass@1 of the arm minus the best scratch arm, per hard task. The best scratch arm is the best of Haiku, Sonnet, Opus and Fable, chosen per task. H1 holds when the mean is ≥ −0.05 and the interval's lower end is > −0.10.
- **H2** is the geometric mean of the ratio of dollars per correct, the arm against the one-shot model. It holds at ≤ 0.2 with an upper end ≤ 0.33.
- **H3** is the arm against Haiku from scratch on the 30 easy tasks. It holds when the pass rate falls by no more than 0.05 and the cost is ≤ 1.5×.
- **H5** is the lift over Haiku from scratch on the hard tasks. It holds at ≥ 0.30 with a lower end > 0.15.

H1 and H5 use 11 tasks. `czech-birth-number-valid-brief` has no one-shot model: no scratch arm reaches 0.8 on it.

**In short:**

- **Cost (H2) is decided:** on the tasks Haiku cannot write, Haiku with the library costs **1–4% of the frontier model per correct solution**.
- **Parity (H1) holds only when Haiku is made to search.** The preregistered routed arm fails it, because it judges the national-ID checks small enough to write, and writes them wrongly.
- **No arm holds all four.** The two cheap rules hold H3 and fail H1, and the two accurate ones hold H1 (forced search; confidence-first narrowly misses) and fail H3 on cost. That is the trade-off phase 1g found, now confirmed on fresh attempts.

## The 12 hard tasks, arm by arm

| Arm | pass@1 | semver (9) | national IDs (3) | $ per correct |
|---|---|---|---|---|
| Haiku, handed the right module (`O`) | 0.98 | 1.00 | 0.93 | $0.0012 |
| Haiku, forced search (`F`) | **0.93** | 0.96 | 0.87 | **$0.0033** |
| Haiku, standards rule (`T`) | 0.92 | 0.98 | 0.73 | $0.0018 |
| Haiku, confidence first (`P`) | 0.92 | 0.98 | 0.73 | $0.0040 |
| Haiku, routed (`R`, primary) | 0.75 | 0.98 | 0.07 | $0.0018 |
| Haiku, always search, routed (`A`) | 0.77 | 0.93 | 0.27 | $0.0022 |
| **Opus 5.5 from scratch** | **0.93** | 1.00 | 0.73 | **$0.246** |
| Fable 5.2 from scratch | 0.85 | 0.84 | 0.87 | $0.788 |
| Sonnet 5.5 from scratch | 0.82 | 0.87 | 0.67 | $0.097 |
| Haiku from scratch (phase 1) | 0.10 | 0.13 | 0.00 | $0.106 |

What the table shows:

- **Forced search matches Opus.** Both pass 0.93 of the hard tasks, and forced search costs **1/74 as much per correct solution**. It beats Sonnet and Fable outright.
- **The frontier models are not perfect on semver.** Sonnet fails `above-range` (0 of 5). Fable fails 3 of 5 on `range-within-range` and `above-range`.
- **The Czech birth-number task has no reliable solver.** The best results are confidence-first, the handed module and Fable, all at 0.8 or below. Opus manages 0.2 and Sonnet 0.
- **Discovery loss.** `O` minus `R` over all 42 tasks is 0.07 [0.01, 0.15]. Almost all of it is routing, not search. Once Haiku searches (`F`), it nearly reaches `O`.

## H4 by family

| Family (tasks) | Primary (R) | Forced search (F) | Haiku scratch | Best scratch |
|---|---|---|---|---|
| versioning (12) | 0.97 | 0.97 | 0.35 | 1.00 |
| validation (16) | 0.82 | 0.96 | 0.81 | 0.97 |
| data (6) | 1.00 | 1.00 | 1.00 | 1.00 |
| hashing (6) | 0.97 | 1.00 | 1.00 | 1.00 |

H4 asks whether H1 and H5 point the same way in every family with at least 4 tasks:

- **H1:** within 0.05 of the best scratch arm.
  - Versioning, data and hashing pass for both arms.
  - Validation fails for `R-haiku` (−0.15) and holds for `F-haiku` (−0.01).
  - `T` and `P` hold there too (0.94 and 0.95).
- **H5:** lift is only possible where Haiku's own scratch rate falls short, which is versioning and validation.
  - Both arms lift versioning (0.35 → 0.97).
  - On validation, `R` gains 0.01 and `F` gains 0.15.

So the **primary fails H4 in one family, validation**: the national IDs. Forced search holds it.

## What this means for the claim

Here is what the evidence supports. **A small model with the code library, made to look in it before writing standards-defined code, matches the best frontier model's pass rate on the tasks the small model cannot write, at about 1–4% of the cost.** That holds on this corpus (20 npm packages, JavaScript, 9 of the 12 hard tasks from semver).

What it does not support is that routing by the model's own judgement gets there. The preregistered routed arm reaches parity on semver and fails on national-ID validation. The lever is the routing rule, as the proposal expected. Follow-up: a routing signal the model does not judge (#1705).

The proposal expected forced search to hold H1 and H2 and fail H3, which happened. It expected routed reuse to hold parity on semver and fail on the national IDs, which also happened. It said H1 over all 12 would be "near its bar"; at −0.24 it is well below.

## Deviations from the written commands

- **The frontier command was run with `--index .cache/module-index-min150-v5.json`.**
  - The proposal's command left it out, and `run.mjs` stops on the missing default path before any call.
  - Scratch arms do not use the index, so no result changes.
- **About 220 Haiku rows were lost while the run was writing them, and re-run.**
  - Cause: a `git stash` reset `rows.jsonl` to its committed state.
  - The lost attempts were re-run with the same commands; the runner resumes per task and seed.
  - Their cost, about $0.6, is in the total above, not in the rows.
  - The final file has exactly 210 rows per Haiku arm and 60 per frontier arm.

## Threats (PROTOCOL.md §8)

- One corpus, one language, and 9 of 12 hard tasks are semver's.
- The hard set is defined by Haiku's failures. The frontier arms were run only there.
- **"Best scratch" is the best of three frontier models chosen per task, after the fact.** That bar is higher than any single model clears: Opus alone is 0.93 on the hard tasks, and the per-task best is 1.00 on every one of the 11.
- No scratch arm tests its own code and retries.
