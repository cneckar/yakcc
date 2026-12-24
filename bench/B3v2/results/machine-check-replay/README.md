# Machine-dependence check: replay (#2346, 12-24)

Every distinct `yakcc_lookup` input recorded by B18 (the `nr*`/`abc2*` rows) and by B16's sessions
on 12-24 (from their transcripts) was run against B18's registry with `YAKCC_MACHINE_CHECK=off` and
on, alternately, at the sessions' 3.5 s budget, in three processes.

- `mdreplay.mjs <dist> K/N`: shard K of N; writes `replay.K.jsonl`, with rows
  `{i, src, sw, n, kind, reuse, ms, head, caveat, machine, reads}`.
- `score.mjs`: compares the pairs; the output is `score.txt`.
- `one.mjs`: the spell-suggest input, B18 index 176, run under both switches without the budget.
- `rep.mjs <dist> <indices> <reps> [budgetMs]`: repeats chosen inputs; the output is `rep.jsonl`.
  It holds the three timing cases' repeats and indices 0–2. It reads only transcripts written
  before the replay started, so the indices match.

The result and the table are in DEC-V3-DISCOVERY-D4-001, section "A module whose output depends on
the machine is not a reuse".
