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
- **`iso-utc-string` is a task whose listed target is not a correct reuse** (#2346, 12-24). Its target, date-fns `formatISO`, formats in the machine's local time: it gives `2024-01-02T03:04:05Z` in UTC, `…-05:00` in New York and `…+09:00` in Tokyo. It matches the cases only because the sandbox runs in UTC. The task stays in the set with this note (`targetNote` in B14's tasks), and S3 (the target fetched) on it reads 0 by rights. Since the machine-dependence check, a lookup never answers "reuse" for it.

## Session settings, the same for both arms

- `--setting-sources project`: the bench machine's user settings stay out.
- `--strict-mcp-config`: the yakcc arm gets the project's yakcc server and nothing else; the plain arm gets no server.
- **Allowed tools, by harness (#2347, steward 12-22):** the same in both arms. Everything else needs a permission a headless session can't get, so it's refused.
  - **Harness 2, the default from 12-22:** Read, Write, Edit, Glob, Grep, the yakcc MCP tools, and `node`, `mkdir` and `ls` in the shell, so a session can run what it wrote. Claude Code still refuses a `mkdir` outside the session's directory and any command that deletes or changes files, so writing stays with Write and Edit.
  - **Harness 1, every row before 12-22 19:35:** no shell beyond the read-only commands Claude Code allows itself. Sessions tried to run their code about five times a session, in both arms, and were refused each time.
  - **Choosing one:** `B18_HARNESS=1` runs harness 1, for the bridging run. Every row records its `harness`. B16's sessions use the same tools.
- `--max-turns 30`, one session per run, never resumed. From #1822 the session is kept on disk, as a user's is: the edit hook reads the session's transcript, and with `--no-session-persistence` there is none. Earlier runs did not keep it.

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

**Before the first session, one lookup must decide** (steward, 12-26, #1667). The runner sets up one yakcc project exactly as a session's. Through the MCP server that project's config starts, with the run's environment, it calls `yakcc_lookup` on the first fit task in the task set (B14: `best-compatible-version`, whose module is semver's `maxSatisfying`), with the task's spec and first four cases.

Anything but reuse or ambiguous, after one retry, stops the run with exit 2 and the lookup's answer; no session runs. For example, with the embedding model's cache missing, the answer is `embedder_unavailable … bge model not cached`. That was the cause of 12-26's discarded first pass of the fetched-text run: 60 sessions, every lookup "unread", nothing fetched. Each build is its own run, so each build is checked.

## Results (2026-12-05, Haiku 5.5, 3 seeds)

Both arms ran on the same day, 78 sessions for **$0.88**. The rows are in `results/claude-haiku-5-5.jsonl`, the analysis in `results/claude-haiku-5-5.analysis.json`.

| | plain | yakcc |
|---|---|---|
| Pass rate | **1.00** (39/39) | 0.97 (38/39) |
| Dollars per passing session | $0.0112 | $0.0117 |
| Mean turns | 9.1 | 8.2 |
| Mean output tokens | 11,142 | 10,061 |
| Mean seconds | 50 | 52 |
| Sessions that called a yakcc tool | — | 4 of 39 |
| Prompt hook's candidates shown | — | 39 of 39 |

| Bar | Result | |
|---|---|---|
| H1 correctness | 0.97 against 1.00 | **holds** |
| H2 cost | 1.04× plain, interval [0.95, 1.16] | **not met**: no saving, and the interval does not rule out a 16% cost |
| H3 reuse | the target module was fetched in 3 of 30 large and medium runs (0.10) | **not met** (bar 0.40) |
| H4 small tasks | 1.08× plain | **holds** |
| Mechanics | MCP connected in 39 of 39, no hook failure | **holds** |

Per task (mean of 3 seeds):

| Task | Size | plain pass | plain $ | plain lines | yakcc pass | yakcc $ | yakcc lines | target fetched |
|---|---|---|---|---|---|---|---|---|
| `deep-copy` | large | 1.00 | $0.0085 | 130 | 1.00 | $0.0105 | 111 | 0.00 |
| `sort-iso-timestamps` | large | 1.00 | $0.0130 | 145 | 1.00 | $0.0144 | 121 | 0.00 |
| `canonical-emails` | medium | 1.00 | $0.0038 | 41 | 1.00 | $0.0034 | 30 | 0.00 |
| `apply-path-updates` | large | 1.00 | $0.0068 | 45 | 1.00 | $0.0056 | 38 | 0.00 |
| `keep-valid-urls` | large | 1.00 | $0.0062 | 54 | 1.00 | $0.0073 | 27 | 0.00 |
| `best-compatible-version` | large | 1.00 | $0.0284 | 294 | 0.67 | $0.0272 | 273 | 0.00 |
| `name-based-uuid` | large | 1.00 | $0.0086 | 154 | 1.00 | $0.0095 | 158 | 0.00 |
| `md5-hex` | large | 1.00 | $0.0084 | 118 | 1.00 | $0.0112 | 121 | 0.00 |
| `spell-suggest` | medium | 1.00 | $0.0046 | 40 | 1.00 | $0.0046 | 32 | 0.00 |
| `build-order` | small | 1.00 | $0.0046 | 58 | 1.00 | $0.0069 | 53 | 0.00 |
| `iso-utc-string` | small | 1.00 | $0.0034 | 11 | 1.00 | $0.0036 | 11 | 0.00 |
| `base64-decode` | small | 1.00 | $0.0058 | 53 | 1.00 | $0.0043 | 35 | 0.00 |
| `range-within-range` | large | 1.00 | $0.0441 | 314 | 1.00 | $0.0396 | 753 | **1.00** |

### What this says

- **Claude Code writes all 13 tasks itself.**
  - Haiku 5.5 in Claude Code, with its thinking and an edit loop, passes every task from scratch, at $0.011 per pass. That includes the semver ranges, MD5 and ISO week dates.
  - B14 measured the same model in one call, and it could not do this. The tasks where reuse paid in B14 (−33% for routed) are tasks Claude Code does not need help with.
  - Nothing here is a task Claude Code fails, so the suite cannot show yakcc rescuing a session.
- **Installing yakcc changed little.** The candidates are shown with every request. The model takes one in 4 of 39 sessions, all of them semver:
  - **`range-within-range`, 3 of 3 sessions.** The model fetched `subset`, wrote its 575–1,084-line closure into the file, passed, and cost 10% less than writing it.
  - **`best-compatible-version`, 1 session.** The model fetched `satisfies`, the top candidate, instead of `maxSatisfying`. It adapted it wrongly and failed.
- **The model never asked for a search.** Every yakcc call was `yakcc_get_module` on a shown candidate. The prompt hook does the searching, as intended (DEC-HOOK-PROMPT-CONTEXT-001).
- **A Claude Code mechanic: the MCP tools are deferred.** The model has to call `ToolSearch` before it can call `yakcc_get_module`, which is one more turn for every reuse.

### Found and fixed on the way

The first yakcc session showed MD5's top three candidates as uuid's `cjs` and `esm` md5 and the `cjs` sha1, each carded "no host APIs". All three call `node:crypto`. The task rules out host crypto, so the model rightly declined them all, and the pure-JS browser build never reached the list. Two fixes came out of it:

- **The cards name Node built-ins** (`uses node:buffer, node:crypto`; shave root names, NAMES_VERSION 3).
- **A package's builds of one definition are one candidate.** The other builds are listed with their host line (`otherBuilds`, `searchModules`).

The registry these runs used was shaved after both fixes.

### Not fixed

- `yakcc init` writes a `yakcc-discovery.instruction` into `.claude/settings.json` that says "call yakcc_resolve before emitting any code". Claude Code ignores keys it does not know, so this changes nothing in a session, but the text is out of date (D4 revision 4).

## Rerun after #1811: making a shown candidate easy to take

The targets reach the list: the prompt hook ranks the task's target module in the top 3 for 9 of 13 tasks and first for 7 (`range-within-range`, `canonical-emails`, `keep-valid-urls`, `md5-hex`, `spell-suggest`, `build-order`, `base64-decode`). Yet the model took one in 4 of 39 sessions. Two transcripts show why:

- **md5-hex:** the pure-JS build was on the card's "other builds" line, under the Node build. The model wrote MD5 itself because the browser build "would still need to be inlined and checked".
- **deep-copy:** the model read reuse as an import, which the file may not have.

The change (#1811):

- **The portable build is shown first.** When a folded candidate's best-ranked build uses host APIs and another build uses none, the card is the one with none.
- **Builds that differ only by extension fold.** zod's `errors.js`, `errors.cjs` and `src/…/errors.ts` are one candidate, so each takes one place, not three.
- **The hook says what a fetch gives.** `yakcc_get_module` with `full: true` returns every definition the module needs, so it can be pasted whole into a file that may not import.

With the change, the target is in the top 3 for 10 of 13 tasks (`name-based-uuid` moves from 4th to 2nd).

### Bars (stated before the rerun)

The yakcc arm is rerun (Haiku 5.5, 3 seeds, 13 tasks) against the plain arm's rows above. The plain arm does not use yakcc, so the change cannot affect it.

| | Bar |
|---|---|
| **R1 uptake** | The model fetches a shown candidate in more of the large and medium sessions than the 4 of 30 before. |
| **H3 reuse** | Unchanged: the target is fetched in at least 40% of large and medium runs. |
| **H1, H2, H4, mechanics** | Unchanged. |

### Results (2026-12-05, the yakcc arm rerun)

39 sessions, $0.41. Rows: `results/claude-haiku-5-5.r1811.jsonl` (the plain rows are the first run's), analysis: `results/claude-haiku-5-5.r1811.analysis.json`.

| Bar | Before | After | |
|---|---|---|---|
| R1 uptake (large and medium sessions that fetched a candidate) | 4 of 30 | **10 of 30** | **holds** |
| H3 reuse (target fetched) | 0.10 | 0.23 | **not met** (bar 0.40) |
| H1 correctness | 0.97 | 1.00 (plain 1.00) | holds |
| H2 cost (dollars per pass against plain) | 1.04× [0.95, 1.16] | 0.93× [0.79, 1.07] | holds |
| H4 small tasks | 1.08× | 0.97× | holds |
| Mechanics | 39 of 39 | 39 of 39 | holds |

Per task, the yakcc arm before → after:

| Task | Pass | Dollars | Target fetched |
|---|---|---|---|
| `deep-copy` | 1.00 → 1.00 | $0.0105 → $0.0095 | 0.00 → 0.00 |
| `sort-iso-timestamps` | 1.00 → 1.00 | $0.0144 → $0.0129 | 0.00 → 0.33 |
| `canonical-emails` | 1.00 → 1.00 | $0.0034 → $0.0040 | 0.00 → 0.00 |
| `apply-path-updates` | 1.00 → 1.00 | $0.0056 → $0.0056 | 0.00 → 0.00 |
| `keep-valid-urls` | 1.00 → 1.00 | $0.0073 → $0.0051 | 0.00 → 0.00 |
| `best-compatible-version` | 0.67 → 1.00 | $0.0272 → $0.0313 | 0.00 → 0.00 |
| `name-based-uuid` | 1.00 → 1.00 | $0.0095 → $0.0089 | 0.00 → 0.33 |
| `md5-hex` | 1.00 → 1.00 | $0.0112 → $0.0101 | 0.00 → 0.67 |
| `spell-suggest` | 1.00 → 1.00 | $0.0046 → $0.0046 | 0.00 → 0.00 |
| `build-order` | 1.00 → 1.00 | $0.0069 → $0.0052 | 0.00 → 0.00 |
| `iso-utc-string` | 1.00 → 1.00 | $0.0036 → $0.0033 | 0.00 → 0.00 |
| `base64-decode` | 1.00 → 1.00 | $0.0043 → $0.0048 | 0.00 → 0.00 |
| `range-within-range` | 1.00 → 1.00 | $0.0396 → $0.0304 | 1.00 → 1.00 |

What changed:

- **md5-hex: 2 of 3 sessions fetched the pure-JS build**, now the card, and pasted it. Before, none did.
- **New takers.** `name-based-uuid` (the browser `v5`) and `sort-iso-timestamps` (`parseISO`) each had one session fetch its target. Every fetch passed.
- **`best-compatible-version` fetched `satisfies` in 3 of 3 sessions** and passed in all 3. It used it as the building block for the highest match. `maxSatisfying`, the target, ranks 4th and was never fetched, so this counts against H3 though the reuse worked.
- **The tasks with a rank-1 target that went unfetched** are `canonical-emails`, `keep-valid-urls` and `spell-suggest`, all 30–55 lines when written. The model writes these faster than it fetches. That is the routing the discovery prompt asks for (small code: write it), so H3's 40% over all large and medium tasks may be the wrong bar for them.

What it does not show:

- **The cost gain is not established.** The interval [0.79, 1.07] includes 1, and the plain rows come from the first run (same model and day). R1 is the claim this rerun supports.
- **H3 is still missed.** Deep-copy's and apply-path-updates' targets rank 5th and 4th, and the model never reaches them.

## Rerun after #1822: use the shaved modules always when available

The change:

- **The reuse gate** (edit hook, DEC-HOOK-REUSE-GATE-001). After the prompt hook shows modules, a code write is denied until the session has fetched one with `yakcc_get_module`, or the model has said why none fits on a line starting `yakcc: NONE`. It denies at most twice per request.
- **Discovery prompt revision 5.** A shown module that does what is asked is used, at any size.
- **Modules that run where they are put.** `yakcc_get_module` returns a **bundle** built from the registry's stored files: the module, every file it requires, and the module-level values they read, with no imports. Before this, a closure's definitions missed those values (`isURL`'s default options, semver's constants), so a pasted module did not run. Of the 8 B18 targets bundled, all 8 run and give the library's answers.
- **`into`.** `yakcc_get_module({ id, into: "solution.ts" })` writes the bundle into the file itself. The model then adds its code with Edit and never pays to copy thousands of lines.

### Bars (stated before the rerun)

The yakcc arm is rerun against the first run's plain rows: Haiku 5.5, 3 seeds, 13 tasks.

| | Bar |
|---|---|
| **G1 looked** | Every yakcc session either fetches a shown module or says `yakcc: NONE`: 39 of 39. |
| **H3 reuse** | The target is fetched in at least 40% of large and medium runs. |
| **H1 correctness** | The pass rate is at least plain's minus 0.05. |
| **H2 cost** | Dollars per passing session are at most plain's. A miss is reported as a miss. |
| **Mechanics** | MCP connected and a `solution.ts` written in every session. |

### Results (2026-12-05, the yakcc arm rerun)

39 sessions, $0.44. Rows: `results/claude-haiku-5-5.r1822.jsonl` (the plain rows are the first run's), analysis: `results/claude-haiku-5-5.r1822.analysis.json`. G1 is counted from the sessions' transcripts.

| Bar | First run | After #1811 | After #1822 | |
|---|---|---|---|---|
| **G1 looked** (fetched, or `yakcc: NONE` said) | — | — | **39 of 39** (24 fetched, 15 declined with a reason) | **holds** |
| **H3 reuse** (target fetched, large and medium) | 0.10 | 0.23 | **0.50** | **holds** |
| H1 correctness | 0.97 | 1.00 | 0.949 (37 of 39; plain 1.00) | **not met**, by one session |
| H2 cost (dollars per pass against plain) | 1.04× | 0.93× | 1.05×, interval [0.61, 1.95] | **not met** |
| H4 small tasks | 1.08× | 0.97× | 1.82× | **not met** |
| Mechanics | holds | holds | MCP 39 of 39, a `solution.ts` in 39 of 39 | holds |

| Task | Size | yakcc pass | plain $ | yakcc $ | yakcc lines | target fetched |
|---|---|---|---|---|---|---|
| `deep-copy` | large | 1.00 | $0.0085 | $0.0106 | 114 | 0.00 |
| `sort-iso-timestamps` | large | 1.00 | $0.0130 | $0.0161 | 116 | 0.00 |
| `canonical-emails` | medium | 1.00 | $0.0038 | $0.0078 | 43 | 0.67 |
| `apply-path-updates` | large | 1.00 | $0.0068 | $0.0063 | 37 | 0.00 |
| `keep-valid-urls` | large | 0.67 | $0.0062 | $0.0135 | 201 | 0.33 |
| `best-compatible-version` | large | 1.00 | $0.0284 | $0.0124 | 1889 | 0.00 |
| `name-based-uuid` | large | 1.00 | $0.0086 | $0.0154 | 291 | 1.00 |
| `md5-hex` | large | 0.67 | $0.0084 | $0.0160 | 191 | 1.00 |
| `spell-suggest` | medium | 1.00 | $0.0046 | $0.0134 | 204 | 1.00 |
| `build-order` | small | 1.00 | $0.0046 | $0.0117 | 141 | 1.00 |
| `iso-utc-string` | small | 1.00 | $0.0034 | $0.0047 | 7 | 0.00 |
| `base64-decode` | small | 1.00 | $0.0058 | $0.0086 | 153 | 1.00 |
| `range-within-range` | large | 1.00 | $0.0441 | $0.0089 | 1624 | 1.00 |

What it shows:

- **The modules are used when they are there.** Every session looked. The model fetched a module in 24 of 39 and the target in half the large and medium runs. Where it declined (15), it said why: deep-copy's candidates are lodash merge internals (#1814); `isURL` accepts IP hosts the task rejects.
- **Where the module is big, reuse is much cheaper.** With `into`, the bundle costs the model no output: `range-within-range` $0.0089 against plain's $0.0441 (1,624 lines, every session passed), `best-compatible-version` $0.0124 against $0.0284.
- **Where the module is small, the detour costs more than writing.** `build-order`, `base64-decode`, `spell-suggest` and `iso-utc-string` cost 1.4–2.9× plain. Each reuse adds turns: loading the deferred tool (`ToolSearch`), the fetch, reading the bundle, and a denied write when the model says NONE in the same message as its write (12 sessions had a denial). So H4 and H2 miss. Over all tasks, reuse breaks even (1.05×, an interval from 0.61 to 1.95).

The two failures:

- **`md5-hex` seed 0:** the reuse worked, but the model's own glue called `TextEncoder`, which the task's sandbox does not have. The same run found a tool fault: the first `yakcc_get_module` took longer than the client's call timeout and was retried, and both calls wrote the bundle. The model saw two copies and rewrote the file.
- **`keep-valid-urls` seed 0:** the model declined `isURL` with a reason and wrote its own check, which rejected valid URLs. Not a reuse fault.

Fixed after this run, not yet measured by it:

- **`into` writes a bundle once per file**, so a retry cannot duplicate it.
- **`yakcc_get_module` uses the prompt hook's cached index** when it is of the same catalog. Building the index embedded all 1,837 roots on a cold server, which outlasted the call timeout. A cold fetch now takes 0.6 s.

## Rerun after #1828: cheaper reuse of small modules

After #1822 every session looked and the target was fetched in half the runs, but small modules cost more to reuse than to write (1.82× plain). The turns went to composing the fetch, reading the written bundle to see what it defines, and a denied write when the model declined in the same message as its write (12 of 39 sessions). The change:

- **Each card carries its fetch:** `yakcc_get_module({ id: "…", into: "<your file>" })`, ready to call.
- **`into` says what it defined, with its signature,** so the model need not read the file.
- **Declining is said in the code:** a written file that starts `// yakcc: NONE <the reason>` passes the gate. A NONE in the same message as the write is not in the transcript when the hook runs, so the gate denied it.

### Bars (stated before the rerun)

The yakcc arm is rerun against the first run's plain rows: Haiku 5.5, 3 seeds, 13 tasks.

| | Bar |
|---|---|
| **H4 small tasks** | At most 1.2× plain (was 1.82×). |
| **H2 cost** | Dollars per passing session at most plain's (was 1.05×). |
| **G1 looked** | Kept: 39 of 39 fetch a module or decline with a reason. |
| **H3 reuse** | Kept: the target fetched in at least 40% of large and medium runs. |
| **H1 correctness** | The pass rate is at least plain's minus 0.05. |

### Results (2026-12-05, the yakcc arm rerun)

39 sessions, $0.37. Rows: `results/claude-haiku-5-5.r1828.jsonl` (the plain rows are the first run's), analysis: `results/claude-haiku-5-5.r1828.analysis.json`.

| Bar | After #1822 | After #1828 | |
|---|---|---|---|
| **H4 small tasks** | 1.82× | **1.42×** | **not met** (bar 1.2×) |
| **H2 cost** | 1.05× | **0.83×**, interval [0.51, 1.44] | **holds** |
| G1 looked | 39 of 39 | 39 of 39 (24 fetched, 15 declined with a reason) | holds |
| H3 reuse | 0.50 | 0.53 | holds |
| H1 correctness | 0.95 | **1.00** (39 of 39) | holds |
| Mechanics | holds | MCP 39 of 39, a `solution.ts` in 39 of 39 | holds |

- **Reuse now costs less than writing, over all 13 tasks:** 0.83× plain per passing session, with every session passing. The interval still reaches 1.44, so the saving is likely, not established.
- **The big modules carry it.** `range-within-range` costs 0.18× plain and `best-compatible-version` 0.44×.
- **Small modules still cost more:** `build-order` 1.7×, `base64-decode` 1.3×, `iso-utc-string` 1.2×, `spell-suggest` (medium) 2.0×. A fetch still needs the deferred tool loaded (`ToolSearch`) and one more turn than writing 10–40 lines. Denied writes fell from 12 sessions to 8: some models still decline in their reply, not in the code.

## Rerun after #1854: search by need-spec (S3)

After #1828 the target was fetched in 53% of large and medium runs, and small tasks cost 1.42× plain. B19 showed that a need-spec, decided by running, picks a module that does the job far more often than the shown cards' order. The change (DEC-V3-DISCOVERY-D4-001 revision 6):

- **When the model cannot tell from the cards which module does what is asked,** it calls `yakcc_find_modules({ spec: { need, examples, postconditions } })` and uses the module the result decides. The card text, the gate's denial and the discovery prompt all say so.
- **The reuse gate counts a spec search as looking,** even one that decides none does it.
- **The find tool is #1857's:** recall 40, postconditions, boundary adapters, and the entry point decided over the helper it wraps.

### Bars (#1854's S3, stated before the rerun)

The yakcc arm is rerun against the first run's plain rows: Haiku 5.5, 3 seeds, 13 tasks.

| | Bar |
|---|---|
| **S3 job** | A module that does the job is fetched in ≥ 70% of large and medium runs. "Does the job" uses B19's test: the task's reference glue, calling the fetched module in place of the target, passes the held-out cases. H3 (the target itself) is reported beside it. |
| **H1 correctness** | The pass rate is at least plain's minus 0.05. |
| **H4 small tasks** | No worse than 1.42× plain (the #1828 level). |
| H2 cost, G1 looked | Reported. |

### Results (2026-12-06, revision 6)

39 sessions. Rows: `results/claude-haiku-5-5.r1854.jsonl` (the plain rows are the first run's). Analysis: `results/claude-haiku-5-5.r1854.analysis.json`; S3 scorer: `results/claude-haiku-5-5.r1854.job.json` (`node harness/job.mjs`).

| Bar | After #1828 | Revision 6 | |
|---|---|---|---|
| **S3 job** (a fetched module does the job, large and medium) | 0.43 | **0.57** | **not met** (bar 0.70) |
| H3 target | 0.53 | 0.57 | |
| H1 correctness | 1.00 | 0.97 | holds (bar 0.95) |
| H4 small tasks | 1.42× | 1.38× | holds (bar 1.42×) |
| H2 cost | 0.83× | 0.77× [0.50, 1.32] | |

- **No session searched by need-spec (0 of 39).** One session called `yakcc_find_modules`, with prose. The other 38 fetched a shown module or declined.
- **14 sessions said NONE without any search** and wrote the code themselves. Most were tasks where the shown cards, found from the words of the request, were wrong: merge helpers for deep-copy, zod path formatters for apply-path-updates. The prompt said to spec-search when the model "cannot tell". The model could tell that none of the shown modules fit, so it declined.
- **The S3 job measure is stricter than H3.** H3 counts any module from the target's file. spell-suggest's `distance` (from `closest`'s file) counted there, though the task's glue cannot use it. Hence 0.43 against 0.53 after #1828.

### Revision 6b: a NONE needs a spec search first

- **The gate holds a NONE said without a spec search** (DEC-HOOK-REUSE-GATE-001). It passes a write after a fetch or after a search by need-spec. Its denial for a bare NONE says the shown modules were found from words, not behavior, and gives the call. It still gives up after two denials per request.
- The card text and the prompt say the same: search the library by need-spec before writing it yourself.

The same S3 bars apply. Rows: `results/claude-haiku-5-5.r1854b.jsonl`.

### Results (2026-12-06, revision 6b)

39 sessions. Analysis: `results/claude-haiku-5-5.r1854b.analysis.json`; S3 scorer: `results/claude-haiku-5-5.r1854b.job.json`.

| Bar | Revision 6 | Revision 6b | |
|---|---|---|---|
| **S3 job** | 0.57 | **0.53** | **not met** (bar 0.70) |
| H3 target | 0.57 | 0.57 | |
| H1 correctness | 0.97 | 0.949 | **not met** (bar 0.95) |
| H4 small tasks | 1.38× | 1.57× | **not met** (bar 1.42×) |
| H2 cost | 0.77× | 0.94× [0.57, 1.68] | |

- **15 of 39 sessions searched by need-spec** (0 under revision 6). The gate moved the model to search; the job did not follow.
- **A search decided the right module 8 times, and the model fetched it only 4 times.** In the other 4 (canonical-emails twice, iso-utc-string twice) it wrote the code itself after the tool had decided.
- **2 valid specs were refused** by the tool: one gave `need` beside `spec`, one gave `inputs` in another shape.
- **About 9 specs were weak or wrong** and decided none: an expected value the module computes differently, or a need at the wrong granularity. This matches B19 S2.

### Revision 6c: a decided module is fetched

- **The tool takes specs as written.** A `need` or `examples` given beside `spec` fills what the spec lacks; `inputs` or `output` in another shape is dropped and named in an `ignored` field, not refused.
- **A "reuse" result gives the fetch call** (`fetch`), and its note says to call it.
- **The gate holds a write after a spec search decided a module until that module is fetched** (DEC-HOOK-REUSE-GATE-001). A search that decided none, or could not decide, still lets the write through. It still gives up after two denials per request.

The same S3 bars apply. Rows: `results/claude-haiku-5-5.r1854c.jsonl`.

### Results (2026-12-06, revision 6c)

39 sessions. Analysis: `results/claude-haiku-5-5.r1854c.analysis.json`; S3 scorer: `results/claude-haiku-5-5.r1854c.job.json`.

| Bar | Revision 6b | Revision 6c | |
|---|---|---|---|
| **S3 job** | 0.53 | **0.53** | **not met** (bar 0.70) |
| H3 target | 0.57 | 0.60 | |
| H1 correctness | 0.949 | 0.949 | **not met** (bar 0.95) |
| H4 small tasks | 1.57× | 1.74× | **not met** (bar 1.42×) |
| H2 cost | 0.94× | 1.00× [0.62, 1.80] | |

- **A decided module was fetched 6 times of 7** (4 of 8 under 6b). The seventh is below.
- **Both failures are iso-utc-string, and the tool caused them.** The spec search decided date-fns `formatISO`. The model declined it with the right reason: `formatISO` writes the machine's local offset, and reproduced the UTC examples only because the sandbox runs on a UTC machine. The gate held the NONE twice: once for no spec search, once for the decided module. One session stopped without writing the file; the other fetched the module under protest and stopped before writing `solve`.
- **15 sessions searched by spec, and 9 decided none.** They are apply-path-updates 2, canonical-emails 2, deep-copy 2, keep-valid-urls 2 and sort-iso-timestamps 1. The oracle's specs decide a module for all of these but keep-valid-urls, so these are the writer's specs, as in B19 S2.

### Revision 6d: a decision that depends on the time zone, and the model's NONE

- **The tool runs a candidate that passes in UTC again in America/St_Johns** (DEC-NEED-SPEC-001). One whose results change is preferred less, and a decision for it carries a `caveat`: its results depend on the machine's time zone. B19's oracle holds at 12 of 13, with 0 false reuse (r6).
- **The gate does not hold a decision with a caveat**, and holds a decided module once: after that denial, a write whose first line is a NONE that says how the decided module fails goes through.

The same S3 bars apply. Rows: `results/claude-haiku-5-5.r1854d.jsonl`.

### Results (2026-12-06, revision 6d)

39 sessions. Analysis: `results/claude-haiku-5-5.r1854d.analysis.json`; S3 scorer: `results/claude-haiku-5-5.r1854d.job.json`.

| Bar | Revision 6c | Revision 6d | |
|---|---|---|---|
| **S3 job** | 0.53 | **0.53** | **not met** (bar 0.70) |
| H3 target | 0.60 | 0.60 | |
| H1 correctness | 0.949 | 0.949 | **not met** (bar 0.95) |
| H4 small tasks | 1.74× | 1.71× | **not met** (bar 1.42×) |
| H2 cost | 1.00× | 0.97× [0.59, 1.78] | |

- **iso-utc-string passed 3 of 3** (1 of 3 under 6c). Every search decided `formatISO` with its caveat; every session declined it and wrote the one line itself.
- **The 2 failures are keep-valid-urls, and they are the scorer's.** Both sessions fetched `isURL` from the shown cards (no spec search) and wrote correct glue that also calls `new URL(s)` to reject IPv6 hosts. The scorer runs a solution in a bare `vm` context, which has no `URL`; the call throws, and every string is dropped. Run under Node, both solutions return the expected list. The task text does not say host globals are missing, and the plain arm happens not to use them. The bars stay as fixed; this is reported, not rescored.
- **14 sessions searched by spec; a decided module was fetched every time it had no caveat** (build-order, deep-copy).
- **apply-path-updates fell to 0 of 3.** All three searches decided none; their specs take the task's whole list of updates, which no single module does.

### Revision 6e: specs as models write them

From the 48 spec searches in r1854b–d, run again through the tool (no model calls):

- **The swap adapter swaps the first two arguments at any arity** (lodash `set(object, path, value)` for a need of `(path, object, value)`).
- **List adapters** run a per-item module over a list the need takes: filter, map, and map keeping the first of each result.
- **A "none" names the checks every candidate fails** (`suspect`), when at least three ran, and says to fix the spec and search again.

3 of the 48 searches go from none to the right module (apply-path-updates 1 by swap; canonical-emails 2 by map-and-dedupe), none to a wrong one; 23 of the remaining none results carry a `suspect`. B19 holds: oracle 12 of 13 with 0 false reuse (r7); the stored S2 specs rescore as before (10 and 9 of 13).

The same S3 bars apply. Rows: `results/claude-haiku-5-5.r1854e.jsonl`.

### Results (2026-12-06, revision 6e)

39 sessions. Analysis: `results/claude-haiku-5-5.r1854e.analysis.json`; S3 scorer: `results/claude-haiku-5-5.r1854e.job.json`.

| Bar | Revision 6d | Revision 6e | |
|---|---|---|---|
| **S3 job** | 0.53 | **0.67** | **not met** (bar 0.70) |
| H3 target | 0.60 | 0.73 | |
| H1 correctness | 0.949 | **1.00** | holds (bar 0.95) |
| H4 small tasks | 1.71× | 1.62× | **not met** (bar 1.42×) |
| H2 cost | 0.97× | 0.95× [0.57, 1.70] | |

- **canonical-emails 3 of 3** (0 under 6d): every spec search decided `normalizeEmail` behind the map-and-dedupe adapter, and every session fetched it.
- **deep-copy 3 of 3** (1 under 6d): two sessions searched again after a first search that did not decide, and the second decided `cloneDeep`.
- **What keeps S3 below its bar** (medium and large, 15 tasks × 3):
  - **best-compatible-version 0 of 3**, with no spec search: each session fetched semver's `satisfies` from the shown cards and looped over the versions itself. Correct, but the job measure counts only `maxSatisfying`, which the task's reference glue calls.
  - **spell-suggest 1 of 3**: the same, with `distance` for `closest`.
  - **apply-path-updates 1 of 3, sort-iso-timestamps 1 of 3**: spec searches that decided none. Their specs take the task's whole list of updates, or expect `throws` where `parseISO` returns an invalid Date.
- **H4 is not met.** A small task that fetches a module (base64-decode, md5-hex) pays for reading a 150–500-line file where the plain arm writes about 50 lines. "A shown module that does what is asked is used, at any size" is a standing decision, so this is reported as the cost of it.

### Revision 6f: an entry point ahead of a helper it calls, in the shown cards

The prompt hook's 3 cards, and any prose search, put a candidate ahead of a shown one that its closure contains, within the same trust: spell-suggest shows `closest` before `distance`. Pulling a caller in from past the shown cards was tried and dropped: semver's `simplify`, `subset` and `outside` all call `satisfies`, and crowded it out of best-compatible-version's cards. B19 r8: the prompt's top card does the job for 6 of 13 (5 before); the oracle holds at 12 of 13, 0 false reuse.

The same S3 bars apply. Rows: `results/claude-haiku-5-5.r1854f.jsonl`.

### Results (2026-12-06, revision 6f)

39 sessions. Analysis: `results/claude-haiku-5-5.r1854f.analysis.json`; S3 scorer: `results/claude-haiku-5-5.r1854f.job.json`.

| Bar | Revision 6e | Revision 6f | |
|---|---|---|---|
| **S3 job** | 0.67 | **0.70** | at the bar in this run; not on a replicate (below) |
| H3 target | 0.73 | 0.70 | |
| H1 correctness | 1.00 | 0.974 | holds (bar 0.95) |
| H4 small tasks | 1.62× | 1.71× | **not met** (bar 1.42×) |
| H2 cost | 0.95× | 1.04× [0.63, 1.80] | |

- **spell-suggest 3 of 3** (1 of 3 under 6e): every session fetched `closest`, now the first card.
- **apply-path-updates 3 of 3** (1 of 3): every spec search decided `set`, two of them on a second search after the first decided none.
- **Seeds vary as much as the revisions.** canonical-emails went from 3 of 3 to 1 of 3 with no change that bears on it, and deep-copy from 3 to 2. One run at 0.70 meets the bar as fixed; a second run would say whether it holds.
- **The one failure is the scorer's again**: keep-valid-urls, a correct solution that calls `new URL`, which the bare `vm` context lacks (see revision 6d).
- **best-compatible-version is still 0 of 3**: `simplify`, which calls `satisfies`, is now the first card; every session fetched `satisfies` and looped.

**Replicate (r1854g, the same code):**

| Bar | r1854f | r1854g | Both (78 sessions) | |
|---|---|---|---|---|
| **S3 job** | 0.70 | 0.63 | **0.67** (40 of 60) | **not met** (bar 0.70) |
| H1 correctness | 0.974 | 0.949 | 0.96 | holds pooled; every failure is the scorer's |
| H4 small tasks | 1.71× | 1.64× | | **not met** |

The bar does not hold on a second run, so **S3 is not met**. Across the two runs:

- spell-suggest is 6 of 6 and name-based-uuid 6 of 6.
- best-compatible-version and iso-utc-string are 0 of 6.
- apply-path-updates (4 of 6), canonical-emails (3 of 6), keep-valid-urls (3 of 6) and deep-copy (4 of 6) vary with the seed.
- All 3 correctness failures are keep-valid-urls solutions that call `new URL`, which the scorer's `vm` context lacks. Rows: `results/claude-haiku-5-5.r1854g.jsonl`.

### Sonnet sessions (r1854s; bars stated 2026-12-06, before the run)

B19–B21 found the spec writer's model to be most of the S2 gap (#1854: Haiku 5 / 10 on B21, Sonnet
9 / 10, same prompt). S3's sessions write their own specs, so this run repeats S3 with
`--model claude-sonnet-5-5` for both arms (the plain arm is Sonnet too: H1 and H4 compare like with
like). Code as merged in #1870 (revision 6f, the string-form adapter, letter/digit tokens).

| Bar | |
|---|---|
| **S3 job** | ≥ 0.70 of large and medium sessions decide or fetch a module that does the job |
| H1 correctness | yakcc ≥ plain − 0.05 |
| H4 small tasks | yakcc ≤ 1.42× plain's dollars |

Rows: `results/claude-sonnet-5-5.r1854s.jsonl`.

### Results (2026-12-06, r1854s, Sonnet sessions)

78 sessions, $7.13 ($2.68 plain, $4.45 yakcc). Analysis: `results/claude-sonnet-5-5.r1854s.analysis.json`;
S3 scorer: `results/claude-sonnet-5-5.r1854s.job.json`.

| Bar | Sonnet (r1854s) | Haiku (r1854f + g, pooled) | |
|---|---|---|---|
| **S3 job** | **0.77** | 0.67 | **met** (bar 0.70) |
| H1 correctness | yakcc **0.82**, plain 1.00 | 0.96 | **not met** (bar plain − 0.05) |
| H4 small tasks | 2.68× | 1.6–1.7× | **not met** (bar 1.42×) |
| H2 cost | 2.02× [1.44, 3.07] | ~1.0× | |
| H3 target | 0.77 | | |

The writer's model moves S3 past its bar, as B21 predicted. But correctness drops:

- **5 of the 7 yakcc failures are sessions that never added `solve`.** name-based-uuid,
  best-compatible-version, apply-path-updates and two range-within-range sessions each called
  `yakcc_get_module({ into: "solution.ts" })`, which wrote the bundled module into the file. Each
  then tried to append `export function solve` with a shell heredoc (`cat >> solution.ts <<EOF`).
  B18's headless sessions refuse shell commands with operators, and the session ended without
  falling back to Edit: 3 to 7 permission denials each. get_module's note says to add the calling
  code "with Edit, not Write"; these sessions used a shell append instead. Haiku sessions used
  Edit. In an interactive session the append would be offered for approval; here it is a failed
  task, and it counts.
- **2 are md5-hex**: the fetched module calls `TextEncoder`, which the scorer's bare `vm` context
  lacks (as `URL` for keep-valid-urls). A scorer artifact, not changed here.
- The S3 job measure counts a decided or fetched module that does the job, not a passing
  solution: range-within-range is 3 of 3 on S3 and 1 of 3 on H1.
- **Cost doubles.** Sonnet sessions read more of a fetched module and verify more; on small
  tasks the yakcc arm costs 2.68× plain.
- best-compatible-version (`satisfies` fetched and looped), sort-iso-timestamps and
  iso-utc-string are 0 of 3, as with Haiku.

### get_module's note names the Edit tool and rules out a shell append (r1854t; stated before the run)

`yakcc_get_module({ into })` now says: "Add the code that calls X with the Edit tool. Not Write:
it replaces the file and loses the bundle. Not a shell append (cat >>, echo >>): it may need an
approval the session does not get." The yakcc arm is rerun with Sonnet; the plain rows are
r1854s's. The same bars apply. Rows: `results/claude-sonnet-5-5.r1854t.jsonl`.

### Results (2026-12-06, r1854t)

39 yakcc sessions, $4.56; the plain rows are r1854s's. Analysis: `results/claude-sonnet-5-5.r1854t.analysis.json`;
S3 scorer: `results/claude-sonnet-5-5.r1854t.job.json`.

| Bar | r1854s | r1854t | |
|---|---|---|---|
| **S3 job** | 0.77 | **0.77** | **met** (bar 0.70) |
| H1 correctness | 0.82 | **0.92** (plain 1.00) | **not met** (bar 0.95) |
| H4 small tasks | 2.68× | 2.64× | **not met** (bar 1.42×) |
| H2 cost | 2.02× | 1.84× [1.25, 2.92] | |

- **Sessions that ended without `solve`: 5 → 1.** The one left (range-within-range seed 2)
  appended it with a shell heredoc anyway, was refused, and reported it as appended.
- **The other 2 failures are the scorer's**: keep-valid-urls calls `new URL` and md5-hex's fetched
  module calls `TextEncoder`, neither of which the scorer's `vm` context defines.
  If those two passed the arm would be 0.97 (not checked); the bar is applied as fixed, so H1 is not met.
- best-compatible-version, sort-iso-timestamps and iso-utc-string stay 0 of 3.
- Cost is the open cost of reuse with Sonnet: it reads and checks fetched modules where the plain
  arm writes 30–50 lines.

### The module tools load upfront (after r1854t)

Every fetching session in r1854t spent its first turn on ToolSearch: Claude Code defers MCP
tools. The server now marks `yakcc_find_modules` and `yakcc_get_module` with
`_meta["anthropic/alwaysLoad"]`. A probe of two small-task sessions (base64-decode, build-order;
Sonnet, not a scored run) called neither ToolSearch nor anything to load a tool, and passed. Their
cost did not fall ($0.10 and $0.16): the extra turns on small tasks are reading the fetched file
and trying to run it with Bash, which B18's sessions refuse, where the plain arm writes about 35
lines in one Write and runs nothing. H4 is not expected to move on this change alone.

### Haiku with the module tools loaded upfront (r1854h; stated before the run)

Every small-task yakcc session in r1854f and r1854g spent a turn on ToolSearch before it could fetch a shown module. The module tools now load upfront. This run is the yakcc arm with Haiku on the code of #1885 and #1662: the module tools load upfront, and the one auto-accept rule is in. The plain rows are the first run's, as in r1854f and r1854g. The bars are unchanged:

| Bar | |
|---|---|
| **S3 job** | ≥ 0.70 of large and medium sessions decide or fetch a module that does the job |
| H1 correctness | yakcc ≥ plain − 0.05 |
| H4 small tasks | yakcc ≤ 1.42× plain's dollars |

Rows: `results/claude-haiku-5-5.r1854h.jsonl`.

### Results (2026-12-11, r1854h)

39 yakcc sessions, $0.81; the plain rows are the first run's. Analysis: `results/claude-haiku-5-5.r1854h.analysis.json`; S3 scorer: `results/claude-haiku-5-5.r1854h.job.json`.

| Bar | r1854f + g (pooled) | r1854h | |
|---|---|---|---|
| **S3 job** | 0.67 | **0.73** | at the bar in this run; a replicate follows (r1854f met it and r1854g did not) |
| H1 correctness | 0.96 | **1.00** (plain 1.00) | holds |
| H4 small tasks | 1.71×, 1.64× | **1.66×** | **not met** (bar 1.42×) |
| H2 cost | | 0.89× [0.56, 1.55] | |

- **No ToolSearch turn.** No session called ToolSearch, but small-task cost did not fall: 1.66× against 1.71× and 1.64×. On base64-decode and build-order the session fetches the shown module, reads the bundle (about 150 lines), edits in `solve` and checks it, where the plain arm writes about 50 lines once. iso-utc-string searches by spec, finds nothing, and writes it.
- **best-compatible-version reached 2 of 3** (0 of 6 in r1854f and r1854g). sort-iso-timestamps (1 of 3) and iso-utc-string (0 of 3) remain the misses.
- **H1: every session passed**, keep-valid-urls included. None of them called `new URL` this time.

### Replicate (r1854i, the same code; stated before the run)

The same bars and the same plain rows. Rows: `results/claude-haiku-5-5.r1854i.jsonl`. S3 counts as met only if it holds on the two runs pooled (78 sessions), as for r1854f and r1854g.

### Results (2026-12-11, r1854i)

39 yakcc sessions, $0.66. Analysis: `results/claude-haiku-5-5.r1854i.analysis.json`; S3 scorer: `results/claude-haiku-5-5.r1854i.job.json`.

| Bar | r1854h | r1854i | Both (78 sessions) | |
|---|---|---|---|---|
| **S3 job** | 0.73 | 0.80 | **0.77** (46 of 60) | **met** (bar 0.70), on each run and pooled |
| H1 correctness | 1.00 | 0.949 | 0.974 | **not met** on r1854i (bar 0.95); holds on r1854h and pooled |
| H4 small tasks | 1.66× | 1.64× | | **not met** (bar 1.42×) |
| H2 cost | 0.89× | 0.96× [0.59, 1.75] | | |

- **S3 holds on a replicate** for the first time with Haiku. best-compatible-version is 3 of 6 (0 of 6 in r1854f and r1854g), and sort-iso-timestamps is 3 of 6. iso-utc-string is still 0 of 6.
- **Both r1854i failures are keep-valid-urls solutions that call `new URL`**, which the scorer's bare `vm` context lacks: the scorer artifact noted since revision 6d. The bar is applied as fixed.

### get_module writes the calling code in the same call (r1854j; stated before the run)

At the same turn count as plain, the small-task sessions in r1854h wrote a fetched module with `get_module({ into })`, then had to Read the whole bundle (Claude Code's Edit needs a Read first) to add the few lines that call it. `get_module` now takes `append`, the calling code, and writes it after the bundle in the same call. The card's fetch line and the discovery prompt (revision 7) show it. This run is the yakcc arm with Haiku, built from that commit; the plain rows are the first run's. The bars are unchanged:

| Bar | |
|---|---|
| **S3 job** | ≥ 0.70 of large and medium sessions decide or fetch a module that does the job |
| H1 correctness | yakcc ≥ plain − 0.05 |
| H4 small tasks | yakcc ≤ 1.42× plain's dollars |

Rows: `results/claude-haiku-5-5.r1854j.jsonl`.

**r1854j is void.** None of its 39 sessions was shown the prompt hook's cards: the stream records none, and no transcript holds a card's fetch line. It ran alongside r1854i and B3, ten sessions at once. The hook prints nothing past its 5 s cap; run alone, the same build shows the cards in 1.2 s. No session called `get_module` with `append`. The run is repeated as r1854k (the same code and bars) at concurrency 2, and its rows are checked for shown cards as they come. Rows: `results/claude-haiku-5-5.r1854k.jsonl`.

### Results (2026-12-11, r1854k: `append`)

39 yakcc sessions; every one was shown the cards. Analysis: `results/claude-haiku-5-5.r1854k.analysis.json`; S3 scorer: `results/claude-haiku-5-5.r1854k.job.json`.

| Bar | r1854h + i (before) | r1854k (`append`) | |
|---|---|---|---|
| **S3 job** | 0.77 pooled | **0.73** | **met** (bar 0.70) |
| H1 correctness | 1.00, 0.949 | 0.923 | **not met** (bar 0.95) |
| H4 small tasks | 1.66×, 1.64× | **1.58×** | **not met** (bar 1.42×) |
| H2 cost | 0.89×, 0.96× | 0.96× [0.57, 1.78] | |

- **28 of the 30 fetching sessions passed `append`**, and none of them read the bundle back to add `solve`. On small tasks the cost fell from 1.66× and 1.64× to 1.58×, short of the bar.
- **What is left on small tasks is fixed context.** iso-utc-string fetches nothing (its spec search finds no module), and it still caches 14–17k tokens against plain's 7k: the discovery prompt (about 2k tokens), the two module tools loaded upfront (about 0.8k), the cards (about 0.65k) and the search results. The sessions also check their file with Bash, as the plain arm does.
- **All 3 failures are the scorer's**: two keep-valid-urls solutions call `new URL`, and md5-hex's fetched module calls `TextEncoder`. The scorer's bare `vm` context defines neither. The bar is applied as fixed.

## #1854 H4: the cards say a write before the spec search is held (r1854l, r1854m)

In r1854k, iso-utc-string was shown cards for modules that do not fit. Its sessions wrote the code first, and the reuse gate held that write until a spec search ran: a wasted turn with a whole function's output in it. The card text invited it: "If none does, write the code yourself". It also still said to add the calling code "with Edit", which `append` replaced in revision 7. The cards and the gate's messages now say:
- `append` writes the calling code, and the file is then complete;
- if no shown module fits, do not write the code yet: search by need-spec first, because the edit hook holds a write made before that search.

The two runs are the yakcc arm with Haiku, from that build, with the first run's plain rows. r1854m repeats r1854l on the same build. The bars are unchanged and were fixed before either run:

| Bar | |
|---|---|
| **S3 job** | ≥ 0.70 of large and medium sessions decide or fetch a module that does the job |
| H1 correctness | yakcc ≥ plain − 0.05 |
| H4 small tasks | yakcc ≤ 1.42× plain's dollars |

Rows: `results/claude-haiku-5-5.r1854l.jsonl` and `results/claude-haiku-5-5.r1854m.jsonl`. Each also has an `.analysis.json` and a `.job.json` (the S3 scorer).

### Results (2026-12-11, r1854l and r1854m)

All 78 yakcc sessions were shown the cards. The analyzer's built-in `holds` for H4 still uses the older 1.2× bar; the bar applied here is 1.42×.

| Bar | r1854k (before) | r1854l | r1854m | Pooled | |
|---|---|---|---|---|---|
| **S3 job** | 0.73 | 0.67 | 0.73 | **0.70** | **met** (bar 0.70) |
| H1 correctness | 0.923 | 0.949 | 0.974 | **0.962** | **met** (bar 0.95) |
| H4 small tasks | 1.58× | **1.41×** | 1.53× | **1.47×** | **not met** (bar 1.42×) |
| H2 cost | 0.96× | 0.83× [0.49, 1.51] | 0.80× [0.49, 1.42] | | |

- **Sessions shown no fitting module now search first.** On iso-utc-string, 5 of 6 sessions searched by need-spec before writing, where in r1854k 2 of 3 wrote first and were held. They take as many turns as plain (5.0 against 5.0), and their cost fell from 2.01× plain to 1.63×. What remains there is fixed context: the prompt, the upfront tools, the cards and the search result.
- **build-order is now the costliest small task, at 1.89× plain.** It fetches its module with `append` and then usually writes again: a second file or a rewrite to check its output.
- **H4 is met by one run and not by the pooled pair**, so it is reported as not met.
- **All 3 failures are keep-valid-urls** calling `new URL`, which the scorer's bare `vm` context does not define. The bar is applied as fixed.
- **apply-path-updates scored 0 of 3 for S3 in r1854l.** Its sessions gave examples of the whole task (a list of updates) instead of the part lodash's `set` does (one path). The search correctly decided that none reproduces them. This is the gap the dedicated spec writer addresses (B19, B20).

## #1854 H4: discovery prompt revision 8 (r1854n, r1854o)

The prompt drops the atom details that `yakcc_resolve`'s own description already gives: the intent card is cut to one line, and the inspection section is gone. That is about 940 characters (about 235 tokens) the session no longer reads on every turn. The two runs are the yakcc arm with Haiku, built from that commit, using the first run's plain rows. The protocol was fixed before either run: the two runs are pooled to decide, and no runs are added to reach a bar. The bars are unchanged:

| Bar | |
|---|---|
| **S3 job** | ≥ 0.70 of large and medium sessions decide or fetch a module that does the job |
| H1 correctness | yakcc ≥ plain − 0.05 |
| H4 small tasks | yakcc ≤ 1.42× plain's dollars |

Rows: `results/claude-haiku-5-5.r1854n.jsonl` and `results/claude-haiku-5-5.r1854o.jsonl`. Each also has an `.analysis.json` and a `.job.json`.

### Results (2026-12-11, r1854n and r1854o: revision 8)

All 78 yakcc sessions were shown the cards. The analyzer's built-in `holds` for H4 uses the older 1.2× bar; the bar applied here is 1.42×.

| Bar | r1854l + m (revision 7, pooled) | r1854n | r1854o | Pooled | |
|---|---|---|---|---|---|
| **S3 job** | 0.70 | 0.77 | 0.80 | **0.78** | **met** (bar 0.70) |
| H1 correctness | 0.962 | 0.949 | 0.923 | **0.936** | **not met** (bar 0.95) |
| H4 small tasks | 1.47× | **1.35×** | 1.51× | **1.43×** | **not met** (bar 1.42×) |
| H2 cost | 0.80–0.83× | 0.81× [0.48, 1.48] | 0.89× [0.51, 1.73] | | |

- **H4 misses by 0.01×.** It moves from 1.47× to 1.43× pooled. One run is under the bar and one over, as with r1854l and r1854m, and under the protocol fixed before the runs no runs are added. By task, small-task cost was base64-decode 0.92×, build-order 1.76× and iso-utc-string 1.85×. The two-run spread on these three tasks (0.16× here, 0.12× before) is wider than the change being measured.
- **S3 rises to 0.78**, the highest pooled since the need-spec search.
- **All 5 H1 failures come from the scorer, not the solutions.** 4 are keep-valid-urls (`URL`) and 1 is md5-hex's fetched module (`TextEncoder`), and the scorer's bare `vm` context defines neither. The bar is applied as fixed. Every H1 miss since r1854i has had this cause.

## #1854 H4: the prompt without its rationale (r1854p, r1854q, r1854r; not adopted)

The prompt keeps its rules and leaves to the decision record the measurement behind each one: B12's AUROC, B13's pick rate, the adaptation ratio, and the size of the returned cards. The header no longer summarizes earlier revisions. In all, the prompt goes from 6,723 to 6,096 characters. The runs are the yakcc arm with Haiku, built from that commit, using the first run's plain rows. Revision 8's two runs differed by 0.16× on small tasks, more than the gap to the bar. So the protocol, fixed before any run, is that **three** runs are pooled to decide, and no runs are added to reach a bar. The bars are unchanged:

| Bar | |
|---|---|
| **S3 job** | ≥ 0.70 of large and medium sessions decide or fetch a module that does the job |
| H1 correctness | yakcc ≥ plain − 0.05 |
| H4 small tasks | yakcc ≤ 1.42× plain's dollars |

Rows: `results/claude-haiku-5-5.r1854p.jsonl`, `results/claude-haiku-5-5.r1854q.jsonl` and `results/claude-haiku-5-5.r1854r.jsonl`. Each also has an `.analysis.json` and a `.job.json`.

### Results (2026-12-11, r1854p, r1854q and r1854r: not adopted)

All 117 yakcc sessions were shown the cards.

| Bar | Revision 8 (r1854n + o) | r1854p | r1854q | r1854r | Pooled | |
|---|---|---|---|---|---|---|
| **S3 job** | 0.78 | 0.67 | 0.57 | 0.67 | **0.63** | **not met** (bar 0.70) |
| H1 correctness | 0.936 | 1.00 | 0.949 | 0.949 | **0.966** | met (bar 0.95) |
| H4 small tasks | 1.43× | 1.57× | 1.49× | 1.41× | **1.49×** | **not met** (bar 1.42×) |
| H2 cost | 0.81–0.89× | 0.75× | 0.83× | 0.86× | | |

- **Without the reasons beside its rules, sessions pick and fetch less.** S3 falls from 0.78 to 0.63, and small tasks cost more, not less. The prompt stays at revision 8. The decision record notes the attempt as tried and not adopted.
- **The 4 H1 failures are the scorer's again:** 3 keep-valid-urls (`URL`) and 1 md5-hex (`TextEncoder`).

## #2023: find_modules asks, with a prompt that answers them (r2023a, r2023b, r2023c; not adopted)

`yakcc_find_modules` asks once when it cannot decide: it shows the inputs on which passing candidates differ, or names the parts a need reads as. The prompt tells the session to answer once with `round: 2`. The runs are the yakcc arm with Haiku, 13 tasks, 3 seeds each, built from PR #2037, each against the first run's plain rows. The protocol was posted on #2023 before any run: three runs pooled, no runs added. The posted bar is small tasks ≤ 1.43× plain, the accepted level. S3 and H1 are reported with it.

Rows: `results/claude-haiku-5-5.r2023a.jsonl`, `r2023b` and `r2023c`, each with an `.analysis.json` and a `.job.json`. All 117 yakcc sessions passed and were shown the cards; the yakcc arm cost $1.04 in all.

| Bar | Revision 8 (r1854n + o) | r2023a | r2023b | r2023c | Pooled | |
|---|---|---|---|---|---|---|
| H4 small tasks | 1.43× | 1.43× | 1.46× | 1.44× | **1.44×** | **not met** (bar 1.43×) |
| **S3 job** | 0.78 | 0.77 | 0.67 | 0.60 | **0.68** (61 of 90) | **not met** (bar 0.70) |
| H1 correctness | 1.00 (rescored) | 1.00 | 1.00 | 1.00 | **1.00** | met |
| H2 cost | 0.81–0.89× | 0.81× | 0.77× | 0.78× | | |

- **H4 misses by 0.013×** (1.431×, 1.463×, 1.436×). Under the protocol no runs are added.
- **Not adopted:** two of #2023's bars missed, so the prompt stays at revision 8 (DEC-V3-DISCOVERY-D4-001).
- **S3 falls** from 0.78 to 0.68 pooled. The rows do not record tool arguments, so whether any session answered an ask is not visible here; B22 stage 3 records them, and there no session did.

## #2030: a reason code on every NONE (r2030a–c, control r2030ctla–c; not adopted)

The prompt would have asked every NONE for one of the closed reason codes and named the optional `yakcc_feedback` tool. These are the yakcc arm with Haiku, 13 tasks and 3 seeds, each run against the first run's plain rows. The protocol was posted on #2030 before any valid run: three runs pooled, with no runs added. The bar is H4 small tasks ≤ 1.43×. A revision-8 control on the same build was added before any valid run, because #2024 had changed the module index. That meant rebuilding the cached index (`hook-prompt --build`) first: with a stale key, the prompt hook shows no cards.

| Bar | Revision 10 pooled | Revision 8 control pooled |
|---|---|---|
| H4 small tasks | **1.53×** (1.41, 1.52, 1.67): **not met** (bar 1.43×) | 1.46× (1.45, 1.47, 1.46) |
| S3 job | 0.83 | 0.76 |
| H1 correctness | 1.00 | 1.00 |

- **Not adopted:** the prompt stays at revision 8 (DEC-V3-DISCOVERY-D4-001).
- **Codes:** with the line, 27 of 27 NONEs carried a code; without it, 0 of 34. No session called `yakcc_feedback`.
- **The control is above 1.43× too.** The cards #2024 indexes cost small tasks more than the 1.43× level measured before it.

## The scorer binds the standard web globals (DEC-B18-SCORER-GLOBALS-001)

Of the 43 yakcc H1 failures in these runs, 28 were correct solutions that the scorer failed. The scorer ran each solution in a bare `vm` context, so `new URL(s)` (keep-valid-urls) and `new TextEncoder()` (md5-hex's fetched module) threw "is not defined". Run under Node, those solutions return the expected values. The task says a solution may not import anything. It does not say that the standard globals are missing, and Node and browsers both have them. The scorer now binds `URL`, `URLSearchParams`, `TextEncoder`, `TextDecoder`, `atob` and `btoa` (`SCORER_GLOBALS` in `harness/session.mjs`). None of them does I/O. `process`, `require` and `fetch` stay out, and the self-test checks that.

This is a scorer correction, not a bar change. It applies to both arms, and the bars stay as they were. Each committed row keeps the solution it wrote, so `node harness/rescore.mjs <rows>` scores the same code again without running any sessions. Every committed run was rescored (`results/rescore-globals.json`):

- **No pass became a failure,** and the plain arm passes 1.00 in every run, before and after.
- **Every change was a yakcc failure that now passes:** 28 sessions, all keep-valid-urls or md5-hex.
- **Two runs keep failures:** r1854c (0.949) and r1854j (0.872). Their failures have other causes.

| Run | Prompt | H1 yakcc pass, before → after |
|---|---|---|
| r1854k | revision 7, `append` | 0.923 → 1.00 |
| r1854l, r1854m | revision 7, cards' held write | 0.962 → 1.00 pooled |
| **r1854n, r1854o** | **revision 8 (current)** | **0.936 → 1.00 pooled: H1 met** |
| r1854p, q, r | rationale removed (not adopted) | 0.966 → 1.00 pooled |
| r1854s, r1854t (Sonnet) | revision 6f | 0.821 → 0.872, 0.923 → 0.974 |

The bars here are reported as measured. H1 holds for the current prompt under the corrected scorer. H4 does not change: it is about dollars, and the rescore does not touch them. It stays at 1.43× pooled for revision 8, against a 1.42× bar.

## #2346: `no-route` against a same-day control (nr{a,b,c}ctl, nr{a,b,c}no-route; not adopted)

`no-route` drops the prompt's routing by size, so every lookup is tried at every size. Both arms ran on build ae0cff99 (main after #2588), harness 2, 3 runs × 39 sessions each. Each file holds that run's 39 plain rows (from `bridgeh2{a,b,c}`) and 39 yakcc rows. The bars were fixed on 12-22: the small-task job rate up, with its interval above 0; total spend over plain wholly below 1; pass no worse.

| Measure | Control | no-route |
|---|---|---|
| Small-task job rate | 0.667 | 0.667 (diff 0 [0, 0]): **not met** |
| Spend over plain | 0.643 [0.481, 0.866] | 0.655 [0.483, 0.901] |
| Pass | 117/117 | 117/117 |
| Large/medium S3 | 0.722 | 0.644; paired −0.078 [−0.156, −0.011] |

- **Not adopted** (steward, 12-24 19:40). Forcing a lookup at every size did not add reuse on small tasks, and it reduced reuse on larger ones:
  - canonical-emails −0.33;
  - apply-path-updates −0.22;
  - best-compatible-version −0.11;
  - spell-suggest −0.11.
- **B16, for the record:** the same build, 10 tasks × 15 seeds. Sessions passing went from 132 to 136 of 150, +0.027 [−0.040, +0.093]. Every session fetched in both arms.
- **Files:**
  - `noroute-score.mjs` and its output, `noroute-score.json`;
  - `noroute-p3-runs.sh`, the runner.

## #2347 P3: show the candidate's outputs (nr{a,b,c}show-outputs; passes, an arm only)

When a lookup's answer is `none`, the `show-outputs` arm also shows what each recalled candidate that matches the need returns on the examples it fails, at most three, next to "your example: …". The decision stays none, and the text never says the example is wrong. The arm ran on build ae0cff99 against the control above, paired by task, seed and run. The bars are the steward's (#2347): S3 no worse, pass no worse, fetch-then-fail not up, and a cost interval that includes 1.

| Bar | Control | show-outputs | Paired diff [95%] |
|---|---|---|---|
| S3 (large/medium job rate) | 0.722 | 0.711 | −0.011 [−0.089, +0.067]: met |
| Pass | 117/117 | 117/117 | 0: met |
| Fetch-then-fail | 0 | 0 | 0: met |
| Spend, show-outputs over control | | | 1.07 [0.93, 1.30]: met |

- **Exposure:** 7 of 117 sessions got a none that showed outputs.
  - **best-compatible-version, 3 of 3 fetched semver's `maxSatisfying` and passed.** Each session's own example had npm's prerelease rule wrong, and the outputs showed the module's answer.
  - **keep-valid-urls, 3, none fetched.** The candidates shown (zod's `isValidBase64URL`, validator's `isEmail`) were not matches.
  - **canonical-emails, 1.** It was shown validator's `normalizeEmail` and wrote its own.
- **Where it goes next:** P3 enters held-out set 2 as a fourth arm, as ruled. It stays off by default.
- **Files:** `p3-score.mjs` and its output, `p3-score.json`.

## Arms for item 1's hard set (#2876, steward 18:26 UTC 01-01)

`--arms` takes `plain`, `plain-offline` and `yakcc`.

- **`plain`** has Bash and the network, as a developer's agent does. On table tasks, the small model downloads the table (B35).
- **`plain-offline`** is the same session with WebFetch and WebSearch refused. Every Bash command runs through `harness/offline-sh`, in a network namespace with no route out (`CLAUDE_CODE_SHELL_PREFIX`). Claude Code's own calls to the model are outside the namespace.

**The disk is not isolated.** Claude Code's Read, Glob and Grep tools read the machine's files, so a package installed anywhere on the bench machine can stand in for the web. A plain-offline smoke read `mime-db`'s `db.json` from a global install. So run item 1's sets on a machine that holds no copy of a reference package outside the projects, and read `outsideLooks` on each row.

**Recorded on every row:**
- `timedOut`: the session ran into the 15-minute clock.
- `solutionBytes` and `imports`: the solution's size and the packages it imports.
- `depsAdded`: dependencies written to a `package.json`.
- `nodeModulesPackages` and `nodeModulesBytes`: what the session installed.
- `extraFiles` and `extraBytes`: other files left in the project, such as a downloaded table.
- `outsideLooks`: file-tool calls and shell searches outside the project.

`summarize` counts `timedOut`, `addedDependency` and `leftFiles` per arm.
