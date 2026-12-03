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

Legend: **Works** means usable today and tested. **Partial** means built but incomplete or not
connected to the product. **Open** means not built.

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
| Shave TypeScript and JavaScript to atoms and graphs | **Works** | `yakcc shave`; yakcc shaves itself in CI. |
| Atom identity, canonical form, deduplication | **Works** | |
| Registry with vector index and structural index | **Works** | One 384-dimension vector per contract. |
| Links between atoms recorded in the registry | **Works** | `duc_links`. |
| Federation: serve, mirror, pull, push to a commons | **Works** | |
| Shave C and C++ | **Partial** | Works in the engine on large real codebases. Not exposed in the CLI and not stored in the registry by a command. |
| Shave Rust (through LLVM IR), Python, V8 built-ins | **Partial** | Same. |
| Shave Go, WebAssembly | **Open** | No front end. |
| Block roots that commit to the graph | **Partial** | Functions exist; registry rows and the bootstrap manifest still use text-based roots. |
| Catalog the useful roots of a project | **Open** | Atoms are stored and module indexes can be built by script, but nothing marks a project's exports and entry points as roots. |
| Module and behavior indexes in the registry | **Partial** | Built by scripts into side files read through environment variables. |

**Next**

1. **Migrate identity to graph roots** (#1656): store `block_root = BLAKE3(spec_hash ‖
   graph_root ‖ proof_root)` in the registry, the bootstrap manifest and the self-shave check.
   Regenerate `bootstrap/yakcc.registry.sqlite`, which is at an older schema without graph tables.
2. **One shave command for every front end** (#1652). Put C, C++, Rust and Python behind `yakcc shave`,
   writing atoms and graphs to the registry the way the TypeScript path does. Retire the separate
   `shave-python`, `shave-go` and `shave-rust` packages once it does. The front-end half for C, C++
   and Rust is `raise()` in `@yakcc/duc`: a directory, a `compile_commands.json`, LLVM IR or a Cargo
   crate in, atoms, refusals and coverage out. `differentialVectors()` gives each function of a
   scalar signature vectors from the original compiled natively. Pointer-taking functions get no
   vectors yet, and the pipeline half (`yakcc shave` writing to the registry) is still to do.
3. **Root catalog** (#1657, #1309). Record each shaved project's exports and entry points as named roots with
   their closures, so "what standalone components does this project contain" is a query.
4. **Move the module and behavior indexes into the registry** (#1658, #1342) so discovery at every granularity
   uses one store and federates with it.
5. **Finish shaving the platform** (#1332, #1364, #1365, #1367): JavaScript's own operators and built-in methods as atoms, then
   the C library and Node's bindings, until a closed graph reaches only leaves.
6. **A Go front end.**

## 2. Discover while building

| Capability | State | Notes |
|---|---|---|
| MCP server with resolve, compose, module search, duplicate check, submit | **Works** | |
| Discovery system prompt | **Works** | |
| Claude Code hook: observe, record, atomize locally | **Works** | |
| One-command project setup | **Partial** | Wires Claude Code fully. See gaps below. |
| Hook that acts on what it finds | **Open** | The hook's verdict is not returned to the agent. |
| Cursor, Windsurf | **Partial** | Config is written; behavior depends on the IDE. |
| Cline, Continue, Aider, Codex | **Open** | Marker files only. Use the MCP server. |
| Contribution of agent-written atoms to the commons | **Partial** | Explicit commands push. Code the hook atomizes stays local. |
| Enforcement layers 4 and 5 across a session | **Partial** | State is per process, and each hook call is a new process. |

**Next**

1. **Close the hook loop** (#1654). Return the hook's result to the agent: substitute or suggest on a
   strong match, and warn when code is written without a search. This is the difference between
   measuring reuse and causing it.
2. **Fix setup** (#1653). Publish the MCP server under the name `init` writes, or have `init` write a
   working command. Copy the system prompt into the project. Make `uninstall` remove everything
   `init` added.
3. **Route by size** (#1569). Build the benchmark finding into the prompt and tools: write trivial code
   directly, search modules for everything else.
4. **Make the candidate-list path work.** Agents do well on an auto-accepted match and badly when
   handed a list. Add the confirm step the benchmarks show works.
5. **Persist session state** for the descent and drift layers.
6. **One threshold definition** (#1662). The registry's auto-accept gap (0.15) and the discovery kit's
   (0.05, with a 0.92 override) differ. Pick one and use it everywhere.
7. **Unify the offline switch** (#1661). `YAKCC_AIRGAP` (commons push) and `YAKCC_AIRGAPPED` (embeddings,
   MCP remote calls) should be one variable.
8. **Skills for other agents**, built on the MCP server rather than per-IDE hooks.

## 3. Emit anywhere

| Capability | State | Notes |
|---|---|---|
| Graph to TypeScript, round-trip exact | **Works** | The reference. |
| Graph to LLVM IR to native object, eight targets | **Works** | Byte-identical objects. |
| Program to native executable with standard `llc` and linker | **Works** | `yakcc build --native`; matches Node on four Linux architectures. |
| Graph to WasmGC, JVM class files | **Works** | Compared exactly with the reference; not in the CLI. |
| Assemble a TypeScript module from the registry with provenance | **Works** | `yakcc compile`. |
| Graph to Python, Go, Rust source | **Partial** | Prototypes; roughly two thirds of a corpus sample agree exactly. |
| Emit the closure of a registry root to any target | **Open** | Emitters take one graph or a source program. Nothing walks `duc_links` from a root. |
| Emit a chosen sub-graph of a project | **Open** | Follows from the above. |
| Native runtime made of atoms | **Partial** | A hand-written C runtime is linked today and is being replaced. |
| CLI access to every target | **Open** | Only `build --native` reaches the graph backends. |

**Next**

1. **`yakcc emit <root> --target <t>`** (#1651). Take a root from the registry, collect its closure through
   the links, and lower it with any backend. This is the single most important missing piece of
   this part: it joins the registry to the emitters.
2. **Sub-graph emission.** Let a caller name a set of roots and get exactly their closure as a
   library.
3. **Move `yakcc compile` onto the graph backends** (#1663) and retire `compile-python`, `compile-go`,
   `compile-rust` and the AssemblyScript backend.
4. **Finish the source-language backends** (Python, Go, Rust; #1313) to the standard of the TypeScript
   one, consuming operation atoms instead of preludes.
5. **Retire the hand-written runtime** (#1516, #1563, #1564) in favor of atoms shaved from V8, musl and Node, with V8's
   object model over the memory leaves.
6. **Remove the linear-memory wasm backend** (#1312) once WasmGC passes the same tests.

## 4. Measure

| Goal | State | Notes |
|---|---|---|
| Trivial to adopt | **Partial** | Setup passes; multi-turn coherence is below its bar. |
| Cheaper than generating | **Partial** | Strong on a small model; the comparison with frontier models is not run. |
| Less code | **Partial** | Shown for import replacement on a dry run only. |
| Less attack surface | **Open** | The direct measurement currently goes the wrong way. |

**Next**

1. **Run B16 phase 2** (#1655). It decides the central claim, and the protocol and budget are written.
2. **Pipeline-true size and surface benchmarks** (#1659). Replace hand-written arms with the output of the
   real shave-and-emit path, then re-run B2, B9 and B10.
3. **Native emission benchmark** (#1660): speed and binary size against Node and against hand-written
   native code.
4. **Hook-in-the-loop benchmark**, once the hook acts (#1666).
5. **Run B3** on real sprints.
6. **Regenerate the website's benchmark data** from committed results as part of its build.

## Verification

| Capability | State |
|---|---|
| Property tests, mutation gate, conservation gate at shave | **Works** |
| Nine receiver checks for shared graphs | **Works** |
| SMT proof of contracts (L2) | **Partial**: built and tested, not called by the product |
| Mechanized soundness of the graph analyses | **Partial**: straight-line graphs only |
| Totality (L1), machine-checked atom proofs (L3) | **Open** |
| Proof market | **Partial**: bounty state machine only |

**Next**

1. Call `verifyL2` during shaving and store the result, so atoms can honestly claim L2 (#1421).
2. Extend the mechanized proof to branches and loops.
3. Only then connect reputation and stakes to the market.

## Housekeeping

Known inconsistencies that are not design questions:

- (#1665) Source files carry mixed license headers (most say MIT, some Apache-2.0) while `LICENSE` and
  every `package.json` say Apache-2.0. `LICENSE-ATOMS` names `packages/seeds/blocks/**`; the path
  is `packages/seeds/src/blocks/**`.
- Many source comments cite decision ids and plan files that are no longer in the repository. The
  ids are still useful as labels; the files are in version-control history.
- `bootstrap/CORPUS_STATS.md` quotes old counts, and two hash fields in
  `bootstrap/expected-roots.json` are the same placeholder value for every entry.
- `.intentional-deletions` at the repository root permanently disables the deletion guard in
  `scripts/pre-pr-check.sh`.
- `bootstrap/as-cache-seed/` and `scripts/build-as-cache-seed.mjs` serve only the AssemblyScript
  backend, which is due for retirement.
