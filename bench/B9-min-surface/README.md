# B9 — Attack-Surface & Shape-Escape Benchmark

**Decision:** [DEC-BENCH-B9-B2-DESIGN-001](../../docs/decisions/DEC-BENCH-B9-B2-DESIGN-001.md) (2026-12-12)
**Issues:** [#446](https://github.com/cneckar/yakcc/issues/446), [#1998](https://github.com/cneckar/yakcc/issues/1998)

## What B9 measures

B9 tests whether yakcc's emitted code on six narrow input-parsing tasks refuses adversarial inputs without shape escapes, introduces no extra host capabilities, and stays byte-equivalent on valid inputs.

Per **DEC-BENCH-B9-B2-DESIGN-001**, B9's original Axis 1 pass bars (`≥ 90%` reachable-function reduction, `≥ 75%` LOC reduction) are **retired**: on these six single-file tasks, Arm B already has 1 reachable function, so no valid implementation can reduce function count by 90%. Transitive reachable-function reduction is carried by **B10** (`bench/B10-import-replacement`). Axis 1 (`reachable_functions`, `loc`, `bytes`, `transitive_imports`) remains recorded as informational telemetry.

## Axes and active bars

| Axis | Measurement | Active bar |
|------|-------------|------------|
| 1 (Informational) | LOC, bytes, transitive imports, reachable functions (`ts-morph`) | **Retired** (`DEC-BENCH-B9-B2-DESIGN-001`; telemetry only) |
| 2 (Active) | Adversarial refusal across applicable attack classes (`REFUSED-EARLY`, `shape_escapes`) | **0 shape escapes** (correctness floor); `≥ 95%` `REFUSED-EARLY` (directional target) |
| 3 (Active) | Byte-identical output on `≥ 20` fast-check-derived valid inputs | **100% equivalence** (correctness floor) |
| Capabilities (Active) | `primitiveReport` on Node's base set (`shave-emit.mjs`) | **No unexpected host capability** in Arm A absent from Arm B |
| 4 | Known-CVE replay | Covered by B10 (`bench/B10-import-replacement`) |

## Arms

- **Arm A (`--arm-a` from `harness/session-arm-a.mjs` or `harness/shave-emit.mjs`):** `session-arm-a.mjs` runs headless Claude Code in a freshly initialized seeded project (`#1998`), and `shave-emit.mjs --registry <path>` searches a catalog via `yakcc query --roots` before falling back to shaving and emitting Arm B (`source: "catalog" | "shave-arm-b"` + `primitiveReport` capabilities). Without `--arm-a`, `run.mjs` runs the legacy hand-written granularity fixtures in `tasks/` (kept for harness testing only, not a pipeline measurement).
- **Arm B:** LLM baseline (`claude-sonnet-4-6`, locked prompt `DEC-V0-MIN-SURFACE-003`; dry-run uses committed fixtures under `fixtures/`).

## Latest pipeline measurement (`results-linux-2026-12-05-shave-emit.json`)

Committed dry-run measurement before the catalog seed (`source: "shave-arm-b"` on all 6 tasks):

| Task | Shape escapes A / B | REFUSED-EARLY A / B | Capabilities A / B | [Info] Reachable fns A / B | [Info] Bytes A / B |
|---|---:|---:|---|---:|---:|
| `parse-int-list` | **1 / 1** | 98.6% / 98.6% | none / none | 1 / 1 | 3,715 / 1,370 |
| `parse-coord-pair` | 0 / 0 | 100% / 100% | none / none | 1 / 1 | 2,318 / 1,024 |
| `csv-row-narrow` | 0 / 0 | 100% / 100% | none / none | 1 / 1 | 1,197 / 687 |
| `kebab-to-camel` | 0 / 0 | 100% / 100% | none / none | 1 / 1 | 1,848 / 713 |
| `digits-to-sum` | 0 / 0 | 100% / 100% | none / none | 1 / 1 | 1,000 / 435 |
| `even-only-filter` | 0 / 0 | 100% / 100% | none / none | 1 / 1 | 1,023 / 481 |

**Active bar result: miss on `parse-int-list` (1 shape escape).** Because no catalog root was found, shave-and-emit reproduced Arm B's `JSON.parse` escape verbatim. Closing that escape requires finding a tighter catalog atom (tracked in `#1998`).

## How to run

### Pipeline Arm A (`shave-emit.mjs` → `run.mjs`)

```bash
# Search a freshly initialized project's registry first, else shave & emit Arm B:
node bench/B9-min-surface/harness/shave-emit.mjs --registry /path/to/.yakcc/registry.sqlite --out /tmp/b9
node bench/B9-min-surface/harness/run.mjs --dry-run --arm-a=/tmp/b9
```

### Dry-run and tests (offline)

```bash
pnpm bench:min-surface:dry
node --test bench/B9-min-surface/test/*.test.mjs
```

### Live Arm B run (requires `ANTHROPIC_API_KEY`)

```bash
ANTHROPIC_API_KEY=<key> node bench/B9-min-surface/harness/run.mjs --arm-a=/tmp/b9
```

Arm A (`shave-emit.mjs`) runs with `YAKCC_AIRGAP=1`. Live Arm B calls the Anthropic API by design.

## Locked decisions

| ID | Title | Location |
|----|-------|----------|
| `DEC-BENCH-B9-B2-DESIGN-001` | Retire Axis 1 fn/LOC bars; keep shape escapes, refusal, equivalence and capabilities | `docs/decisions/DEC-BENCH-B9-B2-DESIGN-001.md` |
| `DEC-BENCH-B9-SHAVE-EMIT-001` | Pipeline Arm A (catalog search then shave-and-emit fallback) | `harness/shave-emit.mjs` |
| `DEC-V0-MIN-SURFACE-001` | `REFUSED-EARLY` and `shape_escapes` classifier | `harness/measure-axis2.mjs` |
| `DEC-V0-MIN-SURFACE-002` | Reachability telemetry via `ts-morph` | `harness/measure-axis1.mjs` |
| `DEC-V0-MIN-SURFACE-003` | Arm B prompt (verbatim + sha256) | `harness/llm-baseline.mjs` |
