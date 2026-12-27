# (i) on the fetch ladder, 12-27: unseeded fixture shave, old build against new

**Missed: spend on fetched tasks 1.10× [1.01, 1.21]** (bar: below 1). On 12-26 it was 1.15× [0.96, 1.45]. Pass was full on both builds, and no fetch was refused or timed out.

- **Builds:**
  - old = eec7a653, where a fetch wrote the raw lowering;
  - new = main at 956850df, with the fetch ladder (#2690), the lift-back fix (#2701), the readable worker's cap and the index refresh (#2720), the inliner's boundaries (#2730) and `undoDrift` per edit (#2733).
  - The steward ruled at 06:45 UTC 12-27 (#1667) that this runs on whole-module shaves, which is what a user has. The split default was withdrawn.
- **Sessions:** as ladder-12-26. B18's large and medium tasks, 3 seeds, the yakcc arm, harness 2, Haiku, one session at a time, the build order alternating per task (`run.sh`).
  - Each build serves B18's own fixture shave as it shaves it, with **no precomputed readable texts**. That is the path of a user's own shaved packages, not of the pinned starter pack.
  - The new fixture shave: 18 packages, 3,246 roots, every module stored whole. zod took 412 s.
  - `run.sh` shaves one package at a time and records each, so a worker restart cannot leave a partial registry. The packages, their order and `hook-prompt --build` are the same as `--build-registry`'s.
  - The sessions ran 09:34–10:39 UTC with no restart.
- **Scoring** (`score.mjs`, as 12-26's): a session wrote a module when a fetch answered with one (not an error, a timeout, `{"error": …}` or `ready: false`). Spend new/old is taken over the tasks where either build wrote. The interval is a bootstrap over tasks (seed 7, 20,000 draws).

| | old | new |
|---|---|---|
| sessions that wrote a fetched module | 22 | 20 |
| pass | 30/30 | 30/30 |
| spend, all 30 | $0.318 | $0.335 |
| median session | 46 s | 60 s |
| fetch answers | 23 wrote | 16 `readable`, 3 `emitter`, 3 `ready: false`, 4 wrote |

**Where the extra goes:**
- **`best-compatible-version`:** 44 s → 148 s a session. Each session got one `ready: false`, with a retry after about 75 s (on 12-26 it was three or four in a row). Then came a readable `maxSatisfying` or `satisfies` of about 3,620 lines.
- **`range-within-range`:** 44 s → 69 s. `subset` came as 4,595 lines of the emitter's text in all three sessions.
- **`name-based-uuid`:** 45 s → 67 s, $0.033 → $0.044. Two of the three sessions fetched twice.
- **Elsewhere, the new build was level or cheaper:** `md5-hex`, `apply-path-updates`, `spell-suggest`, `canonical-emails`.

**Against 12-26:**
- The readable text is now most of what a fetch writes: 16 of 26 answers, against 4 of 34.
- `ready: false` fell from 11 answers to 3.
- What is left is the first fetch's wait on a large root and the size of a whole-module text (semver's ranges at 3,600–4,600 lines). Both are stated limits in the release notes.

**Files:**
- `rows.{old,new}.jsonl` are the runner's rows.
- `yakcc-calls.{old,new}.jsonl` hold every yakcc tool call of each session, with its input and answer, taken from the session transcripts by `extract.cjs`.
- The transcripts are not committed, because they carry the operator's session context.
