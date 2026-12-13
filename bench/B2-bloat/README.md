# B2-bloat: Transitive Dependency Weight & End-to-End `ajv` Benchmark

**Decision:** [DEC-BENCH-B9-B2-DESIGN-001](../../docs/decisions/DEC-BENCH-B9-B2-DESIGN-001.md) (2026-12-12)
**Issues:** [#186](https://github.com/cneckar/yakcc/issues/186), [#2002](https://github.com/cneckar/yakcc/issues/2002)

## Current status

Per **DEC-BENCH-B9-B2-DESIGN-001**, B2's `≥ 90%` raw/gzip bundle-size reduction bar is **held pending the owner's decision on B10 (`#1997`)**. Re-emitting `ajv`'s own `Ajv2020` class in lifted SSA form against `Ajv2020` bundled directly cannot shrink the bundle by 90% (`Ajv2020` reaches 863 of 867 source functions).

End-to-end pipeline correctness in `harness/shave-emit.mjs` passes all 156 JSON Schema 2020-12 cases with zero closure holes and reports **correctness** separately from **size telemetry** (`size_bar_status: "held-pending-b10-1997"`).

## Arm A from shave and emit (`2026-12-12`, format 6)

`harness/shave-emit.mjs` (`#1659`, `#2002`, `DEC-BENCH-B2-SHAVE-EMIT-001`) runs these steps:

1. Stages `ajv`'s `dist/2020.js` closure and its transitive runtime dependencies (`fast-deep-equal`, `fast-uri`, `json-schema-traverse`, `require-from-string`) under `node_modules` beside it so cross-package `require`s link.
2. Shaves all packages into a fresh registry (`--offline`, `YAKCC_AIRGAP=1`; optional `--split` for `YAKCC_SPLIT_MODULES=1`).
3. Emits `Ajv2020` to TypeScript (`yakcc emit <root> --target ts`), bundles with esbuild identically to Arm B, and runs the 156 JSON Schema 2020-12 cases.

Committed results: `results-linux-2026-12-12-shave-emit.json` and `results-linux-2026-12-12-shave-emit-split.json` (linux-x64, Node 22.23.5, `ajv` 8.20.0, format 6):

| Arm | Bundle | Gzip | Cases |
|---|---:|---:|---:|
| A: `ajv` shaved and emitted | 237,718 | 80,242 | **156 / 156** |
| A, modules split (`--split`) | 216,252 | 70,359 | **156 / 156** |
| B: `ajv`'s `Ajv2020`, bundled | 127,705 | 38,382 | **156 / 156** |

- **Correctness:** passes (`156/156`, 0 refused, 0 holes; all 74 `ajv` modules, 9 JSON files, and 17 dependency modules stored).
- **Size telemetry (bar held pending `#1997`):** Arm A is **1.86×** Arm B (1.69× split), **2.09×** gzipped (1.83× split). `Ajv2020`'s constructor reaches 863 of 867 functions, and the lifted SSA form plus `try` closures and module wrappers accounts for the size increase.

## How to run

```bash
pnpm --dir bench/B2-bloat install
node bench/B2-bloat/harness/shave-emit.mjs --out /tmp/b2
node bench/B2-bloat/harness/shave-emit.mjs --split --out /tmp/b2-split

# Unit tests and legacy dry-run (offline):
node --test bench/B2-bloat/test/*.test.mjs
pnpm bench:bloat:dry
```

## Earlier audit findings

- **Cross-package deduplication (`results-cross-package-dedup-2026-11-28.txt`):** across 19 corpus packages (2,027 graphs, 19.8 MB), exact graph identity shared 4 graphs (4.5 KB, **0.02%**). Content addressing does not cut bloat via cross-package deduplication.
- **Statement-level shaking:** on ESM, atoms match statement-level tree-shaking; on CommonJS, where bundlers keep whole modules, ESM ÷ CommonJS ratios on `uuid` range from 0.50 to 0.95.
- **Legacy `harness/run.mjs` (`results-2026-05-18.json`):** compared a hand-written 910-line validator (`examples/json-schema-validator/src/validator.ts`, 90.3% smaller than `ajv`, 156/156 cases) rather than shaved/emitted registry atoms. Kept as a reference script only; not a pipeline measurement.

## File layout

```
bench/B2-bloat/
  package.json            bench-local deps (esbuild, ajv)
  README.md               this file
  harness/
    shave-emit.mjs        pipeline-true harness (stages deps, shaves, emits, runs 156 cases)
    run.mjs               legacy hand-written validator comparator
    cross-package-dedup.ts
  test/
    shave-emit.test.mjs   unit tests for dep discovery, closure walk, and result evaluation
  fixtures/
    test-cases.json       156 JSON Schema 2020-12 cases across 45 groups
```
