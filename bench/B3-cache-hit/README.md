# B3: registry hits on this repository's own work (#1666, item 3)

[PROTOCOL.md](PROTOCOL.md) is the procedure. This run follows it with agent sessions as the engineers. #1666 calls for this: "the lanes are agents; their sessions can be instrumented".

## What was fixed before any session

1. **The registry** is the nightly snapshot `bootstrap-registry-2026-12-04-47282654705`. It is this repository shaved at commit `466a71c8`, and its sha256 is checked before use. It is what a developer of this repository had on 2026-12-04.
2. **The tasks** (`tasks.json`, from `harness/select.mjs`) come from this repository's work after the snapshot, in merge order, so no task's own code is in the registry. A commit on main's first-parent line is a task when it meets all of these:
   - it changes 1 to 10 non-test `.ts` source files under `packages/`;
   - its subject's first `#N` has a body.

   Each `#N` gives one task, at its first commit, and the first 36 such commits are taken. The task text is `#N`'s title and body. **Source:**
   - 7 tasks come from an issue, which is what the developer had.
   - 29 come from the pull request itself, which had no issue behind it. A pull request's body was written after the change and may say more about how it was done.

   The report splits by source.
3. **The categories** (`tasks.csv`, from `harness/classify.mjs`) were set by a classifier that is not the sprinter: a separate headless Haiku call per task, given PROTOCOL.md §6 and the task text only. It found 2 boilerplate, 22 glue and 12 novel-logic tasks. Nothing is reclassified (clause 3).

## Arms

Both arms use the same model (Haiku 5.5) and the same request: the task text, then "Make this change in this repository. You cannot run commands, builds or tests: read the code and edit the files." Each session starts from a checkout of the task's parent commit.

| Arm | Project |
|---|---|
| `b3-on` | After `yakcc init --airgapped --no-seed --ide claude-code`, over the snapshot registry. |
| `b3-off` | No yakcc. |

The session settings are B18's:
- the project's settings only;
- tools Read, Write, Edit, Glob, Grep and yakcc's MCP tools;
- `--max-turns 30`, one session per task.

`yakcc bench b3 task-begin` / `task-end` bracket each task. Each arm has its own telemetry directory, and within an arm sessions run one at a time, so task windows never overlap.

## Bars (PROTOCOL.md §4.3, unchanged)

| Category | Bar |
|---|---|
| Boilerplate | hit rate ≥ 60% |
| Glue | hit rate ≥ 30% |
| Novel logic | hit rate ≥ 10% |
| KILL | boilerplate < 30% is RED whatever else holds |

The hit rate is the harness's own: `registry-hit` events over the hook's events in the task's window. A `registry-hit` means the edit hook's top candidate was within its distance threshold, not that the candidate was used. The report therefore also gives the narrow count, edits the hook actually substituted, and the dollars and turns of each arm (the token-spend delta of §5).

## Deviations from PROTOCOL.md

- **Agents, not an engineer over 3 days.** Each arm is 36 headless sessions.
- **Two boilerplate tasks.** The independent classifier found little boilerplate in this repository's work. The boilerplate bar is reported on that n and is not evidence either way.
- **No module cards.** The snapshot predates the module index, so the prompt hook shows no module cards (it indexes 0 modules). A developer on that registry had none either.
- **The workspace build is `yakcc`**, through a shim, as in B18.

## Running it

```sh
node harness/select.mjs          # once: tasks.json
node harness/classify.mjs        # once: tasks.csv
node harness/run.mjs --prepare --snapshot <the release's yakcc.registry.sqlite, decompressed>
node harness/run.mjs --max-dollars 40
node harness/analyze.mjs --telemetry /tmp/yakcc-b3/telemetry-run1   # each arm's `yakcc bench b3 report`, plus the rows' totals
```

## Results

Run 1, 2026-12-11, Haiku 5.5, 36 tasks in each arm:
- rows: `results/claude-haiku-5-5.jsonl`;
- report: `results/claude-haiku-5-5.analysis.json`;
- hook telemetry: `/tmp/yakcc-b3/telemetry-run1`, not committed.

All 72 sessions ended, with no marker errors and no orphaned events. Total cost was $2.71.

**Verdict: RED.** Every bar fails, and the KILL criterion is met.

| Category | n | Hit rate (`b3-on`) | Bar | |
|---|---|---|---|---|
| Boilerplate | 2 | 0.0% | ≥ 60% | fail; **KILL** (< 30%) |
| Glue | 22 | 0.0% | ≥ 30% | fail |
| Novel logic | 12 | 0.0% | ≥ 10% | fail |

The KILL rests on two boilerplate tasks (see Deviations). It is still the rule's outcome: glue and novel logic, 34 tasks, have no hits either.

### What the hook saw

- **Hook events:** the 36 `b3-on` sessions made 226 edit-hook events. 0 were `registry-hit` and 0 edits were substituted.
- **201 events (89%) were `intent-too-broad`.** Layer 1 found no declared function in the edit, and the edit text was over 20 words. This is how this repository's work looks: it changes code that already exists rather than writing new standalone functions. For those edits the hook does no lookup at all.
- **24 were `synthesis-required` and 1 was `atomized`.** Only these 25 events reached the registry:
  - 16 of them had candidates;
  - the nearest candidate's cosine distance was 0.669 to 0.828;
  - a hit needs a distance under 0.3 (`DEFAULT_REGISTRY_HIT_THRESHOLD`).

  The snapshot holds this repository's own functions as of 2026-12-04. Nothing in it was close to what these sessions wrote.
- **By source:**
  - the 7 tasks from an issue had 68 events and 0 hits;
  - the 29 tasks from a pull request had 158 events and 0 hits.

  The pull-request bodies, written after the change, made no difference.
- **Module search:** 32 of the 36 `b3-on` sessions called `yakcc_find_modules`, 0 fetched a module, and 1 called `yakcc_get_atom`. The snapshot indexes no modules (see Deviations), so the searches returned nothing usable.

### Cost

| Arm | Dollars | Mean turns | Hit `--max-turns` | Sessions that edited |
|---|---|---|---|---|
| `b3-on` | $1.14 | 23.6 | 7 | 31 |
| `b3-off` | $1.57 | 23.1 | 5 | 32 |

`b3-on` cost 0.73× `b3-off`. This is not a saving from reuse: nothing was substituted or fetched. It is the arms' different paths through the code in single sessions, at about the same number of turns. §5's token-spend delta is reported as measured and claims nothing.

### What this says

On this repository's own work, the edit hook's registry lookup gave no reuse: the hit rate was 0%. Most edits never reach a lookup, because they declare no new function. The few that do have nothing near them in the registry. Reuse here, if any, comes through the session's own search (`yakcc_find_modules`, B18), not through the edit hook. On this snapshot that path had no module index to search.
