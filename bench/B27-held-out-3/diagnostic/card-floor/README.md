# A floor on the prompt cards' strength: measured, then stopped (#2347)

Steward ruling 12-25 10:40, step 1: on rows we already have, would a floor on the strongest card's score spare sessions where there is nothing to reuse without losing reuses? It would not. The ruling of 11:40 stopped the idea, and no floor is built. The summary and table are in `docs/BENCHMARKS.md`, under "Stated, not engineered".

## Files

- **`cards.mjs`:** for every task prompt, as B18's `session.mjs` gives it, replays the prompt hook's search (`searchModules`, k = 3) over a run's module index. For each card it records the dense similarity and the raw BM25. Run it with `YAKCC_AIRGAP=1`, on built packages.
- **`*.cards.json`:** its output.
  - `set2`: B26's index.
  - `set3`: B27's.
  - `b18`: B18's `.cache` index.
  - `b16`: `module-index-min150-v5`, over the 11 tasks in `phase9h-ctl`, through `b16tasks.mjs`.
- **`curve.mjs`:** joins sets 2 and 3 and B18's `nr{a,b,c}ctl` rows to the cards, and prints the curve.
  - A session is spared when its task's strongest card is at or below the threshold.
  - A reuse (a fit-task session that fetched and passed) is lost when its task's strongest card is at or below the threshold.

The project-logic side is read from `bench/B3v2/hook-scores/b3v2-seed.jsonl` (#2232 order 3). It is a lower bound: the repository shaves are deleted.
