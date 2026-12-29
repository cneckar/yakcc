# Decision records

Decisions that constrain how the graph layer is built. Each file gives the question, the decision,
the evidence and the consequences. Code cites a decision by id in a `@decision` comment.

A status of *Decided* or *Accepted* is binding. *Proposed* means the design was written down and,
where the note says so, built, without a formal sign-off.

## Format and identity

| Record | Decision | Status |
|---|---|---|
| [DEC-DUC-FORMAT-001](DEC-DUC-FORMAT-001.md) | The graph format: node kinds, label families, canonical form, identity, encoding. | Accepted; format version 7. A change is a new version with a migration. |
| [DEC-DUC-GRAPH-ROOT-001](DEC-DUC-GRAPH-ROOT-001.md) | A root commits to a graph's identity, its links and the format version. | Decided; built |
| [DEC-DUC-REGISTRY-001](DEC-DUC-REGISTRY-001.md) | The registry tables and wire format for graphs. | Decided |
| [DEC-DUC-FRAGMENT-COMPLETION-001](DEC-DUC-FRAGMENT-COMPLETION-001.md) | How a fragment that returns records its result. | Decided |
| [DEC-CONTRACT-DECLARATIONS-001](DEC-CONTRACT-DECLARATIONS-001.md) | A root's declared signature and the type declarations it names, kept beside its contract by spec hash, checked against the contract wherever it is stored; outside every identity. | Accepted 2026-12-27 (the steward, #1667 09:45); built: the record, the receive check, the shave, the catalog, the seed and the commons wire; the emit writing from it is lane:native's |
| [DEC-CONTRACT-SOURCE-NAMES-001](DEC-CONTRACT-SOURCE-NAMES-001.md) | A root's contract carries the source's names for its values, keyed by the emitter's value names; covered by the spec hash, never identity. | Accepted 2026-12-22; built: the shave fills `names`, the TypeScript emit writes them |

## Leaves and operations

