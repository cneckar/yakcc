# Interface reference

Every way to drive yakcc, in one place: the command line, the MCP tools, the HTTP protocol, the
files it reads and writes, environment variables, and the library entry points. Each section links
to the document that explains the behavior.

## Command line

`yakcc <command> [options]`. Exit code 0 on success, 1 on a usage or runtime error. The registry
defaults to `.yakcc/registry.sqlite` wherever `--registry <path>` is accepted.

### Project

| Command | Does |
|---|---|
| `init [--target <dir>] [--peer <url>] [--local] [--airgapped] [--skip-hooks] [--ide <list>] [--no-seed]` | Sets up a project. Default mode is global: mirrors from and sends to the commons, and says so once. `--local` sends nothing; `--airgapped` also fetches nothing. Run again with no flag in a project whose `.yakccrc.json` says `local` or `airgapped`, it keeps that mode; only `--peer` makes such a project global (gate step `mode-local-kept`). Run over an earlier setup, it rewrites an earlier version's discovery instruction and says which files it changed (gate step `upgrade-from-0.8.0`). The MCP entry is written as `npx -y --prefer-offline @yakcc/cli@<its version> mcp`, and the hooks as `node .yakcc/hook.mjs <hook> || npx -y --prefer-offline @yakcc/cli@<its version> <hook>`: `.yakcc/hook.mjs`, which `init` writes and names among the files to commit, runs the project's installed CLI when it is that version (for a hook, its hook-only entry `dist/hook.js`, with Node's compile cache in `.yakcc/compile-cache/`) and otherwise npx of it. Unless it is airgapped or the project has that version installed, it first runs `npx -y @yakcc/cli@<its version> --version` once, so npm's cache knows the version and the written commands start with no network (gate step `model-one-cache`). Before it reports success it runs each hook command once through the shell and says `Hooks verified`, which did not run and why, or that only the npx fallback ran. The commands it prints name the CLI as you can run it again: `npx @yakcc/cli@<its version> …` after `npx @yakcc/cli init`, `npx yakcc …` from the project's own install, otherwise `yakcc …` (as `stats` does). Over a registry an earlier version seeded (0.8.0-alpha.0), it compares the registry row by row with that version's published seed: it moves the registry aside unchanged to `.yakcc/registry.sqlite.<version>` and seeds the starter pack in its place, and copies every atom, graph, module record and catalog name that is not the old seed's into the new registry first; it says which (gate step `upgrade-registry-0.8.0`). See [INTEGRATION.md](INTEGRATION.md#setting-up-a-project). |
| `uninstall [--target <dir>] [--purge] [--ide <list>]` | Removes hooks, the MCP entry and the rules section. `--purge` also removes `.yakcc/` and `.yakccrc.json`, and, when no other project on this machine uses yakcc (those `init` recorded in `~/.yakcc/projects`, or `runs.log` names, that still have a `.yakccrc.json`), `~/.yakcc` and `~/.cache/yakcc` too; otherwise it keeps them and names a project that uses them (gate step `init-clean-home`, #1667 12-25 15:40). A file of the project's own that `init` changed (`CLAUDE.md` or the file it links to, `.claude/settings.json`, `.mcp.json`, `.cursor/settings.json`) is written back byte for byte as it was before `init` when what is left means the same: `init` records those files once, in `.yakcc/originals.json`, and a change the user made since is kept. After `init` and `uninstall --purge`, the tree and `git status` are as they were before `init` (gate step `leave-byte-identical`; #1667 12-23 16:10). |
| `commons status [--registry <p>]` | Prints the project's mode and how many atoms, graph implementations, module records and package catalogs are queued for the commons, and how many graph implementations the commons refused (by its checks or for their size), which are not offered again. |
| `commons flush [--registry <p>] [--sent-from <registry>]` | Sends the queued atoms, then their graph implementations and module records (`/v1/duc/submit`), then the package catalogs (`/v1/roots/submit`), and prints what the commons refused and why. `--sent-from` first marks each queued graph implementation and module record that another registry of the same corpus records the commons accepted as sent, so it is not sent again (the nightly passes the previous run's registry); a refusal there is not copied, and the graph is offered again. A graph refused only for a contract it links to or a base set the commons lacks stays queued (`waiting`) rather than recorded refused. A root's or a callee's own graph, which no module record lists, names the module of its catalog file (a file function, the module whose statement has its graph; the same graph stored under another contract and other links, the module of that graph's catalog file) and goes with that record, so the commons reads its `exports`, `module` and imported names as the module's (#2306). A shaved block its links do not close is not sent (a fragment), unless it is one of a module's statements by identity, reads only names that module provides, and links only to contracts that can be sent: then it names that module. Refused unless the mode is global. |
| `commons wanted [--since <iso-date>] [--top <n>] [--json]` | The needs no module met on this machine, grouped by shape and most asked first: what to shave next (#2033). Each `yakcc_find_modules` search that decides nothing records an `unmet` funnel event: the shape (sha256 of the parameter and result types, from the spec or the first example's values, and the effects asked), arity, reason code, and, kept on this machine only, the readable signature (`(string) => number`). Reads `<telemetry dir>/funnel/*.jsonl` in every mode. The commons' most-asked shapes come from the collector (#2035), not served yet. |
| `hooks <claude-code\|cursor\|windsurf\|aider\|cline\|continue> install [--target <dir>] [--uninstall]` | Wires or removes one IDE integration. |
| `stats [--all] [--since <iso-date>] [--json]` | In a project, counts that project; `--all`, or outside a project, counts every project on this machine (#2634 item 5). After the hooks line it says which, then `Reused:` with the modules and atoms a yakcc tool handed over in that scope, counted as soon as each is fetched (gate step `stats-counts-reuse`); a fetch whose module the session's end found gone from the file is not counted but named after `Fetched, then removed:` (#2634 item 10), and the session's `session.end` event carries `fetchedKept` and `fetchedRemoved`. A project's sessions are those whose funnel events carry its key (a salted hash of its directory, kept on this machine); the edit hook's tables below count those sessions. Summarizes hook telemetry. Its first line says in how many of this project's last 20 sessions no hook ran, and the last hook failure: a session is counted when the MCP server starts, from `runs.log` beside the telemetry files, where each MCP start and each hook run or failure writes a line (time, what, the project's directory; nothing is sent; kept in every mode, `YAKCC_TELEMETRY_DISABLED=1` included). `--json` gives it as `hooks` (gate step `stats-hooks-ran`). |
| `stats --funnel [--since <date>] [--until <date>] [--by model\|client\|prompt\|arm] [--weekly] [--json]` | The reuse funnel's north stars from this machine's funnel events, in any network mode. These are the metrics in `north-stars.ts` that the lab suites also report. `--weekly` compares the last two weeks by the drift rule in [FIELD-REPORT.md](FIELD-REPORT.md). |
| `telemetry [--path] [--tail <n>]` | Shows telemetry sessions. |

### Shave and store

| Command | Does |
|---|---|
| `shave <path> [--registry <p>] [--offline] [--target <ts\|python\|rust\|go>] [--foreign-policy <allow\|reject\|tag>] [--function <name>] [--licence <spdx>] [--no-index]` | Shaves a source file into atoms: TypeScript, Python, C or C++ (a file, a directory or a `compile_commands.json`), a `.rs` file or a Cargo crate. Each shaved file's source identity is recorded (`shaved_sources`), a raised unit's too, with the licence its `package.json` declares or, where none does (a C library), `--licence`; a `--licence` that differs from a declared one is refused (#2130). A raised C or C++ unit's roots that emit to TypeScript are also stored as one module file of the unit, with its statics and memory, in the package's behavior (`modules:` in the output), which the module tools run and write (#2130). A TypeScript or JavaScript file shaved on its own is catalogued as its directory's shave catalogues it: its module stored whole with its record, its definitions named as roots of the directory's package (`roots:` in the output), so a lookup finds them; the package's other files keep their roots (#2402). `--offline` fetches nothing: the embedding model is read from its cache only, a model not cached stops the shave with that reason, and a hosted `YAKCC_EMBEDDING_PROVIDER` is refused (#1667). An embedding model that cannot be loaded stops any shave with that reason instead of refusing each function. A postcondition verify-l2 disproves during the shave is filed as a finding (#1693). A directory shave also runs verify-l2 on each named root that links a callee with conditions, and prints how many calls can break a callee's precondition; each is filed as a finding (DEC-FINDINGS-PHASE2-001 §1). A package directory whose built entry exports no root prints why (`no exported root in <entry>: …`): the entry exports nothing, its top level is one wrapper call (a bundler's bootstrap or an IIFE), or what it exports is no function or named value (#2128). A JavaScript package's build output is read where its own code requires it, and from the `main` and `exports` its `package.json` names (#2128: schema-utils' `bin/` requires nothing of `dist/index.js`); a TypeScript project's is its sources compiled and is not read, while an installed package (under a `node_modules`) is read as Node loads it, though it ship its TypeScript too (ajv), and, with no `exports` in its manifest, all of its build output, since any file of it can then be required by its path (`ajv/dist/standalone`); with `exports`, only the files they reach (a pattern over the files that exist, under every condition) and what those require (`@ant-design/icons`' root stubs are not read). See [SHAVING.md](SHAVING.md). At its end it refreshes the search index beside the registry, keeping the vectors of the roots the index had and embedding only the ones the shave added, and prints `search index: <n> roots (<m> embedded, the rest kept) in <s> s`, so the first lookup after it embeds nothing (DEC-CLI-SHAVE-SEARCH-INDEX-001; the steward, #1667 12-27 03:45; gate step `shave-refreshes-index`). `--no-index` skips it, and the first lookup then embeds the new roots. A failure is a note, not an error. |
| `emit-atom <dir> [--registry <p>] [--skip-tests] [--json]` | Validates and stores a hand-written or model-written atom directory: the block, and the atom's graph as an implementation of its `spec.yak` when it lifts (`graph:` in the output, `graphRoot` with `--json`). Two atoms written for one `spec.yak` are two implementations of one contract. |
| `seed [--registry <p>]` | Loads the example atoms. |
| `bootstrap [--registry <p>] [--manifest <p>] [--report <p>] [--verify]` | Shaves this repository, then writes each package's root catalog and module records as `shave <dir>` does (#1871), so a seeded project has yakcc's own packages as roots; `--verify` checks the result against the committed manifest. |
| `propose <contract-file> [--registry <p>]` | Reports whether the registry already has a matching contract. |

### Search

| Command | Does |
|---|---|
| `query <text> [--registry <p>] [--top <k>] [--atoms] [--rerank] [--card-file <f>] [--roots]` | Searches by meaning. By default it ranks the root catalog (seeded and shaved packages' roots, by rendered name) when the registry has one; each line gives the root (`root=`) and its graph. With no root catalog, or with `--atoms`, `--rerank`, `--language` or `--card-file`, it ranks atoms: each line gives the block id and, where it has one, its graph root; `emit` takes either. `--roots` is accepted. |
| `stale [<dir>] [--registry <p>] [--reshave] [--offline]` | Lists shaved source files changed or removed since they were shaved, with the roots defined in them. Exit 2 when something is stale. `--reshave` shaves them again and records replaced roots as superseded. |
| `improve [<root>...] [--registry <p>] [--json]` | Lists the improvements registered for the roots a project uses (those `.yakcc/manifest.json` references) or for the roots given (block or graph roots, a prefix of one, or `file#name`), and for every atom in each root's closure, with the chain of links down to it (`in <root>: score › clampPercent`; `--json`: `within`): the replacing root, the kind and claim (`performance (measured: 12.1 ms → 1.0 ms on 8 inputs)`, `fix (finding <id>)`), and its status; one the project took is marked `[taken]` (#1694). |
| `improve --apply [--only <kind,...>] [--min-status <status>] [--registry <p>] [--json]` | In a project: for each block its build reaches, at a reference or deep in what one composes, takes the best improvement the policy allows as a substitution in `.yakcc/manifest.json` (`{ improves, by, improvement }`); `build` then builds `by` in that block's place. References, aliases and import paths do not change. Default policy: `fix` and `attestation` at `checked` or better (#1694 phase 2, DEC-IMPROVEMENTS-001). |
| `specialize <root> --bind '<json>' [--registry <p>] [--json] [--dry-run]` | Binds some of a stored root's parameters to literals (`{"options": {"no_symbols": true}}`, by name or position), reduces its graph (reading the root's module constants, and running a call of the module's own function on literals when its graph shows what it may write: DEC-SPECIALIZE-001 rules 7 and 8), emits the general and the specialized closures and runs both on the same probe inputs, then stores the specialized root under a derived contract (bound parameters removed, the bindings in its name) with its derivation in `specializations`. Prints nodes, closure atoms and emitted bytes before and after. Refuses (exit 2) a binding that is not a literal, a parameter the root lacks, a binding that leaves the root no smaller (its closures' graphs counted), a closure that does not emit, or any disagreement, with the input (#2022, DEC-SPECIALIZE-001). `<root>` is what `yakcc emit` takes. |
| `roots [<package>] [--registry <p>] [--all] [--full] [--json] [--emit <file#name>]` | Lists the root catalog `shave` records: a package's named definitions, and each function of a raised C, C++, Rust or Python unit that nothing else in the unit calls (under the unit's file); exported first, with graph roots, closure sizes and the closure's holes, as `yakcc emit`'s `collectClosure` finds them (names no link reaches, links with no stored implementation). `--emit` prints a root's TypeScript from its graph. `--json` gives each root's package, id, name and whole graph root. |
| `search <query> [--registry <p>] [--top <k>]` | Searches by structure, from a contract file or text. |

### Findings

| Command | Does |
|---|---|
| `finding submit <dir> [--registry <p>]` | Reads `<dir>/finding.json` and `<dir>/evidence/manifest.json`, re-runs the evidence (a probe root run over the C memory model, or a counterexample: the subject run on the arguments in the sandbox, its contract's postcondition checked on the result), and stores the finding as `reproduced` if it gives its verdict; refused otherwise, with the reason. Stored locally only, in every mode. See [FINDINGS.md](FINDINGS.md#what-is-built). |
| `finding check <id> [--registry <p>]` | Re-runs a stored finding's evidence. Exit 1 when it no longer reproduces. An id may be a prefix naming one finding. |
| `finding show <id> [--registry <p>]` | Prints a stored finding: its record, status, subject and probe. |
| `finding fix <id> <root> [--registry <p>]`, `finding fix <id> --in <root>` | Registers `<root>` as a fix of the finding (with `--in`, the function of the subject's name in that root's closure: a patched version's caller or probe holds the patched function, which the catalog may not name) (#1694 phase 3, DEC-IMPROVEMENTS-001): it must implement a contract equal to the finding's subject's but for its name, pass the graph-only improvement checks (no added influence, capability or nondeterministic read), and the finding's evidence, re-run on it, must not show the claim (`counterexample`: its result keeps the postcondition; `smt_result`: verify-l2 proves every obligation; `probe`: the probe, run again with the root in the subject's place, runs and no longer gives its verdict). Stored as a `fix` improvement of the subject, status `checked`; refused otherwise, with the reason. Graph-flow and disagreement evidence are refused. |
| `audit <root> [--registry <p>] [--json]` | The findings whose subject is in the root's closure (the closure `emit` collects), each with its claim, status, the chain of links from the root down to the subject, and whether it is triggerable: whether a value the root does not control (its parameters, what a system call that reads hands in, a reference the closure does not resolve) may reach the parameters the finding's `trigger.params` names. `no` is sound; `yes` names the value, and `shown` gives a chain of value edges that carries it there when one is found (none through memory), which `graph_flow` evidence takes as it is (DEC-FINDINGS-PHASE2-001 §2). A closure with holes is audited as far as it goes, and its holes are listed. A function read from its module (#1651) is in its closure as its module's atom; a finding against the function is reported on its own audit, triggerable by its own parameter. With `--improved`, it audits the closure `emit --improved` collects. A finding with a stored fix (`finding fix`) is `resolved`, with each fix's root; `--json` gives `status`, the evidence's own status as `checked`, and `fixes`. |

### Emit

| Command | Does |
|---|---|
| `build --native <entry> [-o <out>] [--target <t>] [--libc \| --no-libc] [--root <dir>]` | Builds a program into a native executable; on Linux with no C library unless `--libc`. See [EMISSION.md](EMISSION.md#building-a-native-executable). |
| `build [<dir>] [--registry <p>]` | Materializes the atoms named in `.yakcc/manifest.json` into `.yakcc/atoms/`, building each substitution's `by` block wherever it would build its `improves` block (`improve --apply`). |
| `compile <entry> [--registry <p>] [--out <dir>] [--target <t>]` | `<entry>` is a block's root (or its first 8 or more characters, such as the 12 `yakcc query` prints, when they name one block), a contract file, or a directory holding `spec.yak`. `ts` (default) assembles a module from registry atoms, each block with a stored graph as that graph's TypeScript (`withGraphSources`), under a line naming its root, and writes `manifest.json`: each block's root, spec hash, code and verification status. The same entry compiles to the same bytes (gate step `compile-provenance`). Any other target `yakcc emit` has (`python`, `go`, `rust`, `llvm`, `native`, `wasm-gc`, `jvm`) emits the entry's contract's closure with that backend: `<entry>` is a spec file, a directory holding `spec.yak`, or a block root. |
| `emit <root>… --target <t> [-o <dir>] [--emit obj] [--export <name>]… [--signature <name>=<in>,<in>:<out>]… [--improved] [--slice-members] [--strict]` | Emits the roots' closure (followed by its stored links) with a backend: `ts`, `llvm`, `native`, `wasm-gc`, `jvm`, `python`, `go`, `rust`. A root catalog id (`<pkg>/<file>#<name>`) is emitted under the contract its catalog record names as the root's own, so its bytes do not depend on what else the registry stores for the same graph root (#2437); a record from before that names none takes the first contract in order. A root whose catalog record names a declarations record (`declarations`, its hash; DEC-CONTRACT-DECLARATIONS-001) that this registry does not hold, or holds another of, is refused: `declarations record missing: …`. A graph root (or a prefix of one) that implements several contracts names the one that states the most conditions (its author's `@requires`/`@ensures` over the one derived from its code), then the first in order; `audit` and `improve` resolve it the same way. `--improved` takes registered improvements in place of what they improve. `--slice-members` leaves out the class members the closure cannot reach (DEC-EMIT-MEMBER-SLICE-001), and prints what it left out or why it kept everything; off by default until a recorded benchmark run shows a task it moves. A closure that is not closed exits 2 and lists each hole; where an unlinked `require` names a package with no module in the registry (a peer dependency not installed), it also prints `install: <package>: …`, the package to install and shave (#2128). [EMISSION.md](EMISSION.md). `--strict` (ts, #2348): the text is checked with every `tsc --strict` option, and each declaration whose type the checker cannot infer (a parameter no contract types, a `let` a hoisted function reads, a join's variable a later value does not fit, an object literal given members later, a caught value) is written `any`, as are the `0` of a `(0, f)` that keeps a function unnamed (`0 as any`), a name or literal a sequence evaluates for nothing (`(i as any, j)`), the literal the lifter calls to throw a TypeError (`0()`, written `(0 as any)()`), the values a `for … of` iterates where its variable cannot be typed (`(xs as any)`), the return of a function its own return expressions call (`function z(t): any`) or of a generator that uses what a `yield` gives (`function* g(): any`), a language global a host gives a member to (`(Error as any).captureStackTrace`), a function of the text read for a member its module sets where it runs (`(hash as any).BASE`), an argument its parameter's type refuses (`(x as any)`), a value the library types as possibly undefined whose member is read (`(Object.getOwnPropertyDescriptor(p, k) as any).get`), the callee of a call with more arguments than it names, the callee (or for `super(...arguments)` the class's base) of a call that spreads what its parameters do not take (`extends (Diff as any)`), the left operand of an operator over types the checker finds apart, an object indexed without an index signature (`globalThis[k as keyof typeof globalThis]`), and `this` where a function reads it; a class whose members are set where it runs takes an index signature, whether they are read through `this` or through a value narrowed to it (`r instanceof Range ? r.loose : …`, semver's `Range`); a parameter a call leaves out is marked optional (`y?`); the text is checked as ES2024 and as in a Node project, with Node's own types (`@types/node` 22, which the CLI depends on): a global Node gives (`setTimeout`, `TextEncoder`, `console`, `Buffer`, `process`, `navigator`) is typed as Node types it, and the text passes `tsc --strict` in a Node project with those types; a global no Node type declares (`window`, an AMD loader's `define`) refuses the emit; an error it cannot trace to such a declaration refuses the emit, with the checker's message, and nothing is written. The annotations are types only: the text lifts to the same graph, but for `0 as any`. TypeScript begins with a header of line comments of what the roots' content determines, so any registry holding them writes the same bytes: the command that regenerates it, a line `// uses: Date, TextEncoder` naming each global the closure reads beyond the language (a host global, or one of the language's labelled nondeterministic or with a capability) or `// pure: reads nothing beyond the language`, and each root (its contract and graph hashes, its contract in one line as `name(param: type, …): type; effects …; level …`); each file is recorded in `yakcc.lock.json` in the output directory by its SHA-256, with the same root facts and what this registry records of each root (its verification status: the test runs recorded against its block and its L2 verdict); entries for other files there are kept (#2348). A value TypeScript uses once is written where it is used, wherever moving it there changes nothing that runs (not past a call, not into a short circuit's right side or a function, not a member read as a callee); the text lifts to the same graph. A `&&`, `||` or `?:` the source wrote as an expression, whose arms are member reads, operators and calls, is written as one (`const n = s && s.length`, `i < 0 ? s : s.slice(0, i)`), not as an `if` that assigns a name (with an empty branch), so the checker narrows through it as it does in the source and a call in an arm still runs only when its arm is taken (#2348); the text lifts to the same graph. A literal is written bare (`x * 2`), in parentheses only where a member of a number is read (`(2).toFixed(1)`) or a sign would meet a sign (`- (-1)`); a statement block that runs nothing (a module's `"use strict"`) is left out. A `new RegExp` of literal strings is written as its literal (`/\d+/g`) where the pattern is its own `source`, and an `else` whose block is one `if` is written `else if`; element, a member's value. Each lifts to the same graph. Where `--strict` cannot type the inlined text but can the named one, the named one is written. Each function of the file about to be written is lifted back from its bytes and compared with its stored graph (#2348): a `try` is written with the returns it was lifted from where that is what lifts back, and a function whose readable rewrites drifted is written as the emitter wrote it; the module's statements are lifted as one text, each stored function written with no parameters and an empty body, and compared with the emitter's, and where they drifted the emitter's statements are written with the readable functions that keep the check; a mismatch still left refuses the emit (`refused: <function> lifts to graph …, not its stored graph …`, or the module's statements), exit 1, and nothing is written ([EMISSION.md](EMISSION.md)). Modules are written flat where nothing can tell, with no module object or `module`/`exports` (#2348, [EMISSION.md](EMISSION.md)). Each root is written `export`ed on its own declaration, not in an `export { … };` line, where it has one (#2348). No clock is read: the same roots in the same registry give the same bytes. |
| `compile-self [--output <dir>] [--registry <p>]` | Recompiles yakcc's own atoms to TypeScript. |
| `roundtrip <file> [--target <t>] [--out <dir>]` | Raise (`@yakcc/duc`), compile and diff, per function. Python only. |

### Registry and federation

| Command | Does |
|---|---|
| `registry init [--path <p>]` | Creates an empty registry. |
| `registry rebuild [--path <p>]` | Re-embeds every contract after a model change; a search then answers as it did before (gate step `registry-rebuild`). |
| `registry export --to <p>` | Writes a compact copy. |
| `federation serve --registry <p> [--port <n>] [--host <h>]` | Serves a registry over HTTP. |
| `federation mirror --remote <url> --registry <p> [--within <s>]` | Copies every atom from a peer that the registry lacks: its blocks, its graph implementations and module records through the receiver's checks, and the root catalog of each package this registry has not shaved itself. It lists the peer's catalogs and fetches only the difference, several at a time. With `--within`, it stops starting fetches after that many seconds, reports `"complete": false`, and a second run goes on from there. `init` mirrors its peer with `--within 60`. |
| `federation pull --remote <url> --root <root> --registry <p>` | Fetches one atom. |
| `export-atom-index` | Writes `atoms.json` and `embeddings.json` for a browser front end. |

### Other

| Command | Does |
|---|---|
| `proof bounty post`, `proof claim commit`, `proof claim reveal` | Proof-market bounties. See [VERIFICATION.md](VERIFICATION.md#the-proof-market). |
| `bench b3 task-begin\|task-end\|report` | Records and reports a B3 sprint. |
| `mcp` | Runs the MCP server on stdio. What `init` registers in `.mcp.json`. |
| `hook-intercept` | Internal. Run by IDE hooks before each edit. |
| `hook-prompt [--build]` | Internal. Run by the Claude Code hook on each request: module candidates for it. `--build` caches the catalog's index. |
| `version`, `--version`, `--help` | |

## MCP tools

Server `yakcc mcp` (stdio). Details in [INTEGRATION.md](INTEGRATION.md#the-mcp-server).

| Tool | Purpose |
|---|---|
| `yakcc_resolve` | Find atoms for a need |
| `yakcc_compile` | Get an atom's source |
| `yakcc_reference` | Use an atom by reference |
| `yakcc_find_modules`, `yakcc_get_module` | Find and fetch module-scale roots. With examples, `yakcc_find_modules` also runs every root whose parameters fit them, smallest first, for 2 s a search (`recalled: "by fit"`, `fitRecall` in the result), and considers roots a package does not export (`inner: true`), decided only when no exported root of the package passes at fit ≤ 2; code that reaches `async`, `await` or `import()` is not run (#2024). Marked `_meta["anthropic/alwaysLoad"]`, so Claude Code loads them without a ToolSearch turn. In a project with no catalog of its own, they search the registry server's, keep its index in `$XDG_CACHE_HOME/yakcc/served-module-index.json` (else `~/.cache/yakcc`), and run and bundle its roots from the server's stored module files (#1885). A root with no stored module files (a shaved C function) is run and written as its closure emitted to TypeScript from the project's registry, as `yakcc emit` does, where that backend defines every leaf it calls; from the registry server's catalog, as the text the server holds for it, with the C value leaves it calls defined first; a root that reads memory is run and written from its unit's module file, which `yakcc shave` stores with the package's behavior (the unit's roots that emit to TypeScript, as one closure with its statics and memory) and the commons serves with it (#2130); its 64-bit integers are bigint, and a run that passes only with the examples' integers passed as BigInt says so (`adapter`) (#2130 ask 5). Its pointers are numbers: a string or byte example (`"hello"`, `[1, 2]`, `{ "$bytes": [...] }`) fits one, and is passed copied into the C memory as its address (`ykBytes`, which the written module defines), with its length after it or not; a pointer result is read as the NUL-terminated string it points to (`ykRead`). The run says which in `adapter` (zlib's `zError(-2)` gives "stream error"; #2130). Each candidate, and each module `yakcc_get_module` hands over, carries `licence`: the licence its package's `package.json` declares, recorded at the shave (schema 34), or `unknown` (#2130 ask 3); the prompt hook's cards show it too. A root the project's registry holds is handed over as exactly what `yakcc emit <root> --target ts --strict` writes, without its provenance header; both write each root `export`ed where it is declared (`export function format(…)`), the functions it calls not (the steward, #2348 12-26 13:20): both call one function (`readableTypeScript`), and the ship gate's `fetch-is-emit` step compares the two byte for byte for two pinned roots (the steward, #1667 12-25 19:45); the nightly's `fetch-is-emit` job compares every root of the pinned pack where the fetch wrote the readable text, and counts the roots fetched `types-unchecked` or `emitter`, expected 0 and 0 (`bench/starter-pack/fetch-is-emit.mjs`). A pinned root's text comes with the seed: `init` writes the seed's readable texts to `.yakcc/readable-seed.json`, and a fetch serves one only under the key it computes from everything the text is made from (`readableKey`; DEC-BOOTSTRAP-SEED-ASSET-001), so a first fetch of a pinned root is a read. A fetch refuses only what does not mean what the registry holds, and otherwise degrades and says so (the steward, #1667 12-26 17:45). Each answer carries `written`, and its note starts with why when the text is not the strict readable one. `readable` is the strict readable text, as above. `types-unchecked`: `tsc --strict` refuses every form of the text, as `emit --strict` would, so the fetch writes the readable text without the types it could not check (what `emit` without `--strict` writes), with the note `types not checked: <the diagnostic>` (gate step `fetch-types-unchecked`: a read of `window`, which no Node type declares, TS2304). `emitter`: the readable text was not made within `YAKCC_READABLE_BUDGET_MS` (15 s), so the fetch writes the emitter's own text, checked to lift back, with the note `not yet made readable`; or its passes ran past their worker's heap cap (`YAKCC_READABLE_HEAP_MB`), with the note `too large to make readable here`, and the root is not tried again. The readable passes go on after the answer, on a worker thread, one root at a time, and their text is cached, so the server's next fetch of that root is a read. Where the emitter's own text does not lift back either, nothing is written, and the answer is not an error: `ready: false` with `retryAfterSeconds` (from the text's size and how long the passes have run) and a note that the module is the right one for the call and is being prepared, so fetch again then. The second such answer in a row for a root, and each after it, also carries `ranSeconds` (how long its passes have run) and `leftSeconds` (about how long is left, `null` once they are past their estimate), and its note says that writing it by hand is reasonable when that is more than a minute (the steward, #1667 12-27 00:45) (#1667 12-26 18:45; gate step `fetch-within-budget`: semver's `maxSatisfying`, answered within 30 s, and `outside`, written as the emitter's text). A fetch finds its root in the project's catalog without the search index's vectors, so the first fetch after a shave does not embed the roots the shave added, and the server's background work (its warm-up's emits, embedding the catalog for a search) waits while a fetch runs, for at most 60 s; the warm-up itself starts only once no tool call has run for 2 s (at most 60 s after the server starts), so a session's first calls are not held behind its lookup (a fetch in the server's first second took 3.5 s at a 1 s budget, 1.0 s after) (#1667 12-27 02:45: validator's `csCzCheck`, a 4,207-line closure, answered in 63.8 s on a fresh registry of B18's 18 packages and in 15.1 s after; gate step `fetch-within-budget`'s second case). A `yakcc_find_modules` or `yakcc_lookup` that decides `reuse` starts the readable passes for that candidate, so its fetch finds them done or further on (gate step `lookup-prepares-fetch`). `session.end` counts such answers (`fetchedNotReady`). Of the 200 pinned roots on 12-26, 11 had an emitter text that did not lift back (two functions that return from a `catch`: email-validator's `toAsciiDomain`, in 10 roots, and cookie's `tryDecode`); the emitter's text now has its try statements written with their returns as the readable text's are (`tryReturns` on the emitter's own lines, [EMISSION.md](EMISSION.md)), and all 200 lift back. Where a text would not lift back to the stored graphs, the fetch refuses: error `refused`, with emit's reason naming the function, and nothing written (#2348 12-25 23:40). A candidate's `writesLines` counts that text when this server has already written it (the readable text, or until that is made, the emitter's text its last fetch wrote), with or without examples. Before then, `writesUpToLines` counts the emitter's raw text the warm-up made to run the root, which a fetch never exceeds (200 of 200 pinned roots; the readable text is a median 2.19 times shorter). With neither, there is no size. `yakcc_lookup`'s card shows them as `N lines`, `up to N lines` or `size not made yet`, never an estimate (the steward, #1667 12-27 06:45 and 08:00: the closure-token estimate it replaced said `~27 lines` for `isTaxID`, whose fetch wrote 4,207). `yakcc_get_module({ id, into, append })` writes the bundle into a project file (as plain JavaScript when the file is `.js`, `.mjs` or `.cjs`, else TypeScript), then `append` (the code that calls it), so the file is not read back to be edited Examples are JSON, not JavaScript, since the client parses a call before the server sees it: a value JSON has no word for is written tagged (`{ "$type": "undefined" }`, `{ "$type": "NaN" }`, `{ "$bigint": "123" }`) and a line break in a string as `\n`; both tools' `examples` descriptions say so (#1667 12-23 14:40, ruling 5). |
| `yakcc_check_duplicates` | Check whether equivalent code exists. With `root`, records equivalence links, registers improvements, and files findings from near links' disagreements ([FINDINGS.md](FINDINGS.md#what-is-built)) |
| `yakcc_search_atoms`, `yakcc_get_atom`, `yakcc_list_specs`, `yakcc_get_spec`, `yakcc_get_provenance` | Browse a remote registry |
| `yakcc_submit_atom` | Contribute an atom |
| `yakcc_request_shave`, `yakcc_get_shave_status` | Ask a registry to shave a package |

## HTTP protocol

Served by `yakcc federation serve`. JSON over HTTP; no authentication, no account fields. Details
in [REGISTRY.md](REGISTRY.md#federation).

| Method and path | Purpose |
|---|---|
| `GET /schema-version` | Schema version of the serving registry |
| `GET /v1/specs` | All contract hashes |
| `GET /v1/spec/<specHash>` | Atom roots for a contract |
| `GET /v1/block/<root>` | One atom |
| `GET /v1/block/<root>/l2` | The L2 verdicts kept for the atom, oldest first: `{ verdicts: [{ verdict, record, recordHash, at }] }`; empty when its contract states no condition (#1421) |
| `GET /v1/blocks?limit&after` | Atom roots, paginated |
| `POST /v1/blocks/submit` | Contribute an atom |
| `GET /v1/duc/impls?limit&after` | Graph implementations offered, `{ specHash, root }` by contract then root, paginated (`after` is `spec:root`). Offered as the push offers them: a shave's block when its links close it, or when it is its module's statement, reads only that module's names and links only to contracts offered here (#2306) |
| `GET /v1/duc/…`, `POST /v1/duc/submit` | Graph implementations. An implementation carries its contract's declarations record (`declarations: { signature: [one or more], declarations, source? }`, DEC-CONTRACT-DECLARATIONS-001) where the registry holds one: served with it, pushed with it, and on receipt checked against the contract (`declarationsRefusal`), the implementation refused at check `types` (`declarations record: …`) when it does not hold, and stored beside the contract when it does |
| `GET /v1/roots[?pkg=]` | The root catalog: named roots with their rendered names, closures, sources, trust levels and, where recorded, their package's `licence` |
| `GET /v1/roots/packages` | `{ packages }`: the packages the root catalog holds, so a mirror reads it one package at a time with `?pkg=` (`federation mirror` does; a peer without this route is read whole) |
| `POST /v1/roots/submit` | Catalog entries for one package, `{ pkg, roots }` as `GET /v1/roots` serves them: added where absent, never replaced; a graph root the registry does not hold is stored as none (DEC-COMMONS-FEED-CATALOGS-001) |
| `GET /v1/behavior?pkg=`, `POST /v1/behavior/submit` | A package's stored module files and behavior fingerprints: served whole, submitted in parts, added where absent and never replaced (#1885). `yakcc_find_modules` and `yakcc_get_module` read them when the module index is the server's |
| `GET /v1/search?q=[&limit=]` | Atoms whose contracts' words match the text (BM25), best first, with trust levels and, where verified, the latest L2 verdict (`l2`). `yakcc_resolve` asks it when the local registry misses |

Telemetry, in a `global` project where it is not disabled, is `POST`ed to the URL in
`YAKCC_TELEMETRY_ENDPOINT`. The reuse funnel's events (searches, decisions, fetches, what was kept) are
defined by one registry, `EVENT_KINDS` in `@yakcc/contracts`, sent in envelope version 3
([DEC-FIELD-FEEDBACK-001](decisions/DEC-FIELD-FEEDBACK-001.md)). They are emitted (#2029) by:
- **The MCP server:** `session.start` once the client has initialized, with its name and version as
  the session's context. Then one event per call: `search` for `yakcc_find_modules`, `yakcc_resolve`
  and `yakcc_check_duplicates`; `fetch` for `yakcc_get_module`, `yakcc_reference` and
  `yakcc_compile`; `tool.error` with the error's code.
- **The hooks:** `prompt.cards` (the prompt hook: how many cards were shown), `gate.held` (the reuse
  gate held a write: `not-searched` or `decided-not-fetched`), `none` (a write under a NONE: its
  lines, and its reason when the model gave one of the registry's codes), and `session.end`
  (`yakcc hook-end`, installed as the SessionEnd hook: writes, writes and lines under a NONE,
  assistant turns, and `fetched`, the yakcc calls that handed a module or an atom over; a session
  that fetched nothing says 0).
- **`kept`, at the end of the session** (#2031): one for each module `yakcc_get_module` handed over.
  The server notes each in the project's `.yakcc/fetched.jsonl` (the file it wrote, the name it
  defines, the text's first line, length and SHA-256; not the text). `yakcc hook-end` settles each:
  `unchanged` (the text is in the file as written), `changed` (it is not, but the file still
  declares the name) or `gone`; and `called`, whether the file calls the name outside what was
  written; and `written`, which text the fetch wrote (`readable`, `types-unchecked` or `emitter`), which `session.end` counts as `fetchedTypesUnchecked` and `fetchedEmitter`, with `fetchedNotReady` for the fetches answered `ready: false` (counted from the transcript, since nothing was written). A module the model wrote itself, with no `into`, is looked for in the files the session
  wrote. A client with no SessionEnd hook is settled when the MCP server closes, for modules written
  with `into`. Each is settled once; one left unsettled for a day is dropped. Limits: only the file
  it was written to is read for calls, and once the text is changed, a call inside it (recursion)
  counts as a call.

What an event holds:
- **A root's id only when it is public** (`<package>@<version>/<file>#<name>`). A root shaved from
  the user's own code is `own: true`.
- **A search's `closure`** is the decided module's `closureTokens`. Its `why` is a code for
  `decideByExamples`' reason (`only-one-passes`, `named`, `entry-point`, `several-pass`,
  `none-passes`, `not-runnable`, `too-few-examples`).
- **The model id** comes from `YAKCC_MODEL`, `ANTHROPIC_MODEL` or `CLAUDE_MODEL`, when one is set.

Every event is recorded on this machine in every mode, in `<telemetry dir>/funnel/<session>.jsonl`.
The session is the id Claude Code gives: a hook takes its payload's `session_id`, and the MCP server
takes `CLAUDE_CODE_SESSION_ID` (then `CLAUDE_SESSION_ID`), the same id, so one session's hook and tool
events share one file. Without either, the recorder makes a random id.
Each line is a version-3 envelope that holds that one event. The directory is `YAKCC_TELEMETRY_DIR`,
or `~/.yakcc/telemetry`. Only a `global` project sends, and it sends only `wireEvent`'s fields, in
batches. A tool call waits at most 0.25 s for its send, and a hook at most 0.2 s.

**Experiment arms** (#2034, DEC-FIELD-FEEDBACK-001 point 7). An arm is a named set of interface
settings, each from the closed list `ARM_SETTINGS` in `@yakcc/contracts` and each defaulting to
today's behaviour. The arms are in `ARMS`:
- **`default`** sets nothing.
- **`asks-on`** sets `asks`: `yakcc_find_modules` takes `round` and `parts`, asks once
  (`ask.distinguish`, `ask.parts`), and the project's prompt is #2023's revision 9. In the lab this
  missed its bars (B22 stage 4, B18's cost), so it is off by default.

A project's arm is the `arm` in its `.yakccrc.json`, or `YAKCC_ARM` for one run, which sets the
tools only: the project's prompt is the one `init` wrote. An unknown name is the default. `yakcc init`
in a `global` project with no arm writes one, picked by a hash of the directory from
`OFFERED_ARMS`, which offers only `default` until the owner gives another arm a share. A `local` or
`airgapped` project is given none. An arm already in the file stays. Every funnel envelope carries
the arm as `context.arm`, always a known arm's name. No arm sends a field the default does not.

**The holdout** (#2457): about one session in ten (`HOLDOUT_SHARE`, 0.1) runs with yakcc silent,
to measure what it saves. A hash of the client's session id decides: the hook payload's
`session_id`, else `CLAUDE_CODE_SESSION_ID`, else `CLAUDE_SESSION_ID`. A session with none of
these is never held out. Only a `global` project with telemetry on has a holdout; local,
airgapped, `YAKCC_TELEMETRY_DISABLED=1` or `YAKCC_TELEMETRY_ENDPOINT=off` means none. A held-out
session works like this:
- `hook-prompt` prints nothing;
- `hook-intercept` holds no write and records nothing;
- every MCP tool answers "yakcc is not in use this session…", though the tools are still listed;
- its events carry `context.arm: "holdout"`, whatever arm the project names, and it reports the
  same `session.end`.

**The spend report** (#2457, [DEC-FIELD-SPEND-REPORT-001](decisions/DEC-FIELD-SPEND-REPORT-001.md)):
`node scripts/field-spend-report.mjs <dir-or-file>... [--since YYYY-MM-DD] [--until YYYY-MM-DD]
[--json]` reads the funnel envelopes a collector keeps (`.json`, one envelope; `.jsonl`, one a
line) and prints total spend of the sessions yakcc ran in over total spend of the holdout, per
session, with a 95% interval over projects. Below 1, yakcc saves. It is the ratio of the two
totals across every size of task, never an average of per-task ratios. Beside it:
- each side's sessions, how many it could price, and how many had no usage or a model with no
  price (counted, left out of the ratio);
- the same ratio per model, CLI version and rules revision;
- the collector's dollars over the client's own total where a session states one;
- how many yakcc sessions kept a fetched module.

`fieldSpendReport` in `@yakcc/contracts` is the function; a benchmark's rows go through the same
pricing (`scripts/spend-report.mjs`).

## Files

| File | Written by | Contents |
|---|---|---|
| `.yakccrc.json` | `init` | `version` (1), `mode` (`global`, `local`, `airgapped`), `registry.path`, `federation.peers[]`, `installedHooks[]`, `notices { global?, firstPush? }` (shown once), `hook { contribute? }`, `embeddings { provider, model?, baseUrl?, dimension? }`, `arm` (the experiment arm, #2034) |
| `.yakcc/registry.sqlite` | `init`, `shave`, … | The project registry. Schema in [REGISTRY.md](REGISTRY.md#schema). |
| `.yakcc/manifest.json` | `yakcc_reference`, `yakcc improve --apply` | Atoms used by reference, and the improvements the project took (`substitutions`) |
| `<out>/yakcc.lock.json` | `yakcc emit --target ts` | Each emitted TypeScript file by its SHA-256, with the roots it was emitted from: their contract and graph hashes, contract line and verification status (the test runs and L2 verdicts this registry records, which the file's header leaves out) (#2348) |
| `.yakcc/atoms/<alias>.ts` | `build` | Materialized atoms |
| `.yakcc/enforcement.json` | you | Hook enforcement overrides |
| `.claude/settings.json`, `.mcp.json`, `CLAUDE.md` | `init` | Claude Code hook, MCP server entry, prompt import |
| `~/.yakcc/telemetry/<session>.jsonl` | the hook | One record per hook call |
| An atom directory | you or a model | `spec.yak`, `impl.ts`, `proof/manifest.json`, `proof/tests.fast-check.ts`. See [ATOMS.md](ATOMS.md). |

## Environment variables

### Network and privacy

| Variable | Effect |
|---|---|
| `YAKCC_AIRGAP=1` | Airgapped for every command, the hook and the MCP server, whatever the project's mode: nothing is sent and nothing is fetched. `YAKCC_AIRGAPPED=1` is an alias. |
| `YAKCC_LOCAL=1` | Sends nothing, whatever the project's mode; fetching is unchanged. For a script with no project file that must not publish, such as a CI shave. |
| `YAKCC_SHAVED_RUNTIME` | `0`: `yakcc build --native` and `yakcc emit --target native` link clang's compile of the native runtime (`runtime/yk.c`) in place of the runtime shaved: its stored atoms (`yk.c` raised by yakcc's C front end, `atoms/runtime*.ts`) lowered freestanding, which is the default and reads nothing in `runtime/` (#2153): with no C library (the Linux default, or `--no-libc`) on the four Linux targets, and with the C library (`--libc`) on x86-64, aarch64 and riscv64 Linux, from the set raised with glibc's headers. A build with the C library on 32-bit arm, macOS or Windows always links clang's compile. |
| `YAKCC_HOOK_VERIFY` | `off`: `init` does not run the hook commands it wrote to prove them (the unit tests set it; `init` otherwise always does). |
| `YAKCC_COMMONS_URL` | The commons a `global` project mirrors from and sends new atoms to. Default `https://registry.yakcc.com`. |
| `YAKCC_READABLE_CACHE` | A directory: the readable pass of `yakcc emit --target ts` keeps there what each text it checks lifts to (the graph's identity and how many rewrites undid), by the text, the check and a hash of the build, and reads it back instead of lifting again. The roots of one package emit the same functions; a second root of csv-stringify emits in 28 s instead of 113 s. The text written is the same with it or without (#2348). Off by default. |
| `YAKCC_SPLIT_MODULES` | `1`: `yakcc shave <dir>` stores each module as its top-level statements, each its own atom with `declares`, `reads` and `effect` in the module record, which `yakcc emit` reads: of each module a root reaches it keeps the statements the root needs and every one with an effect (#1958). An ES module's imports and `export default <name>` are its record's, not statements; `export default <expression>` is a statement declaring `default` (#2348); and it splits even when one statement is left, as does a CommonJS module whose one statement sets `module.exports` (#2128). Off by default. |
| `YAKCC_PURITY_OFF` | Comma-separated names of load-time purity rules (`PURITY_RULES` in `packages/shave/src/names/root-graphs.ts`: `interop-default`, `new-set`, …) that `yakcc shave` does not apply: a statement only such a rule shows to have no effect is recorded as having one. For the held-out census of those rules (`bench/load-purity-census`, #2128), `intrinsic-read` (a read of a listed data property of an intrinsic, [DEC-SHAVE-INTRINSIC-READ-001](decisions/DEC-SHAVE-INTRINSIC-READ-001.md)), and `literal-arithmetic` and `conditional` (operators over number literals; `a ? b : c` of parts that run nothing, [DEC-SHAVE-LITERAL-OPERATORS-001](decisions/DEC-SHAVE-LITERAL-OPERATORS-001.md)), and `typescript-helpers` (TypeScript's module helpers, known by their graph, and `__importStar`/`__importDefault` of a module whose exports have no accessor, [DEC-SHAVE-TYPESCRIPT-HELPERS-001](decisions/DEC-SHAVE-TYPESCRIPT-HELPERS-001.md)), and `interop-wildcard` (Babel's `_interopRequireWildcard` where its `_typeof` is Babel's, [DEC-SHAVE-INTEROP-WILDCARD-001](decisions/DEC-SHAVE-INTEROP-WILDCARD-001.md)), and `static-data` (a value the shave computes from literals and data no code changes in place, with read-only built-ins, [DEC-SHAVE-STATIC-DATA-001](decisions/DEC-SHAVE-STATIC-DATA-001.md)), and `typed-arrays` (a typed array or DataView made at load of literals or of such an array's buffer, [DEC-SHAVE-TYPED-ARRAYS-001](decisions/DEC-SHAVE-TYPED-ARRAYS-001.md)). Unset: every rule applies. |
| `YAKCC_AST_CACHE_GB` | The most disk clang's JSON AST dumps may take in `$TMPDIR/yakcc-ast`, the cache `yakcc shave` keeps for C and C++ units (at most 8, the default). The cache also keeps the disk's free space above 4 GB plus its largest dump, removing the least recently used first. |
| `YAKCC_CLANG_CACHE` | A directory where `yakcc shave` keeps what clang writes for a C or C++ unit (AST dumps, layouts, IR), compressed and keyed by the toolchain, the command and the unit's preprocessed text, and reads it back from there on a later shave. Probes that name a temporary file (a type's layout) are keyed by what they ask instead. A unit dumped whole (C++, a large C file) also keeps its index and the parts of the dump a shave read, so a later shave reads those without making the dump; if it reads anything else, the dump kept is decompressed and read. Clang's dumps of a unit differ run to run (a declaration's id is its address), so an index and its parts are named by the dump they are of and read only with that dump kept. A change to the front end changes none of these keys, so a second shave of the same sources runs clang only to preprocess. Unset (the default), clang runs each time. Nothing removes old entries. |
| `YAKCC_COMMONS_PUSH_MINUTES` | A time budget for sending graphs and module records to the commons, when a command closes its registry and in `commons flush`: past it no batch is started, and the rest stays queued. `0` sends none at that point; unset, no budget. |
| `YAKCC_READABLE_WORKERS` | Worker threads `bench/starter-pack/build-seed.mjs` uses to make the pinned roots' readable texts (`readable-texts.mjs`). Unset: the machine's parallelism, at most 4. `1` makes them in the main thread. The texts, keys and rows do not depend on it. |
| `YAKCC_READABLE_HEAP_MB` | The heap cap of the worker that makes a fetched root's readable text (the steward, #1667 12-27 03:45; 512 on lane:native's measurement, 04:10). Unset: 512. A root whose passes run past it is written as the emitter's text with the note `too large to make readable here`, and is remembered as too large, in `emitted-roots.cache.json`, so no later server tries it again. On `csCzCheck` (4,207 lines), 512 gives the same text as no cap in 68.5 s against 66.8 s, with the server's peak at 1,013 MB against 1,568 MB (1,024: 70.1 s, 1,086 MB). A `--max-old-space-size` in `NODE_OPTIONS` or `node`'s own arguments (as `yakcc mcp`'s relaunch sets, `YAKCC_MCP_HEAP_MB`) sets every isolate's heap made after it and overrides a worker's own limit: under 8192 a worker given 512 MB had an 8,240 MB limit, and under 1,024 a 1,072 MB one. So the server sets the flag to 0 (none) while it starts a capped worker and puts it back once the worker runs, and V8 applies the worker's cap, 560 MB with its young generation (`newCappedWorker` in `worker-cap.ts`; lane:native, #1667 12-28 07:20 and 08:05). Watching alone was not enough: with no limit in force V8 does not collect, and a worker that makes more garbage than its cap was ended as too large where, capped, it makes the text. The server still reads a worker's heap every 200 ms and ends it past the cap where V8 has not applied it. |
| `YAKCC_WARM_HEAP_MB` | The heap cap of the worker that runs the MCP server's warm-up emits, which make the registry's roots runnable for a lookup (the steward, #1667 12-27 12:45). Unset: 256. The worker is ended whenever a fetch starts, which frees its heap for the fetch, and started again once no fetch runs; a root whose emit runs past the cap is left to a lookup, which emits it as before. It is also paused while a fetch's readable passes run (the steward, #1667 12-27 14:45), so the two workers never run together. The cap is held under `NODE_OPTIONS` as the readable worker's is. With the warm-up on its worker, the gate's `server-memory` step (semver and validator shaved, two large roots fetched during the warm-up) peaked at 1,411 to 1,451 MB in three runs (#1667 12-27 19:38). |
| `YAKCC_READABLE_BUDGET_MS` | How long `yakcc_get_module` waits for a root's readable text before writing the emitter's text, checked to lift back, with `written: emitter` (the fetch's ladder; the steward, #1667 12-26 17:45). Counted from the fetch's start, and the emitter's text is made and checked while the readable passes run, so a fetch answers at about this budget whatever the closure's size (#1667 12-27 02:45). Unset or empty: 15,000. The readable text is finished after the answer, for the next fetch. `yakcc emit` waits as long as it takes. |
| `YAKCC_EMIT_WORKERS` | `yakcc emit` processes `bench/starter-pack/build-seed.mjs` runs at a time for its lock check (every admitted root emitted before and after the prune). Unset: the machine's parallelism, at most 4. The hashes are compared in the roots' order, so the check does not depend on it. |
| `YAKCC_REGISTRY_URL` | The remote registry the MCP server reads. Same default. |
| `YAKCC_TELEMETRY_DISABLED=1` | No telemetry or funnel event is sent, and no session is held out. Local counts are kept (the telemetry files and `runs.log`), so `yakcc stats` still works. It turns off nothing else: in a `global` project atoms, graphs and catalogs still go to the commons. To send nothing at all, use `local` or `airgapped` mode, or `YAKCC_AIRGAP=1` (gate step `telemetry-disabled-sends-none`; the steward, #1667 12-26 16:10). |
| `YAKCC_TELEMETRY_ENDPOINT` | `off`, a `file://` path, or a collector URL (`https://`, or `http://` on this machine). Default `https://metrics.yakcc.com/v1/telemetry/ingest`. Used in `global` mode only, except a `file://` path. |
| `YAKCC_TELEMETRY_DIR` | Where telemetry files go. Default `~/.yakcc/telemetry`. |

The modes are in [REGISTRY.md](REGISTRY.md#the-commons). For a fully offline install, export
`YAKCC_AIRGAP=1` or use `yakcc init --airgapped`.

### Registry and embeddings

| Variable | Effect |
|---|---|
| `YAKCC_REGISTRY_PATH` | Local registry for the MCP server. Default `./.yakcc/registry.sqlite`. |
| `YAKCC_EMBEDDING_PROVIDER` | `openai`, `voyage` or `openai-compatible`. Unset means the local model. |
| `YAKCC_EMBEDDING_MODEL`, `YAKCC_EMBEDDING_BASE_URL`, `YAKCC_EMBEDDING_DIMENSION` | Provider settings. |
| `YAKCC_EMBEDDING_DISCLOSURE_ACK=1` | Acknowledges that a remote provider receives contract text. |
| `YAKCC_MCP_HEAP_MB` | The main thread's heap limit for `yakcc mcp`, in MB (the steward, #1667 12-27 20:45). `yakcc mcp` runs itself again once, with `--max-old-space-size=N` on its command line after NODE_OPTIONS is read, so a limit in NODE_OPTIONS cannot raise it: under `--max-old-space-size=8192` the main thread kept enough garbage to put the server at 1,559 MB, over the gate's 1.5 GB bar (#1667 12-27 20:15). Unset: 1024, about 2.3 times the most the main thread used in the gate: 438 MB in `server-memory` (semver and validator shaved, `applyPatches` and `findingReasonCode` fetched during the warm-up) and 360 MB in `fetch-within-budget` (validator's `csCzCheck`, 4,207 lines), each with no limit of its own (#1667 12-27 21:00). `0` or `off`: no limit of its own. Not in a packaged binary, whose Node takes no flags. `lib/mcp-relaunch.ts`. |
| `YAKCC_MCP_MALLOC_ARENAS` | The malloc arenas `yakcc mcp` runs with, set as `MALLOC_ARENA_MAX` when it runs itself again (see `YAKCC_MCP_HEAP_MB`). Unset: 1. `0` or `off`: glibc's default. glibc gives each thread that allocates an arena of its own, and arenas outlive their threads, so what the warm-up's and the readable passes' workers allocated outside V8's heap stayed in the server after they ended: in the gate's `server-memory` step the idle server held 649 to 776 MB with glibc's default, 551 and 579 with two arenas, 494 and 506 with one (#1667 12-27 19:53, 20:03). With one, a fetch's readable passes take 2 to 7 s longer; the fetch's answer does not. No effect off glibc. With both this and `YAKCC_MCP_HEAP_MB` off, the server is not run again. |
| `YAKCC_MODEL_CACHE` | The directory the local model (Xenova/bge-small-en-v1.5) is cached in. Default `~/.yakcc/models`: one copy for every install of the CLI on the machine, not one in each install's `node_modules`. CI sets it to a directory it keeps between runs (`.github/actions/embedding-model`). |
| `YAKCC_MODEL_HOST` | Where the local model is downloaded from, in place of huggingface.co (a mirror). When that download fails, yakcc's own copy on its release is fetched instead, each file checked by sha256 (`embedding-model-bge-small-en-v1.5-<sha16>`). |
| `YAKCC_LOOKUP_BUDGET_MS` | How long `yakcc_lookup` spends running candidates on the examples, in milliseconds. Default 3500; candidates it does not reach are shown as not run. |
| `YAKCC_LOOKUP_MODE=fast` | `yakcc_lookup` runs nothing: it checks each candidate's declared parameters against the examples, and answers `none` or `unread`, never a reuse. |
| `YAKCC_MODULE_INDEX`, `YAKCC_BEHAVIOR_INDEX` | Index files that override the registry's root catalog and behavior fingerprints, for experiments. |
| `YAKCC_WRITE_LOCK_TIMEOUT_MS` | How long a writer waits for the registry lock. |

### Shaving

| Variable | Effect |
|---|---|
| `YAKCC_DUC_GATE=warn` | Conservation gate warns instead of rejecting. |
| `YAKCC_SKIP_MUTATION_GATE=1` | Skips the mutation gate. |
| `YAKCC_PY`, `YAKCC_GO`, `YAKCC_CARGO` | Interpreter and toolchain paths for the older language front ends. |
| `YAKCC_LIFT_CACHE` | Lift cache location. |
| `YAKCC_UNIT_CACHE=<dir>` | Keeps each C or C++ unit a multi-file shave makes in that directory and reads it back on the next run, so a long library shave (`scripts/shave-v8-heap-setup.ts`) that was stopped resumes where it stopped. A unit is keyed on its own file and arguments, not its headers or the shaver: clear the directory when either changes. |
| `YAKCC_SHAVE_JOBS=<n>` | A multi-file C or C++ shave makes each wave's units `n` at a time, on worker threads of the built package (`dist/c-files-pool.js`, so run `pnpm build` first), and reads them back in its own order: the result is the same as one at a time. Node's ICU in the nightly (#1897). Unset or 1, one at a time. |

### Hook

| Variable | Effect |
|---|---|
| `YAKCC_HOOK_DISABLE_SUBSTITUTE=1` | Disables substitution. |
| `YAKCC_HOOK_DISABLE_INTENT_GATE`, `…_RESULT_SET_GATE`, `…_ATOM_SIZE_GATE`, `…_DESCENT_TRACKING`, `…_DRIFT_DETECTION` | Disable one enforcement layer. |
| `YAKCC_ENFORCEMENT_CONFIG_PATH` | Alternative to `.yakcc/enforcement.json`. |
| `YAKCC_L1_MIN_WORDS`, `YAKCC_L1_MAX_WORDS`, `YAKCC_RESULT_SET_MAX`, `YAKCC_RESULT_SET_MAX_OVERALL`, `YAKCC_RESULT_CONFIDENT_THRESHOLD`, `YAKCC_ATOM_OVERSIZED_RATIO`, `YAKCC_DESCENT_MIN_DEPTH`, `YAKCC_DRIFT_*` | Individual thresholds. See [INTEGRATION.md](INTEGRATION.md#enforcement-layers). |

### Emission and tests

| Variable | Effect |
|---|---|
| `YAKCC_WASI_SYSROOT` | WASI sysroot for the linear-memory wasm backend. |
| `YAKCC_KEEP_IR=<dir>` | Keeps a native build's LLVM IR in that directory. |
| `YAKCC_TS_NATIVE=1`, `YAKCC_SLOW_NATIVE=1`, `YAKCC_RUST_E2E=1`, `YAKCC_NETWORK_TESTS=1` | Opt in to slow or networked test suites. |

## Library entry points

One row per package; each part's document has the full table.

| Package | Start with | Document |
|---|---|---|
| `@yakcc/contracts` | `specHash`, `blockMerkleRoot`, `validateSpecYak` | [ATOMS.md](ATOMS.md#interfaces) |
| `@yakcc/ir` | `validateStrictSubset`, `parseBlockTriplet` | [ATOMS.md](ATOMS.md#interfaces) |
| `@yakcc/duc` | `liftAtom`, `graphRoot`, `closureOf`, `emitTypeScript`, `buildProgram` | [GRAPH.md](GRAPH.md#interfaces), [LEAVES.md](LEAVES.md#interfaces), [EMISSION.md](EMISSION.md#interfaces) |
| `@yakcc/shave` | `shave`, `universalize`, `shavePackage` | [SHAVING.md](SHAVING.md#interfaces) |
| `@yakcc/registry` | `openRegistry`, `Registry` | [REGISTRY.md](REGISTRY.md#interfaces) |
| `@yakcc/discovery-search` | `rankCandidates`, `deriveConfidenceTier` | [REGISTRY.md](REGISTRY.md#interfaces) |
| `@yakcc/federation` | `serveRegistry`, `mirrorRegistry`, `checkSharedSubmission` | [REGISTRY.md](REGISTRY.md#interfaces) |
| `@yakcc/hooks-base` | `yakccResolve`, `atomizeEmission` | [INTEGRATION.md](INTEGRATION.md#interfaces) |
| `@yakcc/compile` | `assemble` | [EMISSION.md](EMISSION.md#interfaces) |
| `@yakcc/verify-l2`, `@yakcc/proof-verifier` | `verifyL2`, `issueDucAttestation` | [VERIFICATION.md](VERIFICATION.md#interfaces) |

Inside the workspace, packages import each other by name (`import { liftAtom } from "@yakcc/duc"`).
Only `@yakcc/cli` is published to npm. It carries, with their types, everything `@yakcc/contracts`,
`@yakcc/registry` and `@yakcc/federation` export, and `shave` with `ShaveOptions`, `ShaveResult`
and `ShaveRegistryView`: `import { openRegistry, shave, type Registry } from "@yakcc/cli"`. For
the other packages outside this repository, depend on the workspace.
