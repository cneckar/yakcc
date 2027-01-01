# Benchmarks

The fourth part of yakcc is the measurement that keeps the other three honest. Each suite under
`bench/` tests one claim, states its pass bar before it is run, and commits its results. This
document maps the suites to the project's goals and gives the current number for each, including
the ones that miss.

The release's claims, each with its bar and latest result, are on one page,
[yakcc.com/numbers](https://yakcc.com/numbers). It is generated at each deploy by
`website/scripts/current-numbers.mjs` from the committed results files and the latest runs on main
of the jobs that measure each claim, and redeployed when the ship gate finishes on main, so it is
not edited by hand.

## The ship gate

Before any benchmark: can someone outside this repository use yakcc at all?
[`bench/ship-gate`](../bench/ship-gate/README.md) packs the CLI, installs it into an empty
directory with npm, and walks a new user's path across all four parts: set up, let an agent see
the tools, shave, find, list roots, emit, build, remove. Each step names the issue that tracks it.
CI fails on a regression, and on a gap that closed without its expectation being flipped.
**Shipped means every step passes.**

```bash
node bench/ship-gate/gate.mjs
```

## The goals

| # | Goal | The claim to prove |
|---|---|---|
| 1 | **Trivial to adopt** | Using yakcc needs little or no change to an existing workflow. |
| 2 | **Cheaper than generating** | A small model that discovers existing code produces code as good as the best model writing it from scratch, for less. |
| 3 | **Less code** | A program built from atoms carries only the most efficient implementation it needs. |
| 4 | **Less attack surface** | A program built from atoms exposes only the interfaces its problem requires. |
| 5 | **Sound foundations** | Emission is deterministic and fast enough, the system works offline, and verification means something. |

## Where each goal stands

| Goal | Evidence today | Verdict |
|---|---|---|
| 1 Adopt | Setup smoke test passes 11 of 11 steps; emit-to-reusable takes about 1.8 s warm. In real Claude Code sessions (B18), installing yakcc costs about what plain sessions cost over the suite in its latest runs (0.83–0.96×), but more on small tasks (1.42–1.66×). On this repository's own work (B3), the edit hook found nothing to reuse: 0 hits, most edits declaring no new function. On real pull requests in other projects (B3 v2 run 2), nothing was kept on any scored helper task, and where there was nothing to reuse yakcc cost about 1.2× plain: on real work today the product costs a fifth more and returns nothing. Multi-turn coherence in real sessions (B5 live run 2) meets its bar only after a scorer fix made after the run: 11 of 12 as run (bar missed), 12 of 12 rescored, plain 12 of 12. | Setup is easy and the workflow is unchanged; the edit hook does not yet save anything on real work. |
| 2 Cheaper | On 42 tasks, a small model with routed discovery passes 0.93 at $0.00178 per correct answer against 0.74 at $0.00566 writing from scratch. The comparison against frontier models writing from scratch has not been run on this release: B34's frozen set of 20 tasks, drawn to be hard for the small model, had none it failed alone (300 of 300 plain sessions passed), so its bars read too few to read. | Strong direction; the headline claim is still open. |
| 3 Less code | B10 shave-and-emit passes 5 of 15 tasks (bar: 10; executed-functions floor is 8 of 15, #1997). B2 passes 156/156 cases at 1.86× `ajv`'s bundle (1.69× split, #2002); its 90% size bar is held pending the B10 decision (`DEC-BENCH-B9-B2-DESIGN-001`). | Not yet met end to end; B10 bar awaits owner decision. |
| 4 Surface | B10 carries transitive reachable-function reduction (5 of 15). B9's function-count bar is retired (`DEC-BENCH-B9-B2-DESIGN-001`); its active shape-escape bar misses on `parse-int-list` (1 escape) until catalog reuse supplies a tighter atom (#1998). | Not yet met end to end. |
| 5 Foundations | Zero outbound connections in airgapped use; emission determinism is tested in the engine. Native executables give Node's output on every benchmark program and start in 2 ms, but are 1.4 to 5.2 times slower than Node and about 33 MiB each. | Mixed. |

## Goal 1: trivial to adopt

| Suite | Measures | Bar | Result | Run |
|---|---|---|---|---|
| `v0-release-smoke` | A fresh project through init, hook install and first discovery, step by step. | All steps pass | 11 of 11 | `pnpm bench:v0-smoke` (CI: every push) |
| `B7-commit` | Wall-clock from code being written to it being atomized and findable, over 32 utilities. | ≤ 3 s aspirational, ≤ 10 s hard | Warm median 1.8 s on Windows, 3.1 s on Linux | `pnpm bench:commit` (CI: weekly) |
| `B5-coherence` | Whether a conversation stays coherent over many turns when code is replaced by references to atoms. Live (#1807): three-turn Claude Code sessions, plain against yakcc installed. | Mean ≥ 4.0 of 5; ≥ 90% of later turns coherent; ≤ 5% catastrophic. Live: regressions ≤ plain's; all turns pass ≥ plain − 0.05 | Mean 4.49; **later turns 76%, below bar**; catastrophic 0.6%. Live run 1: yakcc 10/12 conversations pass every turn, 2 regressions, plain 12/12 (not significant; reuse in 1 of 12). Live run 2 (#1999): **yakcc 11/12 as run (missed), 12/12 rescored with B18's scorer globals after the run; plain 12/12; 0 regressions; reuse on turn 1 in 5 of 12** | `pnpm bench:coherence:slice1`, `node bench/B5-coherence/live/run.mjs` |
| `B3-cache-hit` | Registry hit rate over real engineering sprints, by task category. Runs 1 (#1666) and 2 (#2000): 36 of this repository's own tasks after the 2026-12-04 snapshot, Haiku sessions with and without yakcc. | Boilerplate ≥ 60%, glue ≥ 30%, novel ≥ 10%; KILL below 30% boilerplate | **RED, KILL met, in both runs.** Run 1: 0 hits in 226 edit-hook events; 89% of edits declare no function, so the hook makes no lookup, and the rest found nothing within distance 0.3 (nearest 0.669). Run 2 (#2000, with module search, need-specs and a root catalog built at the tasks' base): 0 hits in 197 events (nearest 0.723); 30 of 36 sessions searched modules and 0 fetched one. Cost 0.98× without. Boilerplate n = 2, both regenerations of a generator's output. Classed before run 2 by what each task could have reused: an existing function for 3, a sibling pattern copied with edits for 7, nothing for 26. A search for the code to copy from, given the request text, put the target in its top 3 for 0 of the 7 (bar 4): missed. | `node bench/B3-cache-hit/harness/run.mjs`; see its README |
| `B3v2` | Reuse on real merged pull requests in other TypeScript projects, where there is something to reuse, and harm where there is not (#2089, DEC-BENCH-B3-V2-001). Each task is a pull request's text given to a Haiku Claude Code session on its parent commit, plain against yakcc init plus the project shaved. | ~~Capture: ≥ 30% of helper tasks keep a fetched module (KILL below 10%)~~, retired as mis-aimed (#2232). No harm: on tasks with nothing to reuse, cost ≤ 1.05× plain and pass rate within ±0.05 | **Both miss (run 2, 68 tasks).** Capture misses: nothing kept on any scored helper task (0 of 3, the KILL line). **No harm misses on cost: about 1.2× plain where there was nothing to reuse** (excalidraw and next-ai-draw-io pooled 1.22×, reactive-resume 1.20×, cal.diy 1.02×). **The claim (#2232): On real work today yakcc costs about 1.17× where there is nothing to reuse. On work in existing repositories (pull-request-sized tasks in five open-source projects), sessions wrote 48 functions of more than 15 lines in 93 tasks; none already existed in the project or in the corpus, and three had a published equivalent. yakcc has nothing to offer there to reuse, so its aim on such work is to cost nothing. Reuse is claimed where B16 and B18 measure it: tasks that need a generic operation a library module does.** The functions and the lookup are in `bench/B3v2/session-functions/` (each match shown by running; `lookup/table.md`). The capture bar is retired as mis-aimed: a helper task is one where a person wrote a new function, and for 18 to 19 of 20 such functions nothing published does the job (`bench/B3v2/supply/`), so it measured a kind of reuse that mostly does not exist. Most of the extra is more turns: a typical such task takes 4 more turns, mostly writes held until a search is made, and a search that finds nothing (`harness/cost-split.cjs`). airi's cost arms not run, by the steward's decision; its plain arm was run for the function count only (25 tasks). The cost bar stays open: the next measurement is a fixed random sample, 3 sessions per arm (`bench/B3v2/cost/`). | `node bench/B3v2/harness/report.cjs bench/B3v2 bench/B3v2/results/run2/claude-haiku-5-5.jsonl`; see its README |
| `B18-claude-code-session` | The hooked-session suite (#1666 item 1): real Claude Code sessions, plain against yakcc installed. Listed under goal 2. | See goal 2 | Latest (revision 8, r1854n + o, #1854): pass 1.00 with the scorer's standard globals (0.94 before them), S3 job 0.78, cost 0.81–0.89× plain, **small tasks 1.43× plain** (bar 1.42×) | See goal 2 |

## Goal 2: cheaper than generating

These five build on each other and share a corpus: 20 real npm packages, 528 modules, indexed
before any task was written.

| Suite | Question | Result |
|---|---|---|
| `B12-need-to-code` | Given a described need, is the right function found? | Held-out set of 172 queries: top-1 0.59, top-5 0.85. A confirmation step picks the right one 0.80 of the time. Finding small helpers one at a time costs more than writing them. |
| `B13-module-discovery` | Does discovery work better for whole modules? | Top-1 0.63, top-5 0.90 on large roots; a found module is a median 6.5× cheaper to reuse than to write. |
| `B11-reuse-economics` | Where is the break-even between composing from retrieved pieces and writing from scratch? | Harness validated offline; no live run. Retrieval surfaced 7 of the 29 atoms needed. |
| `B14-module-reuse` | End to end on a small model: write from scratch, always reuse, or route by task size? | All arms pass every test. Dollars per passing task: reuse −28%, routed −33%. Reuse costs more than scratch on small and medium tasks. Through the Claude Code hook path with the prompt hook (#1705): 0.96× routed. |
| `B18-claude-code-session` | Through real Claude Code (headless, Haiku 5.5), does installing yakcc change what a session writes and costs? | Plain Claude Code passes all 13 B14 tasks itself. With yakcc: pass 0.97, **cost 1.04× plain [0.95, 1.16]**, a shown candidate taken in 4 of 39 sessions (bar: target in 40% of large tasks; **10%**). After #1811 (portable build first, builds folded across extensions): pass 1.00, 0.93× plain [0.79, 1.07], candidates taken in 10 of 30 large and medium sessions, **target 23%**. After #1822 (reuse gate, runnable bundles written by the tool): every session fetched a module or said why not; target 50%; pass 0.95; **cost 1.05× plain [0.61, 1.95], small tasks 1.82×** (the largest module, 0.20× plain). After #1828 (a fetch line per card, NONE said in the code): pass 1.00, **cost 0.83× plain** [0.51, 1.44], target 53%; **small tasks 1.42×**. |
| `B19-need-specs` | Does an executable need-spec decide the module that does the job? (#1854) | Oracle specs for B14's 13 tasks: a module that does the job decided for **12 of 13**, no false reuse (r0 6, r1 10, r2 on). The prompt hook's top candidate does it for 5. Tuned on the oracle's own misses. Haiku-written specs (S2, held out): 8 of 13 blind; 10 of 13 through the current tool, **1 false reuse** (bar 0: not met). |
| `B22-need-fit` | When a session gets more than it needs: the instructions, the unit of discovery, or discovery itself? (#2008) | Stage 1 (discovery, hand-written tight specs): fit ≤ 2 on ≥ 80% of pairs whose floor exists, no false reuse | Stage 0 (15 broad/narrow pairs, 2,450 roots): a tighter root exists for 3, nothing tighter for 4; for 7 narrow needs **no root of their own** (4 need the broad routine with fixed arguments, 3 need glue); 1 is not a named root. **Stage 1: 4 of 7, a miss**; no false reuse. Fixed: a file's anonymous export (toposort, ms) could not be run or fetched. **Stage 2** (a model writes the spec): shipped 1, least 2, writer 3 of 7 (bar 4), **missed**. **Stage 4** (sessions on 15 jobs): **0 of 7** (bar 3), **missed**. Every session specced the whole job once and wrote every part. First misses: supply 8, discovery 3, statement 3, unit 1. Telling sessions to search the parts was tried: still 0 of 7, not adopted. **The tool asking once (#2023)** was tried: stage 2 with an answer round 2 / 3 / 3 of 7, stage 4 0 of 7 (no session answered), B18 small tasks 1.44×; not adopted | `node bench/B22-need-fit/harness/stage0.mjs`, `stage1.mjs`, `stage2.mjs --arm <a>`, `stage3.mjs` |
| `B23-ui-components` | Are UI components work where something published could be reused across new projects, and would offering it pay? (#2284) | Lookup: an equivalent (≤ 15-line wrapper passing the task's rendered check) for ≥ 1 in 3 components. Shown arm: ≤ 0.80× plain cost (median of per-task ratios), pass ≥ plain, offer used in ≥ 2/3 of sessions | 60 plain sessions on 20 tasks, 58 pass, none brought in a library. **Lookup: 21 of 60, met narrowly** (7 tasks, Radix and Base UI). **First shown run (7 tasks × 3, package offered but not installed): 1.08× (95% CI 0.91–1.27), pass 20/21 against 21/21, offer used 7/21: no bar met.** Sessions that used the offer left 28 lines of component code against 73. **Run as specified (package installed before the session): 0.91× (95% CI 0.79–1.02), pass 20/21 against 21/21, offer used 5/21: no bar met.** Where used, 30 lines against 75. Not worth building now | `node bench/B23-ui-components/harness/run.mjs [--arm shown|installed]`, `lookup/run-wrapper.mjs`, `shown/score.mjs [--arm installed]` |
| `B16-frontier-parity` | **The core claim.** Does a small model with the library match the best model without it? | Phase 2 (#1655): on the 12 tasks the small model cannot write, against Sonnet, Opus and Fable from scratch. **Cost holds**: 1–4% of the frontier model per correct solution. **Parity holds only with forced search**: 0.93, as Opus, at 1/74 of its cost. The preregistered routed arm fails parity (0.75): it writes the national-ID checks itself, wrongly. On the 30 easy tasks routing does no harm; forced search costs 2.2× scratch there. See `results/phase2/report.md`. Phase 3 (#2001), **`G-haiku`, Claude Code with yakcc as shipped**, nothing telling it to search: **parity missed** (−0.13 [−0.25, −0.02], bar ≥ −0.05), cost holds (0.14 of the one-shot model), lift 0.78, easy-task pass holds (−0.04) but **costs 7.6× a single scratch call**. All 6 hard semver tasks it fetches a module for pass 5/5; the national-ID checks fail, as in phase 2. See `results/phase3-session/report.md`. Phase 3b, the same arm rerun on the build after #2022 step 3: **parity still missed** (−0.09 [−0.22, +0.02]). Cost and lift hold, and easy-task cost is 7.1×. The Czech and Bulgarian checks rise to 4/5 each, through validator's internal per-country helpers, not specialization. `coerce-version` falls to 2/5. See `results/phase3b-session/report.md`. Phase 5, the same arm on 11 hard tasks × 15 seeds (165 sessions): **parity missed narrowly** (−0.042 [−0.109, +0.018]; the lower end must be > −0.10). See `results/phase5-default/report.md`. **Phase 6, the one rerun after #2200 and #2201, which replaces phase 5 as the number: parity holds narrowly** (−0.036 [−0.091, +0.012]), mean pass 0.93, $0.0116 per correct solution. It differs from phase 5 by one session: 12 fail against 13, in the same tasks and the same way, each on one edge input. The bench index also grew from 2,450 to 3,143 modules between the runs, so the change cannot be credited to the funnel fixes alone. See `results/phase6-default/report.md`. |
| `B34-frontier-set` | The site's first claim on this release's pack (cneckar/yakcc#2876 item 1, B32's protocol): on held-out tasks the small model fails alone, does it with yakcc pass within 5 points of a frontier model writing from scratch, at a fifth of its cost per correct answer or less? | **Too few to read.** Twenty tasks were written and frozen (main 0467a59a, pin starter-pack-2026-12-31-c78ddb0ab248), each naming a standard, grammar or published format with a brief spec, the recipe B16 found hard. On the screen, plain Haiku on main f1f00af6 passed all 20 on every one of 15 seeds (300 of 300, $2.14), so none is hard, and the bars need at least 3 (the README's rule 3). No other arm runs, and the set is not drawn again; a harder set would be a new one, frozen before it runs. See `bench/B34-frontier-set/results/hard.json`. |

What these say so far:

- Reuse wins at **module scale** and for knowledge-heavy problems (hashes, check digits, version
  grammars, RFC formats), where a small model writing from scratch is simply wrong.
- Reuse loses at **small-helper scale**, where search costs more tokens than the code.
- So the agent should **route**: write trivial things, search for the rest. The routed arm is the
  cheapest in every run.

`B4-tokens-v5` is an earlier test of the same claim on the production tool path. It is kept for
one result that still guides design: when discovery auto-accepted a match, 58 of 64 runs (91%)
passed; when it returned a list for the model to choose from, 6 of 44 (14%) did. Its aggregate
numbers are not a fair test (its registry was built from the tasks' own answers), which is what
B16 corrects.

Run the B16 analysis from `bench/B16-frontier-parity/harness/`; its `PROTOCOL.md` is the
protocol of record, `PHASE2-PROPOSAL.md` the plan for phase 2, and
`results/phase2/report.md` its results.

### Measured: on tasks the small model gets wrong, the session that reuses the checked function gets them right

B16 phase 14 (12-24, #2346). Haiku Claude Code sessions ran with yakcc installed as `init` installs it, on the 10 hard tasks, 15 seeds each, with five gate variants. Sessions are split by whether they fetched a module; the counts are passes over sessions:

| tasks | fetched a module: passed | did not fetch: passed |
|---|---|---|
| the two national-ID checks (`bulgarian-egn-valid`, `czech-birth-number-valid-brief`) | **83 of 93** | **20 of 57** |
| the Czech check alone | 53 of 58 | 0 of 17 |
| the other 8 hard tasks | 543 of 547 | 39 of 53 |

On the ID checks, what a session fetched was validator's per-country function (`bgBgCheck`, `csCzCheck`). A gate variant that made sessions fetch less, `evidence` on the Bulgarian check and `gentle-gate` on the Czech, lost correct answers in the same proportion. That's why `evidence` was not adopted.

**Limits:**
- **Size:** two tasks carry the effect, with 15 seeds per arm per task. It's a signal.
- **Not randomized:** whether a session fetches is the session's own choice, not assigned. Sessions that fetch may differ in other ways. The arms that changed how often sessions fetched are the closest thing to an experiment here, and they point the same way.
- **Cache:** every session started with the embedding model already cached.
- **B18:** its tasks are easy enough that every session passed either way. There the split shows nothing, and is reported anyway.

Every B16 and B18 report carries this split from now on. Both paired scorers print it as `passByFetch`: `bench/B16-frontier-parity/harness/paired.mjs` and `bench/B18-claude-code-session/harness/paired-2347.mjs`.

### Seen: examples that cannot tell the difference let the wrong module through

From the first-ten-minutes rerun on main d2fa34d7 (12-25, #2634 item 9). The transcript, with machine paths replaced, is `bench/first-ten-minutes/crc32-session.jsonl`. It is the guide's request 3 as the guide then worded it: *"Add a function `crc32(text)` that returns the CRC-32 checksum of a string's UTF-8 bytes as an unsigned number."*

1. The agent began to write without looking. The edit hook held the write once.
2. The agent called `yakcc_lookup` with need "the CRC-32 checksum … of a string's UTF-8 bytes" and three examples, all ASCII: `"123456789"` → 3421780262, `""` → 0, `"hello"` → 907060870.
3. The lookup answered `Decision — reuse @allex/crc32@1.0.4/lib/crc32.js#crc32: the only candidate that reproduces every example`. The agent fetched it.
4. The agent read what was written and said: *"The bundled `crc32` is not UTF-8 correct. Its string path uses `charCodeAt`, which takes UTF-16 code units, so any character above U+00FF gets wrong bytes. The lookup only tested ASCII examples, so it missed that."*
5. It removed the module, wrote its own with `TextEncoder`, and checked it against Python's `zlib.crc32` on accented, CJK and emoji text.

Checked by hand: the module and zlib agree on `"123456789"` (3421780262). On `"héllo"` the module gives 2443161349 and zlib 2654700086; on `"日本語"` the module gives 4294967040 and zlib 2819314405.

**What it shows:** the atom is faithful to its package, which hashes UTF-16 code units, so the pack was not wrong. The lookup checked behaviour only on the examples it was given. Those could not tell the two encodings apart, and the answer said "reuse" without saying how little it had checked. The agent's own reading was the last line, and it held. A decision by running is only as good as the examples' reach into the need.

**What changed because of it:**
- `stats` no longer counts a fetch the session then removed. It names it after "Fetched, then removed:" (item 10, cneckar/yakcc#2651).
- The guide's request 3 is now one whose module is right for the words (a JSON Pointer token, `rfc6902`'s `escapeToken`). The guide says "reuses" only for a request that reuses in at least 9 of 10 runs, and says what each request did in its ten (item 9).
- The lookup will say when its examples were ASCII only, and ask for a non-ASCII one when the need names an encoding (item 9, in development on B18 and B16).

### Seen: textbook examples decide `reuse` of a different distance

Found by checking, not in a session (12-28, cneckar/yakcc#2347). This is the second example seen of examples that do not reach the need, and the first where the lookup decides `reuse` wrongly rather than missing a module.

- **The need:** held-out sets 1 and 3's `edit-distance`, the Levenshtein distance. The examples are the task's first four cases, the textbook pairs (`"kitten"`/`"sitting"` → 3, and so on).
- **The answer:** on the pin of 12-27 (`starter-pack-2026-12-27-2fb50d96a6f4`), the lookup decided `reuse` of `@magikmaker/email-validator@0.1.0/dist/index.cjs#editDistance`, "the only candidate that reproduces every example".
- **Why it's wrong:** that module computes the optimal string alignment distance, which also counts a swap of two neighbouring characters as one step. Its own card says so: "Levenshtein (insert, delete, substitute) plus the swap of two neighbouring characters". No textbook pair contains a swap, so the examples can't tell the two apart. On `("ab", "ba")` it returns 1, where Levenshtein returns 2. Given all of the task's cases as examples, the lookup answers `none`.
- **What it shows:** "No wrong reuse" has been 0 in every recorded session. That holds only because of which modules were in the pack when those sessions ran. The module is right for its own job, and it stays in what the lookup runs.

**What may catch it:** a `reuse` answer that shows the module's outputs on inputs made from the session's own examples, under measurement in cneckar/yakcc#2762. Until it passes, the case stays on the none-replay's known list.

**A third case, the same night:** set 1's `iban-valid`, given four valid IBANs that all expect `true`, sometimes got `reuse` of `semver-parser@4.2.2/modules/common.js#isString`. That function returns `true` for any string. It surfaced only on some calls, because which candidates run inside the time budget varies from call to call. Since the steward's ruling at 01:45 UTC 12-28:
- When every example expects the same result, the lookup decides nothing from them. The decision is `same-result-examples`, and the answer asks for an example whose result differs. A throw counts as a different result.
- A `reuse` decided while candidates were left unrun now says it was the only one of those run, and how many were not run.
- On a replay of the 113 recorded lookups with examples (set 1 on the pin, and the guide's thirty), no decision changed.

### Stated, not engineered: what yakcc costs where there is nothing to reuse

Steward ruling 12-25 11:40 (#2347, #1667). For this release, the cost on work with nothing to reuse is stated, and no mechanism reduces it:

- **Small tasks:** about 1.2 to 1.3× plain. Set 3's none tasks cost 1.21×. The same seeds cost 1.27× [1.14, 1.42] run one at a time and 1.26× [1.12, 1.45] six at once (`bench/B27-held-out-3/diagnostic/`).
- **Real repository work:** 1.01× [0.83, 1.25] (B3 v2 cost run).

**Where it goes:** in each request, yakcc's context is about 3,500 tokens larger than plain's (first request: 25,332 against 23,029). That extra comes from three things:
- the prompt hook's three cards (about 1,630 characters);
- the instructions (about 1,370 characters);
- the two tools (about 2,750 characters).

On top of that, the session makes the lookup the cards ask for.

**Without the cards and the lookup,** the rules and two tools alone add about 1,900 tokens a request, about 1.07× plain. That figure is an estimate, not measured. Shortening them is a change to the product surface and waits for the tag.

**Tried and stopped: a floor on how strongly the best card must match.** The idea: show no cards and require no lookup when the best card is weak. I replayed the prompt hook's own search on every task prompt, using `searchModules` with k = 3 over each run's module index. The strength was the strongest card's dense similarity.
- The fused score the hook sorts by is rank-based, so it can't be a floor.
- Raw BM25 separates nothing.

Results:

| threshold | none-task sessions spared (sets 2, 3) | fit-task reuses lost (sets 2, 3, B18) |
|---|---|---|
| 0.600 | 90 of 360 | 4 of 312 |
| 0.625 | 240 of 360 | 4 of 312 |
| 0.640 | 240 of 360 | 19 of 312 |
| 0.650 | 360 of 360 | 37 of 312 |
| 0.680 | 360 of 360 | 53 of 312 |

**Why the floor was stopped:**
- The only threshold that spares most none-task sessions (0.625) sits 0.005 under a real reuse: B18's `deep-copy`, at 0.630.
- Five fit tasks with real reuses lie inside the none tasks' range (0.557 to 0.650), four of them B18's large and medium tasks.
- B16's reuses are all above 0.669, so B16 doesn't move the window.
- On real repository work (B3 v2's cost sample), the seed library alone already puts 58 of 94 tasks above 0.625. That is a lower bound, so a floor there spares at most 38%.
- A threshold fitted that tightly to 39 prompts would be tuned to them.

The rows behind the table:
- `bench/B26-held-out-2/results/held-out-2.default.jsonl`;
- `bench/B27-held-out-3/results/held-out-3.default.jsonl`;
- `bench/B18-claude-code-session/results/claude-haiku-5-5.nr{a,b,c}ctl.jsonl`;
- `bench/B16-frontier-parity/results/phase9h-ctl/rows.jsonl`;
- `bench/B3v2/hook-scores/b3v2-seed.jsonl`.

The replay and the curve are in `bench/B27-held-out-3/diagnostic/card-floor/`.

## Goal 3: less code

| Suite | Measures | Bar | Result | Run |
|---|---|---|---|---|
| `B10-import-replacement` | Functions transitively reachable when a task imports an npm package versus uses atoms. | Three bars ([DEC-BENCH-B10-V2-001](decisions/DEC-BENCH-B10-V2-001.md)), rooted at the task's own call: never more than the package on all 15; within 1.25× of what the task needs on ≥ 12, the task's own functions left out of what is shipped; on two thirds of the tasks that need under half their package, at least 90% of the package functions the task does not need left out (both amended 2026-12-21). The need is measured at every export of the package the task calls, as one closure, apart from what is shipped. Reduction is the headline. | **Miss** (2026-12-20, task root, need measured by the harness at every export the task calls): Never worse 15 of 15, Tight 9 of 15, Reduction 4 of 9. date-fns ships 4–19 of 478 (need 3–18), jsonwebtoken 73 and 207 (need 72 and 206), validator 25 of 511 (need 23, since its modules' load-time work is shown pure), semver 77 and 78 (need 75 and 17, since a CommonJS module of lone arrows splits); lodash 692 (need 100 and 20) still ships the whole package, a module that is one statement, and coerce-semver keeps what semver's modules run at load (#2128). Reduction 4 of 10, Tight 10 of 15. Under the bars amended 2026-12-21, and the load-time purity rules a held-out census kept (four of fourteen; `bench/load-purity-census`), shaved fresh: **Never worse 15 of 15, Tight 11 of 15, Reduction 6 of 10. A miss.** Validator ships 511 of 511 again (need 23); lodash's two tasks ship 692 of 692 (0% of what they do not need left out); coerce 78 (41%). | `pnpm bench:import-replacement`; arm A: `harness/shave-emit.mjs` |
| `B2-bloat` | End-to-end `ajv` (`Ajv2020`) shave, emit and 156-case correctness, plus bundle-size telemetry. | Correctness: zero holes, 156/156 cases. **Size bar (≥ 90% smaller) held pending B10 decision (#1997)** ([DEC-BENCH-B9-B2-DESIGN-001](decisions/DEC-BENCH-B9-B2-DESIGN-001.md)). | **Correctness pass (156/156, 0 holes); size telemetry 1.86× larger** (2026-12-12, #2002): 237,718 bytes against `ajv`'s 127,705 (1.69× with `--split`). `Ajv2020` reaches 863 of 867 source functions, so emitting `ajv` cannot shrink it by 90%. Cross-package deduplication measured at 0.02%. | `node bench/B2-bloat/harness/shave-emit.mjs`; tests: `node --test bench/B2-bloat/test/*.test.mjs` |
| `B34-fetch-footprint` | For every pinned starter root: what a fetch writes (files, bytes, lines, imports, functions) against `npm install` of its package (files, bytes, packages) and against the root alone, tree-shaken by esbuild. No model call. | Stated before the first run (cneckar/yakcc#2876 item 5): imports 0 in every fetch; fetch bytes below install bytes for every root. Against the tree-shaken root: reported, not a bar. | **Both bars met** (2026-12-31, 252 roots, `starter-pack-2026-12-31-8037506a9653`): 0 imports on all 252, and every fetch smaller than its install (median 938 bytes against 88,366, 1.4%; install median 1 package, at most 6). Against the root alone, tree-shaken, the fetch is **larger on ES-module roots** (median 1.13×, 125 roots) and smaller on CommonJS ones (0.17×, 127 roots, which esbuild cannot tree-shake); larger on 86 of 252, worst 6.4× (`serializePort`: its parameter's type declarations around a three-line function). | `pnpm --dir bench/B34-fetch-footprint install`, then `node bench/B34-fetch-footprint/run.mjs` (README); nightly `fetch-footprint` |
| `B15-upsert-dedup` | When new code is stored, is existing equivalent code recognized? | | Target found 0.97 of the time; 9.7% false equivalence. | `bench/B15-upsert-dedup/harness/run.mjs` |

## Goal 4: less attack surface

| Suite | Measures | Bar | Result | Run |
|---|---|---|---|---|
| `B9-min-surface` | Adversarial input refusal, shape escapes, in-shape equivalence and host capabilities of yakcc's output versus a model's direct output. | **0 shape escapes**, `≥ 95%` `REFUSED-EARLY`, 100% equivalence, no extra host capabilities. **Axis 1 fn/LOC pass bars retired** ([DEC-BENCH-B9-B2-DESIGN-001](decisions/DEC-BENCH-B9-B2-DESIGN-001.md); B10 carries transitive fn reduction). | **Miss on shape escapes** (2026-12-05 dry run, pre-catalog): 1 shape escape on `parse-int-list` (0 on the other five), matching Arm B's `JSON.parse` because no catalog root was found; capabilities none / none. `harness/shave-emit.mjs` now supports `--registry` catalog search; rerun tracked in #1998. | `node bench/B9-min-surface/harness/shave-emit.mjs --registry <path>`, `run.mjs --arm-a` |
| `B10-import-replacement` | See above. Reachable functions are the surface a dependency brings in. | The Reduction bar | **Miss** (see above) | |

## Goal 5: foundations

| Suite | Measures | Bar | Result | Run |
|---|---|---|---|---|
| `B6-airgap` | Outbound connections across a seven-step CLI flow in airgapped mode. | Zero | 0 outbound, 0 failed steps | `pnpm bench:airgap` (CI: every pull request) |
| `B17-native` | Native executables built by yakcc against Node running the same source, and against hand-written C: speed, peak memory, startup, size, build time. Programs: SHA-256, JSON, a route trie, yakcc's contract-id command. | Output equals Node's; ≤ 2× Node; ≤ 10× C; memory ≤ Node's; startup ≤ ¼ of Node's; size ≤ 10% of Node's | **Every bar passes on 2026-12-14's committed run** (after #2112): json 1.85× and http-routing 1.57× Node, json 7.92× C, json 343 against 400 MiB, startup 0.16×, size 9.0% of Node's at most (2026-12-13's after #2106: 1.89× and 1.88×, size 9.6%). Earlier: output equal on all; startup 0.15×; **size passes**: 10.1 MiB, 10.38 MiB for contract-id-cli (bar 10.42 MiB), from one section per function linked with gc, no unwind tables, number clones only for functions of ≤ 60 operations and loops lowered twice only up to 100 (#2025). **Speed 0.8× to 3.1× Node (integer math 1.3× Node, 3.5× C, and json 2.0× Node, 8.9× C: under both bars; http-routing 2.8× Node misses, after split's parts made one-byte, a Map's method at its call site's cache and words made before the isolate made one-byte: 11% fewer instructions; then V8's IntToCString's digit loop on integer division: 2% fewer; then a string's slice and split at the call site: 5% fewer; slice copying bytes: 1% fewer); json's memory 1.2× Node's (478 MiB: the collector at once what is live, 56-byte objects, JSON.parse's objects at their size, raised C's struct copies making no BigInts)**; then json's memory 343 MiB against Node's 400 on a local run (JSON.parse's key cache probing, loop iterators in their frames) (JSON.parse's keys shared; integer math's element writes and compound assignments inline, its numeric loops lowered twice behind a guard on their carries, arrays, typed arrays, module bindings and bounds) | `pnpm bench:native` (CI: weekly) |
| `proof-requirement` | How `proof_requirement` modes change resolution. | | **Scaffold only; not run.** | `bench/proof-requirement/` |

Determinism and cross-target agreement are tested in the engine, not here; see
[EMISSION.md](EMISSION.md#determinism).

## Each suite's field metric

The north stars are ratios over the reuse funnel's events, defined once in
[`north-stars.ts`](../packages/contracts/src/north-stars.ts) (#2032,
[DEC-FIELD-FEEDBACK-001](decisions/DEC-FIELD-FEEDBACK-001.md)). A lab suite that reports a figure
with a field metric's id computes it with that code, over the events its sessions recorded. In
the field, `yakcc stats --funnel` reports the same ids for this machine, and the weekly report
compares them per model, client, prompt revision and arm ([FIELD-REPORT.md](FIELD-REPORT.md)).

The project's own code is in no reuse rate, in the lab or the field (the steward's ruling 3, #1667
12-23 14:40): a root shaved from the project, or of a package one of the project's `package.json`
files names (calcom's `calcom-monorepo@0.0.0/…`), is sent as `own`, without its id. Its searches,
fetches and kept modules are reported beside the rates (`own` in the report, `ownKept` in a row),
not in them. A self-fetch is not reuse.

| Suite | Lab figure | Field metric | Computed by the shared code in the lab |
|---|---|---|---|
| `v0-release-smoke` | Setup steps passing | `adopt.error-sessions` | No: the smoke test records no funnel events |
| `B18-claude-code-session` | Mechanics (MCP connected, hook failures); H3 target fetched on large tasks; cost per pass | `adopt.error-sessions`, `cheaper.fetched-per-request`, `cheaper.kept-per-fetch`, `reuse.decided-per-search` | Yes: `analyze.mjs` reports `northStars` over each session's recorded events (runs from #2032 on). H3's "fetched the task's target" stays a lab-only figure: the field cannot know a target |
| `B3-cache-hit` | Registry hits per hook event; sessions searching and fetching | `reuse.fetched-per-session`, `cheaper.fetched-per-request` | Yes: `analyze.mjs` runs `yakcc stats --funnel --json` on each arm's telemetry. Hits per hook event are the version-2 edit hook's, with no field counterpart |
| `B22-need-fit` stage 2 | Searches deciding a module; specs refused | `reuse.decided-per-search`, `statement.examples-per-search`, `statement.refused-per-spec` | Yes: `stage2.mjs` reports `northStars` over each search as the MCP server records it (`eventForCall`) |
| `B22-need-fit` stage 3 | Fit: decided closure over the least that does the job | `less-code.closure-decided`, `statement.searches-per-request` | Partly: the field has the decided closure, not the floor, so fit itself is lab-only |
| `B16-frontier-parity`, `B14-module-reuse` | Pass rate and dollars per correct answer against scratch | `cheaper.kept-per-fetch`, `reuse.kept-per-session` | No: these suites record no funnel events. In the field, `kept` is recorded at a session's end since #2031, and a session with none gives a null, not a zero |
| `B10-import-replacement`, `B2-bloat` | Reachable functions, bundle size | `less-code.closure-decided` | No: these measure emitted programs, not sessions |
| `B9-min-surface` | Shape escapes, capabilities | `attack-surface.effects-over-allowed` | No: no event carries a kept module's effects yet; the field value is null |
| `B6-airgap`, `B7-commit`, `B17-native`, `B5-coherence`, `B12`, `B13`, `B15`, `B19` | Offline, speed, size, coherence, retrieval | None | No field counterpart |

## What is missing

Listed in priority order in [ROADMAP.md](ROADMAP.md#4-measure):

- A routing rule that does not rely on the model's own judgement of a task (#1705). B16 phase 2
  showed routing is what separates parity from its failure.
- What the shave-and-emit runs of B10, B9 and B2 need next ([DEC-BENCH-B9-B2-DESIGN-001](decisions/DEC-BENCH-B9-B2-DESIGN-001.md)):
  - for B10 (#1997), owner decision on the bar: 5 of 15 pass, and even the executed-functions floor reaches at most 8 of 15;
  - for B2 (#2002), `ajv` passes 156/156 cases at 1.86× (1.69× split) because `Ajv2020` reaches 863 of 867 source functions; its 90% size bar is held pending the B10 decision;
  - for B9 (#1998), Axis 1 fn-count bar is retired; rerun against its active shape-escape, refusal and capability bars with catalog search (`session-arm-a.mjs` / `shave-emit.mjs --registry`).
- Reuse through the edit hook on real work: B3 found none in either run (see goal 1). Reuse in
  sessions comes through the session's own search (B18). In B3 run 2 that search had a module index
  built at the tasks' base, and no session fetched a module.

## Rules for a suite

1. **State the claim and the bar first.** Write `PROTOCOL.md` or the README's hypothesis before any
   live run, and record any later change with its reason.
2. **Never synthesize the corpus from the answers.** The library must exist before the tasks do.
3. **Count everything.** Sum token usage over every call, not the last turn.
4. **Commit results as data**, with the platform and date in the file name, and do not edit them.
5. **Report a miss as a miss.** A suite that fails its bar stays in this document with the number.
6. **Field needs suggest tasks; they never become a corpus** (#2033). What `yakcc commons wanted`
   shows, the needs no module met in the field, may suggest a new task, written fresh by someone
   who has not seen what the library was then made to answer. A benchmark's tasks are never copied
   from those needs, and a library shaved because of them is never scored on them: rule 2, from
   the other side.

## Continuous checks

| Workflow | Runs | When |
|---|---|---|
| `ship-gate.yml` | The ship gate | Push to main, nightly, and pull requests touching the CLI |
| `pr-ci.yml` | Lint, typecheck, build, the changed tests, B6 | Every pull request |
| `duc-coq.yml` | The Rocq proofs of the graph layer | Changes under `packages/duc/coq` |
| `v0-release-smoke.yml` | The setup smoke test | Push to main, weekly |
| `bench-b17-native.yml`, `bench-b7-commit.yml` | B17 on x86-64 in three builds, one job and one artifact each (C library and the runtime compiled; no C library, compiled; no C library, shaved), and AArch64 under QEMU; B7 | Weekly; B17 also by hand |
| `nightly.yml` | The whole test suite (`node scripts/nightly-tests.mjs`): every package in turn, and `packages/duc` file by file in eight jobs, each with an outcome, a time and a kept log. The only run of it: a pull request runs its own tests. Also main shaved twice from nothing, in two jobs with no cache: the two manifests must be byte-identical, verify is asked of them, and when the committed manifest lacks roots they hold, the merge is proposed as a pull request (`scripts/bootstrap-twins.mjs`). The job fails on two shaves that differ and, from the 12-30 run, on a night with same-text roots that no pull request merged since the previous night claims; this is yakcc's self-shave gate (DEC-VERIFY-CI-GATE-001; `bootstrap.yml`, which ran verify advisory per push, was removed 01-01). | Nightly |
| `self-shave.yml` | Two-pass self-shave equivalence | Manual |