| Record | Decision | Status |
|---|---|---|
| [DEC-DUC-OPERATIONS-AS-ATOMS-001](DEC-DUC-OPERATIONS-AS-ATOMS-001.md) | A small set of leaves; every other operation is a shaved atom referenced by root. | Decided |
| [DEC-DUC-CROSS-LANGUAGE-OPS-001](DEC-DUC-CROSS-LANGUAGE-OPS-001.md) | Operations are named by meaning, generic where languages agree. | Decided |
| [DEC-DUC-NODE-BASE-SET-001](DEC-DUC-NODE-BASE-SET-001.md) | Node's bindings classified; the layer-0 base set is system calls. | Decided |
| [DEC-DUC-MATH-APPROXIMATED-001](DEC-DUC-MATH-APPROXIMATED-001.md) | An implementation-approximated `Math` function means its correctly rounded result. | Accepted 2026-12-02; the 21 atoms are CORE-MATH's, `pow` QuickJS's `js_pow` (#1332) |

## Trust

| Record | Decision | Status |
|---|---|---|
| [DEC-DUC-TRUST-MODEL-001](DEC-DUC-TRUST-MODEL-001.md) | What a receiving registry checks, in what order, and the three trust levels. | Proposed; built |
| [DEC-DUC-GATE-REJECT-001](DEC-DUC-GATE-REJECT-001.md) | The conservation gate rejects by default. | Decided |
| [DEC-FINDINGS-PHASE2-001](DEC-FINDINGS-PHASE2-001.md) | The rest of findings' phase 2: verify-l2 on named roots (for `smt_result`), a must-flow checker with a witness (for `graph_flow`), and a contract subject (for disagreements no contract decides). | Proposed; sections 1 and 3 built, section 2's first policy built |

## Backends

| Record | Decision | Status |
|---|---|---|
| [DEC-DUC-NATIVE-BACKEND-001](DEC-DUC-NATIVE-BACKEND-001.md) | Native code through LLVM IR and `llc`. | Proposed; built |
| [DEC-DUC-NATIVE-RUNTIME-001](DEC-DUC-NATIVE-RUNTIME-001.md) | Boxed values, one runtime, the calling convention. | Proposed; built |
| [DEC-DUC-NATIVE-GC-001](DEC-DUC-NATIVE-GC-001.md) | A conservative, non-moving mark-sweep collector. | Proposed; built |
| [DEC-DUC-TYPED-NATIVE-001](DEC-DUC-TYPED-NATIVE-001.md) | Typed specialization; the boxed lowering stays the definition. | Proposed; built |
| [DEC-DUC-V8-OBJECT-MODEL-001](DEC-DUC-V8-OBJECT-MODEL-001.md) | V8's own values and object layout over the memory leaves. | Decided |
| [DEC-DUC-V8-VALUES-001](DEC-DUC-V8-VALUES-001.md) | The switch to V8's values in stages: heap setup, each object's layout behind today's word, then the word. | Proposed |
| [DEC-DUC-V8-NATIVE-CONTEXT-001](DEC-DUC-V8-NATIVE-CONTEXT-001.md) | The native context made by V8's own Genesis once and carried by a snapshot; each built-in's `Code` object points at its atom, or refuses by name. | Proposed |
| [DEC-DUC-WASM-MEMORY-001](DEC-DUC-WASM-MEMORY-001.md) | WasmGC with runtime atoms; linear memory is transitional. | Decided |
| [DEC-DUC-BYTECODE-TARGETS-001](DEC-DUC-BYTECODE-TARGETS-001.md) | The bytecode targets are WasmGC and the JVM. | Decided |
| [DEC-EMIT-EXPORTS-AS-BINDINGS-001](DEC-EMIT-EXPORTS-AS-BINDINGS-001.md) | The TypeScript emit writes a CommonJS module's exports as bindings where an exact condition on the graph holds, TypeScript's module helpers included. | Accepted 2026-12-23; built |
| [DEC-EMIT-IMPORT-STAR-001](DEC-EMIT-IMPORT-STAR-001.md) | A read through TypeScript's `__importStar(require(m))`, known by its graph, by constant keys reads those keys of `m` and `__esModule`; `default`, or any other use, reads all of it | proposed |

## Shave

| Record | Decision | Status |
|---|---|---|
| [DEC-SHAVE-INTRINSIC-READ-001](DEC-SHAVE-INTRINSIC-READ-001.md) | A read of a listed data property of one of the language's intrinsics (`I.name`, `I.prototype.name`, `I` bound nowhere in the module) runs nothing at load: decided by soundness, not by the held-out census, which found it in 0 of 20 twice. | Accepted 2026-12-25; built |
| [DEC-SHAVE-LITERAL-OPERATORS-001](DEC-SHAVE-LITERAL-OPERATORS-001.md) | Operators over number literals alone (`0x9e3779b1 \| 0`), and `a ? b : c` of parts that run nothing reading only names bound before, run nothing at load: two rules by soundness, each with refused counterexamples. | Accepted 2026-12-26; built |
| [DEC-SHAVE-TYPESCRIPT-HELPERS-001](DEC-SHAVE-TYPESCRIPT-HELPERS-001.md) | TypeScript's module helpers, known by their graph, run nothing at load while `exports` can have no accessor; `__importStar`/`__importDefault` of a module whose exports have no accessor are readers once every helper they call is bound. | Accepted 2026-12-26; built |
| [DEC-SHAVE-INTEROP-WILDCARD-001](DEC-SHAVE-INTEROP-WILDCARD-001.md) | Babel's `_interopRequireWildcard` on a module whose exports have no accessor reads it and runs nothing else, where it and its `_typeof` are Babel's helpers by graph or source, each declared once and assigned only by its own body. | Accepted 2026-12-27; built |
| [DEC-SHAVE-STATIC-DATA-001](DEC-SHAVE-STATIC-DATA-001.md) | Load-time data the shave can compute (literals, `{…}.k`, `new Map`/`new Set`, read-only built-ins with static callbacks) over names no code changes in place, before any statement that runs code, has no effect (`static-data`) | proposed |
| [DEC-SHAVE-TYPED-ARRAYS-001](DEC-SHAVE-TYPED-ARRAYS-001.md) | A typed array made at load of a literal length, of number literals or of such an array's buffer, a DataView of that buffer, and an element read off one by a literal, before any statement that runs code, have no effect (`typed-arrays`) | proposed |
| [DEC-SHAVE-INTRINSIC-PATHS-001](DEC-SHAVE-INTRINSIC-PATHS-001.md) | A value the shave computes from the language's intrinsics alone (`C.prototype`, `Object.getPrototypeOf`, an own descriptor by a well-known symbol, its object field) has no effect (`intrinsic-paths`) | proposed |
| [DEC-SHAVE-NEW-REGEXP-001](DEC-SHAVE-NEW-REGEXP-001.md) | `new RegExp` of strings `static-data` computes, which the shave makes without a throw, has no effect (`new-regexp`) | proposed |
| [DEC-SHAVE-FRESH-IIFE-001](DEC-SHAVE-FRESH-IIFE-001.md) | An IIFE that only makes functions and sets their `prototype` to `Object.create(null)` or `{}` has no effect (`fresh-iife`) | proposed |
| [DEC-SHAVE-FRESH-STORES-001](DEC-SHAVE-FRESH-STORES-001.md) | A counted loop that only stores into fresh literal objects is stored as one loop per object, each with no effect, so a slice keeps each with its object (`fresh-stores`) | proposed |
| [DEC-SHAVE-EXPORT-DEFAULT-001](DEC-SHAVE-EXPORT-DEFAULT-001.md) | `export default <expression>` where the expression runs nothing has no effect (`export-default`) | proposed |
| [DEC-SHAVE-EXPORTS-OBJECT-001](DEC-SHAVE-EXPORTS-OBJECT-001.md) | An object literal of the module's own exports, read while they can have no accessor, set on its exports has no effect (`exports-object`) | proposed |

## Front ends

| Record | Decision | Status |
|---|---|---|
| [DEC-POLYGLOT-DECOMPOSE-AT-SUBSTRATE-001](DEC-POLYGLOT-DECOMPOSE-AT-SUBSTRATE-001.md) | A language front end only raises; decomposition happens once, in shave. | Accepted |
| [DEC-DUC-COMPILED-IR-001](DEC-DUC-COMPILED-IR-001.md) | A compiled language is raised from its compiler's LLVM IR, written as C for the C front end. | Accepted 2026-12-02 |

## Setup, network and discovery

| Record | Decision | Status |
|---|---|---|
| [DEC-CLI-NETWORK-MODES-001](DEC-CLI-NETWORK-MODES-001.md) | Three network modes: `global` sends and fetches, `local` sends nothing, `airgapped` also fetches nothing. One function decides. | Accepted 2026-12-05; built |
| [DEC-FIELD-FEEDBACK-001](DEC-FIELD-FEEDBACK-001.md) | Clients report the reuse funnel as events from one registry; each north star is a ratio over them, the same in the lab and the field. Nothing a user wrote is sent. | Accepted; schema and emitters built (the hooks, the MCP server); the collector does not serve the commons' view yet |
| [DEC-BOOTSTRAP-SEED-ASSET-001](DEC-BOOTSTRAP-SEED-ASSET-001.md) | `yakcc init` seeds from a pinned release asset. | Accepted 2026-12-03 |
| [DEC-VERIFY-CI-GATE-001](DEC-VERIFY-CI-GATE-001.md) | The nightly fails when its two shaves differ, and (from the 12-30 run) on a night when roots keep their source text under a new identity and no pull request merged since the previous night says "shave output changes"; a root gained or a source edit is the morning refresh's. Supersedes DEC-VERIFY-CI-ADVISORY-001. | Accepted 2026-12-23, revised 2026-12-26 and 2026-12-28 |
| [DEC-COMMONS-BREADTH-001](DEC-COMMONS-BREADTH-001.md) | The commons' next packages by a rule fixed before it ran: npm's most-depended-on packages in 16 utility categories, permissively licensed, with no native code, at most 1 MB with their dependencies; admitted in rank order if the shave refuses at most 20% of their functions. | Accepted; list committed |
| [DEC-NEED-SPEC-001](DEC-NEED-SPEC-001.md) | Search is decided by an executable need-spec (`yakcc_find_modules({ spec })`); prose only recalls. | Accepted 2026-12-06 |
| [DEC-SPECIALIZE-001](DEC-SPECIALIZE-001.md) | A specialized root is a stored root with parameters bound to literals and reduced, which a receiver re-derives. | Accepted 2026-12-13; derivation, search and the emit of a specialized root built |
| [DEC-V3-DISCOVERY-D4-001](DEC-V3-DISCOVERY-D4-001.md) | How an agent routes, searches and decides to reuse. | Accepted; revision 11 |

## Benchmarks

| Record | Decision | Status |
|---|---|---|
| [DEC-BENCH-B9-B2-DESIGN-001](DEC-BENCH-B9-B2-DESIGN-001.md) | B9 retires its reachable-function/LOC bars and keeps shape escapes, refusal, equivalence and capabilities; B2 holds its 90% size bar pending `#1997` while tracking end-to-end `ajv` correctness. | Accepted 2026-12-12 |
| [DEC-BENCH-B10-V2-001](DEC-BENCH-B10-V2-001.md) | B10 has three bars: never more code than the package; within 1.25× of what the root reaches; 90% less where the root needs under half its package. | Accepted |
| [DEC-BENCH-B3-V2-001](DEC-BENCH-B3-V2-001.md) | B3 v2: real merged changes in six application repositories; capture measured on tasks with a reuse opportunity, harm on the rest; per-category hit rates retired. | Accepted |

## Decisions cited only in code

Many `@decision` comments cite ids with no file here. They are labels for a rationale written in
that comment. Where a comment points at a plan or log file that is not in the repository, the file
is in version-control history.
