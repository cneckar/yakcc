# B3 v2: reuse on real work

Five open-source TypeScript repositories, 25 merged pull requests each. Every task runs in two arms:
- **plain:** a Claude Code session with no yakcc.
- **yakcc:** `yakcc init` plus a shave of the project at the task's parent commit.

Design and decisions: cneckar/yakcc#2089 (DEC-BENCH-B3-V2-001). Model: claude-haiku-5-5, seed 20261216, with no commons send.

**Tools (harness, #2347):** both arms may use `Bash` in full, with Read, Write, Edit, Glob and Grep, so a session can run its code and the project's tests. B3 v2 never had the fault that B18 and B16 had before their harness 2 (12-22): its results are comparable with harness 2's as they stand.

**Bars,** stated before the run:
- **Capture (retired as mis-aimed, #2232, 12-20: for 18 to 19 of 20 new helper functions nothing published does the job; see the last section):** yakcc is kept on at least 30% of the opportunity ("helper") tasks, with the yakcc pass rate no more than 0.05 below plain. Below 10% kept is KILL.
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

## Run 2 (2026-12-18/19): capture misses, no harm misses on cost

Run 2 used the fixed product (#2200, #2201) and the fixed scoring. Each repository had one shave, at the parent commit of its earliest-merged task (`--shave-once`). That was the steward's option (b), and it departs from section 4. The tasks, arms and bars were the same as run 1's. The protocol was posted on #2089 before any session ran.

**Pooled: excalidraw and next-ai-draw-io** (the same pair as run 1)

| Class | Tasks | plain pass | yakcc pass | Δ pass | plain $ | yakcc $ | cost × | kept (Wilson 95%) |
|---|---|---|---|---|---|---|---|---|
| helper | 2 | 1/2 | 1/2 | 0.000 | 0.070 | 0.328 | 4.70 | 0/2 [0.00, 0.66] |
| none | 30 | 17/30 | 15/30 | −0.067 | 2.395 | 2.930 | 1.22 | 0/30 [0.00, 0.11] |
| all | 32 | 18/32 | 16/32 | −0.063 | 2.465 | 3.258 | 1.32 | 0/32 [0.00, 0.11] |

**Beside, not pooled: calcom/cal.diy**

| Class | Tasks | plain pass | yakcc pass | Δ pass | plain $ | yakcc $ | cost × | kept (Wilson 95%) |
|---|---|---|---|---|---|---|---|---|
| none | 13 | 7/13 | 7/13 | 0.000 | 1.300 | 1.332 | 1.02 | 0/13 [0.00, 0.23] |
| all | 13 | 7/13 | 7/13 | 0.000 | 1.300 | 1.332 | 1.02 | 0/13 [0.00, 0.23] |

**Beside, not pooled: reactive-resume/reactive-resume**

| Class | Tasks | plain pass | yakcc pass | Δ pass | plain $ | yakcc $ | cost × | kept (Wilson 95%) |
|---|---|---|---|---|---|---|---|---|
| helper | 1 | 0/1 | 0/1 | 0.000 | 0.910 | 0.958 | 1.05 | 0/1 [0.00, 0.79] |
| none | 22 | 9/22 | 9/22 | 0.000 | 1.401 | 1.679 | 1.20 | 0/22 [0.00, 0.15] |
| all | 23 | 9/23 | 9/23 | 0.000 | 2.310 | 2.637 | 1.14 | 0/23 [0.00, 0.14] |

- **Capture misses.** Kept is 0 in all 68 tasks scored (0/30 none plus 0/2 helper pooled; 0/36 beside). Every helper task scored kept nothing: excalidraw #12883, reactive-resume #4033 and next-ai #1081. airi is not run (the steward's decision, #2089, 12-20): 68 tasks across four repositories already say the same thing in both classes, its shave costs 54 minutes per session, and no result it could give would change that. Its one session (#3796 plain, a FAIL) is not in the tables. Capture stands at 0 of 3, the KILL line.
- **No harm misses on cost.** The bar is a none-class cost of at most 1.05× plain. Run 2's ratios were: excalidraw and next-ai pooled 1.22×, cal.diy 1.02×, and reactive-resume 1.20× (cal.diy is the only repository within the bar). The pooled pass rate is also outside the bar, at −0.067. Run 1's none tasks cost 1.016×, so run 2 cost more on tasks with nothing to reuse. The two runs differ in the product, the shave and the scoring, so this does not say which change caused it.
- **Why kept is still 0.** The helper funnels:

  | Task | Result | yakcc calls | Searches | Recalled | Ran | Passed | Decision |
  |---|---|---|---|---|---|---|---|
  | excalidraw #12883 | pass | 2 | 1 | 5 | 5 | 0 | none (none-passes) |
  | reactive-resume #4033 | FAIL | 2 | 2 | 5, 5 | 2, 2 | 0, 0 | unverified (too few examples), then none (none-passes) |
  | next-ai #1081 | FAIL | 1 | 1 | 5 | 5 | 0 | none (none-passes) |

  The #2200 fix did its job: candidates ran. None passed the task’s examples, so nothing was fetched, settled or kept. Across all 68 yakcc sessions, 59 called yakcc; the only fetches were 4, in cal.diy none tasks, and none was kept. All 4 were cal.diy's own functions (`calcom-monorepo@0.0.0/packages/…`), so as reuse nothing was fetched: since 12-23 a root of a package the project names is `own`, counted as `ownFetched`/`ownKept` and in no reuse rate (the steward's ruling 3, #1667 14:40). Kept was 0 before and after; the cost run's 3 fetches are the same case.
- **Pass flips:**
  - Plain passed and yakcc failed: excalidraw #13020 and #12692, cal.diy #30328, reactive-resume #4020.
  - yakcc passed and plain failed: cal.diy #29857, reactive-resume #4018.

**Scoring: run 2 did not keep its empty-diff promise.**
- Run 1's notes said run 2 "fails a session that changed none". It does not: the report counts empty diffs, but the check does not fail them.
- **cal.diy #30135 shows the hole.** Plain made no change, yet its test command exited 0, although preflight on the same unchanged tree had `embed.test.ts` failing. It was scored a fail only because the weak type check hit an unrelated error. Without that error it would have passed with an empty diff (#2089, comment 7850429376).
- **The weak check.** A tests task stays kind "tests" only if the test output names the pull request's test file. Only excalidraw's output does. cal.diy, reactive-resume and next-ai name a file only when it fails, so their passes were scored by the weak check: the test exit code plus a type check.
- **Setup errors.** A failed `git fetch` was written as a $0 FAIL. Six such reactive-resume rows were moved to `results/run2/setup-errors.jsonl`, and those arms were re-run.
- **Run 3's scoring fixes, landed and not run** (the steward's decision, #2089, 12-20: no run 3 until a product change gives a reason):
  - **An empty change fails at check time.** The check is not run on a tree the session did not change. What yakcc writes under `.yakcc/` during a session is not counted as the session's change. Checked against run 2's rows, this changes no score. Run 2 already failed a row with no change, after the check. Two yakcc sessions changed only yakcc's registry (excalidraw #12837 and cal.diy #30328), and both had failed anyway. The paragraph above is right that the check passed such trees. It is wrong that the rows were scored as passes.
  - **A task's target test files run by path,** with the runner that owns each one: the nearest vitest or jest config, or the test script that calls one, above the file. A file no runner claims, such as a playwright spec, falls back to the test command as before. Each run's runner, directory, files and exit code are kept in the row (`check.byPath`). `--preflight --task <owner/name#N> --out <file>` tries it on unchanged trees: on one task each of excalidraw, reactive-resume, next-ai-draw-io and cal.diy it ran the pull request's own test file, which failed on an assertion each time, as it should before the change (`step5/run3-bypath-check.jsonl`).
  - **A setup error is retried once, then the run stops.** A setup error is a failure before the model starts. Both attempts go to `setup-errors.jsonl` beside the results, never into them, and the process exits 2.

**Run 3: stopped, no result** (#1667, 12-20). Run 3 started for the reuse gate's small-write floor (PR 2223) with the scoring fixes above. It stopped after 3 excalidraw task pairs (#13020, #13013, #13008; both arms failed each one), when cal.diy #30546's install failed twice before the model started (`results/run3/setup-errors.jsonl`, most likely the disk). The floor was reverted the same day on B16's miss, and the steward ruled not to restart the run. Its 6 rows are in `results/run3/` and count toward nothing.

**Where the 1.2× goes** (the steward's order on #1667, 12-20; from run 2's own rows, no new sessions): `node harness/cost-split.cjs`.

**Run notes:**
- Two CLI versions were in play: the hooks reported 0.6.0-alpha.0 and the MCP server 0.7.0-alpha.3.
- cal.diy #30434 hit 2 `invalid_input` errors.
- Two container restarts, at about 19:40 and 22:46, each killed a session mid-arm. Each arm was redone from scratch.
- The 2-hour limit on background jobs killed one job, mid cal.diy #30354. That arm was also redone.
- Jobs stopped cleanly at `--start-by-minutes` several times and were resumed. The harness skips completed rows.
- reactive-resume task trees peaked at about 3.6 GB each, so the run worked close to the disk limit.
- 137 rows (68 tasks × 2 arms, plus the one airi session) and $13.36 in all, plus the 6 set-apart setup-error rows at $0.

```bash
node harness/report.cjs . results/run2/claude-haiku-5-5.jsonl
```

## Why reuse on real work is zero (#2232, 12-20)

**Step 1: a fed commons.** `--corpus` gives a yakcc session run 2's shave of its repository, plus the seed, plus B18's 18-package corpus (3,143 modules). The prompt hook's module index is built over all of it (`<shave>+corpus/`, built once). Run 2's sessions had only the shave and the seed, with the commons off, which is what an outside user has today (#1886). `--repeat <n> --task <owner/name#N>` runs one task n times. Each row now keeps every yakcc tool call's input and answer (`yakccTrace`).

**Step 2: the one real reuse case, with the package fed.** excalidraw #12883 was run 3 times with `--corpus` (`results/step2-12883/`). Its reference, `parseDelimitedText`, matches csv-parse@6.2.1's `parse` behind a 6-line wrapper on 11 of 13 inputs.
- **The bar was ≥ 2 of 3 recalling and running `parse`. The result was 0 of 3: missed.** All three sessions passed, each with one spec search that decided none, and none fetched or kept a module.
- **Recall.** csv-parse has no doc comments, so its entry card says only `parse(data, opts) … about: options record state buf error delimiter …`. One session's search returned csv-parse's internal `normalize_options`. The others returned the project's own parser and the seed's text functions.
- **Call shape.** The sessions specced `(text, delimiter)`, and `parse` takes `(data, {delimiter, relax_quotes, …})`. The binding search fixes literals read from the root's source. It cannot move an argument into an options field.
- An untraced first try (`results/step2-12883-untraced/`) is not counted.

**Step 3: supply on held-out work** (`supply/`). 20 helper functions were picked by the classifier's rule from the PRs older than the 25 per repository. The list was committed (2dddbc81) before any lookup. Each was looked up by running the reference and the candidate on the same inputs, with wrappers of 15 lines or fewer (`supply/lookup/`).
- **The bar was ≥ 5 of 20. The result was 2 of 20: missed.** 0 are in the corpus. 2 are in npm packages the corpus lacks:
  - `midpoint`: fractional-indexing, 25/25. Excalidraw vendors it.
  - `isPrivateUrl`: ipaddr.js, 39/39, with a wrapper that keeps the app's hostname rules. Without it the count is 1/20.
- 18 are project-specific: components and hooks, prompt text, app policy, DOM layout. cal.diy produced no helper in 127 classified PRs.
- **So the claim changes** (the steward's rule on #2232): for the helpers sessions write in these repositories, there is almost never something to reuse. The none-class cost is mostly the search for something that does not exist. Nothing more is built for supply.
