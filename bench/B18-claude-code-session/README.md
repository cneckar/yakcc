# B18: real Claude Code sessions, with and without yakcc (#1806)

Part of #1666, item 1: the hooked-session suite.

B14 measured the hook path in a harness that imitates Claude Code. This suite runs **Claude Code itself**, headless (`claude -p`), in a fresh project per run. It asks one question: does installing yakcc change what Claude Code writes, and what does it cost or save per task?

## Arms

Each task and seed runs two sessions with the same model and the same request:

| Arm | Project |
|---|---|
| `plain` | An empty git repository. |
| `yakcc` | The same, after `yakcc init --airgapped --no-seed --ide claude-code`, which installs the MCP server, the discovery prompt (`CLAUDE.md`) and both hooks. The project registry is the bench registry (below). |

## The request and the score

- **Tasks:** B14's 13 tasks (10 large or medium, 3 small controls).
- **The request** is the task text, followed by: "Write it to `solution.ts` in this directory. The file must be self-contained: it may not import anything, so any code it uses must be in the file." Both arms get the same words. The rule is what the grader needs; it does not say where the code comes from. A module the yakcc arm fetches has to be written into the file, as the verbatim path does.
- **The score** is B14's held-out cases, run against `solution.ts` (`scoreSolution`). The model never sees them.
- **Dollars** are Claude Code's own `total_cost_usd` for the session.

## Session settings, the same for both arms

- `--setting-sources project`: the bench machine's user settings stay out.
- `--strict-mcp-config`: the yakcc arm gets the project's yakcc server and nothing else; the plain arm gets no server.
- **Allowed tools:** Read, Write, Edit, Glob, Grep and the yakcc MCP tools. Everything else needs a permission a headless session cannot get, so it is refused. That includes running code, which neither arm can do. A few read-only shell commands (`ls`, `cat`) are allowed by Claude Code itself in both arms.
- `--max-turns 30`, one session per run, no session reuse.

## The bench registry

`harness/run.mjs --build-registry` shaves the 18 real corpus packages into `.cache/registry.sqlite` with `yakcc shave`. These are the shave fixtures, less the synthetic ones, and the same corpus B14's library comes from. It then builds the prompt hook's module index cache.

Each yakcc run copies both files into its project. In a user's project, `yakcc shave` makes the registry, and the prompt hook builds its cache in the background on the first request. Copying the cache in skips that first, uncached request.

## Deviations from a user's install

- **The workspace build is the `yakcc` command.** A shim in `.cache/bin` runs `packages/cli/dist/bin.js`. The installed hooks and the MCP entry are pointed at it, where a user's would run the published `yakcc` from PATH, or `npx @yakcc/cli`.
- **`init` is air-gapped and unseeded**, so the registry holds the corpus and nothing else.

## Bars (stated before the first full run)

Haiku 5.5, 3 seeds, 13 tasks, both arms.

| | Bar |
|---|---|
| **H1 correctness** | The yakcc arm's pass rate is at least the plain arm's minus 0.05. |
| **H2 cost** | The yakcc arm's dollars per passing session are no more than the plain arm's. The interval is a 95% bootstrap over tasks. |
| **H3 reuse** | On the 10 large and medium tasks, the yakcc arm fetches the task's target module in at least 40% of runs. B14's hook path picked it in 46%. |
| **H4 small tasks** | On the 3 small controls, the yakcc arm costs no more than 1.2× the plain arm. An installed tool should not tax work it cannot help. |
| **Mechanics** | Every yakcc run has the MCP server connected and no hook failure. |

## Running it

```sh
node harness/run.mjs --build-registry      # about 15 minutes, once
node harness/run.mjs --dry-run
node harness/run.mjs --seeds 3 --concurrency 4 --max-dollars 8
node --test harness/b18.test.mjs
```

Rows go to `results/<model>.jsonl` as sessions finish, so a stopped run resumes. The summary goes to `results/<model>.summary.json`.

## Results

Not yet run.
