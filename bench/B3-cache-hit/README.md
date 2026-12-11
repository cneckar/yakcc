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
YAKCC_TELEMETRY_DIR=/tmp/yakcc-b3/telemetry/b3-on yakcc bench b3 report --sprint b3-on --tasks tasks.csv
```

## Results

Not run yet.
