# Emission

The third part of yakcc turns a graph back into something that runs: source in a language you
choose, a native executable, WebAssembly, or JVM bytecode. The same graph always produces the same
bytes, and output goes through standard toolchains (LLVM's `llc`, an ordinary linker, a stock
interpreter or VM).

Related: [GRAPH.md](GRAPH.md) for what is lowered, [LEAVES.md](LEAVES.md) for what a backend
implements itself.

## How lowering works

A backend (a **lowering**) takes an atom's graph and writes it in the target's terms.

- It implements the [leaves](LEAVES.md) directly.
- For any other operation, it lowers the atom that operation's label is linked to. A backend never
  carries its own implementation of `Math.sin` or string concatenation.
- A closure is its own nested graph and becomes its own function.
- Order of effects is already in the graph (the heap token), so the backend does not decide it.

Because of the second rule, results agree bit for bit across the TypeScript, native, WasmGC and
JVM targets, not just approximately.

## Targets

All in `@yakcc/duc`.

| Target | Entry point | Output | Run or link with | State |
|---|---|---|---|---|
| **TypeScript** | `emitTypeScript(graph, signature?)` | Source | Node, any TS toolchain | The reference lowering. Lift, emit, lift again gives the same identity. A function's parameter, and each value and inner function's parameter its contract's `names` give a name, is written under that name unless it would hide another the function reads (the rules are under the flat emit below); otherwise, and where the contract names nothing, under an emitter name `$vN` (#2348). The contract, not the source text: a mirror holds contracts and no source text, and writes the same bytes (ship gate `emit-from-mirror`). An emitted closure needs nothing but itself: the runtime primitives it calls (`__yakccTry…`, `__yakccObjectRest`) are written into it from `packages/duc/src/runtime.ts`, only those it uses (#2004, ship gate `emit-ts-runtime-primitives`). With `yakcc emit --strict` (`strictTypeScript`, #2348) the text is what `tsc --strict` accepts: each declaration the checker cannot type is written `any` (an array pattern's as a whole, `const [a, b]: any = xs;`), and a local name written through by an index the checker refuses (`o[k] = v`) is declared `any`, not cast where it is written, which the lift would read as a write through an expression (#2348), or the emit refuses (ship gate `emit-ts-strict`); it is checked as in a Node project, with Node's own types (`@types/node`), so it passes `tsc --strict` there, and a global no Node type declares (`window`) refuses. `yakcc emit` heads the text with each root's hashes and contract line and what the closure reaches (`uses: …` or `pure`), only what the roots' content determines, and records the file in `yakcc.lock.json` beside it with the verification status this registry records (ship gate `emit-ts-provenance`). It writes a value used once where it is used (`inlineSingleUse`), where moving it there changes nothing that runs; the text lifts to the same graph. A function goes only where it takes no name from where it is written: an argument, a callee (`(() => ..)()`), a return, an array's element, an operand of `?:`, `||`, `&&` or `??`, a member's new value. A function, or a table (an object or array of literals alone), moves to its one use past other statements, since making it observes nothing; never into a loop or a function, which would make it more than once. A function moved so is kept only where its function, lifted again, gives the same graph: the lifter makes a closure where it is written, ordered against what its captures read (slugify, path-to-regexp's `parse`, #2348). A value also moves past a `let` of a literal (`null`, `true`, `false` included) or an alias of a name nothing assigns, and before a method's callee or a member write's target on a name (`o.m(x)`, `o[k](x)`, `o.p = x`), which the lift reads as part of the call or the write; not before any other member read (`o.p.m(x)`, `o.q + x`). `super(..)`'s value stays a name: TypeScript types the call `void`. A condition is written bare (`if (x < 0)`). A member write through a copy of a name, `let t$ = o; t$.p = v; const t = t$;`, is written `o.p = v;` where nothing reads `o` after it but by `t` and the write is in no loop; in a loop that carries the name, `let t$ = W; t$[k] = v; W = t$;` is `W[k] = v;`. A value read once, by a statement of its own block that evaluates the read once (not in a loop, a function, an arm or the right of `&&`), and that holds no function, a value of literals alone included (where the lifter folds one, `false && x`, the lift refuses the move), is written where it is read past the statements between where the function, lifted again, and the whole text, lifted again, give the same graph (each function lifted with the names it reads that the file assigns bound before it and assigned after it, as a cell is read where it stands): whether the lifter orders the value's operations against theirs depends on what it knows of the values (`offset + 6` on a parameter typed a primitive is ordered against nothing; a module `let` assigned after the function is read ordered against a call), so the lift decides, and a set of moves that does not keep the graph is tried in halves (#2348). A value nothing reads goes where it is an alias or a literal, and is written as a statement where it is a call or `new` (in a block, nothing in that block: a module's statements are blocks, and another's `$v8` is another value); a name that only holds another that nothing assigns (`let $v6 = items;`) is written as that name, and so is a copy of a `let` of the function's own made after every write to it there (`$v15$++; const $v15 = $v15$;`), where no function reads the copy and no write is in a `try`, whose value the lifter reads with its copy. The values a function's contract gives one name are written as one variable where they are one: a join whose start has the name assigns the start's variable (`let total = 0; for (..) { if (c) { total = total + 1; } }`), a join made in an arm of another of them and read only by it assigns the same variable (an `else if` chain's `unit`), unless its start is made outside its arms (the `undefined` an arm that throws leaves) and an arm reads a value of the variable made before it, which writing that start to the variable would replace (tinyhttp's `serialize`, a `switch` whose `default` throws), a value an arm makes only for the join is assigned to it, and a loop's carry, its next value and its value after the loop are the carry's `let`. That holds where they make one `let`, nothing reads a start after the join that replaces it, and no function or class captures one of them; otherwise each keeps the emitter's name. Either way the text lifts to the same graph (#2348). In an `else if` chain each start is written in its own arm: a literal assigned just before a branch whose first arm is empty and whose other arm continues the chain is written in that arm (the chain's head, a `let`, only where the next arm continues it on the same name), and the chain's last `J = c ? A : B;` is written as an `if`. The chain then reads as the source wrote it (`if (mag >= map.pb) { unit = "PB"; } else if …`), where the function lifts to the same graph. A character one cannot see, in a string or a key (a control, format or private-use character, an unassigned code point, a line or paragraph separator, a space other than U+0020), is written as its escape: `\u00A0`, or `\u{…}` above U+FFFF, with `\n` and `\t` as such. A top-level `let X = E;` that nothing assigns again is written `const`, where the file lifts to the same graph. A call, a `new` with its arguments and a name are written bare wherever they stand, except a `new` whose callee is a call. A `typeof` is bare as an operand, except on the left of `**`. An object key that is an identifier is bare (`{ base: 1 }`). A free name a closure reads through another name is written bare (`discoverNode(walk)`, in a flat file too); any other expression in its place keeps its parentheses. A loop's test is written in the loop's own parentheses (`while (!done)`, `if (!c) break;`). An element's key is written in its brackets alone (`arr[offset + 1]`), and the left of an operator of its own level that groups to the left without parentheses (`a + b + "-"`). A function written `({ X: f })["X"]` only to be bound or assigned to `X` is written `const X = f;` (`X = f;`), which names it `X` the same way, where the lift gives the same graph. A root whose contract records its package's overloads (`overloads`) is written with each as a declaration above the implementation, the parameters named as the implementation names them (`export function v1ToV6(uuid: string): string;`); declarations are types alone, so the text lifts as the implementation does. A counted loop, `let i = A; while (c) { let t$ = i; t$++; const t = t$; …; i = t; }`, is written `for (let i = A; c; i++) { … }` where nothing in it continues the loop (with the `let` before it where `i` is read after the loop or a function in it reads `i`), and where its function, lifted again, gives the same graph: the rule alone did not hold for uuid's `stringToBytes`, whose `i` the body reads after its update (#2348). Each lifts to the same graph (#2348). |
| **LLVM IR, typed** | `emitLlvm(graph, …)` | `.ll` | `llc` | Numbers and booleans only; unboxed. |
| **LLVM IR, general** | `emitLlvmBoxed(graph, symbol)`, `emitNativeModules` | `.ll` | `llc`, then `clang` or `lld` | Whole programs; values are NaN-boxed 64-bit words. |
| **Native object** | `compileObject(module, { target })` | `.o` (ELF, Mach-O, COFF) | Any standard linker | Byte-identical for the same graph and triple. |
| **Native executable** | `buildProgram(entry, out, { target, noLibc })` | Executable | Runs directly | Programs match Node's output; see below. |
| **WasmGC** | `emitWasmGc`, `instantiateWasmGc` | `.wasm` using the GC proposal | V8 (Node), any WasmGC engine | The chosen WebAssembly path. Compared exactly with the TypeScript reference. |
| **Wasm, typed** | `emitWasm`, `instantiateWasm` | `.wasm` | Any engine | Numbers only; the binary is written directly. |
| **Wasm, linear memory** | `emitWasmBoxed` | `.wasm` (wasm32-wasi) | `clang`, `wasm-ld`, a WASI sysroot | Transitional; WasmGC is the chosen path ([DEC-DUC-WASM-MEMORY-001](decisions/DEC-DUC-WASM-MEMORY-001.md)). |
| **JVM** | `emitJvm`, `runJvm` | `.class` files (version 49) | Any JVM | Class files written directly. Compared exactly with the reference. |
| **Python** | `emitPython` | Source | CPython | Prototype. |
| **Go** | `emitGo` | Source | `go` | Prototype. |
| **Rust** | `emitRust` | Source | `rustc` | Prototype. |

Decided against: CIL and Python bytecode
([DEC-DUC-BYTECODE-TARGETS-001](decisions/DEC-DUC-BYTECODE-TARGETS-001.md)). There is no C source
target.

The Python, Go and Rust lowerings keep JavaScript's semantics for dynamic values through small
preludes; they do not all agree with the reference yet. `emitJvm`, `emitPython`, `emitGo` and
`emitRust` are exported from the package index; `runJvm` and `emitWasmBoxed` are not.

### Native targets

`NATIVE_TARGETS` in `packages/duc/src/native.ts`:

| Name | Triple |
|---|---|
| `x86_64-linux` (default) | `x86_64-unknown-linux-gnu` |
| `aarch64-linux` | `aarch64-unknown-linux-gnu` |
| `arm-linux` | `armv7-unknown-linux-gnueabihf` |
| `riscv64-linux` | `riscv64-unknown-linux-gnu` |
| `x86_64-macos`, `aarch64-macos` | `x86_64-apple-macosx11.0.0`, `arm64-apple-macosx11.0.0` |
| `x86_64-windows`, `aarch64-windows` | `x86_64-pc-windows-msvc`, `aarch64-pc-windows-msvc` |

Any LLVM triple can be passed instead of a name. Objects are produced for all eight; programs have
been run and matched against Node on x86-64, AArch64, ARMv7 and RISC-V Linux.

## Building a native executable

```bash
yakcc build --native src/main.ts -o main
```

This lifts the entry module and every module it imports, links them, lowers them to LLVM IR,
compiles with `llc -O2`, and links with the runtime and a generated `main`. On a Linux target
the default links no C library (#2153): the runtime is its stored atoms over Linux's system calls,
and the executable is static. `process.argv` is the
arguments and `process.exitCode` the exit status (1 for an uncaught exception).

| Flag | Meaning |
|---|---|
| `--target <name\|triple>` | Cross-compile. Cross targets link with `lld`, statically. |
| `-o <path>` | Output path (default: the entry's base name) |
| `--libc` | Link the C library. On x86-64, AArch64 and RISC-V Linux the runtime is its stored atoms raised with glibc's headers; on ARMv7, clang's compile of `runtime/yk.c` |
| `--no-libc` | Linux targets: link no C library; the runtime uses system calls alone, and is shaved (below). The default on Linux |
| `--root <dir>` | The directory module ids are relative to (default: current directory) |

Executables are built for the four Linux targets; a macOS or Windows target is refused. Needs
`llc`, `clang`, `llvm-link`, `llvm-as` and `ld.lld` on the `PATH`; `opt` is used when present. LLVM's optimizations are run
without fast-math flags, so they change no result.

### The runtime

A native program links a runtime: value representation, a conservative non-moving mark-sweep
collector, strings, objects, regular expressions
([DEC-DUC-NATIVE-RUNTIME-001](decisions/DEC-DUC-NATIVE-RUNTIME-001.md),
[DEC-DUC-NATIVE-GC-001](decisions/DEC-DUC-NATIVE-GC-001.md)).

Its source, `packages/duc/runtime/yk.c`, is the main exception to "everything above the leaves is
an atom". It is frozen: its line count is a ceiling that only falls (`runtime-inventory.test.ts`),
and its functions are replaced by atoms shaved from V8, musl and Node's own sources (`native-leaves.ts`, `native-system.ts`, `native-statics.ts`, `native-runtime-atoms.ts`),
with [`duc/runtime-inventory-1516.md`](duc/runtime-inventory-1516.md) tracking what remains. With
`--no-libc`, `yk.c` itself is not compiled by clang, nor read: the build links its stored atoms
(`yk.c` raised by yakcc's C front end for each Linux target, committed as `atoms/runtime*.ts`),
which the freestanding lowering compiles (#2153), so no compiler but LLVM's back end is involved;
`YAKCC_SHAVED_RUNTIME=0` uses clang's compile of `runtime/yk.c` instead. That build is the
default on every Linux target (ship-gate steps `build-native`, `build-native-shaved`). With `--libc` on x86-64,
aarch64 and riscv64 Linux the build links the stored atoms raised with glibc's headers the same
way, its calls of the C library's variadic functions lowered as their `va_list` forms (#2153). The
end state is a native program that is atoms over the [system leaves](LEAVES.md#system-3), with
V8's own object model over the memory leaves
([DEC-DUC-V8-OBJECT-MODEL-001](decisions/DEC-DUC-V8-OBJECT-MODEL-001.md)).

The stored runtime is lowered freestanding (`emit-llvm-c.ts`): no runtime, no C library and no
compiler runtime linked, the system call being the system module's. Every function is
`"no-builtins"`, as clang's `-ffreestanding` makes it, so a unit's own `memcpy` is not turned into
a call to itself, and keeps its frame pointer, so an error's stack walks from the runtime out to the
program's frames. Addresses are carried as integers and a record returned by value is made in the
caller's frame, so the conservative collector sees every pointer. A variadic call's extra
arguments are passed as a list in the target's `va_list` layout (`VaModel`), and a call of the C
library's own variadic function is lowered as its `va_list` form (`snprintf` as `vsnprintf`). A
variadic definition has a C entry point on every target, so a C program calls the runtime's
`printf`; `vfprintf` and `vsnprintf` take a C caller's list on x86-64 and riscv64 only, because
aarch64's and 32-bit arm's `va_list` is a record passed by value (#2225).

The stored sets (`atoms/runtime*.ts`, written by `scripts/shave-runtime.ts`) are one 64-bit core
that x86-64, aarch64 and riscv64 raise alike, each target's own functions (its system calls'
numbers, its `va_list`) and file-scope assembly, 32-bit arm's set with 4-byte addresses, and the
set raised with glibc's headers for a build with the C library (`RUNTIME_RAISED_LIBC`), stored as
what differs from a set already stored. `atoms-runtime.test.ts` checks each is what raising
`yk.c` gives with the flags the build uses. Clang's compile of `yk.c` is still linked for a build
with the C library on 32-bit arm (whose `va_list` the lowering refuses), on macOS and Windows,
and with flags other than a stored set's. `scripts/runtime-coverage.ts` measures which stored
functions real programs call (#2150).

Against test262's built-ins (RegExp, Proxy, Date, BigInt, Reflect and Symbol; #2335), native
programs equal Node on 1,396 of 2,951 tests, are refused at build time on 667 and answer
differently on 888, grouped by cause in #2335. The 888 is not fixed in `yk.c`: it is the size of
shaving ECMAScript's built-ins from V8 (#1332). V8's own read-only heap setup is shaved and runs
natively (`atoms/v8-heap-setup.ts`); the runtime's strings are V8's (`SeqOneByteString`,
`SeqTwoByteString`, `ConsString`, with V8's maps and string hash), its BigInts V8's `BigInt`, and
an array is laid out as V8's `JSArray` over a `FixedArray`.

Typed specialization ([DEC-DUC-TYPED-NATIVE-001](decisions/DEC-DUC-TYPED-NATIVE-001.md)) lets the
backend use unboxed arithmetic where types are known, behind entry guards. The boxed lowering
stays the definition.

## Determinism

| Claim | Checked by |
|---|---|
| Same atom, same canonical graph, byte for byte | `canonical.test.ts` |
| Same graph and triple, byte-identical object file | `emit-llvm.test.ts`, `native-objects.test.ts` |
| Same graph, same wasm bytes | `emit-wasm-boxed.test.ts` |
| Lift, emit TypeScript, lift again gives the same identity | The conservation gate, on every atom shaved |
| Native programs equal Node's output | `emit-llvm-program.test.ts`, `emit-llvm-node.test.ts` |
| Shaved `Math` equals Node's bit for bit | `emit-llvm-shaved.test.ts`, `operations.test.ts` |
| WasmGC and JVM equal the TypeScript reference | `emit-wasm-gc.test.ts`, `emit-jvm.test.ts` (cases in `__fixtures__/bytecode-cases.ts`) |

Sources of nondeterminism in the program itself (`Math.random`, `Date.now`) are labeled in the
[base set](LEAVES.md#the-platform-base-set) and reported by `nondeterministicObservations`.

The largest end-to-end checks: `typescript.js` built natively produces output byte-equal to Node's
(opt in with `YAKCC_TS_NATIVE=1`; about 16 minutes), and `better-sqlite3` runs over a shaved
SQLite.

## Emitting from a root

- **One atom.** Every emitter takes one graph and emits it alone. Operation references are pulled
  in on demand (`atomFunction` in the native backend, `StackProgram.atom()` in the WasmGC and JVM
  backends).
- **A program from source.** `programRecord` follows imports from an entry file; `buildProgram`
  builds it.
- **A module from the registry, as TypeScript.** `yakcc compile <entry>` resolves an atom's
  composition from the registry and assembles one TypeScript module with a provenance manifest
  naming every atom used (`assemble`, `resolveComposition` in `@yakcc/compile`).

- **A registry root and its closure, to any backend.** `yakcc emit <root>… --target <t>` (#1651):

  ```
  yakcc emit <root>… --target ts|llvm|native|wasm-gc|jvm|python|go|rust [-o <dir>] [--registry <p>] [--emit obj] [--native-target <t>] [--export <name>]… [--signature <name>=<in>,<in>:<out>]… [--improved] [--slice-members] [--strict]
  ```

  With `--slice-members`, a class keeps only the members whose names the closure's reached code reads
  (DEC-EMIT-MEMBER-SLICE-001, `member-slice.ts`, #2128). It is off by default: on B10 it changes no
  task, and it stays opt-in until a recorded benchmark run shows one it moves. A points-to analysis over the closure leaves
  out a method, getter or setter only when no code outside such members reads its name, and no
  instance or prototype of its class may meet a computed read with an unknown key, reflection
  (`Object.getOwnPropertyNames`, `Reflect`, `__proto__`, …), code outside the closure, or a class it
  extends that is not in the closure. Names the platform calls by protocol (`toString`, `then`,
  `next`, …) are always kept. Anything it cannot show, and `eval` or `Function` anywhere, keeps
  every member, and so does an analysis past its fixed budget. `emit` prints what it left out, or
  why it kept everything.

  `--improved` (#1694) collects the closure with the stored improvements the default policy takes
  (fixes and attestations, `checked` or better) in place of what they improve, and prints each one
  taken. A function's graph replaces a function's; a module or a module's statement on either side
  is refused with the reason (`SubstitutionError`).

  A root is a graph root, a contract (spec hash), `<spec>:<root>` or a block id (what `yakcc query`
  prints; #1819), each in full or by a prefix
  that names one, or a root catalog id, `<pkg>/<file>#<name>`
  (`bcryptjs@2.4.3/dist/bcrypt.js#compareSync`, the package with or without its version), which
  also names the module the definition is in: one atom can be the same definition in several
  files (bcryptjs's `src/` and `dist/`), and a statement those files share is read from that one
  (#1958). A root named otherwise is in the one module the catalog has it exported from, if there
  is one. `collectClosure` (`@yakcc/compile`) follows the root's stored links
  (`duc_links`): each link names the contract its reference needs, and that contract's
  implementation is the first, in graph-root order, that is itself closed. The atoms come out
  each after the atoms it references, under the name it is referenced by; the root under its
  block's exported name, else the root catalog's name for its definition (`yakcc roots`), else
  its contract's name. A reference with no link, or a link to a
  contract with no implementation, is a hole: the command lists the holes and exits 2. Nothing is
  guessed.

  Several roots give exactly their union, as one library exporting each root.

  A package shave stores a module as one atom of its statements, which declare the module's names
  (#1290). Such a root exports the names it declares, or those `--export <name>` chooses, and its
  `module` and `exports` are its own. `yakcc shave <dir>` stores every module of the package this
  way too, with its module record in `duc_modules`, whose `requires` maps each relative `require`
  specifier to the package's module; a catalog root's module-level names (constants, values a
  `require` binds) link to its own module's atom (DEC-SHAVE-MODULE-ATOMS-001), and so do the file's
  atoms' (#1657). A UMD build (one call of a wrapper that, under CommonJS, sets
  `module.exports = factory()`, rollup's that calls `factory(exports)`, or babel's that calls
  `factory(exports, module)`) is stored, and its roots named, as the
  module CommonJS runs: the factory's statements, a final `return x` as `module.exports = x`, and
  the factory's parameters bound to `exports` and `module`, the wrapper blanked
  so each offset is the file's. The factory is the wrapper's one function argument (the others the
  module's `this` or literals, as slugify's `('slugify', this, function () { … })`), and a use of it
  in a branch no CommonJS module takes (the rejected side of `typeof exports === 'object' && typeof
  module !== 'undefined'` and the like) does not count. A factory that reads its own `this` or
  `arguments` or returns elsewhere, a wrapper that hands it anything but `exports` and `module` in
  that order, a parameter the wrapper passes nothing, or a second call
  where CommonJS runs (slugify's `module.exports['default'] = factory()`), is stored as written
  (#1832, #2348). A file that is one immediately called function of no parameters (hi-base32's
  `(function () { … })()`, lodash's `(function () { … }.call(this))`) is stored, and its roots named, as the function's statements,
  the wrapper blanked so each offset is the file's; one that reads its own `this`, `arguments` or
  `new.target`, returns, or declares `require`, `module`, `__filename` or `__dirname` (or `exports`
  where something names it before its declaration) is stored as written (#2128, `NAMES_VERSION` 8).
  One whose parameters receive arguments (ipaddr.js's `(function (root) { … }(this))`, utf8's
  `(…(typeof exports === 'undefined' ? this.utf8 = {} : exports))`) is the same, after a
  `var <parameter> = <argument>;` for each, a module-level `this` in an argument read as `exports`
  (what it is under CommonJS) and the body's `'use strict'` kept first; the declarations share the
  file's first line, so each line is the file's and root names map offsets back to it. An argument
  holding a function or reading `arguments`, more arguments than parameters, or a parameter that is
  not a plain name is refused (#2348, `NAMES_VERSION` 9). The revealing-module pattern
  (fnv-plus's `var X = (function () { …; return { … }; })();` followed only by `module.exports =
  X`, bare or under a test every CommonJS module passes) is the function's statements too, its final
  `return` written in place as `module.exports =` and the export statements blanked. It is refused
  where the function takes parameters or arguments, returns elsewhere, reads its own `this`,
  `arguments` or `new.target`, declares a name CommonJS's wrapper gives or `X`, reads `X`, makes a
  function in the returned expression, or where what follows reads its names (#2348, `NAMES_VERSION`
  12). An export under a test every CommonJS module passes (ipaddr.js's `if (typeof module !==
  'undefined' && module.exports) { module.exports = ipaddr; } else { root.ipaddr = ipaddr; }`) is
  the module's export, its other branch never run, where that branch only assigns the module's
  exports (#2348, `NAMES_VERSION` 12). A function member of an object literal the module exports (`module.exports = { add: function add(a, b) {…} }`, `var api = {…}; module.exports = api`, `export default {…}`) is a root named by its key, lifted as `const add = …`; a method is lifted as the arrow it equals, since neither is a constructor nor has a `prototype`. A member that reads `this`, `super`, `new.target` or (a method) `arguments`, a generator method, a function whose own name is not its key, and a key the module writes again are not taken from the literal (#2348, `NAMES_VERSION` 15). A sequence of export assignments in one statement (a minifier's `exports.a = f, exports.b = function (…) {…}`) exports each, as separate statements would (#2348, `NAMES_VERSION` 16). A function bound and exported in one chain (`var extractVersion = module.exports.version = function (…) {…}`) is a root by its binding, exported as each name of the chain, and a definition another module of the package exports under another name (semver's `simplifyRange: require('./ranges/simplify')`) records that name in `exportedAs` (#2348, `NAMES_VERSION` 19). An export of a binding that only renames a function of the module (`var bufferCrc32 = crc32`), or that Rollup's interop helper gives it (`getDefaultExportFromCjs(bufferCrc32)`), is an export of that function, and so are the functions set on it (`crc32.signed = function …`) (#2348, `NAMES_VERSION` 20). An ES module's import of a binding is live (a reference, not a copy) only where the module itself assigns that binding: an assignment counts when its name resolves to the module's own top-level binding, not to a function's local or parameter of the same spelling, as a minified bundle reuses short names (confbox's `detect-indent`, whose exported `c` a later function shadows) (#2348, `NAMES_VERSION` 21). An exported root of a JavaScript file is shaved with the types its package declares (a `.d.ts` beside the file, one the package's `exports` map or `types` pairs with it, or `@types/<name>` installed beside the package): its source is given the declared parameter and return types before its contract and graph are derived, so the contract states `pad(s: string, n: number): string`, and a parameter declared a primitive lifts as one. A declaration with type parameters, a parameter declared `any`, or parameters that do not correspond one to one leave the root as written (DEC-SHAVE-DECLARED-TYPES-001, `NAMES_VERSION` 17). A function a bundler put in a chunk no declaration pairs with (`dist/canonical-CV9twNO3.cjs`) is declared by the declared entry that re-exports it by name (`exports.stripPlusTag = require_canonical.stripPlusTag`, or an `import { s as stripPlusTag }` it exports) (#1667, `NAMES_VERSION` 26). A declaration with overloads is typed as its implementation is: each parameter the union of what the overloads take at its position, optional where an overload is without it, and the return the union of theirs (react-native-uuid's `v6ToV1(uuid: string | ArrayLike<number>): string | Uint8Array`), so a direct return of either needs no `any` join, and its contract records the overloads, in order (`overloads`), for the emit to write above the implementation; overloads that differ in a rest parameter leave it as written (#2348, `NAMES_VERSION` 22). The module statement that binds such a root to a function (`const toHex = (num) => …`, `exports.parse = function (…) {…}`, which an emit reads the root from when it roots it through its module, #2128) is lifted with the same declared types, so the root is written with its declared surface, not `(num: any)`, and a parameter with a default keeps it, typed (`offset: number = 0`); a function declaration is not, as its root is written as itself, and where the typed text does not lift, the statement keeps its own (#1667, `NAMES_VERSION` 24). A type the package declares (an interface, an alias) is written as its structure (`state: IWallTime` becomes `state: { year: number; month: number; … }`), so the contract names only TypeScript's own types; a class, an enum, a type that refers to itself or a generic function member keeps its name (`NAMES_VERSION` 18). Each root's contract also carries the source's names for its values (`names`: its parameters, declared locals, loop variables, closure values), keyed by the emitter's name for each in the stored graph, so every registry holding the contract can write the same names (DEC-CONTRACT-SOURCE-NAMES-001). A root assigned to a property (`bcrypt.compareSync = function …`) is lifted as
  the binding of its value, `const compareSync = function …`, unless it reads its own `this`.
  TypeScript's inline helper (`var __importDefault = (this && this.__importDefault) || function …`,
  and `__awaiter`, `__generator`, `__assign`) is a root by its name, lifted as `var __importDefault
  = function …`, where nothing before it in the module may have written its exports, so `this.__x`
  is certainly undefined. This holds for CommonJS's fresh `exports` (a name of `Object.prototype` is
  refused) and for an ES module's undefined `this`. A helper whose right side is not a function
  (`__extends`' immediately called function) stays unnamed (#2348, `NAMES_VERSION` 11).
  `collectClosure`
  reads the records (#1651): each `require` a module atom makes resolves, through its record, to
  the module the record names, which joins the closure as a module of its own. TypeScript emits each
  as a function run once at its first `require` (CommonJS's cache), its statements in it, with one
  `require` shared by every module and a getter only for a name read from outside it (#1958); a
  module's own top-level `var exports` or `var module` is the wrapper's binding, as in Node, so
  `var exports = module.exports = f` writes its exports (#2128, ship gate `emit-var-exports`); a
  module declaring `require` is refused (`let` or `const` of `module` or `exports` is a syntax error
  in Node, so no package has one). A function root whose module (the one the root catalog names it
  the definition in) is stored whole and sets members on it where it runs (`merge.clone = function …`)
  is read from that module, as a function that links to its module is, so it has the members its
  package gives it (#2396), whether its module holds it in a cell or, never rebinding it, sets them
  on the function directly (buffer-crc32's `crc32.signed = function …`, fnv1a's `hash.BASE = …`,
  #2348). A function root emitted as itself is exported once, though the module it reads from also
  declares its name. A root that is the same definition in several modules stored as their statements (a package's
  CommonJS and ES builds) is read from the module the root catalog names it in, so what is emitted
  does not depend on what else the catalog holds (#2348). An atom shaved from sloppy-mode source (CommonJS with no `"use strict"`, read as CommonJS runs it, a wrapper unwrapped) that does something whose meaning differs by mode is refused, naming why, since every emit is strict (#2348, the steward's (a) on #1667, ship gate `emit-sloppy-refused`). Mode-sensitive means it does one of these:
  - writes or deletes a member of a value that may be a primitive or frozen. An object the code itself made does not count: a literal, `new` of a built-in, a class, `Object.create(null)` or of a literal, `Array(…)`, an array's `fill(…)`, either arm of a `?:` that makes one, the module's `exports`, a function's own members but `name` and `length`, or the global object's but `undefined`, `NaN` and `Infinity`. Except where the member may have a getter and no setter, or be read-only, which sloppy mode ignores as well: a literal's or a class's getter with no setter, a class's `name`, `length` and `prototype`, `Map`'s and `Set`'s `size`, a typed array's `length`, `byteLength`, `byteOffset`, `buffer` and `BYTES_PER_ELEMENT`, a RegExp's flags and `source`. Where such members exist, a computed key counts only when its value is certainly a number (a numeric literal, arithmetic, or a name every start and write of which is one, such as a loop's counter). `new` of anything else may make such a member, so it counts as not made (#2348). A binding to such an object counts only where it is never rebound and never frozen by the module: where the module's source names `freeze`, `seal` or `preventExtensions`, it counts only if its value never leaves the code's own member reads and writes (passed to a function, aliased, stored, thrown or spread, it may be frozen, and the write is refused; returned, alone or inside what is returned, it leaves after the call's own writes, unless a function inside keeps it) (#2348, the steward's 13:45 ruling);
  - reads `this` in a non-arrow function;
  - reads `arguments` and writes a parameter;
  - reads `arguments.callee` or `.caller`;
  - assigns a name it does not declare;
  - declares a function in a block.
  Class code and a function with its own `"use strict"` are strict. The shave marks such an atom (`duc_sloppy`, REGISTRY.md). On the starter pack's packages, 19 of 793 roots are refused this way. A conditional's arm that reads a name the host may not define (`window`, `self`) reads it only on its own side, as core-js's `_global.js` does (#2128, ship gate `emit-arm-free-global`). So is an atom or module that reads `__dirname` or `__filename` (#2128, ship gate
  `emit-refuses-dirname`): those are the source file's directory and path, which the emitted module
  is not (eslint-plugin-jest lists its rules directory at load). A module stored as its top-level statements (`YAKCC_SPLIT_MODULES=1`, #1958) is
  sliced: the closure keeps, of each such module it reaches, every statement with an effect
  (`effect: "some"`), the statements binding a name something kept reads (a root, a statement, an
  atom outside the module, an import), a write (`writes`) to an object it keeps, and its writes to
  `module.exports` when its exports are read (a `require` of it, or an import of a CommonJS
  module). An ES module keeps a binding it exports only when an import reads it (#2128): an import
  through a package's entry (`import { x } from "pkg"`, where the entry is `export * from …` lines)
  keeps the statement binding `x` and what it reaches, while every other module the entry requests
  runs and keeps only its statements with an effect; a namespace import keeps every export, and a
  module kept whole keeps what each of its imports reads. A default import of a CommonJS module reads
  the keys its uses read by constant keys, as a `require` binding does (below). Where every read of a module's exports is a
  member read by a constant key (`(0, m.unsafeStringify)(x)`, `m.default`, through the module's
  binding of its `require`), only the writes of those keys are kept (`exports.k = …`,
  `Object.defineProperty(exports, "k", …)`), with any write whose key is not known
  (`module.exports = …`) (#2128, ship gate `emit-exports-by-key`). A statement reading the module's
  own `exports.k` (`module.exports = exports.default`, or a function's `exports.pattern`, in a
  function of its own too: a function's captures are read as its uses inside read them) keeps the
  writes of `k` and no others (#2348); its own writes by a constant key read nothing. A statement
  that writes several keys (`exports.a = exports.b = void 0;`) keeps only the writes of keys read,
  where each write it drops is of a literal, a function or a value a kept write also writes; a
  value the statement's own expression makes (`exports.lineDiff = new LineDiff();`, read by
  nothing) is still made, as a statement of its own, and only its write goes
  (`sliceExportWrites`, #2348). A `require` of a module whose every statement writes only its
  own exports by constant keys, with literals, object and array literals, regular expressions of
  literals and functions (TypeScript's `constants.js`), runs nothing a module that reads none of
  them can see. It is kept only where its exports are read (`writesOnlyOwnExports`, #2348). Where the record
  names the binding the exports are (`exportsAlias`, Babel's `var o = { … }; exports.default = o;
  module.exports = exports.default`) and that statement has no effect, it is kept with only the
  keys read off the exports (ship gate `emit-babel-entry`). A re-export TypeScript and Babel
  write as a getter (`Object.defineProperty(exports, "k", { enumerable: true, get: function () { … } })`)
  is such a write, with no effect: the getter is defined, not run. Every read of the exports after
  one may run it, so those are effects. Any other use reads them all:
  a method call (`m.f(x)` passes `m` as `this`), unless what the exports give under `f` is a
  function whose own graph never reads `this`, found through `require` (jsonwebtoken's
  `jwt.decode(t)`, #2128), or through a Babel entry's object, its interop helper (known by its graph)
  and the module's `exports.k = f` (validator's `validator.isEmail(s)`), the object passed or stored, a computed key, a
  binding reassigned, a closure capturing it. A `require` in a kept statement runs its
  module, and a statement that only requires a module (`var a = require("./b")`, nothing reading
  `a`) is kept when that module may do something as it runs (a statement with an effect in it, or
  in a module it runs in turn, or a module stored whole): its load-time effects are the program's
  (#2209). Which load-time statements have no effect is the shave's (`root-graphs.ts`): Babel's
  `_interopRequireDefault` on a module whose exports can have no accessor, `new Set` and
  `Object.keys` on literals, and `var o = exports.o = <pure>`, the four rules a held-out census
  kept. On 20 npm packages B10 does not use, they make 88 of 778 required modules droppable, against
  53 without (`bench/load-purity-census`, #2128). The module is one atom of the statements it keeps, in its order (`parts`): TypeScript
  writes them in its loader, a function statement as its declaration; native gives them to the
  module as a program's statements. A name a kept statement reads that no statement of the module
  binds is a hole, and two kept statements binding one name are refused. A root that a split module's statement binds (`let nanoid = (…) => …`) is read from its module, since its function may read and assign the other statements' bindings (nanoid's `fillPool` assigning `pool`, #2128). One statement can be several modules' (bcryptjs's `var bcrypt = {}` is in three of its files, one atom): an atom reading it reads the one in its own module by the root catalog (a specialized root's module is its general root's, #2022), else in a module the closure has, and an ambiguous one is refused. An atom outside the module reading a name a `require` binds there reads what the required module gives (its member keys, or all of it), as a statement of the module would. A root that is a module's anonymous export (`module.exports = function …`) is exported under the catalog's name as the module's exports, and a link to one reads them. Native as a module with its own
  globals and an init. A definition whose own module binds it (a function, or a class lifted as
  statements, linked to a recorded module that declares its name) is read from that module, so it
  sees the module's `require`d values. So is such a root (ajv's `Ajv2020`, a class lifted as
  statements): it is exported once, under its own name, read from its module. An atom defined outside a module of its own that reads the module's names (#1832:
  `bcrypt.compareSync = function …` reads `bcrypt`, which only the module's statements bind) reads
  each from the module where it reads it: TypeScript as `module_x().b["bcrypt"]`, native through the
  module's global, after running its init. A name linked to a module of its own that does not
  declare it reads that module's `module.exports`. A module whose export is anonymous
  (`module.exports = function (x) { … }`, ms's shape) is a module of its own too: a link to it reads
  its `module.exports`, and as a root it is exported under the root's name. A loader's own names
  begin `__yk_`; a module that declares such a name is refused. Refused, not guessed: a name the module holds in
  a cell (a function of the module assigns it, so the value the module gives is stale), an atom
  that assigns such a name, and a backend with no modules of their own (wasm-gc, jvm, python, go,
  rust). A `require` with a computed specifier, one the record does not
  map, or one to a module not stored is a hole. An ESM module's record lists its imports, exports and
  `export *` modules (#1882), and a file's atoms link an imported name to their own module's atom; a
  receiver runs the imported modules first and reads each import through the exporting module's
  exports. Emit reads them too (#1882): an ES module runs the modules it requests first, in its
  order, then binds each import to what its exporter exports (a binding, a re-export's, a namespace,
  or a CommonJS module's `module.exports`), resolved through the records; an ES root exports what its
  record says. An import is read once its module has run, which is exact because the shave leaves an
  import of a binding that changes after that out. The record's `requests` lists every module the
  module requests, side-effect imports (`import "./x.js"`) and re-exports included, in the order
  they run. A TypeScript module's import that its compiler drops (`import type`, or one no value
  reads) is in neither, and does not run; the record's `importElision` says which and on what basis. Refused, not guessed: an import cycle; in a record without `requests` (one the shave
  could not resolve every request of, or made before it listed them), a module that imports and
  re-exports from different modules, or re-exports by name and by `export *` from different modules
  (such a record does not keep how those interleave); a named import two `export *` modules give
  differently. TypeScript writes the modules without a loader where nothing can tell (#2124, ship gate `emit-ts-one-scope`):
  each module is a block of one scope, placed where its first `require` (or import) runs it, with
  `module` and `exports` of its own and a getter only for a name reassigned after it is exported. A
  module that only a function reads runs inside a function of its own, once, at the first read, with
  the modules only it requires. Loaders are kept, refused-not-guessed, when a `require` may run later
  or more than once, when a block would hide a name another reads, or when a module some other
  module also runs is placed inside such a function. Exports as bindings (R,
  DEC-EMIT-EXPORTS-AS-BINDINGS-001) first rewrites, graph to graph, a closure whose modules use
  `exports` only by constant keys (and whose requirers bind `const x = require(..)` and read it only
  so): each key read becomes a binding, its own name or the module's name it is written from,
  declared without a value where the module starts; TypeScript's `__esModule` header goes where
  nothing reads it; a member called as a method must be a function reading no `this`; a requires
  cycle refuses. A module that no module of the closure requires may write `module.exports = v` (an esbuild
  bundle's `__toCommonJS`): the write goes and `v` is still made; any other use of `module` refuses. TypeScript's module helpers are exceptions recognised by graph identity, never by
  name (`packages/duc/src/typescript-helpers.ts`, the steward's ruling of 15:40 UTC 12-23): a
  helper's statement may read `this.<helper>` as TypeScript writes it, where nothing writes that
  key, and is written as its value alone; `const x = __importDefault(require(..))` and
  `__importStar(..)` become `const x = require(..)` only where the required module, in the closure,
  sets `__esModule` by its header before its other statements and nothing else writes it;
  `__importDefault`'s statement then goes, and `__importStar`'s stays. Each rewritten part's text
  lifts to R's graph, or R refuses and the closure is written as before. Where it can, a module is written flat
  (#2348): its statements are the file's own, where its block would have run, with no module
  object, no `module` or `exports`, and a name it gives out read by that name; an ES module's
  imports are reads by name (`const t3 = triple;`). The blocks are kept, refused-not-guessed, when
  any module of the closure reads its CommonJS `module`, `exports` or `require` (TypeScript's
  CommonJS output does) other than as exports as bindings allow, runs only when a function first reads it (unless running it only makes
  its own values: literals, array and object literals, a negated literal, its own names, functions
  and `new RegExp` of literal strings that compile; such a module runs where the file starts, since
  nothing can tell it ran earlier), holds a name in a cell (one a
  function writes after it is exported), or declares a name another module or atom of the file
  declares or reads free. The flat text lifts to the same graph. A root its module declares is written with its contract's parameter names and types, as it is when emitted on its own (#2348), a parameter the contract has optional and with no default as `x?: T`; names do not feed the graph. The source's names for its other values, its inner functions' parameters and locals included, are written where the closure gives them (`names` on an atom or a module's statement, its contract's `names`, keyed by the emitter's own names): each only where it is a plain identifier, not reserved, no name the function reads free, the file declares or a function is named, not another value's in the same function, and not another value's in a function around it that the inner function (or one inside that) reads, since a function reads another's value only by a capture, which is written by the enclosing variable's name; elsewhere the emitter's `$` name is kept. A capture's own name in the contract is the variable's and names nothing of its own; a parameter the signature does not name (a module statement's function, which has no signature of its own) is written by its value's name (#2348). A parameter's default that is a literal, `{}` or an array of literals, and that nothing but the parameter's own select reads, is written as the parameter's (`options = {}`), and the select as the parameter; a default that must run only when the argument is undefined (a call) is written as the select, `= undefined` on the parameter (#2348). A function (not an arrow) that does not read itself, whose name another value or a parameter there holds, names itself, `const $v3 = function path(..)`, and the contract's names do not keep its name from that value (its own value is the binding it names, and a name the file declares is still written by the declaration): path-to-regexp's `compile(path)` returns `function path(..)`, and its parameter keeps `path` (#2348). A function that ends `let r = A; if (c) {} else { …; r = B; } return r;`, with `A` a literal or a name nothing assigns, is written `if (c) { return A; } …; return B;`, and one that returns no value and ends `if (c) {} else { … }` is written `if (c) { return; } …`: the `if (!c)` an empty arm stands for is another graph, an early return is the same one (#2348). Any other branch whose then-arm is empty, `if (c) {} else { … }`, is written on `!c` with the arms swapped, `if (!c) { … }` (`!(c)` for an expression that is not a name, member, call or negation), never as the inverse comparison: rewrite N ([DEC-EMIT-NEGATED-BRANCH-001](decisions/DEC-EMIT-NEGATED-BRANCH-001.md)), whose round trip is lift(emitted) with N undone (`undoNegatedBranches`) = the stored graph, checked for each function and the whole text; a branch where it does not hold is written the old way. An array destructuring, which the lifter reads as the iteration protocol (`const it = E[Symbol.iterator](); const next = it.next; …` for each element, then `it.return` where the iterator is not done), is written as itself, `const [a, b] = E;` (`let` where an element is written after; a step that binds nothing a hole, `[, b]`; a rest element where the protocol's loop pushes to an array made before it), where the function and the whole text, lifted again, give the same graph; a declaration only the protocol read goes with it, and a destructuring with a default stays the protocol, which the lift reads apart (#2348). So is an arm that throws: `let r = A; if (c) { …; throw e; } else { …; r = B; } return r;` is written `if (c) { …; throw e; } …; return B;`. A loop body that ends with an if whose arm is empty is written with a jump: `if (c) continue;` where each name the pass carries keeps its value on that path (a join that starts from it, set last in the other arm, or a value from before the if, written ahead of the jump), and `if (c) break;` where the lifter carried the break as a flag (`while (!d)`, `const d2 = c ? true : d;`, `d = d2;`), the header then `for (;;)`, or `while (x)` for `while (!d && x)`. A statement after the if that reads nothing the arm makes is written ahead of the jump only where the function lifts again to the same graph: whether the lifter orders it against the arm's operations depends on what it knows of their types (#2348). A contract's type is written as its text writes it, with its optional members, `readonly` and literal types; a name the file does not declare, `{}`, `any` and a `typeof` or import type are written `unknown`, the contract's `integer` and `float` `number`, and a parameter with a default admits `undefined`. A statement that binds a name to a function (`let X; { X = ({ "X": (a) => … })["X"]; }`) is written as that binding, `const X = (a) => …;` (`let` where another statement writes it), with the root's names and types where it is one; the rewrite is kept only where it lifts to the graph the statement as emitted does. A statement that binds a name to any other value (`let X; { const $v1 = E; X = $v1; }`) is written `const X = E;` (`let` where another statement writes it) or, where the lift reads that declaration apart from the cell the block set (a function in the file reads the value), `let X; X = E;`, each only where the whole text, lifted again, gives the same graph (#2348). `new RegExp` of literal strings that compile to the same source is written as a regular expression literal, also where a loop or a function inside reads `RegExp` from the function around it (#2348). A call with no `this`, `(0, m.f)(x)`, is written `m.f` bound to a const and called through it where the const is called once and nothing else reads it (the lift marks such a call so, and the text lifts to the same graph); read any other way, it keeps `(0, …)` (#2348). A lifted `try` is written there as a `try`
  statement, not as closures passed to `__yakccTry` (the default `emitTypeScript` keeps the
  round-trip form). The emitter writes each block's completion to the statement's result (`let
  r$; try { …; r$ = [1, x]; } catch { r$ = [1, y]; }`), which lifts to a cell, not to the try
  primitive's call; `yakcc emit` writes it back with the returns it was lifted from (`try { return
  x; } catch { return y; }`, `tryReturns`) where the function then lifts to its stored graph and did
  not before (#2348). **The written file is checked against the stored graph** (#2348, the steward
  12-25 06:45 and 07:40): `yakcc emit --target ts` lifts each function of the closure from the
  bytes it is about to write, with the names it wrote, and compares the result with the function's
  stored graph (`liftBack`): the function is lifted alone, a module binding a function of the file
  assigns bound as a cell and one only the file's start assigns read as a constant (as the shave
  read it), its parameters as the stored graph has them, the contract's types applied as the shave
  applied them (`byMeaning`), and rewrite N undone on both sides; where R was taken the stored graph
  is R's. A graph stored as lifted, without its contract's types applied (`yakcc emit-atom`, a
  registry from before the shave applied them), is compared with the text lifted the same way. A function whose readable rewrites drifted from its stored graph is written whole as the
  emitter wrote it (`undoDrift`). Each readable rewrite's own check compares the text with the text
  before it; this one compares it with the registry. On the 93 pinned roots every function lifts
  back, at about 26 ms an emit. The module's statements are checked as a whole
  (`statementsLiftBack`): the written text, each stored function written with no parameters and an empty body (each is
  checked on its own) and its types erased by TypeScript's transpiler (`--strict`'s annotations are types only), lifted as one atom, gives the graph the emitter's text so read gives. A function the emitter writes inside a module's loader function (a module not written flat) is found where it is declared there, the one declaration of its name. The
  emitter writes those statements from the stored ones; this check shows the readable rewrites
  change none of them. Read as one atom, a module binding another statement writes is a cell, which
  is stricter than the shave, which lifts each module statement alone. So where that reading
  differs, the statements are read as the shave read them: each one alone (a module's block read as
  its own statements), what it reads of another statement a free name. The statements both texts
  write alike are the same. Each run between them is compared one statement against a group of the
  emitter's next to each other (a statement the readable text wrote from the emitter's
  temporaries), or else as one atom. Left out of the emitter's side are a temporary it declares
  that the readable text wrote into its one use and that no binding outside the run reads (by
  TypeScript's binder), and a `const x = y;` copy nothing reads. Either reading is the lifter's
  exact one, so the same graph under either is the same behaviour. Where neither agrees, the
  statements are written as the emitter wrote them, with each stored function, and then each other
  function a statement binds, taken from the readable text where the check still passes
  (`keepStatements`). On the 93 pinned roots none is: two differ read as one atom
  (glob-to-regex's `expandBraces` and magic-bytes's `filetypename`) and agree statement by
  statement. Each of their four functions that the one-atom reading flagged lifts alone, N undone,
  to the emitter's graph; one of them (`expandInto`) differs alone only by the `if (!c)` the
  emitter writes, which N undoes. That is about 130 ms more an emit, and about 2 s more on those two (2,000-line files read statement by statement). The
  emitter's own writing of a module's statements (the CommonJS form, `exports` written as bindings) is
  shown part by part only where R is taken (68 of the 93 pinned roots; 14 have no module, so their
  files hold only stored functions, each lifted back; for the other 11 the emitter's statements are
  not checked against the stored parts). A mismatch is a refused emit, naming the function or the
  statement, and nothing is written; admission, `build-seed.mjs --check-locks` and the gate's
  `starter-pack-emit` emit through `yakcc emit`, so each runs the check. The function is read as the
  shave stored it, the emitter's links read back as the names they link: a name it imports, read
  free on both sides; a module's binding the emitter reads through the module's object
  (`__yk_run_M().b["self"]`) as that name, free, where the stored graph links that name to that
  module, as the shave read the module's `var self` and not as the platform's; the module's object read whole (`M.exports`, what a `require` binding reads)
  as the one name the stored graph links to that module, or the name the closure's record gives it
  (an ES module's import, an atom's `reads`). It is read first with the names the file assigns as
  cells, then alone: a name it assigns is a `binding`, as the shave lifted it, and a name only other
  code assigns is free (Babel's `_typeof`, which reassigns itself), whose reads the stored graph
  does not order against calls, as the readable rewrites' own checks do. An operation ordered after
  a literal is read as ordered after nothing, on both sides (a specialized graph keeps the `true`
  its decided condition became as the token). A `try` whose block completes through an `if`'s
  join (`if (c) throw …; return v;`), and one in a method, arrow or getter, is written with its
  returns. Each of these readings has a counterexample in `emit-lift-back.test.ts`, a text that
  really differs and is refused: another name or another module, one member of a module's object,
  a module the closure does not record, another import, a write of a `binding` changed or dropped,
  an operation ordered after a call, a record that is not a return's. Wired so, it refused 0 of the 93 pinned roots and 0 of the gate's emits (it had refused
  21: an ES entry, an IIFE module, a specialized atom, a module's `self`, a `require` binding). A module of one function that imports is
  still a hole. zod 3.25.76's `v3/index.js`, shaved into an empty registry and emitted to TypeScript
  (10 modules), exports the same 109 names as Node's import of it and gives the same results on
  parses, issues, unions, coercion and its `z` namespace; emitted natively, its object initializes
  every module and `z.string().min(2).safeParse` gives Node's results and error messages. Semver's `compare`, emitted from its catalog root,
  matches the original on every pair of a set of versions, in TypeScript and natively. `--signature <name>=<in>,<in>:<out>` gives an export's types
  where its contract does not (WasmGC and JVM need them).

  ```
  yakcc emit <module-root> --target native --export compareIdentifiers --export rcompareIdentifiers
  ```

  The round trip is tested end to end (`emit-roundtrip.test.ts`): semver's `internal/identifiers.js`
  is shaved into a registry, its two exports emitted from the stored root to TypeScript and to a
  native object called from C, and each gives what the original module gives on every pair of a
  set of identifiers.

  The closure goes to one backend (`GraphBackend`, `{ target, lower(closure) }`, `emitClosure` in
  `@yakcc/duc`):

  | Target | Writes |
  |---|---|
  | `ts` | One module: each atom a function under its name, the roots exported. |
  | `llvm` | The closure as one module's LLVM text, and the symbol that initializes it and returns its exports. |
  | `native` | One relocatable object: the closure compiled by `llc` and the runtime (on x86-64, AArch64 and RISC-V Linux its stored atoms, lowered by LLVM; elsewhere clang's compile of `yk.c`), linked by `ld -r`. With `--emit obj`, the two objects, for the caller to link. A C caller gets the exports from the symbol and calls them (`yk_call_method`). |
  | `python`, `go`, `rust` | The prelude, then each atom under its name (`Atom_<name>` in Go and Rust, with each reference's `Ref_<name>` bound to it). A module's statements are refused for now (#1313). |
  | `wasm-gc`, `jvm` | Each root as one function exporting `f` (`<root>.wasm`, `<root>/*.class`), typed by its contract, with the atoms it reaches declared inside it (as their TypeScript, lifted again: the round trip is exact). A construct outside their base set is refused by name: semver's regular expressions are (#1312). |

  A backend is a pure function of its closure: the same roots and target give the same bytes.

## The compile path

`@yakcc/compile` assembles a TypeScript module from the registry (`assemble`), with provenance,
writing each atom from its stored graph where it has one (`withGraphSources`). `yakcc compile`,
`yakcc build` and MCP `yakcc_compile` use it; `yakcc compile --target` with any target but `ts`
runs `yakcc emit`.

## Interfaces

| Need | Use | Package |
|---|---|---|
| Graph to TypeScript | `emitTypeScript` | `@yakcc/duc` |
| A registry root's closure | `collectClosure`, `resolveGraphRoot` | `@yakcc/compile` |
| A closure to a backend | `emitClosure`, `CLOSURE_BACKENDS` | `@yakcc/duc` |
| Graph to LLVM IR | `emitLlvm`, `emitLlvmBoxed`, `emitNativeModules` | `@yakcc/duc` |
| IR to object | `compileObject`, `NATIVE_TARGETS` | `@yakcc/duc` |
| Runtime object | `compileRuntime` | `@yakcc/duc` |
| Source program to executable | `buildProgram`, `programRecord` | `@yakcc/duc` |
| Graph to WebAssembly | `emitWasmGc`, `instantiateWasmGc`, `emitWasm`, `instantiateWasm` | `@yakcc/duc` |
| Registry to TypeScript module | `assemble`, `resolveComposition`, `buildManifest` | `@yakcc/compile` |
| Command line | `yakcc emit`, `yakcc build --native`, `yakcc compile`, `yakcc build` | `@yakcc/cli` |
