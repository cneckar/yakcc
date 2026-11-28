# B16 phase 2: proposal for approval

**The ask:** run Sonnet 5.5, Opus 5.5 and Fable 5.2 from scratch on the 12 tasks Haiku cannot
reliably write, 5 seeds each, plus fresh Haiku reuse arms on all 42 tasks with the phase 2
index. Estimated **$62**, hard cap **$80**. It decides H1 (parity) and H2 (cost), the claims
the project rests on.

## What the iterations since phase 1b found (each under $2, $6.05 in all)

| Run | Cost | What it showed |
|---|---|---|
| phase 1b | $0.82 | Phase 1's hard non-semver tasks were spec errors |
| screen-1 to screen-5 | $0.84 | Specs that restate an algorithm make tasks easy. Brief specs (the standard named, only the module's choices stated) found 6 more hard tasks |
| phase 1c | $0.53 | Reuse solves the new semver tasks. On national IDs Haiku won't search |
| phase 1d, 1e, 1f | $1.00 | Forced to search, Haiku still declined `isTaxID`: its card showed another function's comment, and nothing on it named the countries it covers |
| index work (descriptions) | $0.40 | Measured on the 437 recorded needs (`harness/discovery-replay.mjs`), top-5 discovery went from 0.931 to 0.959 (PROTOCOL.md §3) |
| phase 1g (v5 index) | $0.99 | Forced search with the new index: **every hard task 5 of 5** |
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

| Arm | pass@1 | $ per correct |
|---|---|---|
| Haiku from scratch | 0.743 | $0.0057 |
| routed reuse | 0.924 | $0.0016 |
| forced search | 0.995 | $0.0032 |

**The trade-off:**
- **Routed reuse** passes H3 (no harm on easy tasks, cost 0.91× of scratch), but on the national
  IDs it judges the task small and writes it, wrongly.
- **Forced search** passes every hard task, but costs 2.3× of scratch on easy tasks, so it fails
  H3's 1.5× bar. That is still under a cent a task.

## Design

1. **Frontier arms only on the 12 tasks below 0.8.** H1, H2, H4 and "tasks solved only by
   reuse" use only these; H3 needs no frontier arm. This costs a third as much as running all 42.
2. **The reuse arms rerun afresh** (`R-haiku`, `F-haiku`, `A-haiku`, `O-haiku`) on all 42 tasks
   with the v5 index, so the hypotheses are not tested on the attempts that shaped the design.
3. **Two analyses of the same rows, both reported in full:**
   - `R-haiku`, the preregistered primary;
   - `F-haiku` (`B16_PRIMARY=F-haiku`).

   Neither is picked after the fact. Forced search was added on Haiku data, before any frontier
   data.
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
| R-, F-, A-, O-haiku (fresh) | 42 × 5 each | about $0.002–0.004 | $1.5 |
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
  --arms R-haiku,F-haiku,A-haiku,O-haiku --seeds 5 --max-dollars 2
node harness/run.mjs --client anthropic --run phase2 --arms S-sonnet,S-opus,S-fable \
  --tasks $H --seeds 5 --max-dollars 78
node harness/analyze.mjs --run phase2 --run phase1-scratch
B16_PRIMARY=F-haiku node harness/analyze.mjs --run phase2 --run phase1-scratch
```

`results/phase1-scratch` holds only phase 1's Haiku scratch arms (`S-haiku`, `S-haiku-max`), which
set the tiers. The two analyses write the same report files, so copy the first before running
the second.

## Not addressed (threats, PROTOCOL.md §8)

- One corpus of 20 npm packages, JavaScript only. 9 of the 12 hard tasks are semver's.
- No scratch arm that tests its own code and retries.
- The routing rule (when to search) is the open lever: routed reuse is cheap but misjudges
  national IDs, while forced search is right but pays on easy tasks. A rule between them, for
  example "search for anything a standard defines", is the next experiment, not part of this
  run.
