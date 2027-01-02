# Roadmap

Where yakcc is going, what already works, and the next steps to get there. This is organized by
the four parts in the [README](../README.md). It describes the present and the path forward, not
how the project got here.

Priorities and the order of work are tracked in
[issue #1667](https://github.com/cneckar/yakcc/issues/1667); issue numbers are given beside each
next step.

Whether an outside user can use each part is checked by one script, the
[ship gate](../bench/ship-gate/README.md): it installs the packed CLI into an empty directory and
walks all four parts. Its table is the short answer to "what works".

Legend: **Works** means a ship-gate step checks it; the note names the step. **Tested** means
built and checked by something other than the ship gate (unit tests, the nightly, a workflow of its
own); the note says which. **Experimental** means built, deferred by the release plan (#2345), and
not gated. **Partial** means built but incomplete or not connected to the product. **Open** means
not built. In section 4, **Met, narrowly** means the
goal's preregistered bars pass by a margin of about one session.

## The destination

1. Any project, in any supported language, can be shaved to atoms, and every useful root in its
   graph is cataloged in a registry anyone can search.
2. Coding agents and IDEs look in that registry first, with no change to how a developer works,
   and what they do write is written as atoms and contributed back.
3. Any root can be emitted, deterministically, as a whole program or any useful part of one, in
   any supported language or binary format, using standard toolchains.
4. Benchmarks show the result is easier, cheaper, smaller and safer than generating code, and keep
   showing it as the system changes.

## 1. Shave and catalog

| Capability | State | Notes |
|---|---|---|
| Shave TypeScript and JavaScript to atoms and graphs | **Works** | `yakcc shave`; yakcc shaves itself in CI (ship-gate steps `shave-ts`, `query-finds-shaved`). |
| Atom identity, canonical form, deduplication | **Tested** | Unit tests (`duc`, `contracts`). |
| Registry with vector index and structural index | **Works** | One 384-dimension vector per contract (ship-gate steps `query-finds-shaved`, `query-finds-roots`). |
| Links between atoms recorded in the registry | **Works** | `duc_links` (ship-gate steps `seed-has-graphs`, `seed-links-close`). |
| Federation: serve, mirror, push to a commons | **Works** | Ship-gate steps `mirror`, `emit-from-mirror`, `init-mirror`, `mode-global`, `emit-atom-sends` (`emit-atom` sends in a global project, nothing in a local one). `commons status` and `commons flush` against a local receiver have no step yet (lane:c, #1667 14:45). |
| `federation pull`, `yakcc stale` | **Experimental** | Unit tests only. |
| Shave C and C++ | **Works** | `yakcc shave` of a file, a directory or a `compile_commands.json`, stored with the native original's vectors as evidence (ship-gate steps `shave-c`, `shave-cpp`, `shave-c-libc-evidence`, `shave-c-budget`, `shave-runtime`). |
| Shave Rust (through LLVM IR) and Python | **Works** | `yakcc shave` of a `.rs` file, a Cargo crate or a `.py` file (ship-gate steps `shave-rust`, `shave-rust-file`, `shave-python-file`, `roundtrip-python`). |
| Shave V8's built-ins | **Partial** | Works in the engine; no command shaves them. |
| Shave Go, WebAssembly | **Open** | No front end. |
| Block roots that commit to the graph | **Works** | Blocks are keyed by `BLAKE3(spec_hash ‖ graph_root ‖ proof_root)`; the bootstrap manifest too, and `yakcc init` seeds from a pinned graph-keyed release asset (DEC-BOOTSTRAP-SEED-ASSET-001; ship-gate steps `init`, `seed-present`). |
| Catalog the useful roots of a project | **Partial** | `yakcc shave <dir>` names each definition and stores its graph and each module's atom; `yakcc roots` lists them with the holes `yakcc emit` would refuse. On semver all 43 exported roots close and emit. Not yet re-measured by B13. |
| Module and behavior indexes in the registry | **Works** | Stored by `yakcc shave`; `YAKCC_MODULE_INDEX` and `YAKCC_BEHAVIOR_INDEX` override them for experiments (ship-gate steps `seed-has-catalog`, `lookup-decides`, `improve-from-duplicates`). |

**Next**

1. **Re-measure the root catalog with B13** on the registry's roots (#1657, #1309).
2. **Finish shaving the platform** (#1332, #1364, #1365, #1367): JavaScript's own operators and
   built-in methods as atoms, then the C library and Node's bindings, until a closed graph reaches
   only leaves.
3. **A Go front end.** Go's compiler does not emit LLVM IR, so its route is undecided.

## 2. Discover while building

| Capability | State | Notes |
|---|---|---|
| MCP server: lookup and module fetch; with `YAKCC_MCP_TOOLS=all`, resolve, module search, duplicate check, submit and the rest | **Works** | Ship-gate steps `mcp-starts`, `mcp-resolve`, `lookup-decides`; a fetch of a root whose strict text the checker refuses, or whose readable text is slow, still writes it and says which text it wrote (`fetch-types-unchecked`, `fetch-within-budget`); a lookup that decides `reuse` starts making its text (`lookup-prepares-fetch`); after `yakcc shave`, which refreshes the search index, the first lookup embeds nothing (`shave-refreshes-index`); the first server after a shave idles under 600 MB once its warm-up is over and never holds 1.5 GB, a fetch during the warm-up of two of its new roots whose readable passes run included, with or without a heap limit in `NODE_OPTIONS`, the processes it starts for its capped work counted with it (`server-memory`); no server of that sequence exits before it is stopped in 30 runs, three at a time (`server-no-crash-1` to `-3`, 10 runs each); a lookup's card gives a size only as measured, `up to N lines` before a fetch, and the fetch writes no more (`card-size-bounds-fetch`). |
| Discovery system prompt | **Works** | Ship-gate step `prompt-in-project`. |
| Claude Code hook: observe and record | **Works** | Ship-gate steps `hook-entry-identical`, `funnel-events`, `kept-after-fetch`. |
| Claude Code hook: atomize locally | **Tested** | Unit tests (`hooks-base/test/atomize.test.ts`). |
| One-command project setup | **Works** | Claude Code: `init` writes an MCP entry (`npx -y --prefer-offline @yakcc/cli@<version> mcp`), runs it once to show it opens the registry, and writes the prompt and the hooks (`.yakcc/hook.mjs`) into the project; `uninstall --purge` undoes it (#1653; ship-gate steps `init`, `mcp-starts`, `uninstall-clean`). |
| Hook that acts on what it finds | **Works** (Claude Code) | Shows candidates with the prompt; holds a code write until a shown module is fetched or a spec search is run, and after a search that decided a module until it is fetched; never rewrites an edit (DEC-HOOK-REUSE-GATE-001; ship-gate step `hook-entry-identical`). |
| Windsurf (Devin Desktop) | **Set up, not run in the agent** | `init --ide windsurf` writes `.devin/mcp_config.json` and `.devin/rules/yakcc.md`, where docs.devin.ai/desktop (read 2026-12-28) says it reads them. The `windsurf-set-up` gate step checks them and a session started from them. No one has run the agent on them yet; no hooks. |
| Cursor (Grok Build) | **Set up, not run in the agent** | `init --ide cursor` writes `.cursor/mcp.json` and `.cursor/rules/yakcc.mdc`, where docs.grok.com/build (read 2026-12-28) says it reads them. The `cursor-set-up` gate step checks them and a session started from them. No one has run the agent on them yet; no hooks. |
| Cline, Continue, Aider, Codex | **Open** | Marker files only. Use the MCP server. |
| Contribution of agent-written atoms to the commons | **Works** | Explicit commands push. Code the hook atomizes is pushed only when `.yakccrc.json` opts in (`hook.contribute`), off by default: off, the hook stores it locally and sends none of it; on, it submits each atom it stored and nothing else of the code (ship-gate step `hook-contribute`). The one pure function the agent writes for a lookup with examples it took no module from, if it reproduces every example, is sent at the session's end in a `global` project, with its `written_instead_of` links; nothing else of the session (ship-gate step `session-end-contribute`). |
| Enforcement layers 4 and 5 across a session | **Tested** | State persists per session in `~/.yakcc/sessions/` (#1654). Unit tests (`hooks-base`). |
| Specialization: a general root with fixed arguments as a smaller root of its own | **Works** | `yakcc specialize <root> --bind '<json>'` binds parameters to literals, reduces the graph (duc `specialize`), checks the result against the general root on probe inputs, and stores it with its derivation (DEC-SPECIALIZE-001). `yakcc_find_modules` with a need-spec tries one fixed argument, checks it on held-out examples and names the specialized root. A specialized root that reads its CommonJS module's bindings emits to TypeScript and native, and from a module stored as its statements (`YAKCC_SPLIT_MODULES=1`) without what its bound path no longer reaches. The reducer also folds a bound object inside a closure that captures it, built-in string and array methods on literals, and a call of the module's own function on literals once its graph shows what it writes. validator's `isNumeric{no_symbols}` is 4,732 bytes against the general root's 16,987. A whole-module shave, the default, keeps the general function in the closure. Ship-gate steps `specialize`, `specialize-module-binding`, `specialize-pure-call`, `specialize-drops-unreached`, `specialize-shared-statement`, `specialize-decided`. |

**Next**

1. **Measure the closed loop** (#1654, #1569). The prompt routes by size
   (DEC-V3-DISCOVERY-D4-001) and the hook hands candidates over. Measured: B14 through the hook
   path costs 0.96× routed per passing task at an equal pass rate (#1705). In real Claude Code
   sessions (B18, #1806; B5 live, #1807), with the reuse gate, the need-spec search and discovery
   prompt revision 8 (#1854), a session decides or fetches a module that does the job in 0.78 of
   large and medium tasks, passes as often as plain, and costs 0.81–0.89× plain over the suite;
   small tasks cost 1.43× plain against a 1.42× bar, a cost the owner accepted. Three-turn
   sessions (B5 live run 2, #1999) reuse on turn 1 in 5 of 12 and keep that code on later turns
   (kept share 0.978 against plain's 0.956). With examples, `yakcc_find_modules` recalls by fit
   and considers a package's inner roots (#2024): B22 stage 1 decides 6 of 7 narrow needs at
   fit ≤ 2 with no false reuse.
2. **Make the candidate-list path work.** Agents do well on an auto-accepted match and badly when
   handed a list. Add the confirm step the benchmarks show works.
3. **Skills for other agents**, built on the MCP server rather than per-IDE hooks.

## 3. Emit anywhere

| Capability | State | Notes |
|---|---|---|
| A root's declared types beside its contract (declarations record) | **Partial** | DEC-CONTRACT-DECLARATIONS-001: the shave writes a root's declared signature and the types it names (`duc_declarations`, schema 37) for a generic or package-typed declaration, checked against the contract; the catalog entry names it; the seed and the commons wire carry it, checked on receipt; `yakcc emit` refuses a root whose named record the registry lacks. On the pinned pack: 76 records (5 of them overloads, a signature each), 124 roots need none, none refused. The TypeScript emit writes from it: the record's declarations once above the file and the root with the record's signature, overloads and names; the body type-checked against the declared surface under `--strict`, or the text the contracts type with the reason where it does not (point 6). On the pack: 168 of 200 surfaces read `declared` (75 of the 76 with a record), all 200 emit under `--strict`. Open: a record where the `.d.ts` names a parameter otherwise than the source (15), and for a `.ts` source package's types (16; lane:core); act-patch's `patch`, whose binding the graph holds as a cell (1). |
| Graph to TypeScript, round-trip exact | **Works** | The reference (ship-gate step `emit-ts`). |
| Graph to LLVM IR to native object, x86-64 Linux | **Works** | Ship-gate step `emit-native-object`. The other targets in `NATIVE_TARGETS` are experimental and not gated. |
| Program to native executable with standard `llc` and linker | **Works** | `yakcc build --native`; matches Node on the host (ship-gate steps `build-native`, `build-native-shaved`). A first build takes about 2.5 minutes on 4 cores (the runtime's atoms, V8's deserializer among them, lowered and compiled once), a later one about 10 s, and the command prints where the time went (#1681). |
| Graph to WasmGC | **Works** | Ship-gate step `emit-wasm`; compared exactly with the reference in unit tests. Each root a function through `yakcc emit`, its closure declared inside it. |
| Graph to JVM class files | **Experimental** | Compared exactly with the reference in unit tests. |
| Assemble a TypeScript module from the registry with provenance | **Works** | `yakcc compile`: the module names each block's root above its code, and `manifest.json` lists each block's root, spec hash, code and verification status (ship-gate step `compile-provenance`). It assembles blocks: the seed's atoms and those `emit-atom` stores, which export their functions. A shaved file is one block, its source as stored (CommonJS stays CommonJS); a shaved package's roots are graphs, emitted with `yakcc emit <root>`, and `compile` refuses one by name. A block whose module reads a name none of its blocks defines is refused with the name by `compile`, `build` and `yakcc_compile` (#1667). |
| Graph to Python, Go, Rust source | **Partial** | Strings are ECMAScript's UTF-16 code units on all three (#1313). On #1299's 61-atom sample, all 61 agree exactly on each of the three, as do the 17 probes. Each has the iterator protocol, `Set`, `Map`, `ArrayBuffer`, `DataView` and `Uint8Array`, and regular expressions that match over code units. Python rounds integers as doubles do. `match` with a string pattern is refused at run time on Python and Go. |
| Emit the closure of a registry root to any target | **Partial** | `yakcc emit <root> --target <t>` (#1651): closures to every backend; a shaved semver module emitted from its root to TypeScript and native matches the original. A shaved C root that reads memory emits to llvm and native, with its unit's statics and the C library's (#1652); one that reads what the C library's startup sets (malloc, the locale) runs musl's startup (`yk_musl_init`) first, as a program does before main. TypeScript defines the C value leaves (`__ykU64`, `__ykNumToBig`, …) as `C_LEAVES_JS` does, and the memory and static leaves with the closure's statics, so a C root that reads memory emits to it and runs, with `ykBytes`/`ykRead` for pointer parameters (33 of zlib's 35 roots; #2130). A closure takes in the functions its statics' initializers name, which nothing calls by name (zlib's `configuration_table` names `deflate_fast` and `deflate_slow`; #2130). It refuses a root that needs the C library's startup (zlib's `compress`) or a system call. To Python, Go and Rust a root that reads memory is still refused, naming the leaf functions it calls (#1852). |
| Emit a chosen sub-graph of a project | **Works** | `yakcc emit <root> <root>…`: exactly the roots' union, as one library (ship-gate step `emit-multi-root`). |
| Native runtime made of atoms | **Partial** | Every Linux build links the runtime's own C raised by yakcc and lowered freestanding, read from stored atoms (EMISSION.md, [The runtime](EMISSION.md#the-runtime); ship-gate steps `build-native-shaved`, `build-native-shaved-libc`). `yk.c` stays its frozen source; clang compiles it only for 32-bit arm with the C library, macOS and Windows, and flags other than a stored set's. Deleting it waits for ECMAScript's built-ins shaved from V8 (#1332). |
| CLI access to every target | **Partial** | `yakcc emit --target` reaches every graph backend; the gate checks `ts`, `native` and `wasm-gc` (`emit-ts`, `emit-native-object`, `emit-wasm`), and the others are experimental. |

**Next**

1. **Module statements on every backend**: WasmGC and JVM past their base sets (regular
   expressions, typed arrays: #1312), and Python, Go and Rust over a module's statements (#1313),
   so a shaved library's exports reach each of them as they reach TypeScript and native code.
2. **Sub-graph emission at project scale**: name a project's roots and get a library as large as
   a package.
3. **Finish the source-language backends** (Python, Go, Rust; #1313) to the standard of the
   TypeScript one, consuming operation atoms instead of preludes.
4. **Retire the hand-written runtime** (#1516, #1563, #1564) in favor of atoms shaved from V8,
   musl and Node, with V8's object model over the memory leaves. Next: the native context, then
   `JSObject` (#1563 stage A).
5. **Remove the linear-memory wasm backend** (#1312) once WasmGC passes the same tests.

## 4. Measure

| Goal | State | Notes |
|---|---|---|
| Trivial to adopt | **Partial** | Setup passes. Multi-turn coherence (B5 live run 2, #1999) missed its bar as run, 11 of 12 against plain's 12 of 12; the one failure was the scorer lacking `TextEncoder`, and rescored it is 12 of 12. The edit hook does not yet save anything on real work (B3). On real pull requests in other projects (B3 v2, #2089, #2232): on real work yakcc costs about 1.17× where there is nothing to reuse; the cost bar (≤ 1.05×) stays open. On work in existing repositories (pull-request-sized tasks in five open-source projects), sessions wrote 48 functions of more than 15 lines in 93 tasks; none already existed in the project or in the corpus, and three had a published equivalent. yakcc has nothing to offer there to reuse, so its aim on such work is to cost nothing. Reuse is claimed where B16 and B18 measure it: tasks that need a generic operation a library module does. The capture bar is retired as mis-aimed (#2232). |
| Cheaper than generating | **Met, narrowly** | B16 phase 2 has been run. A small model forced to search matches Opus on the tasks it cannot write, at 1–4% of the cost. The preregistered routed arm misses parity on national-ID checks. Phase 3 (#2001) ran the product as shipped in Claude Code: cost holds (0.14 of the one-shot model per correct), parity misses (−0.13) on the same national-ID checks, and easy tasks cost 7.6× a single API call. On the 11 hard tasks at 15 seeds, the shipped product missed parity narrowly in phase 5 (−0.042 [−0.109, +0.018]). Phase 6, the one rerun after #2200 and #2201, is the number: **parity holds narrowly** (−0.036 [−0.091, +0.012]), one failing session fewer than phase 5, on the same edge inputs. The two runs, one missing and one holding, are one failing session apart, and the bench index changed between them (2,450 to 3,143 modules). There will be no further reruns of this protocol: the next B16 number comes when a product change gives a reason to measure (#2001, closed 12-20). |
| Less code | **Open** | B10, three bars ([DEC-BENCH-B10-V2-001](decisions/DEC-BENCH-B10-V2-001.md)), rooted at the task's own call (2026-12-16): a task that imports a package's entry ships the whole package (date-fns 478 of 478 where the export it calls needs 3, lodash 692 of 692, validator 511 of 511), so Reduction and Tight miss; Never worse holds 15 of 15. Rooted at the package's export the same code gives 14 of 15, 15 of 15 and 6 of 9. The limit is slicing an import to the names the task reads (#2128). 2026-12-18, with modules stored as their statements, an ES module keeps an export only when an import reads it: and a statement reading, constructing or calling what an import gives is no effect where the package's sources show it (DEC-SHAVE-ES-PURITY-001): date-fns ships 4–19 of 478 (need 3–18), uuid 5 (need 4), semver's `satisfies` 77 (need 76; 117 since #2209 keeps a required module's load-time effects); lodash (one UMD statement) is unchanged; jsonwebtoken, since a method call keeps one key when its function never reads `this`, ships 73 and 207 (need 72 and 206). Class-member slicing (DEC-EMIT-MEMBER-SLICE-001) changes no task, so it is opt-in (`yakcc emit --slice-members`). Since 2026-12-20 the harness measures the need itself, rooted at every export the task calls as one closure; and validator ships 25 of 511 (need 23), its modules' load-time work shown pure (Babel's interop helpers on accessor-free modules, table loops, built-ins on literals; the record's `exportsAlias` slices its entry object): semver's `satisfies` and `coerce` ship 77 and 78 since a CommonJS module of lone arrows splits (needs 75 and 17; nanoid's need is 2, no longer inflated by its whole module): Never worse 15 of 15, Tight 10 of 15, Reduction 4 of 10, still a miss (B10 README; against the 12-14 stand-in needs Tight was also 9, written 10 by a hand miscount). Since 2026-12-21 Tight leaves the task's own functions out of what is shipped, and Reduction passes a task that leaves out at least 90% of the package functions it does not need (the steward, DEC-BENCH-B10-V2-001; a first cut, counting only needs of at most a tenth, was withdrawn): the same arm A read Tight 12 of 15 and Reduction 7 of 10, both provisional on validator's 25. A held-out census of the load-time purity rules (`bench/load-purity-census`, #2128) kept four of fourteen; shaved fresh without the ten removed, validator ships 511 of 511 again: Never worse 15 of 15, Tight 11 of 15, Reduction 6 of 10, a miss. Lodash's two tasks ship 692 of 692, the benchmark's worst result. The four kept rules make 88 of 778 modules droppable on the 20 held-out packages, against 53 without. B10's bars are measured on 15 tasks whose packages emit; of the 19 held-out packages in scope, 3 emit and run the same on a call shaped like their use (`bench/load-purity-census`, the emit path, its calls in `uses.mjs` since 2026-12-21; it was 10 before cneckar/yakcc#2391; none only on a thrown error: 12 are refused at the emit for an atom from sloppy-mode source that differs by mode, mostly core-js 2 and lodash, 1 keeps a `require` with a computed specifier as a hole, 1 reads its file's `__filename`, which the emit refuses, 1 is a bundle with no root, 1 does not load in Node itself; @babel/polyfill exports nothing and is out of scope). Since 2026-12-22 (cneckar/yakcc#2391) an atom shaved from sloppy-mode source that does something whose meaning differs by mode is refused at the emit, which is strict, naming why. This refuses three of B10's tasks:
  - `verify-jwt-hs256`: jsonwebtoken's `verify` writes the caller's `options`;
  - `cycle-safe-deep-clone` and `debounce-with-flush-cancel`: lodash, stored as one statement, writes a parameter's members in `arrayPush` and others.
  These are refusals, misses, not wrong code. B2 passes 156/156 `ajv` cases at 1.86×; its size bar is held ([DEC-BENCH-B9-B2-DESIGN-001](decisions/DEC-BENCH-B9-B2-DESIGN-001.md)). |
| Less attack surface | **Open** | B10's Reduction bar carries it, and misses (above). B9 retires its function-count bar ([DEC-BENCH-B9-B2-DESIGN-001](decisions/DEC-BENCH-B9-B2-DESIGN-001.md)) and keeps shape escapes, refusal and capabilities; `parse-int-list` has 1 shape escape until catalog reuse supplies a tighter atom (#1998). |

**Next**

1. **Pipeline-true size and surface benchmarks** ([DEC-BENCH-B9-B2-DESIGN-001](decisions/DEC-BENCH-B9-B2-DESIGN-001.md)):
   - B10 (#1997): 5 of 15 pass, and even the executed-functions floor reaches at most 8 of 15; bar decision is with the owner;
   - B2 (#2002): `ajv` emits and passes 156/156 cases at 1.86× (1.69× split) because `Ajv2020` reaches 863 of 867 source functions; 90% size bar is held pending the B10 decision;
   - B9 (#1998): Axis 1 fn-count bar retired; rerun with catalog search (`session-arm-a.mjs` / `shave-emit.mjs --registry`) against the retained shape-escape, refusal, equivalence and capability bars.
2. **Native emission benchmark** (#1660): `bench/B17-native` runs weekly. On the stored runtime,
   CI run 50738890681 passes every bar: output equals Node's, json 0.88× Node, http-routing
   1.67×, startup 0.10×, size 9.3 MiB. The lever left is typed specialization (#1369).
3. **Hook-in-the-loop benchmark**, once the hook acts (#1666).
4. **B3 on real sprints** (#1666, #2000, `bench/B3-cache-hit`) is red: the edit hook finds
   nothing to reuse on this repository's own tasks. 89% of edits declare no function, so no
   lookup is made, and the rest find nothing within distance 0.3; with module search, need-specs
   and a root catalog built at the tasks' base, no session fetched a module (of 36 tasks, 7 could
   have copied a sibling pattern, 3 could have reused a function, 26 had nothing to reuse). Reuse
   has to come through the session's own search, not the edit hook.
   - **B3 v2** (#2089, `bench/B3v2`), #2232: on real work yakcc costs about 1.17× where there is nothing to reuse.
     On work in existing repositories (pull-request-sized tasks in five open-source projects), sessions wrote 48 functions of more than 15 lines in 93 tasks; none already existed in the project or in the corpus, and three had a published equivalent. yakcc has nothing to offer there to reuse, so its aim on such work is to cost nothing. Reuse is claimed where B16 and B18 measure it: tasks that need a generic operation a library module does.
     The capture bar is retired as mis-aimed: for 18 to 19 of 20 new helper functions nothing
     published does the job. Next (#2232): cost measured on a fixed random sample, 2 sessions per arm.
   - **B23** (#2284, `bench/B23-ui-components`): UI components across new projects. Component reuse is measured and not worth building now. What was learned: for seven standard widgets (confirm dialog, tabs, accordion, tooltip, switch, star rating, combobox), a published component (Radix, Base UI) does the job with a wrapper of 9 to 15 lines that passes the same rendered check (21 of 60 components, just over the bar of 1 in 3). But the model writes the component itself about three times in four even when an installed equivalent is put in front of it (offer used in 7 of 21 sessions with the package only in package.json, 5 of 21 with it installed), and writing one costs about a cent and passes its check (58 of 60 plain sessions). Where it does use the component, the project carries less component code (about 30 lines against 75). Neither shown run met a bar: 1.08× and then 0.91× plain cost (median of per-task ratios, 95% interval 0.79–1.02 for the second; bar ≤ 0.80×), 20 of 21 passing each time against 21 of 21. So what limits component reuse today is not supply or discovery but that adopting is not cheaper than writing at this size. It is worth measuring again on larger units (a whole form flow, a data table with its states) before any front-end work for JSX.
5. **Regenerate the website's benchmark data** from committed results as part of its build.

## Verification

| Capability | State |
|---|---|
| Property tests, mutation gate, conservation gate at shave | **Tested**: they run in every shave; their bars are checked by unit tests |
| Nine receiver checks for shared graphs | **Tested**: each refusal by unit tests (`federation`); the ship gate sees acceptance only |
| SMT proof of contracts (L2) | **Works** for numeric and boolean contracts: shave verifies atoms that state conditions, keeps the verdict, and `yakcc query`, `yakcc_get_atom` and search show it (#1421, ship gate `shave-l2`). The block's level stays `L0`; publishing an L2 block (`smt_cert`) is open |
| Mechanized soundness of the graph analyses | **Partial**: straight-line graphs only, checked by their own workflow (`duc-coq.yml`) |
| Totality (L1), machine-checked atom proofs (L3) | **Open** |
| Proof market | **Partial**: bounty state machine only |

**Next**

1. Publish a proven block as L2 (`smt_cert` in its manifest, DEC-VERIFY-L2-RECORD-001), re-checked by a verifier (#1421 slice 6).
2. Extend the mechanized proof to branches and loops.
3. Only then connect reputation and stakes to the market.

## Planned extensions

Each has a design document and a tracking issue. Findings (#1693) and Improvements (#1694) are
partly built; the table says what each has.

| Extension | What it gives | Design | Issue |
|---|---|---|---|
| **Findings** | Known bugs and vulnerabilities recorded against the exact atoms needed for them to appear, with evidence a receiver can re-check (a Lean proof of an undefined or contract-breaking corner, an SMT counterexample, a flow derived from the graph, or an instrumented probe). `yakcc audit` shows every finding anywhere in a project's graph, whether it is reachable, and whether an input the program does not control can trigger it. **Partial:** the record, its store, `yakcc finding submit\|check\|show`, `yakcc audit <root>` (present, with the chain of links, and triggerable: whether a value the program does not control may reach the trigger), `probe` evidence run over the C memory model, and `counterexample` evidence against a contract's postcondition work, the last also filed automatically when verify-l2 disproves a postcondition at shave or a near-equivalent's disagreement breaks one; verify-l2 runs on each named root that links a callee with conditions at `yakcc shave <dir>`, filing each call that can break a callee's precondition as an `smt_result` finding; `yakcc audit` shows a witness of value edges when a value the program does not control reaches a finding's trigger, which `graph_flow` evidence re-derives; a contract subject with `disagreement` evidence is filed when `yakcc_check_duplicates` finds two implementations of one contract disagreeing, reached from the CLI through `yakcc emit-atom` (ship gate `finding-contract-disagreement`), though not from shave, which never stores two implementations of one contract; CVE-2022-37434 (zlib 1.2.12) is carried end to end in the ship gate (`audit-finding-zlib`), triggerable from a root that inflates its caller's bytes and not from the probe. A finding follows its source shaved again: checked again on the roots the shave replaced its roots with, catalogued or called, and stored there only where it reproduces (`audit-finding-zlib-carries`, #2882); an equivalence or near link follows the same way, run again between the new root and its other end and stored only where it still holds. | [FINDINGS.md](FINDINGS.md) | [#1693](https://github.com/cneckar/yakcc/issues/1693) |
| **Improvements** | A root registers as an improvement of another, with proof: faster, tighter, better attested, or a fix for a finding. An improvement may tighten a contract and may not change contracted behavior, so it can be taken by swapping a sub-graph with no change to callers. `yakcc improvements` lists what is available anywhere in a graph; `yakcc improve --apply` takes it. **Started:** records, the graph-only checks, `performance` improvements from timed equivalence links, and `yakcc improve` listing them (#1694, ship gate `improve-from-duplicates`); `fix` improvements from a finding's `counterexample` or `smt_result` evidence re-run on the fixing root, the finding shown `resolved` in the audit (`yakcc finding fix`, ship gate `finding-fix`); `yakcc improve --apply` takes them as substitutions in the project's manifest that `yakcc build` builds (ship gate `apply-fix`), and `yakcc emit --improved` / `yakcc audit --improved` take them in a graph's closure. | [IMPROVEMENTS.md](IMPROVEMENTS.md) | [#1694](https://github.com/cneckar/yakcc/issues/1694) |

**How they fit the four parts.** Both are records in the registry beside atoms, content-addressed,
unowned and append-only, propagated through the same links that make a project a graph. They make
the registry improve over time without versions: a bug is a finding against a root, its fix is an
improvement over that root, and a project takes the fix by moving to the derived root.

**Order, across the two**

1. Findings: records, a reverse-closure index, `yakcc audit`. (Records, `yakcc audit <root>` and
   probe evidence are built; the reverse-closure index and project audits are not.)
2. Findings: evidence the system already produces (SMT counterexamples, disagreements between
   implementations of one contract, checker flows), filed automatically.
3. Improvements: records, the graph-only refinement checks, listing, apply and derive.
4. Fixes: an improvement that resolves a finding, shown in the audit with the root it leads to.
5. Tightening by SMT refinement; the instrumented sandbox for probes and counted performance.
6. Lean: a graph-to-Lean lowering and a Lean model of the leaves.
7. Federation of both.

Steps 1 to 4 need no new proof machinery.

## Housekeeping

Known inconsistencies that are not design questions:

- (#1665) Source files carry mixed license headers (most say MIT, some Apache-2.0) while `LICENSE` and
  every `package.json` say Apache-2.0. `LICENSE-ATOMS` names `packages/seeds/blocks/**`; the path
  is `packages/seeds/src/blocks/**`.
- Many source comments cite decision ids and plan files that are no longer in the repository. The
  ids are still useful as labels; the files are in version-control history.
- `bootstrap/CORPUS_STATS.md` quotes old counts, and two hash fields in
  `bootstrap/expected-roots.json` are the same placeholder value for every entry.
