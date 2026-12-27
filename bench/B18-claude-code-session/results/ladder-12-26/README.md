# (b) on the fetch ladder, 12-26: unseeded fixture shave, old build against new

**Missed: spend on fetched tasks 1.15× [0.96, 1.45]** (bar: below 1). The steward recorded it as
missed (00:45 UTC 12-27, #1667). Fetches held level and pass was full on both.

- **Builds:** old = eec7a653 (a fetch wrote the raw lowering); new = 533c782e (main with the fetch
  ladder, #2690: types-unchecked, the emitter's text within 15 s, or `ready: false`; never silent).
  The new build predates #2693 (the passes' time), #2698 (semver under `--strict`) and #2705 (the
  lookup prepares the fetch).
- **Sessions:** B18's large and medium tasks, 3 seeds, the yakcc arm, harness 2, Haiku, one session
  at a time, the build order alternating per task (`run.sh`). Each build serves B18's own fixture
  shave as it shaves it: **no precomputed readable texts**, so every first fetch computes its text.
  This is the path of a user's own shaved packages, not of the pinned starter pack.
- **Scoring** (`score.mjs`, from the files here): a session wrote a module when a fetch answered
  with one (not an error, a timeout, `{"error": …}` or `ready: false`). Spend new/old over the tasks
  where either build wrote; the interval is a bootstrap over tasks (seed 7, 20,000 draws).

| | old | new |
|---|---|---|
| sessions that wrote a fetched module | 20 | 20 |
| pass | 30/30 | 30/30 |
| spend, all 30 | $0.303 | $0.343 |
| median session | 50 s | 72 s |
| fetch answers | 20 wrote | 11 `ready: false`, 12 `emitter`, 4 `readable`, 3 `types-unchecked`, 4 wrote |

**Where the extra goes:**
- **`best-compatible-version`:** 67 s → 328 s per session. Each session got 3 or 4 `ready: false`
  answers in a row, sleeping in Bash between them, then a 3,631-line `types-unchecked`
  `maxSatisfying`.
- **`name-based-uuid` and `spell-suggest`:** the agent spent more turns on the emitter's text.

**Disclosure:** for `sort-iso-timestamps`, `apply-path-updates` and `keep-valid-urls`, the new
build's preflight refused its sessions. Its lookup had run candidates but was undecided on a loaded
machine, so the setup was fine; the fault was the preflight's, fixed in #2707. The new build's nine
sessions for those tasks ran right after the paired pass (23:51–00:02, `fill.sh`) rather than
interleaved. Only `sort-iso-timestamps` is among the fetched tasks, and the new build fetched
nothing on it.

**Files:** `rows.{old,new}.jsonl` are the runner's rows. `yakcc-calls.{old,new}.jsonl` hold every
yakcc tool call of each session with its input and answer, taken from the session transcripts. The
transcripts are not committed, because they carry the operator's session context.

**Next:** one more paired run, the same, after the changes held for the morning of 12-27 (#2701,
the inliner's boundaries, `undoDrift` per edit, the slicer rules) and lane:c's limit of two
`ready: false` answers per root. Its number goes in the release notes.
