# B16 phase 2: proposal for approval

**The ask:** run Sonnet 5.5, Opus 5.5 and Fable 5.2 from scratch on the 12 tasks Haiku cannot
reliably write, 5 seeds each, plus fresh Haiku reuse arms on all 42 tasks with the phase 2
index. Estimated **$62**, hard cap **$80**. It decides H1 (parity) and H2 (cost), the claims
the project rests on.

## What the iterations since phase 1b found (each under $2, $9.87 in all)

| Run | Cost | What it showed |
|---|---|---|
| phase 1b | $0.82 | Phase 1's hard non-semver tasks were spec errors |
| screen-1 to screen-5 | $0.84 | Specs that restate an algorithm make tasks easy. Brief specs (the standard named, only the module's choices stated) found 6 more hard tasks |
| phase 1c | $0.53 | Reuse solves the new semver tasks. On national IDs Haiku won't search |
| phase 1d, 1e, 1f | $1.00 | Forced to search, Haiku still declined `isTaxID`: its card showed another function's comment, and nothing on it named the countries it covers |
| index work (descriptions) | $0.40 | Measured on the 437 recorded needs (`harness/discovery-replay.mjs`), top-5 discovery went from 0.931 to 0.959 (PROTOCOL.md §3) |
| phase 1g (v5 index) | $0.99 | Forced search with the new index: **every hard task 5 of 5** |
| phase 1h (standards rule) | $0.36 | Search when a standard or another library defines the behavior, else route by size: 0.962 of all tasks, $0.0018 per correct, H3 holds |
| held-out (11 new tasks) | $0.61 | Reuse's lift holds (3 hard semver tasks 0.00 → 1.00). The standards rule does not generalize: equal to routed reuse on hard tasks, worse on easy ones |
| glue keys | $1.59 | Showing the glue a module's dispatch keys fixes one task and breaks another: no net change, so phase 2 runs without it |
| confidence (probe, C, P) | $1.26 | Haiku's own confidence predicts its failures (AUC 0.91). Asked inside the routed prompt (`C-haiku`) it is inflated and misses the national IDs; asked alone first (`P-haiku`): 0.973, hard 0.91, 1.61× of scratch on easy tasks |
| calibration | $1.47 | Frontier cost per attempt on hard semver tasks: Sonnet $0.13, Opus $0.44, Fable $0.73. All three pass `normalize-range` |

## Haiku with the phase 2 index (phase 1g), the 12 tasks below 0.8 from scratch

| Task | From scratch | Routed reuse | Forced search |
|---|---|---|---|
| 6 semver range tasks (`above-range`, `below-range`, `lowest-allowed-version`, `normalize-range`, `range-within-range`, `ranges-overlap`) | 0.00 | 1.00 | 1.00 |
| `lowest-satisfying` | 0.20 | 1.00 | 1.00 |
| `coerce-version` | 0.40 | 0.80 | 1.00 |
| `best-compatible-version` | 0.60 | 1.00 | 1.00 |
| `bulgarian-egn-valid` | 0.00 | 0.20 | 1.00 |
| `czech-birth-number-valid-brief` | 0.00 | 0.00 | 1.00 |
| `german-tax-id-valid-brief` | 0.00 | 0.20 | 1.00 |

All 42 tasks, per correct solution:

| Arm | pass@1 | $ per correct | H3 (no harm on easy tasks) | H5 lift on hard tasks |
|---|---|---|---|---|
| Haiku from scratch | 0.743 | $0.0057 | | |
| routed reuse (`R-haiku`) | 0.924 | $0.0016 | holds (0.91× cost) | 0.69 |
| standards rule (`T-haiku`) | 0.962 | $0.0018 | holds (1.18× cost) | 0.85 |
| forced search (`F-haiku`) | 0.995 | $0.0032 | fails (2.30× cost) | 0.95 |

**Every routing rule tried, on all 52 tasks (the main set and the held-out set):**

| Haiku arm | pass@1 | hard tasks | $ per correct | easy-task cost vs scratch |
|---|---|---|---|---|
| from scratch | 0.735 | 0.04 | $0.0061 | 1.00× |
| routed reuse (`R`) | 0.935 | 0.80 | $0.0015 | 0.94× |
| standards rule (`T`) | 0.958 | 0.93 | $0.0018 | 1.28× |
| confidence in the routed prompt (`C`) | 0.942 | 0.79 | $0.0023 | 1.09× |
| confidence asked first (`P`) | 0.973 | 0.91 | $0.0026 | 1.61× |
| forced search (`F`) | 0.988 | 1.00 | $0.0031 | 2.30× |

They trace one trade-off: accuracy against cost on the easy tasks. Every reuse arm costs less
per correct solution than writing from scratch, which fails often. H3 bars an arm that costs
more than 1.5× of scratch on easy tasks, by cost alone, so it penalizes the most accurate arms
for fractions of a cent. My recommendation for real use is forced search, at about $0.003 per
correct solution. Phase 2 tests the claims for all of them.

**The trade-off, and a rule between:**
- **Routed reuse** passes H3 (no harm on easy tasks, cost 0.91× of scratch), but on the national
  IDs it judges the task small and writes it, wrongly.
- **Forced search** passes every hard task, but costs 2.3× of scratch on easy tasks, so it fails
  H3's 1.5× bar. That is still under a cent a task.
- **The standards rule** (`T-haiku`: search when a standard, a specification or another
  library's rules define the behavior, else route by size) kept most of forced search's accuracy
  at close to routed reuse's cost on these tasks. On the 11 held-out tasks it did not: it equalled
  routed reuse on the hard ones and searched easy ones Haiku already knew
  (`results/heldout-1/SUMMARY.md`). It stays a reported arm, not a recommendation.

## Design

1. **Frontier arms only on the 12 tasks below 0.8.** H1, H2, H4 and "tasks solved only by
   reuse" use only these; H3 needs no frontier arm. This costs a third as much as running all 42.
2. **The reuse arms rerun afresh** (`R-haiku`, `T-haiku`, `P-haiku`, `F-haiku`, `A-haiku`, `O-haiku`) on all 42 tasks
   with the v5 index, so the hypotheses are not tested on the attempts that shaped the design.
3. **Four analyses of the same rows, all reported in full:**
   - `R-haiku`, the preregistered primary;
   - `T-haiku`, `P-haiku` and `F-haiku` (`B16_PRIMARY=...`).

   None is picked after the fact. Both were added on Haiku data, before any frontier data, and a
   result that holds for one arm but not the others is reported as such.
4. **Effort `high`, 32k output tokens, 5 seeds**, as in the protocol.

## What I expect (written before the run)

- **Forced search:**
  - H1 (parity) likely holds, possibly with reuse ahead: Sonnet and Opus each missed a Czech
    case in calibration;
  - H2 (cost) holds by a wide margin: about $0.003 per correct against Sonnet's $0.13, a ratio
    near 0.03;
  - H3 fails on cost, as above.
- **Routed reuse:** parity holds on semver and fails on the national IDs. H1 over all 12 is
  near its bar.
- **If instead the frontier models pass everything and forced search does not hold up afresh,**
  the parity claim weakens to "cheaper, not better".

## Cost

| Arm | Tasks × seeds | $ per attempt (calibrated) | Estimate |
|---|---|---|---|
| S-sonnet | 12 × 5 | $0.13 semver, $0.015 validation | $6.1 |
| S-opus | 12 × 5 | $0.44, $0.03 | $20.3 |
| S-fable | 12 × 5 | $0.73, $0.07 | $33.9 |
| R-, T-, P-, F-, A-, O-haiku (fresh) | 42 × 5 each | about $0.002–0.004 | $2.5 |
| **Total** | | | **$62** (cap $80) |

If credit runs out mid-run, nothing is lost: failed calls are not recorded, and rerunning a
command resumes where it stopped.

## The commands (after approval)

```sh
# The phase 2 index, from the repo root (.cache is not committed).
node scripts/build-module-index.mjs --all-builds --min-nodes 150 \
  --descriptions bench/B12-need-to-code/results/descriptions.json \
  --root-descriptions bench/B16-frontier-parity/results/root-descriptions.json \
  --out bench/B16-frontier-parity/.cache/module-index-min150-v5.json
cd bench/B16-frontier-parity
H=above-range,below-range,lowest-allowed-version,normalize-range,range-within-range,ranges-overlap,lowest-satisfying,coerce-version,best-compatible-version,bulgarian-egn-valid,czech-birth-number-valid-brief,german-tax-id-valid-brief
node harness/run.mjs --client anthropic --run phase2 --index .cache/module-index-min150-v5.json \
  --arms R-haiku,T-haiku,P-haiku,F-haiku,A-haiku,O-haiku --seeds 5 --max-dollars 3
node harness/run.mjs --client anthropic --run phase2 --arms S-sonnet,S-opus,S-fable \
  --tasks $H --seeds 5 --max-dollars 78
for P in R-haiku T-haiku P-haiku F-haiku; do
  B16_PRIMARY=$P node harness/analyze.mjs --run phase1-scratch --run phase2
  cp results/phase2/report.json results/phase2/report-$P.json
  cp results/phase2/report.md results/phase2/report-$P.md
done
```

The dry run of these commands (offline client) computes every hypothesis for each arm.
`results/phase1-scratch` holds only phase 1's Haiku scratch arms (`S-haiku`, `S-haiku-max`), which
set the tiers. Each analysis writes its report to `results/phase2/`, so the loop keeps one copy per arm.

## Not addressed (threats, PROTOCOL.md §8)

- One corpus of 20 npm packages, JavaScript only. 9 of the 12 hard tasks are semver's.
- No scratch arm that tests its own code and retries.
- The routing rule (when to search) is the lever, and no fixed rule settled it: the standards
  rule helped on the main set and not on the 11 held-out tasks. A rule learned from recorded
  outcomes (which tasks a model gets wrong from scratch) is the next step.
