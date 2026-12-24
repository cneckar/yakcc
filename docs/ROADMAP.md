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
| Federation: serve, mirror, push to a commons | **Works** | Ship-gate steps `mirror`, `emit-from-mirror`, `init-mirror`, `mode-global`. `commons status` and `commons flush` against a local receiver have no step yet (lane:c, #1667 14:45). |
| `federation pull`, `yakcc stale` | **Experimental** | Unit tests only. |
| Shave C and C++ | **Works** | `yakcc shave` of a file, a directory or a `compile_commands.json`, stored with the native original's vectors as evidence (ship-gate steps `shave-c`, `shave-cpp`, `shave-c-libc-evidence`, `shave-c-budget`, `shave-runtime`). |
| Shave Rust (through LLVM IR) and Python | **Works** | `yakcc shave` of a `.rs` file, a Cargo crate or a `.py` file (ship-gate steps `shave-rust`, `shave-rust-file`, `shave-python-file`, `roundtrip-python`). |
| Shave V8's built-ins | **Partial** | Works in the engine; no command shaves them. |
| Shave Go, WebAssembly | **Open** | No front end. |
| Block roots that commit to the graph | **Works** | Blocks are keyed by `BLAKE3(spec_hash ‖ graph_root ‖ proof_root)`; the bootstrap manifest too, and `yakcc init` seeds from a pinned graph-keyed release asset (DEC-BOOTSTRAP-SEED-ASSET-001; ship-gate steps `init`, `seed-present`). |
| Catalog the useful roots of a project | **Partial** | `yakcc shave <dir>` names each definition and stores its graph and each module's atom; `yakcc roots` lists them with the holes `yakcc emit` would refuse. On semver all 43 exported roots close and emit. Not yet re-measured by B13. |
| Module and behavior indexes in the registry | **Works** | Stored by `yakcc shave`; `YAKCC_MODULE_INDEX` and `YAKCC_BEHAVIOR_INDEX` override them for experiments (ship-gate steps `seed-has-catalog`, `lookup-decides`, `improve-from-duplicates`). |

**Next**

1. ~~**Migrate identity to graph roots**~~ (#1656): done. The registry, the bootstrap manifest and
   the seed are graph-keyed; the seed is a pinned release asset.
2. **One shave command for every front end** (#1652). Put C, C++, Rust and Python behind `yakcc shave`,
   writing atoms and graphs to the registry the way the TypeScript path does. The separate
   `shave-python`, `shave-go` and `shave-rust` packages are removed (#1663). The front-end half for C, C++
   and Rust is `raise()` in `@yakcc/duc`: a directory, a `compile_commands.json`, LLVM IR, a `.rs`
   file or a Cargo crate in, atoms, refusals and coverage out, with the C signature of each
   function, of each external it calls and of each call through a function pointer (`calls`,
   `externalSignatures`, #2153), which of its 64-bit conversions to a number are of pointers
   (`pointerConversions`, #2153: a `long` converted to `double` raises to the same text), its
   declarations' inline request (`inline`: `noinline`, `always_inline` or the `inline` keyword), and what
   a C unit is beyond its functions: its file-scope asm
   (`moduleAsm`), the globals it declares weak and does not define (`weak`), and, asked for
   (`interface`, a runtime linked in place of its object), every variable it defines with external
   linkage, read by its own functions or not. A C unit raises for its
   target: LP64 (x86-64, aarch64, riscv64) or ILP32 (32-bit arm: a pointer and a long are 4 bytes,
   an address in a static 4 bytes, `StaticItem.width`), and each target's `va_list` as the target
   lays it out and reads it, register save areas included (`VaModel`, #2225), so a body reads a C
   caller's list.
   `differentialVectors()` gives each function of
   scalars and pointers (each pointer a seeded buffer between inaccessible pages, so a call that
   reaches outside its buffers crashes and is not a vector), a file's static one too, a C++
   method too (its object a buffer), vectors from the original compiled natively; `yakcc shave`
   vectors every function it stores. A call clang's sanitizers find undefined (an index past an
   array, `__builtin_clz(0)`, a bool that is not 0 or 1) is not a vector, nor one that differs
   only through a pointer read from random bytes that no number holds. What a function calls
   from the C library is linked from musl's atoms (`C_LIBRARY`, `atoms/libc.ts`: string.h, the
   allocator, abort and assert, qsort, ctype, strtol). A record passed or returned by value is
   made from a seed in a buffer of its own (each pointer in it a buffer after it) and passed as
   the SysV ABI passes it: in registers by its eightbytes' classes, on the stack, or by reference
   to the caller's copy; a record returned is compared by its scalars. The original emits every
   function the unit defines (an inline one too, and one its source forces inline); a C++ function
   clang emits no body for even so (a defaulted member, a template instance only constant
   evaluation used, a constructor forced inline) gets one from a unit that includes the file and
   takes its address, or calls it, a constructor or destructor, not inlined (not a member
   of a class libstdc++ declares `extern template`, which stays the library's); a C++
   complete-object constructor or destructor
   is called as the base-object one clang emits, a class's static member function by its symbol,
   and an extern template's member is libstdc++'s.
   A destructor whose class has members or bases to destroy is not compared: its atom is its body,
   and its caller destroys the rest. A method is called on random bytes and again on an object its
   class's default constructor made in the buffer. The original runs each call twice, its stack
   and heap filled with two different bytes and its buffers mapped in two orders: a result that
   differs read memory nothing wrote (a temporary's padding) or depends on where two buffers are
   (`std::distance` of pointers into different ones), and is not a vector. A record a pointer
   reaches has each bool 0 or 1. A record's union of numbers alone and its integer
   bit-fields are its random bytes, a reference member or a lambda's capture by reference a
   buffer, and a lambda's closure is passed as its captures. A function that takes a record with a
   union that can hold a pointer or a bool, or a stream (`FILE *`, whose bytes are its C library's
   own), has none yet. One that reaches code not raised with it (a function its program
   provides, a refused one) has the vectors whose calls do not get there: a call that does is
   outside the model and is not one, nor is a call the model does not finish within its budget.
   What the original prints is not taken for its result, and a call that ends the process is not
   a vector. Two pointers to elements of one size, one
   after the other, are also called as a range, the second whole elements past the first. A call
   that writes past what it allocates crashes, as one past its buffers does, and is not a vector.
   A member of a class template that libstdc++ compiles once
   (`basic_string<char>::_M_replace_cold`, which every unit's headers declare `extern`) is raised from an explicit instance of that class, which the shave writes
   and does not keep; the streams stay the shared library's. The
   pipeline half is in: `yakcc shave <path>` stores each raised function as an atom with its
   calls linked, its calls into the C library to musl's atoms, which are stored with it
   (DEC-CLI-SHAVE-RAISED-LIBC-001). A function that reproduces its vectors is stored at trust level `conforming`;
   one that differs, or that calls a function not stored, is refused with the reason.
   `yakcc shave packages/duc/vendor/zlib` stores all 101 of zlib's functions (44 with evidence;
   the rest return on none of the seeded buffers), `vendor/ada` all 1600 of ada's (867 with
   evidence), and QuickJS's `quickjs.c` (through a `compile_commands.json`) all 1457 of its
   functions, with no evidence because the rest of QuickJS is not vendored; the ship gate shaves
   a C file, C calling the C library, and a Cargo crate.
   C++ exceptions (#1364) are raised in a unit whose source has a handler (`catch (`), and in
   every unit of a C++ project (`shaveCFiles`) any of whose files has one: a throw, a statement
   or inside an expression, makes its object; a try's handlers catch by class (a reference, found
   among the thrown class's bases, or by value: the handler's own copy, made by the class's copy
   constructor and destroyed when the handler is left), by a pointer to a class (a derived
   class's pointer adjusted to the base, null kept null, `const` added but never removed), by
   scalar or pointer type, and by `...`; `throw;` rethrows; and a block an exception leaves
   destroys the objects it made, in the handler's unit or another. A thrown class whose
   destructor is not virtual is destroyed by a function the throw records (its destructor, then
   its members' and bases'). A function that throws nothing (`noexcept`, `throw()`, a destructor)
   that an exception leaves ends the program, as std::terminate does. All equal native C++
   (`raise-cpp-exceptions.test.ts`). In a program with no handler, or built with
   `-fno-exceptions`, a throw ends the program, as an uncaught one does, and the raised code is
   as before. A frame an exception leaves is freed, and so is a handler's exception when another
   exception leaves the handler.
   A C++ temporary whose class has a destructor is destroyed at the end of its full expression,
   an argument passed by value after the call, and one a local reference extends when the
   reference's block is left (#1564, `raise-cpp-temporaries.test.ts`). One only one arm of a
   `?:`, `&&` or `||` makes is destroyed if that arm ran, at the end of its full expression or,
   when a reference extends it through the arm, when the reference's block is left; an
   initializer list's array that a declaration extends (`for (auto& s : {..})`) is destroyed
   element by element when the block is left.
   A `thread_local` (or `_Thread_local`, `__thread`) variable refuses the atom that uses it: the
   raised code would have one copy where a program of several threads has one per thread. A shave
   told the program is single-threaded (`shaveCFiles`' and `shaveCUnit`'s `singleThreaded`, which
   the V8 and Node shaves set) makes each one static (`raise-cpp-thread-local.test.ts`). The
   `yakcc shave` command does not set it.
   An object deleted by its virtual destructor is freed by its class's own `operator delete` (a
   base's, ICU's `UMemory`), as its `operator new` made it (#1897, `raise-cpp-class-delete.test.ts`).
3. **Root catalog** (#1657, #1309). Each shaved project's definitions are named roots with their
   closures, so "what standalone components does this project contain" is a query. A file's atoms
   link the names its module binds to the module's atom, as its roots do, so a closure through
   either closes. A raised C, C++, Rust or Python unit's functions that nothing else in it calls are
   roots too (#1819). The nightly bootstrap catalogs yakcc's own packages and the seed carries
   that catalog, so a fresh project's module search has a library offline (#1871; the ship gate's
   `seed-has-catalog` passes once a seed built with it is pinned). Left: B13 re-run on the
   registry's roots.
4. **Move the module and behavior indexes into the registry** (#1658, #1342) so discovery at every granularity
   uses one store and federates with it.
5. **Finish shaving the platform** (#1332, #1364, #1365, #1367): JavaScript's own operators and built-in methods as atoms, then
   the C library and Node's bindings, until a closed graph reaches only leaves.
6. **A Go front end.**

## 2. Discover while building

| Capability | State | Notes |
|---|---|---|
| MCP server: lookup and module fetch; with `YAKCC_MCP_TOOLS=all`, resolve, module search, duplicate check, submit and the rest | **Works** | Ship-gate steps `mcp-starts`, `mcp-resolve`, `lookup-decides`. |
| Discovery system prompt | **Works** | Ship-gate step `prompt-in-project`. |
| Claude Code hook: observe and record | **Works** | Ship-gate steps `hook-entry-identical`, `funnel-events`, `kept-after-fetch`. |
| Claude Code hook: atomize locally | **Tested** | Unit tests (`hooks-base/test/atomize.test.ts`). |
| One-command project setup | **Works** | Claude Code: `init` writes an MCP entry (`npx -y @yakcc/cli@<version> mcp`), runs it once to show it opens the registry, and writes the prompt and the hooks (`.yakcc/hook.mjs`) into the project; `uninstall --purge` undoes it (#1653; ship-gate steps `init`, `mcp-starts`, `uninstall-clean`). |
| Hook that acts on what it finds | **Works** (Claude Code) | Shows candidates with the prompt; holds a code write until a shown module is fetched or a spec search is run, and after a search that decided a module until it is fetched; never rewrites an edit (DEC-HOOK-REUSE-GATE-001; ship-gate step `hook-entry-identical`). |
| Cursor, Windsurf | **Partial** | Config is written; behavior depends on the IDE. |
| Cline, Continue, Aider, Codex | **Open** | Marker files only. Use the MCP server. |
| Contribution of agent-written atoms to the commons | **Partial** | Explicit commands push. Code the hook atomizes is pushed only when `.yakccrc.json` opts in (`hook.contribute`), off by default; no ship-gate step checks that yet (lane:c, #1667 14:45). |
| Enforcement layers 4 and 5 across a session | **Tested** | State persists per session in `~/.yakcc/sessions/` (#1654). Unit tests (`hooks-base`). |
| Specialization: a general root with fixed arguments as a smaller root of its own | **Works** | `yakcc specialize <root> --bind '<json>'` binds parameters to literals, reduces the graph (duc `specialize`), checks the result against the general root on probe inputs, and stores it with its derivation (DEC-SPECIALIZE-001). `yakcc_find_modules` with a need-spec tries one fixed argument, checks it on held-out examples and names the specialized root. A specialized root that reads its CommonJS module's bindings emits to TypeScript and native, and from a module stored as its statements (`YAKCC_SPLIT_MODULES=1`) without what its bound path no longer reaches. The reducer also folds a bound object inside a closure that captures it, built-in string and array methods on literals, and a call of the module's own function on literals once its graph shows what it writes. validator's `isNumeric{no_symbols}` is 4,732 bytes against the general root's 16,987. A whole-module shave, the default, keeps the general function in the closure. Ship-gate steps `specialize`, `specialize-module-binding`, `specialize-pure-call`, `specialize-drops-unreached`, `specialize-shared-statement`, `specialize-decided`. |

**Next**

1. **Measure the closed loop** (#1654, #1569). The hook now hands candidates over and the prompt routes
   by size (DEC-V3-DISCOVERY-D4-001 revision 4). B14 through the hook path is measured (#1705): with
   the prompt hook showing candidates, it costs 0.96× routed per passing task at an equal pass rate.
   Real Claude Code sessions are measured too (B18, #1806; B5 live, #1807): Claude Code writes all of
   B14's tasks itself, takes a shown candidate in 4 of 39 sessions, and costs 1.04× plain. After the
   reuse gate, the need-spec search and discovery prompt revision 8 (#1854, closed as measured), a
   session decides or fetches a module that does the job in 0.78 of large and medium tasks, passes as
   often as plain, and costs 0.81–0.89× plain over the suite. Small tasks cost 1.43× plain against a
   1.42× bar: the cost of using a shaved module whenever one is available, accepted by the owner.
   B5 live run 2 (#1999): three-turn sessions reuse on turn 1 in 5 of 12 and keep that code on later
   turns (kept share 0.978 against plain's 0.956), with no regressions in either arm.
2. **Setup** (#1653): done. `yakcc mcp`, the prompt in the project, `uninstall` as `init`'s inverse,
   checked from the packed package on every push.
3. **Route by size** (#1569): done in the prompt and `yakcc_find_modules` (decide by running
   examples); measured through the hook path with item 1. With examples it also recalls by fit,
   running every root whose parameters fit them for 2 s, and considers a package's inner roots
   (#2024): B22 stage 1 decides 6 of 7 narrow needs at fit ≤ 2 with no false reuse, against 5 of 7
   before.
4. **Make the candidate-list path work.** Agents do well on an auto-accepted match and badly when
   handed a list. Add the confirm step the benchmarks show works.
5. **Persist session state** for the descent and drift layers.
6. **One threshold definition** (#1662): done. `autoAccepts` in `@yakcc/discovery-search` is the
   one rule (above 0.92, or above 0.85 with a gap of more than 0.05). The registry, the hook's
   substitution, `yakcc_resolve` and discovery all call it, and one table test holds them together.
7. **Network modes** (#1661): done. `local` sends nothing, `airgapped` also fetches nothing,
   `global` says once what it sends; one function decides for every command, the hook and the MCP
   server ([DEC-CLI-NETWORK-MODES-001](decisions/DEC-CLI-NETWORK-MODES-001.md)). `YAKCC_AIRGAP=1`
   is the one offline switch. Held by three ship-gate steps and B6.
8. **Skills for other agents**, built on the MCP server rather than per-IDE hooks.

## 3. Emit anywhere

| Capability | State | Notes |
|---|---|---|
| Graph to TypeScript, round-trip exact | **Works** | The reference (ship-gate step `emit-ts`). |
| Graph to LLVM IR to native object, x86-64 Linux | **Works** | Ship-gate step `emit-native-object`. The other targets in `NATIVE_TARGETS` are experimental and not gated. |
| Program to native executable with standard `llc` and linker | **Works** | `yakcc build --native`; matches Node on the host (ship-gate steps `build-native`, `build-native-shaved`). A first build takes about 2.5 minutes on 4 cores (the runtime's atoms, V8's deserializer among them, lowered and compiled once), a later one about 10 s, and the command prints where the time went (#1681). |
| Graph to WasmGC | **Works** | Ship-gate step `emit-wasm`; compared exactly with the reference in unit tests. Each root a function through `yakcc emit`, its closure declared inside it. |
| Graph to JVM class files | **Experimental** | Compared exactly with the reference in unit tests. |
| Assemble a TypeScript module from the registry with provenance | **Tested** | `yakcc compile`. No step checks the provenance header against the registry and `yakcc.lock.json` yet (lane:c, #1667 14:45). |
| Graph to Python, Go, Rust source | **Partial** | Strings are ECMAScript's UTF-16 code units on all three (#1313). On #1299's 61-atom sample, all 61 agree exactly on each of the three, as do the 17 probes. Each has the iterator protocol, `Set`, `Map`, `ArrayBuffer`, `DataView` and `Uint8Array`, and regular expressions that match over code units. Python rounds integers as doubles do. `match` with a string pattern is refused at run time on Python and Go. |
| Emit the closure of a registry root to any target | **Partial** | `yakcc emit <root> --target <t>` (#1651): closures to every backend; a shaved semver module emitted from its root to TypeScript and native matches the original. A shaved C root that reads memory emits to llvm and native, with its unit's statics and the C library's (#1652); one that reads what the C library's startup sets (malloc, the locale) runs musl's startup (`yk_musl_init`) first, as a program does before main. TypeScript defines the C value leaves (`__ykU64`, `__ykNumToBig`, …) as `C_LEAVES_JS` does, and the memory and static leaves with the closure's statics, so a C root that reads memory emits to it and runs, with `ykBytes`/`ykRead` for pointer parameters (33 of zlib's 35 roots; #2130). A closure takes in the functions its statics' initializers name, which nothing calls by name (zlib's `configuration_table` names `deflate_fast` and `deflate_slow`; #2130). It refuses a root that needs the C library's startup (zlib's `compress`) or a system call. To Python, Go and Rust a root that reads memory is still refused, naming the leaf functions it calls (#1852). |
| Emit a chosen sub-graph of a project | **Tested** | `yakcc emit <root> <root>…`: exactly the roots' union, as one library. Unit tests; no ship-gate step yet (lane:c, #1667 14:45). |
| Native runtime made of atoms | **Partial** | A hand-written C runtime is linked today and is being replaced. Its own C, raised by yakcc's C front end, lowers freestanding (`emit-llvm-c.ts`, #2153): no runtime, no C library, no compiler runtime linked (the system call is the system module's), each function equal to clang's on the fixtures. Calls through function pointers and of externals are typed by the signatures the raise records. All 872 of `yk.c`'s raised functions lower, and the module compiles, leaving undefined only what the program link supplies; every function is `"no-builtins"`, as clang's `-ffreestanding` makes it, so a unit's own `memcpy` is not turned into a call to itself. Every function keeps its frame pointer (`"frame-pointer"="all"`), as clang's `-fno-omit-frame-pointer` keeps the compiled runtime's, so an error's stack walks from the runtime out to the program's frames (#2153 Step B: without it, `--no-libc` programs' stacks named no frame). Addresses are carried as integers and a record returned by value is made in the caller's frame, so the conservative collector sees every pointer. Linked in place of the hand-written runtime's compile, and since B17 passed on it (2026-12-21) the default for every build with no C library (`--no-libc`, `-DYK_NOLIBC`) on x86-64, aarch64, riscv64 and 32-bit arm Linux; `YAKCC_SHAVED_RUNTIME=0` links clang's compile instead, and `compileRuntime({ shaved })` chooses either. Since #2153 Step B (2026-12-21) no C library is the default for `yakcc build --native` and `buildProgram` on the four Linux targets, with `--libc` (`noLibc: false`) to link one: Step B ran every native test file and gate step both ways and found nothing a user reaches that differs, name resolution and locale included (`emit-llvm-program.test.ts` builds each both ways and compares: dns is refused in both, and so are the locale methods with no locale data, Number's, BigInt's, Date's, arrays' and typed arrays' `toLocale…`, which until #2315 answered with their non-locale twins' text; `Object.prototype.toLocaleString` is `this.toString()` and still answers). Since #2153 `--libc` (2026-12-21) a build with the C library on x86-64, aarch64 and riscv64 Linux links the shaved runtime too, by default: yk.c's stored set raised with glibc's headers (`RUNTIME_RAISED_LIBC`), which `storedRuntime` gives a build with no flags of its own, so `--libc` and `yakcc emit --target native`'s object (`emit-closure.ts`), which the user links with a C library of their own, read nothing in `runtime/` (the ship gate's `build-native-shaved-libc` builds one with `runtime/` moved away). Raised against glibc, all 807 functions lower: the raised text passes a variadic call's extra arguments as a list in the target's `va_list` layout, which a raised variadic body, musl's, reads, and a call of the C library's own is lowered as its `va_list` form with that list, `snprintf` as `vsnprintf` and `fprintf` as `vfprintf`, and `makecontext`, given no arguments to count, with its fixed arguments alone (`vaListArgumentOf`: the list's address on x86-64 and aarch64, its cursor on riscv64). The compiled runtime is still linked where the shaved one is not built yet: a build with the C library on 32-bit arm, which passes a `va_list` as a record of one word, so the lowering refuses those calls; every macOS and Windows target, which have no `--no-libc` (a plan, #2153); and a build with flags other than a stored set's. The V8 read-only snapshot's setup program (`v8-read-only-snapshot.ts`) and `@yakcc/federation`'s `native-package` test link the stored set with no C library, as a native program does (#2153). On x86-64, `yk.c` raises whole with `interface: true` and lowers with its file-scope assembly (`module asm`), its weak references (`extern_weak`) and every external variable defined, and the native GC, BigInt, closure, async and generator, buffer, regexp, number, system-call and V8-layout tests pass with it (`native-shaved-runtime.test.ts` compares it with clang's runtime and with Node). The same programs give the same results on aarch64, riscv64 and 32-bit arm under QEMU; for arm the lowering takes the target's address width (`pointerBytes: 4`) and refuses an address held in a width that is not the target's. With it (`YK_NOLIBC=1`), the 27 native test files pass, and the nightly runs them that way too (`duc-native-shaved`): the harness's programs, and the tests that link the runtime with a C harness of their own, which take the same default (`harnessRuntime`, `linkHarness`). The ship gate builds a program with it from the packed package, with the package's `runtime/` moved away (`build-native-shaved`). B17 on it (2026-12-20, #2153): output equals Node's and memory and size pass, but wall-clock and startup miss (json 2.62× Node against 1.06× compiled with no C library, http-routing 3.36×; startup 0.55× against 0.11×), the cost of the freestanding lowering's code against clang's on the runtime's own work. Since then the lowering holds C's integers as integers (#2228), carries pointers read from memory as addresses (#2234), and passes and returns the narrow integers as integers in the atoms' own calling convention (json 1.762G → 1.697G instructions). Addresses stay addresses through loops counted by a `size_t` and offsets by one (json 1.653G → 1.476G); a static has no C entry unless its address is taken, so the optimizer inlines it (1.446G); a pointer difference is an integer and a table of integer constants is one of integers (1.396G); a 64-bit integer is passed as its `i64` (1.301G) and held as one (1.293G); a load's address is a pointer's offset, so `strlen` of a literal folds after inlining (1.223G); a quotient of 32-bit integers is integer division (1.222G); a result returned from inside a loop is an integer where its returns are (1.139G); a loop a `break` or a `return` leaves ends at the round that sets its flag (1.098G); a conditional is a branch to each of its values (1.084G); a pointer read from memory is loaded as one, and a `uint32_t` counter below a 32-bit bound counts with no mask (1.080G); `a && b` of comparisons is a select, as clang makes it (1.075G); ToInt32 branches to its slow arm (1.070G, against 1.037G for the compiled runtime), and a `uint64_t` made a number is the hardware's unsigned conversion (http-routing 1.189G → 1.157G at 5000 100000, against 1.104G); a local array of addresses or integers is one of words, indexed by one unsigned compare (1.137G); masks, `|`, `^` and right shifts keep a `uint64_t` its `i64`, and `clz32` counts an integer (1.132G); a counter counted down by `b-- > 0` is a select of `b - 1` and its wrapped value (1.129G); a signed counter stepped toward a bound of its kind is an `add nsw` (1.124G, 1.018× the compiled runtime; json 1.063G against 1.037G). B17 on CI (2026-12-21, run 50738890681) passes every bar on it: json 0.88× Node (0.88× compiled), http-routing 1.67× (1.60×), startup 0.10× (0.10×), size 9.3 MiB. yk.c's raise for each Linux target is committed as stored atoms (#2153 Step A: `atoms/runtime*.ts`, written by `scripts/shave-runtime.ts`): one 64-bit core of 841 functions that x86-64, aarch64 and riscv64 raise alike, each of those targets' own 31 (its system calls' numbers, its `va_list`) and file-scope assembly, and 32-bit arm's set, whose addresses are 4 bytes. yk.c raised with glibc's headers, as a build with a C library raises it, is committed beside it (`RUNTIME_RAISED_LIBC`, #2153 `--libc`): 807 functions on each target, stored as the names each takes from a set already stored and the functions that differ (x86-64's from its own set with no C library: 636 shared, 171 its own, mostly where `memcpy` is the C library's; aarch64's and riscv64's from x86-64's with glibc, about 48 each; 32-bit arm's from its own), and `atoms-runtime.test.ts` checks it against raising yk.c with each target's C library headers. Linked by default since #2153 `--libc`, on every target but 32-bit arm (above). `atoms-runtime.test.ts` checks it is what raising yk.c gives, with the flags the build raises it with, and that a cross target's include flags change nothing. A build with no C library on those four targets links the stored set and reads nothing in `runtime/` (#2153 Step A): not `yk.c` or its headers for the raise, the cache key or the leaves the runtime keeps; a build with other flags than the stored set's raises `yk.c` as before. Its lowering is the raise's, so the runtime is the same; a cold build skips the raise (the set loads in 0.4 s, where raising `yk.c` took 23 s on x86-64). Which stored functions real programs call is measured by `scripts/runtime-coverage.ts` (#2150, on demand): the x86-64 set compiled with clang's function coverage and linked with each of the native suite's runnable program fixtures and B17's programs; on 2026-12-21, 18 of 24 programs gave Node's output and those runs called 576 of the 872 functions (the other six: dns and locale, #2315; three that need Node's library linked; `recursion`, which crashes in the -O0 build and matches Node in the normal one); with test262's built-ins and a sample of its language tests run the same way, 772 of the 872 are called in runs equal to Node's, and the 100 left are 70 statics, the C library helpers yk.c defines for itself and a few syntax entry points. Against test262's built-ins (2026-12-21, #2335: RegExp, Proxy, Date, BigInt, Reflect and Symbol, 2,951 tests, each built with no C library and run beside Node), native programs equal Node on 1,396, are refused at build time on 667 (the `v` flag, `\A` and `\z` under `u`, non-ASCII group names, a dynamic `RegExp`), and give another answer on 888, grouped by cause in #2335 (property attributes, built-ins that are constructors, missing TypeErrors, the matcher's depth on very long subjects, two hangs in `setPrototypeOf`). The 888 is not fixed in `yk.c`: it is the size of shaving ECMAScript's built-ins from V8's own sources (#1332). Not yet: the hand-written runtime's deletion and the inventory's ceiling, which wait for that (they need the steward); a C entry point for a function that takes a record by value, which aarch64's and 32-bit arm's `va_list` is, so `vfprintf` and `vsnprintf` are exported on x86-64 and riscv64 only (#2225). A variadic definition has its C entry point on every target (#2225): it makes the C caller's `va_list` with `va_start` and gives the raised body its address, which reads the target's own list (`VaModel`), so a C program calls the shaved runtime's `printf`, `fprintf` and `snprintf`, and on x86-64 and riscv64 its `vfprintf` and `vsnprintf` with a list of its own (`native-shaved-runtime.test.ts`, each target). The native harness tests run on CI: pr-ci's test job and the nightly's duc shards install LLVM's `llc`, `lld`, QEMU and the cross C libraries (#1664). |
| CLI access to every target | **Partial** | `yakcc emit --target` reaches every graph backend; the gate checks `ts`, `native` and `wasm-gc` (`emit-ts`, `emit-native-object`, `emit-wasm`), and the others are experimental. |

**Next**

1. **Module statements on every backend**: WasmGC and JVM past their base sets (regular
   expressions, typed arrays: #1312), and Python, Go and Rust over a module's statements (#1313),
   so a shaved library's exports reach each of them as they reach TypeScript and native code.
2. **Sub-graph emission at project scale**: name a project's roots and get a library as large as
   a package.
3. **Move `yakcc compile` onto the graph backends** (#1663): a target other than ts is
   `yakcc emit`'s; `compile-python`, `compile-go`, `compile-rust` and the AssemblyScript backend
   (with its cache seed, its wave-3 example and the B1 benchmark) are removed, and the ts target
   assembles from the stored graphs. `yakcc build` and MCP `yakcc_compile` still serve stored text.
4. **Finish the source-language backends** (Python, Go, Rust; #1313) to the standard of the TypeScript
   one, consuming operation atoms instead of preludes.
5. **Retire the hand-written runtime** (#1516, #1563, #1564) in favor of atoms shaved from V8, musl and Node, with V8's
   object model over the memory leaves. V8's own read-only heap setup is shaved and runs natively,
   making every read-only root (`atoms/v8-heap-setup.ts`), and 25 of V8's own `Math` and
   `Number` built-ins run on that heap. The runtime's strings are V8's: flat ones `SeqOneByteString`
   or `SeqTwoByteString`, ropes `ConsString`, with V8's maps and V8's string hash. Its BigInts are
   V8's `BigInt`. A rope is made flat by V8's `String::WriteToFlat`. An array is laid out as V8's `JSArray` over a
   `FixedArray`, its map still to come from a native context. Next: the native context, then `JSObject` (#1563 stage A).
6. **Remove the linear-memory wasm backend** (#1312) once WasmGC passes the same tests.

## 4. Measure

| Goal | State | Notes |
|---|---|---|
| Trivial to adopt | **Partial** | Setup passes. Multi-turn coherence (B5 live run 2, #1999) missed its bar as run, 11 of 12 against plain's 12 of 12; the one failure was the scorer lacking `TextEncoder`, and rescored it is 12 of 12. The edit hook does not yet save anything on real work (B3). On real pull requests in other projects (B3 v2, #2089, #2232): on real work today yakcc costs about 1.17× where there is nothing to reuse; the cost bar (≤ 1.05×) stays open. On work in existing repositories (pull-request-sized tasks in five open-source projects), sessions wrote 48 functions of more than 15 lines in 93 tasks; none already existed in the project or in the corpus, and three had a published equivalent. yakcc has nothing to offer there to reuse, so its aim on such work is to cost nothing. Reuse is claimed where B16 and B18 measure it: tasks that need a generic operation a library module does. The capture bar is retired as mis-aimed (#2232). |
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
2. **Native emission benchmark** (#1660): `bench/B17-native` runs weekly. Output equals Node's and
   startup is 3 ms, and size passes (10.38 MiB at most, against 10.42: sections per function linked
   with gc, no unwind tables, clones capped at 60 operations, loops lowered twice up to 100). Speed
   (0.6–1.9× Node; json 1.85× and http-routing 1.57× on 2026-12-14's committed run) passes its
   bar, json with little margin (#2025); json's memory is now under Node's (343 MiB against 400 on a local run). The lever is typed specialization (#1369): `.word` returns cut
   http-routing's instructions by 15%, and BigInt parameters passed on to a callee that takes them
   so by 7% more. The hash seed is still a fifth of http-routing, in calls between small accessors.
   Inline element writes (arrays, typed arrays) and compound assignments lowered as their operations
   cut integer-math's by 37%. A numeric loop is now lowered twice, behind one guard on entry: its
   carries int32s, and the arrays it reads and writes at indices in a known range plain arrays of
   integers, long enough; the typed copy checks nothing. That cut integer-math's by a further 55%
   (SHA-256's schedule loop from 198 instructions an iteration to 29). The guard also covers
   module bindings the loop assigns, a counter's int32 bound, and Uint8Array/Uint32Array writes at
   the counter: integer-math's main loop went from 147M instructions to 26M, and the program is
   1.3× Node. json is now 1.96× Node and 8.9× C, under both speed bars; http-routing is what is
   left of speed: 2.8× Node, after split's parts were made one-byte without widening, a Map's or
   Set's method taken at its call site's cache, and strings made before the isolate made one-byte
   when first hashed (11% fewer instructions), and integer `%` and `/` by a small literal read only through `| 0` lowered as integer division, with a loop's carry that starts as a non-number literal (a do-while's flag) no longer guarded, so V8's IntToCString runs its typed copy (2% fewer), and a string's `slice` and `split` taken at the call site, a one-byte string split on one unit by `memchr` (5% fewer), and slice's part of a one-byte string copied by `memcpy` (1% fewer). V8's hash seed is now made
   once, by V8's own constructor, and given to each string hash, as V8's callers that hold a seed
   do (the strings atoms re-shaved on #2072's raiser): 25% fewer, 5,344M to 4,009M at 300K
   lookups, about 2.5× Node on wall-clock. A one-byte string's block is no longer zeroed before its maker writes it whole (1% fewer), and a block that holds no values is marked so where it is taken from its free list (3% fewer), and an array's `.length` read by `yk_get` is taken on its fast path, as a string's was (3% fewer: http-routing's `match` read it on every call through the slow path), and a Map's own `get` at a method call's site goes straight to the entry's lookup (3% fewer), and a loop's string builder keeps one byte a unit while its parts are one-byte, as a template's short pieces are copied inline (3% fewer; a path was widened as it was built and narrowed when finished), and a template a loop's string only appends (`path += `/${s}``) is appended in pieces, its own string never made (1% fewer), and a direct call of a function its own module declares no longer tests the binding for its closure, which the module's evaluation stores before any of its code runs (5% fewer, and programs 1.2 MiB smaller stripped: each such call's generic path is gone), and a function of at most 16 operations that is mostly arithmetic or bitwise work is lowered as numeric work, its number clone and inline paths made (2% fewer, json about 12% faster; V8's `BitField::encode`, `(v << 2) >>> 0`, called the runtime's shift twice for each string hash), and a template appended to a loop's string has room made for all its pieces at once, then each copied, an empty one skipped (3% fewer), and a function that calls itself directly keeps the inline paths a loop's body keeps, its recursion being its loop (5% fewer, 4% faster: `match` read `segments[i]` and `segments.length` through the runtime on every step), and a template's pieces are each made flat once, a substitution that is a string not converted again (2% fewer). B17's committed run of 2026-12-14 after all of these (5 runs each): every bar passes, http-routing 1.57× Node, json 1.85×, startup 0.16×, size 9.0% of Node's at most. Since: JSON.parse takes an integer of at most 9 digits, with no fraction or exponent, as its value at once, as V8's JsonParser does, not through StringToDouble (json 35% fewer instructions, about 25% faster, peak memory 342 to 288 MiB). And a method call on a function, `Array.isArray(v)`, finds the function's own method at the index its call site last found it, as a plain object's does (json 3% fewer). A number's string is kept in V8's number-string cache (a slot by its value, emptied before each collection, as V8 flushes it), so the same number made a string again is not converted again (json 4% fewer). V8's `Vector<T>(T*, size_t)` constructor takes its length unboxed, as the smaller constructors already did, so StringToDouble's every `SubVector` no longer makes a BigInt for it (json 1% fewer, 28 KB larger). A function whose result is a leaf's integer of 32 bits (`__ykBigToI32`, the narrow loads) has that result range, as the lowering already gave the leaf itself, so V8's `Vector::length()` bounds its callers' loops as an integer (json 1% fewer, 21 KB smaller). A sequence's value has its last operand's range, so raise-c's post-increment `buffer[i++]` makes its counter a 64-bit index at once, without a conversion's checks (json 1% fewer, 58 KB smaller). A load or store whose address is a 64-bit BigInt made a number (StringToDouble's `*current`) checks that BigInt below 2^53 once and takes it as the address, with no conversion to a double and back (json 1% fewer, 8 KB smaller). typeof compared with a string literal (`typeof v === "number"`) tests the operand's type, its string made only where it is read as a value (json 5% fewer: the walk compared three a value). A global read (`Array` in `Array.isArray`) keeps the value its call site last found, while no global the boot defines has changed since, so the name is not hashed and looked up on every read (json 4% fewer). Such a number plus or minus an int32 made a BigInt again (`++*current`, `p + (1 * 2)`, two literals' arithmetic now a literal) is the int64s' sum when the BigInt is below 2^52 in magnitude (json 0.4% fewer). B17's committed run of 2026-12-13 after these (5 runs each): every bar passes. http-routing is 1.88× Node, json 1.89× (the same day's run before the last four changes missed speed at 2.28×). Size is 9.6% of Node's, so it is now what bounds speed changes that add code. json's peak memory went from
   837 MiB to 478 MiB (Node 402), then to 343 MiB: JSON.parse's key cache probes four slots (a
   record's keys whose hashes met were made again for every record), and a for…in or for…of loop's
   iterator is in its frame, an object's for…in keys in the iterator when they fit (json's walk made
   two blocks for each object it visited; a key deleted before the loop reaches it is now skipped,
   as the specification says). Before that, the collector runs again after what is live is allocated, not
   twice that, objects are 56 bytes before their keys, JSON.parse makes each at its size, and raised
   C's struct copies (`(…, __ykStore64(a, x), …)`) no longer make a BigInt of each value they drop,
   16M a run (9% of json's instructions). Its `StringToDouble` still adds addresses with the
   runtime's generic `+`, 3M calls a run.
3. **Hook-in-the-loop benchmark**, once the hook acts (#1666).
4. **B3 on real sprints** (#1666, #2000) has run twice (`bench/B3-cache-hit`) and is RED both times.
   - Run 2 had module search, need-specs and a root catalog built at the tasks' base: still 0 hits,
     and no session fetched a module. Of the 36 tasks, 7 could have copied a sibling pattern with edits,
     3 could have reused an existing function, and 26 had nothing to reuse.
   - Run 1: the edit hook's hit rate was 0% on 36 of this repository's own tasks, with KILL met.
   - 89% of edits declare no function, so no lookup is made.
   - The rest found nothing within distance 0.3.

   Reuse has to come through the session's own search, not the edit hook.
   - **B3 v2** (#2089, `bench/B3v2`), #2232: on real work today yakcc costs about 1.17× where there is nothing to reuse.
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
| **Findings** | Known bugs and vulnerabilities recorded against the exact atoms needed for them to appear, with evidence a receiver can re-check (a Lean proof of an undefined or contract-breaking corner, an SMT counterexample, a flow derived from the graph, or an instrumented probe). `yakcc audit` shows every finding anywhere in a project's graph, whether it is reachable, and whether an input the program does not control can trigger it. **Partial:** the record, its store, `yakcc finding submit\|check\|show`, `yakcc audit <root>` (present, with the chain of links, and triggerable: whether a value the program does not control may reach the trigger), `probe` evidence run over the C memory model, and `counterexample` evidence against a contract's postcondition work, the last also filed automatically when verify-l2 disproves a postcondition at shave or a near-equivalent's disagreement breaks one; verify-l2 runs on each named root that links a callee with conditions at `yakcc shave <dir>`, filing each call that can break a callee's precondition as an `smt_result` finding; `yakcc audit` shows a witness of value edges when a value the program does not control reaches a finding's trigger, which `graph_flow` evidence re-derives; a contract subject with `disagreement` evidence is filed when `yakcc_check_duplicates` finds two implementations of one contract disagreeing, reached from the CLI through `yakcc emit-atom` (ship gate `finding-contract-disagreement`), though not from shave, which never stores two implementations of one contract; CVE-2022-37434 (zlib 1.2.12) is carried end to end in the ship gate (`audit-finding-zlib`), triggerable from a root that inflates its caller's bytes and not from the probe. | [FINDINGS.md](FINDINGS.md) | [#1693](https://github.com/cneckar/yakcc/issues/1693) |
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
