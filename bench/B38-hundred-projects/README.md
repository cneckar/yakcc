# B38: the 100-project experiment (#2793)

The owner's experiment, designed by the steward on cneckar/yakcc#2793. The design, the measures and the bars are in the issue's body and its 05:00 UTC 01-02 comment. This folder is the run. lane:reuse owns it.

**Status: briefs written and frozen; no session of the run has started.**

## What is fixed before any session runs

- **`types.json`:** the 100 project types, in the issue's 10 families. One fresh `claude -p` session wrote them in an empty folder of its own, with no repository and no yakcc. Its prompt is `harness/written/types-prompt.txt`.
- **`briefs/<type>-<1|2>/`:** the 200 briefs. Each was written by a fresh `claude -p` session on the stronger model, in an empty folder of its own, with no repository, no yakcc and no web. The session saw only its type and its brief number, and brief 2's writer did not see brief 1. The prompt is `harness/brief-prompt.txt`, with the per-language layout from `harness/layouts.json`. Each brief folder holds:
  - `prompt.txt`: exactly what its writer was given;
  - `brief.md`: what a session is given, as its whole prompt;
  - `reference/`: the writer's solution, never shown to a session;
  - `hidden/`: behaviour tests on the entry points, copied in after the session ends;
  - `meta.json` and `check.sh`.
- **`harness/check-briefs.mjs`** checks every brief by running, not by the writer's word:
  - the files are there;
  - `brief.md` names every entry point, and names no tool and no hidden tests;
  - the hidden tests pass on the reference, and fail with no solution.

  It writes `briefs/MANIFEST.json`: each brief, and the sha256 of each of its files.
- **`plan.json`,** from `harness/plan.mjs`. Everything in it is drawn from one seed, `sha256("2793:" + sha256(briefs/MANIFEST.json))`, so nothing is picked after seeing a session:
  - the 30 held-out types;
  - the 4 waves of 50, with each type's two briefs in different waves and the held-out types only in waves 3 and 4;
  - the 30 briefs that also run `plain`, and the 15 that also run on the stronger model;
  - the 10 dry-run briefs.

## How a session runs (`harness/session.mjs`)

- **The project.** A `yakcc` project is a copy of a template set up as a user's is: `npx @yakcc/cli@0.9.0-rc.1 init --local --ide claude-code` in an empty git repository, then `npm install @yakcc/cli@0.9.0-rc.1`, so the hooks run the published CLI. The wave's registry is copied into the project's `.yakcc/`. Nothing is sent anywhere, and telemetry goes to the project's files. A `plain` project is an empty git repository.
- **The session.** `claude -p` with the brief as its prompt, on `claude-haiku-5-5`, capped with `--max-budget-usd 0.30` and 20 minutes. The stronger check is `claude-sonnet-5-6` at \$1.50. Its tools:
  - B18's harness 2, plus the language's own runner;
  - `mcp__yakcc` in the `yakcc` arm;
  - the tags `YAKCC_PROJECT_TYPE`, `YAKCC_AGENT=claude-code` and `YAKCC_EXPERIMENT=2793` (P4).
- **Isolation (from wave 2).** The project is made outside the repository (`B38_PROJECTS`, or the system's temp directory), so nothing above it leads to the briefs. `Read`, `Edit`, `Write`, `Glob` and `Grep` are denied on the repository's `bench/`, which holds the briefs' references and hidden tests. The session's stream is kept as `.session-stream.jsonl` in its project, so what it read and ran can be audited. The session is persisted, and its transcript is kept as `.session-transcript.jsonl`: the reuse gate and the session-end counts read the transcript, and with `--no-session-persistence` (dry run and wave 1) the hook is handed a path that does not exist, so the gate held nothing and `session.end` counted no writes. Wave 1 ran with its projects under `.cache/projects/` and without those: one of its sessions wrote a file at the repository's root.
- **Scoring.** After the session, the brief's hidden tests are copied in and run. A Go session's own `_test.go` files are set aside first, since they share the package with the hidden tests (from wave 2; `harness/rescore.mjs` applies it to wave 1's rows, marking each it changes). The row records:
  - pass, and the number of failed tests;
  - the lines the session wrote, and its files;
  - wall-clock time and cost;
  - B18's stream reading (lookups, decisions, fetches) and the funnel envelopes.

## Waves (`harness/run-wave.mjs`)

- **Before a wave:** it refuses to start one whose sessions' caps, added to everything spent so far (the dry run included), could pass \$95.
- **Resuming:** a session already in `results/wave-<n>.jsonl` is skipped, so a stopped wave resumes.
- **After a wave:** `harness/admit.mjs` shaves each small-model `yakcc` TypeScript project into the run's registry. It admits through B29's checks, taken verbatim from `bench/B29-growth-p1/measure.mjs`:
  - emit twice, with the same bytes and no import;
  - `tsc --strict`;
  - a typed surface;
  - the differential, with 2,000 calls and the floor of 50;
  - the machine stage;
  - the duplicate check, with no twin stored.

  Then it rebuilds the module index. `results/admission-<n>.json` lists what was admitted, refused (with the stage) and linked. Projects in other languages are recorded as not shaved, which is the design's "coverage 0".
- **The dry run** (`--wave dry`) does all of this on a copy of the registry that is then thrown away.

## Order (the steward, #2793 05:00 UTC 01-02)

1. Briefs and plan committed (this folder).
2. The 10-brief dry run, read against P1's bar (every stored atom passes admission or is listed with why not; no duplicate pair is stored), with the per-session cost. Posted on #2793.
3. Wave 1, the pilot. The steward reads it and says go, resize or stop.
4. Waves 2 to 4, with rows committed as made; then the tables.

Set 8 of gate 2 (cneckar/yakcc#2347) runs first whenever it is frozen.
