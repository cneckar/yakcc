# Shaving

**Shaving** takes source code apart into atoms, records how the atoms refer to each other, and
stores the result so it can be found and reused. This is the first of the four parts in the
[README](../README.md).

Related: [ATOMS.md](ATOMS.md) for what is produced, [GRAPH.md](GRAPH.md) for the graph each atom
lifts to, [REGISTRY.md](REGISTRY.md) for where it goes.

## What you get from shaving a project

For every source file:

- the **atoms** in it that are new, each stored with a contract, an implementation, evidence and a
  graph;
- **pointers** to atoms the registry already had, so repeated code is stored once;
- the **links** between atoms, which make the project a graph;
- a record of what was refused, each with the gate's reason, and of what is not shaved yet
  (**foreign** dependencies), so the gap is visible and countable.

The roots of that graph worth cataloging are the project's exports and entry points: the atoms
whose closure is a useful standalone component. A default export with no name of its own (`export
default function`, `module.exports = function`, Babel's `exports.default = function`) is named
after its file, and so is Babel's `exports.default = { … }` when the object is plain data (no
method, accessor, spread or computed key): a preset's `{ plugins: [...] }` is a value root. A package directory whose built entry exports no root is reported
with the reason, `no exported root in <entry>: …`: the entry exports nothing (it is used for what it
does as it loads), its top level is one wrapper call (a bundler's bootstrap or an IIFE), or what it
exports is no function or named value the shave names (#2128).

## The pipeline

`shave(sourcePath, registry, options)` in `@yakcc/shave` runs these stages for one file
(`universalize` runs them for one candidate):

| # | Stage | What it does | Where |
|---|---|---|---|
| 1 | **Intent** | Derives an intent card (behavior, inputs, outputs, conditions) for the candidate. The default strategy `static` reads the signature and doc comments and needs no network. The `llm` strategy asks a small model and caches the answer under `.yakcc/shave-cache/intent`. | `extractIntent` |
| 2 | **Decompose** | Walks the syntax tree top-down, applying the [atom test](ATOMS.md#where-an-atom-ends) until every leaf is an atom. | `decompose`, `isAtom` |
| 3 | **Slice** | Classifies each leaf as pointer, novel atom or foreign leaf. `shavePackage` also keeps code outside the strict subset as glue. | `slice` |
| 4 | **Evidence** | For each novel atom, gathers property tests: a sibling `<file>.props.ts` when it has them, otherwise tests made from the intent card's conditions. | `extractCorpus` |
| 5 | **Build** | Assembles the triplet: contract from the intent card, implementation, evidence manifest. | `buildTriplet` |
| 6 | **Conservation gate** | Lifts the atom to a graph and checks it is well formed and that the lift is faithful. Rejects by default. | `runDucConservationGate` |
| 7 | **Mutation gate** | Mutates the implementation and requires the property tests to kill at least 80% of mutants. | `runMutationTesting` in `@yakcc/variance` |
| 8 | **Link** | Links each free name or import that another atom of the shave declares to that atom's contract, before the atom is stored. | `planDeclarations`, `linkedGraphOf` |
| 9 | **Store** | Writes the block, keyed on its linked graph, and the graph to the registry, with the mutation-gate run. In a `global` project where `yakcc init` ran, the atom is sent to the commons, and its graph, module record and catalog follow when the registry closes; one not confirmed sent stays queued for `yakcc commons flush`. | `storeBlock`, `storeDucImplementation` |
| 10 | **L2** | For a contract that states conditions, asks the SMT verifier to decide them and keeps the verdict beside the block. | `verifyL2` in `@yakcc/verify-l2` |

`shavePackage` does this for a whole package, following imports inside it to build a connected
module forest.

A package directory's shave (`yakcc shave <dir>`) also records, for each module:
- its **module record**: its statement atoms, its imports, exports and `require`s, and the modules
  they resolve to ([REGISTRY.md](REGISTRY.md#storage));
- the **imports its compiler drops** for a TypeScript module (`import type`, or no value reads the
  names), which are neither recorded nor run;
- for each root, the **source's names** for its values and, for a JavaScript root, the **types its
  package's declaration file gives it**, in its contract ([ATOMS.md](ATOMS.md#the-contract-specyak));
- a **sloppy-mode mark** on an atom from CommonJS with no `"use strict"` that does something whose
  meaning differs by mode, which the emit refuses.

There is no license check in the pipeline. Shaving records behavior and re-expresses it as atoms;
contributed atom content is public domain under [LICENSE-ATOMS](../LICENSE-ATOMS).

### The gates

- **Conservation gate.** Environment variable `YAKCC_DUC_GATE=warn` downgrades it to a warning. See
  [DEC-DUC-GATE-REJECT-001](decisions/DEC-DUC-GATE-REJECT-001.md).
- **Mutation gate.** `YAKCC_SKIP_MUTATION_GATE=1` bypasses it. Use only for seeding in CI. Raised
  C, C++ and Rust atoms skip it: their evidence is the native original's vectors.

When several existing atoms match one piece of code, `@yakcc/variance` ranks them across five
weighted dimensions (security 0.35, behavior 0.25, error handling 0.20, performance 0.10,
interface 0.10) and the pointer goes to the best.

## Front ends

A front end turns one source language into a form the lifter reads. All of them refuse what they
cannot represent exactly.

### Into graphs (`@yakcc/duc`)

These are the front ends the project is building on. They produce graphs directly.

| Source | Entry points | How | Evidence today |
|---|---|---|---|
| **TypeScript, JavaScript** | `liftAtom` | Reads the syntax tree. | test262 round trip: 11,086 pass, 1,178 mismatch, 86 emit errors, 34 lift errors. Node's whole built-in library lifts with no opaque summaries. |
| **C, C++** | `shaveCUnit`, `raiseCFunction` | clang parses with its own preprocessor and type checker and dumps a typed AST; each function is raised mechanically with C's meaning on every value. | Shaves musl, zlib, SQLite, libuv, brotli, c-ares, llhttp, nghttp2; C++: ada, ICU, simdjson, simdutf, parts of libstdc++, V8's base, Node's own bindings. |
| **V8 built-ins** | `turbofanToCpp` | TurboFan graphs dumped from V8's `mksnapshot` are written as C++, then raised by the C front end. | Promise, Proxy, collections, BigInt, RegExp, constructors. |
| **Rust** (and any LLVM language) | `llvmToC` | The compiler's own LLVM IR is written as C, then raised by the C front end ([DEC-DUC-COMPILED-IR-001](decisions/DEC-DUC-COMPILED-IR-001.md)). | `core` and `std` fixtures compared against rustc's own output; rolldown raised whole. |
| **Python** | `pythonAst`, `raisePythonFunction` | Reads real Python through the `ast` module. | Sample of standard-library functions: 15 faithful, 15 differ, 8 refused. |

The C and V8 front ends are how the [leaves rule](LEAVES.md#everything-else-is-an-atom) is being
met: the language runtime itself is shaved from its real source.

There is no general Go front end and no WebAssembly front end yet. Go's compiler does not emit
LLVM IR, so its route is undecided.

`yakcc shave` takes each of these but the V8 one: a C or C++ file, a directory of them or a
`compile_commands.json`, a `.rs` file (compiled as a library crate of its own) or a Cargo crate, and
a `.py` file. Each raised function is stored as an atom, with the natively compiled original's
differential vectors as its evidence where it has them. See [ROADMAP.md](ROADMAP.md).
A raised function's behavior, which `yakcc query` searches, starts with its doc comment in the
source: the block or `//` comment directly above a C or C++ definition, or a Rust function's `///`
lines. Then come its name, its language and its signature. A function with no doc comment has only
those.
Each raised function's result is checked against its contract as a receiver checks it (`federation
mirror`'s types check), and one that does not fit is refused with that reason. A function that
calls one refused is refused too (`calls <name>, which is not stored`) rather than stored with a link
to an atom no registry holds. So the counts `yakcc shave` prints are the ones a receiver sees.

A Python function is stored whole, as a C function is, with its docstring as its doc comment. Each
helper the Python lowering adds (`__divmod` for `//` and `%`, `__idx` for a checked index, `__slice`
for a slice with a step) is an atom of its own, stored once, and the function's calls to it are
linked. A function whose helper is refused is refused too. Python atoms still go through the
mutation gate, which C, C++ and Rust atoms skip because they call the C runtime.

A raised C function whose body cannot reach its end (each path returns, jumps, stops or loops for
ever, as every block of `llvmToC`'s C does) ends in `throw new Error("unreachable");`. Gotos are
raised as a dispatch loop that the TypeScript can leave by its shape, and without the trap the
function's result would type as `T | undefined`, which a receiver's type check refuses. A call that
does not return (`abort()`, `exit`, `__builtin_unreachable()`) ends its path, and so does a `switch`
with a `default` whose cases all end so and that no `break` leaves. A C function
that can fall off its end has no trap: C allows that when the caller does not read the result.

### What the C and C++ front end raises

The front end for C, C++ and Rust is `raise()` in `@yakcc/duc`: a directory, a `compile_commands.json`, LLVM IR, a `.rs`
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
and does not keep; the streams stay the shared library's. `yakcc shave <path>` stores each raised function as an atom with its
calls linked, its calls into the C library to musl's atoms, which are stored with it
(DEC-CLI-SHAVE-RAISED-LIBC-001). A function that reproduces its vectors is stored at trust level `conforming`;
one that differs, or that calls a function not stored, is refused with the reason.
Shaving `packages/duc/vendor/zlib` stores all 101 of zlib's functions (44 with evidence;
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

A front end only raises; decomposition happens once, in shave
([DEC-POLYGLOT-DECOMPOSE-AT-SUBSTRATE-001](decisions/DEC-POLYGLOT-DECOMPOSE-AT-SUBSTRATE-001.md)).

## Running it

Shave one file into the project registry:

```bash
yakcc shave src/parse.ts
```

Shave without any network use (the embedding model from its cache, nothing sent):

```bash
YAKCC_AIRGAP=1 yakcc shave src/parse.ts --offline
```

Shave this repository into its own manifest and check the result against the committed one:

```bash
yakcc bootstrap --verify
```

`bootstrap` writes `bootstrap/expected-roots.json` (one entry per atom, sorted by root).
`--verify` checks that the current shave is a subset of the committed manifest. The nightly keeps
"yakcc can shave itself, deterministically" true by shaving main twice, in two clean jobs, and
requiring the two manifests to be byte-identical; it then asks verify's question of them and, when
the committed manifest lacks roots, proposes the merged one as a pull request
(`scripts/bootstrap-twins.mjs`). It also counts the roots of the previous night's shave that keep
their source text under a new identity, split by what moved; each is claimed by a pull request
whose description says "Shave output changes" (`scripts/pre-pr-check.sh` asks a pull request
that touches the lift, the shave, canonical form or a contract for that line or "Shave output
does not change"). That count is reported until three nights on which every such root was
claimed, then an unclaimed one fails the nightly; two shaves that differ fail it now
([DEC-VERIFY-CI-GATE-001](decisions/DEC-VERIFY-CI-GATE-001.md)).

| Flag on `yakcc shave` | Meaning |
|---|---|
| `--registry <path>` | Registry to write to (default `.yakcc/registry.sqlite`) |
| `--offline` | Fetches nothing: the embedding model is read from its cache only, and a hosted embedding provider is refused |
| `--target <ts\|python\|rust\|go>` | Override the language inferred from the extension. `go` is not wired. |
| `--foreign-policy <allow\|reject\|tag>` | What to do with foreign dependencies (TypeScript only) |
| `--function <name>` | Python: one function |
| `--licence <spdx>` | The licence of what is shaved, where its files declare none (a C library) |

## Interfaces

| Need | Use | Package |
|---|---|---|
| Shave a file | `shave(sourcePath, registry, options)` | `@yakcc/shave` |
| Shave one candidate | `universalize(candidate, registry, options)` | `@yakcc/shave` |
| Shave a package with its internal imports | `shavePackage`, `collectForestSlicePlans` | `@yakcc/shave` |
| The stages individually | `decompose`, `slice`, `isAtom`, `extractCorpus` | `@yakcc/shave` |
| The conservation gate | `runDucConservationGate` | `@yakcc/shave` |
| Mutation testing and ranking | `runMutationTesting`, `varianceScore` | `@yakcc/variance` |
| Lift source to a graph | `liftAtom` | `@yakcc/duc` |
| Shave Node's own library | `shaveNodeModule` | `@yakcc/node-platform` |

Errors are typed: `DidNotReachAtomError` (a node is not an atom and cannot be split),
`RaiseCError`, `LlvmError`, `RaiseTurbofanError`, `RaiseError` and `DucLiftError` (a front end
refusing a construct).
