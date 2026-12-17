# B3 v2: reuse on real work

Five open-source TypeScript repositories, 25 merged pull requests each. Every task runs in two arms:
- **plain:** a Claude Code session with no yakcc.
- **yakcc:** `yakcc init` plus a shave of the project at the task's parent commit.

Design and decisions: cneckar/yakcc#2089 (DEC-BENCH-B3-V2-001). Model: claude-haiku-5-5, seed 20261216, with no commons send.

**Bars,** stated before the run:
- **Capture:** yakcc is kept on at least 30% of the opportunity ("helper") tasks, with the yakcc pass rate no more than 0.05 below plain. Below 10% kept is KILL.
- **No harm:** on the "none" tasks, yakcc cost is at most 1.05× plain, and the pass rate is within 0.05 of plain.
- All rates carry Wilson 95% intervals.

To reproduce a table:

```bash
node harness/report.cjs . results/run1/claude-haiku-5-5.jsonl
```

## Run 1 (2026-12-16/17): stopped, reported as it stands

The steward stopped the run on 12-17 (#2089, comment 7824200416). Run 1 is what was complete: excalidraw and next-ai-draw-io, 50 tasks × 2 arms, 100 sessions, on the product as it was.

| Class | Tasks | plain pass | yakcc pass | Δ pass | plain $ | yakcc $ | cost × | kept (Wilson 95%) |
|---|---|---|---|---|---|---|---|---|
| helper | 5 | 4/5 | 4/5 | 0.000 | 0.543 | 0.360 | 0.66 | 0/5 [0.00, 0.43] |
| none | 45 | 31/45 | 30/45 | −0.022 | 3.761 | 3.820 | 1.016 | 0/45 |
| all | 50 | 35/50 | 34/50 | −0.020 | 4.304 | 4.180 | 0.97 | 0/50 |

- **Capture misses** with 0 of 5 kept. The interval cannot settle KILL either way.
- **No harm holds** on the none tasks: 1.016× cost and −0.022 pass rate.
- **Why kept is 0.** Every opportunity session searched once and kept nothing.
  - In four, no shown candidate had run and passed, and the could-not-run candidates were listed first (#2200).
  - In next-ai #1053, all 8 candidates passed, the search called it ambiguous, and the agent dropped it (#2201).
- **Scoring gap.** next-ai #1077 plain and #1082 yakcc passed with no tracked file changed. Run 1 recorded `git diff --stat`, which does not count new files, so whether they wrote nothing is not known. Both were scored by the weak check (the repo's test command and type check), as were 56 of the 120 rows. Run 2 counts every changed file, new ones included, fails a session that changed none, and first drops every task whose check passes on the unchanged parent tree (`--preflight`).

**Beside run 1, not pooled:**
- airi: 1 task.
- reactive-resume: 9 tasks. The none tasks cost 2.09× plain, most of it from #4020.
- cal.diy: none.
- 120 rows in all, $12.25.

**Run notes:**
- The 2-hour limit on background jobs killed three sessions; each was re-run.
- Early restarts lost no sessions.
- A container restart lost one session, which was re-run.
- Sessions left stray files in the run directory, outside every task tree.
- The yakcc arm's diff includes the CLAUDE.md that init writes.

## Run 2

Not yet run. It will use the fixed product (#2200, #2201) and the fixed scoring, with one shave per repository at the parent commit of its earliest-merged task (`--shave-once`), the steward's option (b) and a departure from section 4. The protocol will be posted on #2089 before any session runs, and its results reported here, beside run 1.
