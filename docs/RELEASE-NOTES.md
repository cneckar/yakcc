# Release notes: 0.9.0-rc.1

**0.9.0-rc.1 is the release candidate of yakcc 0.9.0, an alpha.** An agent working in your project looks up verified modules from a starter pack of 252 functions from 80 real packages, reuses one where it does the job the agent's own examples ask for, and writes the code itself where nothing does. **Exit criteria 1 to 6 of cneckar/yakcc#2345 are met**, on the bars as they stand for this release:
1. fresh-install parity;
2. a resilient start;
3. green CI on main;
4. latency;
5. autonomous lift, on the job-rate bar of 0.75 the owner set for this release on 12-31;
6. clean output.

Criterion 7, outside use, gates 0.9.0 and not this candidate. Where a bar was changed before it was measured, the change is said where the number is. What 0.9.0 is held to is said beside each bar it changes.

These notes are kept by lane:reuse (cneckar/yakcc#2345; the steward, 13:00 UTC 12-26) and checked against main by lane:c before the tag (the steward, 14:57 UTC 12-31). They claim only what is measured, and each number links to where it was measured.

## What works

**Install and start**
- `npx @yakcc/cli init` sets up a project on macOS, Linux and Windows. The install smoke runs on every pull request that can break it.
  - Following [the first ten minutes](FIRST-TEN-MINUTES.md) as written: a correct reuse and a clean uninstall. Setup took 21 s when that walkthrough ran (12-25), before `init` also built the search index and made the starter roots runnable (below); on the release candidate (01-01, the packed 0.9.0-rc.1 on a fresh `HOME`, `init --local`), `init` took 66 s end to end, the CLI's download included: 13 s for the search index and 23 s for making the 252 roots runnable, on a 4-core container that was also running other work. The walkthrough's commands run as written, and its `init` block is what `init` prints (gate step `docs-commands`).
- **With the commons unreachable,** `init` still finishes with the starter pack present (gate step `init-commons-unreachable`: bar 60 s refused and 90 s silent; CI run on 1fe4870b, 12-26):
  - 42.2 s when the host refuses;
  - 55.6 s when it never answers;
  - with `--airgapped`, a lookup makes no connection.

  On 12-22 these were 2.9 s and 17.8 s. Since cneckar/yakcc#2636 (12-25), every `init` also builds the search index and makes the starter roots runnable, so the first lookup does neither (locally, 6 s and 16 s of a 32 s `init`). Over 19 CI runs on 12-26, refused took 25.5 to 43.6 s, against `init`'s own bar of 60 s (the steward, 21:40 UTC 12-26, #1667).

**Finding and fetching a module**
- **Speed** (gate steps `lookup-latency` and `first-lookup`, CI run on 1fe4870b, 12-26):
  - The compact lookup's p95 is 11 ms (bar 300 ms, 200 calls).
  - A lookup that decides by running candidates on the agent's examples has a p95 of 0.8 s (bar 5 s, 120 calls).
  - The first lookup takes 1.2 s (bar 5 s, median of three).
- **A fetch writes the module into the agent's file as `yakcc emit` writes it** (cneckar/yakcc#2655): plain TypeScript, no imports, with its provenance. A fetch refuses a module that does not lift back to its stored graph. Otherwise it writes the module, or says when it will, and it answers within 30 s (gate step `fetch-within-budget`; ten runs answered in 19.6 to 19.9 s on a root whose readable text takes about two minutes), including the first fetch after a shave of a large package (validator's `csCzCheck`, a 4,207-line closure, on a fresh registry of 18 packages: 63.8 s before the fix of 12-27, 15.1 s after). Where `tsc --strict` refuses the typed text, it writes the text without the types it could not check (gate step `fetch-types-unchecked`). Where the readable text is not ready within 15 s, it writes the emitter's own text, or, where that text does not lift back either, writes nothing and answers that the module is being prepared and when to fetch again; a second such answer says how long it has run and is left, and that writing it by hand is reasonable when that is more than a minute (a lookup that picks a module starts preparing it at once); either way the readable text is ready for the next fetch. The answer says which (`written`). Every fetched module is checked nightly over all 252 starter roots. This applies to your own shaved packages too, where until the fix (steward, 17:45 UTC 12-26, #1667) a fetch could write nothing. It now writes a module in as many sessions as the raw lowering did, but at a higher cost (see "Stated limits": fetching from a pack with no precomputed readable texts).
- **A fetched module carries the notice of every package whose code it carries** (cneckar/yakcc#2960 row 6): the file's header names each package and version, its licence and each copyright line recorded when it was shaved, or says none was recorded, and the fetch writes each licence text into `THIRD-PARTY-NOTICES.md` at your project root, once per package, touching nothing else in that file; without `into`, the answer carries every such entry. A module whose closure calls functions shaved from another package credits that package too, and a function that several packages hold with the same code credits each of them. A module of one package is written as before. Commit it with the project. A registry from before this release has no notices for the packages it shaved until they are shaved again, and the starter pack's modules carry theirs once a seed built with this release is pinned; until then their header says none was recorded (gate step `fetch-notices`).
- **`yakcc emit --target ts` locks its roots' package notices** (cneckar/yakcc#2960 row 6): each root's entry in `yakcc.lock.json` names the package it came from and its version, its licence, each copyright line and the licence file's name recorded when it was shaved, or says why none is recorded. A root given by hash is credited to every package whose catalog covers a definition with it. `federation mirror` carries each package's notice with its catalog, so a root emits from a mirror with the same lock. The emitted file's header is unchanged: it holds only what the roots' content determines, and another registry may hold the same root from another package.
- **`yakcc_compile`, `yakcc compile`, `yakcc build` and `yakcc_reference` credit every package a module carries** (cneckar/yakcc#2960 row 6): a module credits each package whose code any of its blocks is, not only its entry's. With the source, `yakcc_compile`'s answer carries the `THIRD-PARTY-NOTICES.md` entry of each such package (its version, licence, copyright lines and licence text as recorded at its shave) and a sentence to add it there, or says why none is known, as `yakcc_get_module` does without `into`. `yakcc compile --target ts` writes a `yakcc.lock.json` beside `module.ts`, in `yakcc emit`'s format, whose root's `notice` names them; it writes no notices file, since its output directory is build output. `yakcc build` adds their entries to `THIRD-PARTY-NOTICES.md` at your project root, once per package, so a second build leaves the file as it was. `yakcc_reference`'s answer carries the entries that `build` will write, and the manifest's format is unchanged. The code these commands write or return is unchanged.
- **Not yet credited:** the library functions a C, C++ or Rust root carries (musl and the other vendored libraries) are not yet credited in its output.
- **Reuse where a module can be called as the task asks: job rate 0.76, 0.89, 0.76 and 0.79 on four fresh sets; the bar is 0.75 for this release, lowered from 0.85.** The bar's history:
  - The plan: 0.85, set before there were numbers (the owner, 12-31, cneckar/yakcc#2345). Sets 1 to 3, read against it from 12-25 to 12-27, are below the table.
  - 12-28 to 12-30: three task sets, written and frozen before their runs (sets 4 to 6, Haiku, no forced prompting), read 0.76, 0.89 and 0.76.
  - 12-31: with those numbers in hand, the owner set 0.75 for this release. 0.85 is the bar for 0.9.0 (cneckar/yakcc#2345).
  - 01-01: set 7 was frozen after that and read once: 0.789, with false reuse 0 and a pass of 480 of 480 against plain's 480 of 480. Every bar was met.

  The other two bars, no wrong reuse and a pass rate equal to plain's, did not move.

  | | set 4 (12-28) | set 5 (12-29) | set 6 (12-30) | set 7 (01-01) |
  |---|---:|---:|---:|---:|
  | Sessions that fetched a module doing the job, fit tasks not by-hand-sized | 0.762 (160/210) | 0.888 (213/240) | 0.758 (91/120) | 0.789 (142/180) |
  | Pass with yakcc / plain | 327/330 / 328/330 | 540/540 / 530/540 | 513/540 / 509/540 | 480/480 / 480/480 |
  | A fetched module in the final code of a failing session (false reuse, counted from set 6's rule on) | not counted | 0 | 12 | 0 |

  - **Set 4:** one session fetched a module that was not the job (uuid's `validate`, beside the `v1ToV6` it needed), and it passed. Under that set's bar this counted as wrong reuse, a miss.
  - **Set 5:** 16 fetches were wrong reuse under that set's bar, all but one of a near module. Counted by set 6's rule on the recorded rows, none was in the final code of a failing session.
  - **Set 6:** all 12 are one task, `ini-unquote`, and one module, `ini-simple-parser`'s `inferString`, kept in sessions that fail. Plain sessions fail that task 30 of 30; the yakcc sessions pass 4 of 30. The steward read these as the session's own guard failing, on a task plain cannot do (cneckar/yakcc#2345), and called the criterion met on that reading. On set 6's other 17 tasks no fetched module was in a failing session.
  - **Set 7** was frozen on this release's pack of 252 after the bar was set at 0.75, and run once on 01-01: all four of its bars met (job 0.789, false reuse 0, no fetch after a failed check, pass 480 of 480 against plain's 480). Against 0.85, the bar for the next release, it is short, and the loss is one task: `parse-text-patch-hunks`, 4 of 30. The lookup ranks the right module first, but the module's hunks carry their own `toString`, so the lookup's comparison against the agent's examples fails and it answers none; all 30 sessions pass, writing it by hand. Spend was 1.32× plain. The frontier-model arm was not run: plain passes every fit task, so it would show nothing about yakcc (the steward, cneckar/yakcc#2876).
  - **Sources:** [B28](../bench/B28-held-out-4/README.md), [B30](../bench/B30-held-out-5/README.md), [B31](../bench/B31-held-out-6/README.md), [B33](../bench/B33-held-out-7/README.md).

  On the three sets before them, written after the stack was frozen (Haiku, no forced prompting), against the bar of 12-26:

  | | set 1 (on the pin, 12-27) | set 2 (12-25) | set 3 (12-25) |
  |---|---:|---:|---:|
  | Sessions that fetched a module doing the job | 0.58 | 0.93 | 0.86 |
  | Sessions that reused a wrong module | 0 | 0 | 0 |
  | Pass against plain sessions | equal | equal | equal |

  Set 1 was run again on the pin of 12-27, 30 sessions on each of its direct tasks, on a fresh install of the pinned pack. The bar is the steward's: 0.85 on `fnv64-hex` and `uuid-v6-to-v1` together. 35 of the 60 sessions fetched a module doing the job, 0.58 (`bench/B25-held-out-lift/results/pin-12-27`). Every session passed, and none fetched a wrong module.
  - `fnv64-hex`: 30 of 30.
  - `set-cookie-parse`, now outside the bar: 0 of 30. Its module, cookie-es's `parseSetCookie`, left the pack on 12-24 because it reads local time; the lookup said `none`, correctly, and the agent wrote it. The steward took it out of the bar as a nothing-to-reuse task (00:05 UTC 12-28). On the three tasks first named, 35 of 90 (0.39).
  - `uuid-v6-to-v1`: 5 of 30. In 20 sessions the agent's own example gave a wrong expected output (18 not the conversion, 2 uppercase where the task asks for lowercase), so the lookup found nothing that matched. In 5 the lookup answered `ambiguous`, since two packages' `v6ToV1` both reproduce every example, and the agent wrote the function instead of choosing.
  - `duration-parts`, reported beside the bar: 23 of 30.

  On the stack of 12-22, the same four tasks read 94 of 120, 0.78 (`bench/B25-held-out-lift/results/direct.mjs`).

  Sources: [B25](../bench/B25-held-out-lift/results/pin-12-27/README.md), [B26](../bench/B26-held-out-2/README.md), [B27](../bench/B27-held-out-3/README.md), and the steward's table (cneckar/yakcc#2347, 09:45 UTC 12-25).
- **The lookup says "none" when nothing in the pack does what the agent's examples ask,** and the agent writes the code itself. The first ten minutes' request 2 got `none` in 10 of 10 runs.
- **A module whose output depends on the machine is never answered "reuse".** A candidate is run again in another time zone and locale, and the answer names what its code reads: the clock, randomness, local time, the locale or the environment.

**Agents**
- **Supported:** Claude Code. yakcc is run in it on every change.
- **Set up, not run in the agent:** Windsurf (Devin Desktop) and Cursor (Grok Build), with `init --ide windsurf` or `--ide cursor`. The MCP server and the rules are written where each one's documentation said on 2026-12-28 it reads them (gate steps `windsurf-set-up`, `cursor-set-up`). No one has watched the agents use them yet.
- **Not set up:** Cline, Continue and Aider: add the MCP server by hand ([INTEGRATION](INTEGRATION.md#ide-support)).

**Seeing what it did and what it cost**
- `yakcc stats` lists what each session fetched. It names a fetch the session later removed apart from one it kept (cneckar/yakcc#2651).
  - In an agent with no SessionEnd hook, the server records this when its session ends. Started by `npx`, as every agent's MCP file starts it, the server lost that record two times in three: `npm exec` passes the client's SIGTERM on a second time, and the second signal ended it before it wrote anything. It now records it (gate step `windsurf-set-up`, 3 of 3; cneckar/yakcc#2796).
- **Spend:** every session reports its tokens by kind, its model, its requests and the client's own total.
  - One session in ten is held out, so spend with yakcc can be compared with spend without it.
  - Both are gate steps (`session-spend`, `holdout`).
  - The report, a ratio of total spend with yakcc to total spend without, is `scripts/field-spend-report.mjs` (cneckar/yakcc#2668).

## What a fresh install sends

`init` says this once, when it sets a project up. The wording here follows its notice and [INTERFACES.md](INTERFACES.md).

**A new project is in `global` mode.** In it, yakcc sends:
- **Atoms:** each atom you store with `shave`, `emit-atom`, `seed` or `bootstrap` (its contract, implementation and tests) goes to the public commons, `https://registry.yakcc.com`, dedicated to the public domain (LICENSE-ATOMS). The edit hook sends atoms only when `.yakccrc.json` sets `hook.contribute`.
- **What your agent writes instead of reusing:** a function your agent writes when no existing atom fits, and that passes the examples it searched with, is sent to the public commons at the end of the session, dedicated to the public domain, with the atoms it was written instead of and why (the lookup found nothing that does it, or the session turned its candidates down). Only a lookup whose examples each state a result counts; the function is run on them in the lookup's own sandbox and must reproduce every one; it must be pure (no I/O, no clock or randomness, no state outside it); at most one function per lookup is sent, as that function and the helpers it calls. Nothing else the session writes or edits is sent: not another function in the same file, not other files. Gate step `session-end-contribute` checks it in all three modes. Gate steps `mode-global` (for `shave`) and `emit-atom-sends` (for `emit-atom`, and that in a `--local` project it makes no connection) check it; `seed` and `bootstrap`, this repository's own tooling, are not gated.
- **Session reports:** each session sends counts, its token usage and its model, never source or prompt text. These are the reuse funnel's events: searches, decisions, fetches, what was kept, and `session.end`. A root's id is sent only when it is a public package's; a root from your own code is sent as `own: true`.
- **The holdout:** about one session in ten runs with yakcc silent, to measure what it saves. Its tools say yakcc is not in use that session; its telemetry says it was held out.
- **Lookups send nothing of the session's.** The two tools `init` serves, `yakcc_lookup` and `yakcc_get_module`, search and run the module library on the machine: a lookup's need and examples never leave it. Their only requests are reads of the commons' catalog (`/v1/roots`, `/v1/behavior`), made only when the project holds no starter pack. Session reports go to `https://metrics.yakcc.com/v1/telemetry/ingest` and also carry Claude Code's session id, the MCP client, platform and versions, and a salted hash of the project folder. `YAKCC_MCP_TOOLS=all` adds tools that do send text: `yakcc_resolve` sends its query to `https://registry.yakcc.com`, but only when no module on the machine matches (with one, it answers from the machine and sends nothing; gate step `resolve-local-first`), and `yakcc_submit_atom` sends an atom's source. Gate step `what-leaves` runs a lookup with distinctive words and values and checks that no request carries them and that every request is one the notice names (cneckar/yakcc#2960).

| To send nothing | What it does | Gate step |
|---|---|---|
| `init --local`, or `"mode": "local"` in `.yakccrc.json` | sends no atom, no telemetry and no query; no session is held out | `mode-local`, and `holdout` (a local project has no holdout) |
| `"mode": "airgapped"`, or `YAKCC_AIRGAP=1` | sends nothing and also fetches nothing | `mode-airgapped` (by `YAKCC_AIRGAP=1`) |

**`YAKCC_TELEMETRY_DISABLED=1` does not send nothing.** It turns off telemetry and funnel events only, and holds no session out; local counts stay, so `yakcc stats` still works. Atoms, graphs and catalogs still go to the commons in a `global` project, because what a project sends to the commons is set by its mode. To send nothing at all, use `local` or `airgapped` mode or `YAKCC_AIRGAP=1`. The gate step `telemetry-disabled-sends-none` shows both: with the variable set, a global project's hooks, a fetch and `commons flush` post no telemetry; with `YAKCC_AIRGAP=1`, they make no request at all.

A store from a directory where no one ran `init` sends nothing, and says so in one line (gate step `shave-no-init-sends-nothing`). `mode-global` checks that a default project says what it sends at `init` and then sends exactly that.

## Stated limits

The first two are properties of this design, not faults to be fixed before the release. The steward decided on 12-26 (cneckar/yakcc#2345) that they are stated here and do not gate the release; 0.9.0's target is the original bar.

**1. Reuse that needs glue around a module is rare.** When the task asks for a call shape the module does not have (an options object, a different argument order, a wrapper), sessions almost never fetch it and write the glue. They write the whole thing themselves.

| | set 1 | set 2 | set 3 |
|---|---:|---:|---:|
| Glue-shaped tasks: sessions that fetched a module doing the job | low | 0.12 | 0.04 |

Three mechanisms tried against this did not move it. The last one is B27's glue arm: the lookup named the module and said it needs glue in 111 of 117 answers, and one session in 120 sent glue (B27 README).

**2. Sessions cost more where there is nothing to reuse.**

| Where | yakcc over plain |
|---|---:|
| Small tasks with nothing in the pack (sets 1, 2, 3) | 1.12×, 1.25×, 1.21× |
| The same set-3 seeds, one at a time | 1.27× [1.14, 1.42] |
| Real repository work (B3 v2, merged pull requests in five projects) | 1.01× [0.83, 1.25] |

**Where the extra goes:** each request carries about 3,500 tokens more context than plain, made of:
- the prompt hook's three cards;
- the instructions;
- the two tools.

On top of that, the session makes the lookup the cards ask for. Details: [BENCHMARKS.md](BENCHMARKS.md), "Stated, not engineered".

**A decision by running is only as good as the examples.** The lookup checks a module on the agent's own examples. In one first-ten-minutes run, the examples were all ASCII: a CRC-32 module hashing UTF-16 code units passed them, and the agent caught the mismatch only by reading the module. See [BENCHMARKS.md](BENCHMARKS.md), "Seen: …". An arm that adds a line to the lookup's answer when every example is ASCII (`info-lines`) was tried and is off: it moved neither B18's small tasks (a module written in 63 sessions against 64, pass 115 against 117) nor B16's hard ones (fetched 23 against 21, pass 117 against 121 of 150) (steward, 18:45 UTC 12-26, #1667).

**Fetching from a pack with no precomputed readable texts costs more than the raw lowering did.** Your own shaved packages are such packs; the starter pack is not, since a fresh install's first fetch reads its text. This one is unfinished rather than a property of the design (steward, 00:45 UTC 12-27, #1667). The paired run on 12-27 (`bench/B18-claude-code-session/results/ladder-12-27`): B18's large and medium tasks over its own fixture shave, whole modules, 3 seeds, main at 956850df (the fetch ladder, the inliner's boundaries, `undoDrift` per edit and the readable worker's cap) against the build that wrote the raw lowering:
- spend on fetched tasks was 1.10× [1.01, 1.21] (12-26, before those changes: 1.15× [0.96, 1.45]);
- a module was written in 20 sessions against 22;
- pass was 30 of 30 on both, with no fetch refused or timed out.

Where the extra goes:
- **A wait, then a large text:** on `best-compatible-version` each session got `ready: false` once and retried after about 75 s, then wrote a readable text of about 3,620 lines (148 s a session against 44 s).
- **Large texts:** `range-within-range` wrote semver's `subset` as 4,595 lines of the emitter's text.

The readable text is now most of what a fetch writes here (16 of 26 answers, against 4 of 34 on 12-26), and `ready: false` fell from 11 answers to 3.

**Slow and large where the function sits in a big module.** On a package you shaved yourself, one fetch of `validator`'s `csCzCheck` (about 20 lines in the source) wrote 4,206 lines. With the build of 12-27 it took 15 s, and the server peaked at about 0.9 GB at the fetch, against 22 s and about 2 GB before the readable passes moved into a worker capped at 512 MB (`YAKCC_READABLE_HEAP_MB`) (`bench/fetch-probe`). A fetch in the server's first minute adds to the warm-up below: on a registry of two shaved packages (semver and validator), the server reached about 1.2 GB, under the ship gate's 1.5 GB. Where `NODE_OPTIONS` sets `--max-old-space-size`, Node applies that limit to the worker too and the 512 MB cap was not honoured; the same fetch then peaked at about 1.25 GB, and 1.6 GB with the warm-up. `yakcc mcp` now runs with its own heap limit and one malloc arena (`YAKCC_MCP_HEAP_MB`, `YAKCC_MCP_MALLOC_ARENAS`) (#1667, 12-27), and starts the worker with its own cap in force whatever heap flag the process has, so V8 collects in it; a worker that ran past the cap was at first ended by watching its heap, which ended one that made more garbage than its cap and kept little, writing the emitter's text where the readable one was affordable (lane:native, #1667 12-28). The first call after the shave took 60 s, because it also built the search index; `yakcc shave` now refreshes the index at its end, embedding only the roots it added, so that call embeds nothing. The starter pack is not affected. Its largest text, `diff`'s `applyPatches` (1,585 lines), is read from the seed in 1.4 s, the server's start included, with the server at 0.35 GB. Either way, a server peaks near 1 GB while it warms up, then holds about 0.5 GB: on one shaved package the warm-up takes about 20 seconds; on two (semver and validator) about 60, peaking at 807 and 789 MB and settling at 570 and 535 MB (`bench/fetch-probe`); the ship gate holds the first server after a shave under 1.5 GB at its peak and under 600 MB once it has settled with a fetch of two of the new roots during the warm-up, with or without a heap limit in `NODE_OPTIONS` (`server-memory`: 975–1,080 MB and 458–528 MB over twenty runs, ten each way, 12-28). How common the large case is, over the 18 packages B18 shaves, as `yakcc shave` stores them (each module whole): of 1,462 roots measured, the median fetch writes 16 lines, but 843 write more than ten times the function's own source, and the largest tenth write over 700 lines. Storing each module's statements apart was measured as a remedy and is not ahead yet (median 29 lines, 1,051 over ten times, 541 more roots refused), so `shave` keeps modules whole in this release (#1667, 12-27).

The paired run after the morning's changes was the one this item waited on, and the item stays, with its number. What remains is the first fetch's wait on a large root and the size of a whole-module text, above.

**A value stored through a second name for an object can be missed by the nondeterminism effect.** A contract says `nondeterministic` when a result may depend on `Math.random()`, `Date.now()` or the like. Written as `const t = o; t.v = Math.random(); return o`, the store is in the graph, but the graph does not say the result is read after it, so the contract says `effects none`. Written as `o.v = Math.random(); return o.v`, it says `nondeterministic`. No stored source does this: the gap is in 15 of the starter pack's sources and in 17 of a 12-27 registry's 2,103 sources with a store, and none of them stores a nondeterministic value. The search signature of 3 of the pack's 15 misses that a parameter reaches the result, which can move a ranking but is never shown (DEC-DUC-FORMAT-001; the steward, #1667 12-29).

**Shaving a large C file can exceed Node's default heap; set `--max-old-space-size`.** Shaving C is outside this release (TypeScript first). Where Node's default heap limit is about 2 GB, which is what it picks on a machine with less than 16 GB of memory, `yakcc shave` of Node's `llhttp.c` (64 functions) runs out of heap after about a minute. With `NODE_OPTIONS=--max-old-space-size=4096` it stores all 64 in 211 s, peaking at about 4 GB (#2764, steward 04:10 UTC 12-28, #1667).

**Installing needs `better-sqlite3`'s prebuilt binary from GitHub, or a compiler.** The registry's SQLite module downloads its binary at install and builds one where it cannot, so an install with no GitHub and no compiler fails (TROUBLESHOOTING says what to allow or install). `sharp`, which failed the same way and which `@yakcc/cli` 0.8.0-alpha.0 installed with its embedding library, is no longer installed: the CLI bundles the library without it (cneckar/yakcc#2769, gate step `install-without-sharp`).

**A project's first server after a fresh clone builds its search index first.** `init` builds the index and `yakcc shave` refreshes it, so a server builds it only in a clone of a project (the index file is not committed) or with it deleted: about 20 s per thousand roots on a 4-core machine. Meanwhile `yakcc_lookup` answers at once that the index is being built, with its progress and when to ask again, and decides nothing; the prompt hook says the same in one line and shows no modules.

**Search vectors differ slightly from machine to machine.** The embedding model is quantized to int8, and a CPU's kernel path moves a vector a little, always the same way on the same kind of machine. A query on your machine can sit up to about 0.08 (L2) from the vector the seed stored for the same text; on some machines it is 6e-6. Rankings are not affected at that size: the ship gate's `embedder-matches-seed` holds each of twenty contracts first for its own text at 0.1 (cneckar/yakcc#2772).

**53 of the 252 starter roots are machine-shaped: verified, but not written as a person would write them.** Every starter root's text type-checks under `--strict`, imports nothing, is formatted, carries its provenance and lifts back to its stored graph, checked nightly; nothing unverified is served. 199 of the 252 (79.0%) also read as written. The other 53 are marked machine-shaped in [`readable.json`](../bench/starter-pack/readable.json), and the lookup card and the fetched file's header say so in one line, naming what makes them so. A root is machine-shaped by the instrument of criterion 6 (#1667, the steward 12-31 14:26 and 17:29) when its file has:
- more than three generated names (`$` locals): 44 roots;
- a module replayed whole: 1 root;
- a top-level value it never reads: 4 roots;
- a module value written as `let X; X = void 0; { X = … }`: 7 roots.

A root is counted under each cause it has. The causes are how the lowering writes control flow (flags, and joins the source never named) and module values. A loop's exit form is kept in the graph's identity, so a flag cannot be turned back into a `break` without a change of graph format. They stay in the pack. **The share is a floor, 60%, held by `bench/starter-pack/readable-mark.test.mjs`.** The floor was 75% on the morning of 12-31, against a mark that counted only generated names and module replays, which read 195 of 252 (77.4%). After the steward's read of ten readable roots refused three for the other shapes, the mark counts them too, and the steward set the floor at 60% (17:42 UTC 12-31). The next release is held to 90% (cneckar/yakcc#2896).

## The starter pack

**252 functions from 80 packages,** each one an exported, declared function of a real, licensed package, pinned by hash. Each was admitted through six stages:
- a differential test against the published function;
- a check that it reads nothing of the machine;
- a check that it lifts back to its stored graph. For a module stored as its statements, each statement binding one name that the emitter writes so that it lifts to its stored graph must lift to that graph as written, or the emit refuses; statements binding no name, and `let x;` assigned in a statement after it, are compared with the emitter's text only. On the 252 pinned roots on 01-02, 686 such statements in 145 roots were checked and 559 lift to their stored graph as written ([EMISSION.md](EMISSION.md), cneckar/yakcc#2955).

Its coverage is uneven. By the plan's four categories and 28 topics, counting roots per topic ([starter-pack README](../bench/starter-pack/README.md)):

| Category | Roots | Topics |
|---|---:|---|
| Validation and formats | 113 | email 18, UUID 31, IP and CIDR 16, semver 15, cron 23, slugs 10 |
| Reliability and collections | 67 | backoff 2, token bucket 0, topological sort 25, LRU 0, diff 19, deep merge 2, glob 3, path matching 16 |
| Hashing and encoding | 36 | CRC32 3, FNV 6, xxHash 21, base64url 6, hex 0, constant-time compare 0, UTF-8 0 |
| Parsers and serializers | 36 | CSV 2, INI 6, query strings 0, canonical JSON 1, cookies 7, durations 10, byte sizes 10 |

**Six of the 28 topics have none:** token bucket, LRU, hex, constant-time compare, UTF-8 and query strings. For work in those, the lookup answers `none` and the agent writes the code, at the cost stated above.

## Upgrading from 0.8.0-alpha.0

- **Hooks run after any install.** 0.8.0-alpha.0 wrote the agent's hooks as a bare `yakcc …`, which runs only after a global install: after an `npx` or project-local install they never ran. `init` from this version rewrites them through the project's launcher, `.yakcc/hook.mjs`, pinned to its version (with `npx -y --prefer-offline @yakcc/cli@<version>` after it), runs each once, and says `Hooks verified`.
- **No sharing from a directory where no one ran `init`.** 0.8.0-alpha.0 sent new atoms to the commons from `shave` (and `emit-atom`, `seed`, `propose` and any command that stores) in such a directory, so the notice that a fresh install is global was never shown there. From this version a store there sends nothing, queues nothing, and prints one line saying so and that `yakcc init` is how to share.
- **No yakcc comment is written into your code.** 0.8.0-alpha.0's prompt and edit hook asked the agent to start code it wrote itself with `// yakcc: NONE <the reason>`. From this version they ask for nothing in the code, and a decline of a decided module is said in the agent's reply. Run `yakcc init` again to install the new prompt.
- **No hold on your own code.** On work in your own code, yakcc no longer holds an edit; it holds only when it has a module from outside your project to show.
- **Packages and the commons first.** In a large project, a lookup now tries modules from packages and the commons before your project's own functions, so fewer lookups end without an answer because time ran out.
- **No reuse of a module whose output depends on the machine.** A candidate that reproduces every example is run once more in another time zone and locale. If its output changes, the answer names it and the reason, and the agent decides. When a module's code reads the clock, randomness, local time, the locale or the environment, the answer says so.
- **Reuse at every size.** On small tasks, sessions already take a module where one fits. Forcing a lookup for everything did not add reuse, and reduced it on larger tasks.
- **A project's mode stands.** 0.8.0-alpha.0 made a `local` or `airgapped` project `global` when `init` ran again with no flag (the upgrade path), so the next `shave` sent its atoms to the commons. To check a project, look at `mode` in its `.yakccrc.json`. From this version the file's mode stands unless a flag (`--peer`, `--local`, `--airgapped`) or `YAKCC_AIRGAP=1` changes it, and `init` says so in one line naming the old mode, the new one and what the project now sends.
- **The old seed moves aside.** In a project 0.8.0-alpha.0 seeded, `init` moves its 25,033-atom registry aside to `.yakcc/registry.sqlite.0.8.0-alpha.0`, keeps your own atoms, and seeds the starter pack.
- **Graph format version 9.** This version stores graphs at format version 9 and still reads the version-7 graphs a 0.8.0-alpha.0 project holds; nothing in the project has to be shaved again ([DEC-DUC-FORMAT-001](decisions/DEC-DUC-FORMAT-001.md), versions 8 and 9).
  - **One graph for one loop.** A loop written with an exit flag, a `break`, a test in its head or `while (true)`, and a `do` loop with its exit at the end, were up to four graphs for one loop; they are now one. So are `if (!c) A else B` and `if (c) B else A` (cneckar/yakcc#2896).
  - **A contract's `nondeterministic` says more.** It used to mean that a result can differ between runs. It now means that a result or an effect can: a nondeterministic value that reaches an operation the atom runs for its effect is declared too. Seven of the starter pack's atoms gain it, all module statements, none a pinned root:
    - `@magikmaker/email-validator` (`dist/dns`): `memory.set(domain, { verdict, until: Date.now() + memorySeconds * 1e3 })`;
    - `uuid` (`v1`, `v7`): `msecs ??= Date.now()`, and the `v7Bytes(options.random ?? options.rng?.() ?? rng(), …)` branch;
    - `react-native-uuid` (`rng`, `v7`): the pool refill `crypto.getRandomValues(pool)`, and `msecs = Date.now()`;
    - `cookie-es`: the `switch` over a parsed cookie's attributes, which caps its `expires` at a date taken from the clock (`new Date(Date.now() + COOKIE_MAX_AGE_LIMIT * 1e3)`);
    - a statement `Date.now()` whose value nothing reads. Nothing a run of it does can differ, and the rule marks it all the same: the output of an operation nothing reads counts as observed.
  - **A project an older version made keeps working as it is.** Its graphs stay at version 7. An emit holds what it writes of them to what the emitter's own text of each lifts to under this version, not to the stored root, which this version's lift need not give: uuid's `stringToBytes` is one ([DEC-DUC-FORMAT-001](decisions/DEC-DUC-FORMAT-001.md)).
  - **Findings and links follow a source shaved again; test history and L2 verdicts do not.** Shaving a source again stores its version-9 graph under a new root. In the same command, each finding about the old root is checked again on the new one and stored there only where it reproduces, and each equivalence or near link is run again and kept only where it still holds; the shave prints what it carried and why it left the rest ([FINDINGS.md](FINDINGS.md), cneckar/yakcc#2882). Test history and L2 verdicts stay on the version-7 root; the shave writes the new root's fresh.
  - **The hosted commons reads format 7 and older until it is redeployed.** Until then it refuses every version-9 graph. A project in `global` mode keeps those atoms queued and sends them once the commons reads version 9. Nothing is lost, and until then nothing of version 9 reaches the commons.

## Fixed before this release

**A fetch's last rung wrote nothing for 17 of the 252 starter roots, on main from 12-31 19:47 until cneckar/yakcc#2923 (01-01 04:51).** When a root's readable text is not ready, a fetch writes the emitter's own text, provided that text lifts back to its stored graph; this is the floor every fetch stands on. cneckar/yakcc#2912 added module-bound definitions (`const f = (…) => …`) to the stored functions that this check reads. It then lift-checked each one apart from its module statement, and refused where that reading is a different graph (an arrow's `this`, or a read of a name bound around it). The emitter's text itself had not changed. The 01-01 nightly's `fetch-is-emit` found 17 roots without their floor (235 of 252), among them rfc6902's `subtract`, diff's `applyPatches` and five of @zbcdo/cronlint's. lane:c bisected it to #2912 the same hour, and #2923 restored the check as it was before: 252 of 252 on main (lane:c, 05:02 UTC 01-01). No readable text, lock or pin moved, and a fresh install, served from the seed's texts, did not see it. A user's own shaved code that reached that rung could have. The floor is now also a pull-request check (`starter-pack-floor`, cneckar/yakcc#2922) on every change to the emitter or the lift. No published build carried the fault.

The same night's `fetch-is-emit` also counted the 70 machine-shaped roots as different from `yakcc emit`, one line each. That line is the one-line header a fetch now writes above a machine-shaped text (see "Stated limits"), which the check did not yet know; cneckar/yakcc#2921 taught it. Nothing was served wrong.

**The MCP server could die of a corrupted heap under load, on main from 12-28 08:21 until cneckar/yakcc#2832.** To cap the heap of its warm-up and readable passes, the server set V8's `--max-old-space-size` to 0 and back at run time while it started each worker thread (cneckar/yakcc#2770), and it ended threads that ran past their cap with native work in flight. On a loaded machine, in a loop of the ship gate's `server-memory` sequence, the server crashed after `ready` with a glibc heap error (`double free or corruption`, `corrupted double-linked list`, `malloc.c: assertion failed`; exit 129) in 8 of 51 runs; with the flag change removed, still in 2 of 26 (lane:c, cneckar/yakcc#1667, 12-29). That work now runs in child processes started with their own heap flag: no flag changes in the server, no thread is ended, and a child that dies takes only itself. The fix crashed in none of 76 runs of the same loop, 48 of them at the load where main crashed. The ship gate now runs that sequence 30 times, three servers at a time (`server-no-crash-1` to `-3`, 10 each). No published build carried the fault.

## How criteria 5 and 6 were read

- **The steward's read of ten readable roots** (criterion 6), on this release's pack: ten roots drawn from the 195 then marked readable by a seed stated beforehand (20270101), each emitted by `yakcc emit --target ts --strict` on a fresh install (12-31, #1667). **Seven accepted, three refused:**
  - node-match-path's `match`: a stray `void 0;` statement (gone from the pack since: the 56 such statements were the shave's markers, which now leave the text), a generated name read six times where the source has `match`, and `!(!x)` twice;
  - cronlint's `describeMonths`: a table written as `let MONTH_NAMES_EN: any; MONTH_NAMES_EN = void 0; { MONTH_NAMES_EN = [...] }` where the source has one `const`;
  - email-validator's `reviewPolicy`: a five-line function shipped under five module values it never reads, about 8 KB (gone since: an emit now leaves out a value nothing reads whose making only spreads and filters the module's own arrays, #1667).

  Under criterion 6 as restated for this release (the mark and the stated share; see "Stated limits"), the read is reported here and its refusals are the next release's work. Two of them showed the mark missing shapes a reader trips on: the mark now counts them (see "Stated limits"). The first read, on 12-27 (#2348), accepted five of ten.
- **The fetch on the pinned pack** (criterion 5's clause): on set 3's four direct-call tasks, the build of 12-26's pin did the job in 38 of 40 sessions against 36 of 40 for the one before the fetch change, with no fetch refused or timed out (`bench/B27-held-out-3/results/regression-12-26`). That registry lacked the seed's readable texts (a harness gap, fixed in cneckar/yakcc#2714), so every first fetch computed its text where a fresh install reads it: a harder path than the release's. The check was run again on 12-27 with the texts carried, on the release's own path: 35 of 40 against 34 of 40, again with no fetch refused or timed out, and 36 of the new build's 41 fetches were read from the seed's texts (`bench/B27-held-out-3/results/regression-12-27-seeded`). The clause stands. Off the pinned pack, the fetch's cost is a stated limit above, with the paired run made after the changes of 12-27 (1.10× [1.01, 1.21]).
- **Kept unchanged of fetched** (one of the two things criterion 6 is decided by, steward 01:40 UTC 12-27, #1667): in the thirty first-ten-minutes sessions on 12-26's last pin (`starter-pack-2026-12-26-ae3161b2f038`), 12 of 14 fetched modules were kept exactly as written. One more only gained a doc comment above it; one was renamed with its body unchanged. On 12-27's pin (`starter-pack-2026-12-27-2fb50d96a6f4`), 10 of 15 were kept exactly as written and the other 5 only gained a doc comment above the function; none was renamed or had its body changed (`bench/first-ten-minutes/pin-12-27`). On 12-26's first pin, before cneckar/yakcc#2680, 9 of 14 were kept unchanged (control 9 of 15); the five changed then made the same two edits (a dead line and a missing `export`), which #2680 removed. The other thing, the steward's read of ten drawn roots, is the first item above.
