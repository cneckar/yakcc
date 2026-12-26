# DEC-FIELD-SPEND-REPORT-001: the field's one number is total spend with yakcc over total spend without

**Status:** accepted. **Issues:** #2457, #2035. **Code:** `packages/contracts/src/field-report.ts`,
`scripts/field-spend-report.mjs`.

## Decision

The report over public use states one ratio: the dollars of all sessions yakcc ran in, divided by
their count, over the dollars of all holdout sessions, divided by theirs. Below 1, yakcc saves.

1. **Totals, not rates.** Dollars are summed over every session of a side before dividing. A
   per-task or per-size ratio is never averaged. A project's bill is its total: a large task that
   costs half outweighs a thousand small ones that cost a third more, and an average of the three
   rates says the opposite.
2. **The two sides are yakcc and the holdout.** About one session in ten runs with yakcc silent
   (`HOLDOUT_SHARE`), chosen by a hash of the session id, so both sides see the same projects and
   the same mix of work. Every other arm counts as yakcc.
3. **One price path.** A session's dollars come from `sessionDollars` over its `session.end`: the
   collector's price table, cache reads and writes at their rates, the long-context rate where a
   model has one. A benchmark's rows go through the same function, so a lab figure and a field
   figure are comparable.
4. **The interval is over projects** when every priced session names one (`context.project`),
   since sessions of one project are not independent; otherwise over sessions. It is a 95%
   bootstrap of the same ratio.
5. **A session counts once,** by its last `session.end`.
6. **Nothing is priced by guess.** A session with no usage, or a model the table does not list, is
   counted on its side, reported as uncovered, and left out of the ratio. A long request from a
   model with no long-context rate is priced at the base rate and counted, so the report says how
   much of the spend is a floor.
7. **Slices use their own sessions.** The ratio per model, CLI version and rules revision is taken
   from the sessions of both sides in that slice. A slice with one side empty has no ratio.
8. **The client's own total sits beside the collector's dollars** on the sessions that state one,
   so a stale price table or a charge the tokens do not show is visible.

## What it does not say

- It does not say why. Reuse (sessions that kept a fetched module) is reported beside the ratio,
  not used to explain it.
- It is not a measure of quality. Tests passing, defects and review outcomes are not in a
  `session.end`.
- With few holdout sessions the interval is wide. The report prints it and draws no conclusion.
