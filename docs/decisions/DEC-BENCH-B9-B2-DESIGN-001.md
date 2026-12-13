# DEC-BENCH-B9-B2-DESIGN-001: B9 retires function-count bar; B2 size bar held pending B10 (#1997)

**Status:** Accepted. Decided by the owner on 2026-12-12.
**Issues:** https://github.com/cneckar/yakcc/issues/1998 (B9), https://github.com/cneckar/yakcc/issues/2002 (B2), https://github.com/cneckar/yakcc/issues/1997 (B10 analysis), https://github.com/cneckar/yakcc/issues/1667
**Amends:** `DEC-BENCH-B9-SLICE1-001` (B9 Axis 1 targets), `DEC-BENCH-B2-001` (B2 size bar)
**Code:** `bench/B9-min-surface/harness/verdict.mjs`, `bench/B9-min-surface/harness/run.mjs`, `bench/B9-min-surface/harness/shave-emit.mjs`, `bench/B9-min-surface/corpus-spec.json`, `bench/B2-bloat/harness/shave-emit.mjs`, `bench/B2-bloat/harness/run.mjs`

---

## Decision

### 1. B9 (`bench/B9-min-surface`)

- **Retire the Axis 1 size pass bars** (`≥ 90%` reachable-function reduction and `≥ 75%` LOC reduction). Axis 1 (`reachable_functions`, `loc`, `bytes`, `transitive_imports`) remains recorded as informational telemetry, not a pass/fail gate or warning.
- **Keep and enforce the behavioral and capability attack-surface bars:**
  - **Shape escapes:** `0` across applicable attack classes (correctness floor).
  - **Adversarial refusal:** `REFUSED-EARLY ≥ 95%` across applicable attack classes (directional target).
  - **In-shape equivalence:** `100%` byte-equivalence on `≥ 20` valid inputs (correctness floor).
  - **Host capabilities:** `primitiveReport` on Node's base set must not introduce any host capability in Arm A that is absent from Arm B (correctness floor when `shave-emit` capability data is present).
- **Real discovery seam in `shave-emit.mjs`:** when a registry is provided (`--registry <path>`), `shave-emit.mjs` searches its root catalog (`yakcc query --roots`) before falling back to shaving Arm B, recording whether each task came from `catalog` or `shave-arm-b`.
- Transitive dependency and reachable-function reduction is carried by **B10** (`bench/B10-import-replacement`).

### 2. B2 (`bench/B2-bloat`)

- **Hold the `≥ 90%` raw and gzip bundle-size reduction bar pending the B10 task-by-task analysis (`#1997`).** Do not treat a shave-and-emit rerun of `ajv` against `ajv` as a size-bar failure or silently weaken the bar; mark `size_bar_status: "held-pending-b10-1997"` until `#1997` informs whether B2 is retired in favor of B10 or redesigned around a different comparator.
- **Keep end-to-end `ajv` pipeline correctness active (`#2002`):** `bench/B2-bloat/harness/shave-emit.mjs` stages `ajv` together with its transitive runtime dependencies (`fast-deep-equal`, `fast-uri`, `json-schema-traverse`), shaves and emits `Ajv2020`, runs the 156 JSON Schema 2020-12 cases, and reports correctness (`holes === 0`, `156/156` cases) separately from bundle-size telemetry.

---

## Why

- **B9's function-count bar is unreachable on its own corpus.** In `bench/B9-min-surface/results-linux-2026-12-05-shave-emit.json`, Arm B has **1 reachable function** on all six tasks (`parse-int-list`, `parse-coord-pair`, `csv-row-narrow`, `kebab-to-camel`, `digits-to-sum`, `even-only-filter`). Any valid TypeScript export has at least 1 function, so a `≥ 90%` reduction (`≤ 0.1` functions) cannot be met by any implementation. Re-emitting the same function in SSA form also expands bytes (1.7–2.7×) while preserving behavior exactly.
- **B9's shape-escape and capability columns still measure a real property.** On `parse-int-list`, Arm B uses `JSON.parse` and exhibits 1 shape escape. When a catalog supplies a tighter atom, B9's Axis 2 (`shape_escapes`, `REFUSED-EARLY`) and `primitiveReport` detect the surface improvement directly without conflating it with function count.
- **B2's size bar cannot be met by re-emitting `Ajv2020` against itself.** In `bench/B2-bloat/results-linux-2026-12-12-shave-emit.json` (`#2002`), shaving and emitting `Ajv2020` with its dependencies passes all 156 cases with zero holes, at **237,718 bytes (1.86× Arm B)** whole and **216,252 bytes (1.69× Arm B)** split, because `Ajv2020` reaches 863 of 867 source functions. Similarly, `#1997` showed B10 reaches at most 8 of 15 even at the executed-functions floor. B2's size bar stays held pending the owner's decision on B10.

---

## Consequences

- Committed benchmark result files (`results-*.json`, `results-cross-package-dedup-*.txt`) remain untouched.
- B9's verdict logic (`bench/B9-min-surface/harness/verdict.mjs`) is unit-tested in `bench/B9-min-surface/test/verdict.test.mjs`.
- B2's dependency staging and result classification (`bench/B2-bloat/harness/shave-emit.mjs`) are unit-tested in `bench/B2-bloat/test/shave-emit.test.mjs`.
- `docs/BENCHMARKS.md` and `docs/ROADMAP.md` reflect B9's retired function-count bar (keeping shape escapes) and B2's held size bar pending `#1997`.
