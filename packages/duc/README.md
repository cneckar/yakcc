# @yakcc/duc

The graph layer of yakcc. An atom's implementation lifts to a **graph** (a def-use calculus graph:
values, operation nodes and the edges between them), and this package does everything that
happens to a graph: lifting, naming, analysis, exchange and lowering to other languages.

It is a leaf of the workspace: it depends on no other yakcc package.

Read first:

- [docs/GRAPH.md](../../docs/GRAPH.md): the graph, its identity and root, links, analyses.
- [docs/LEAVES.md](../../docs/LEAVES.md): the operations at the bottom of every graph.
- [docs/EMISSION.md](../../docs/EMISSION.md): the backends.
- [docs/decisions/](../../docs/decisions/README.md): the decisions that fix the format.

## What is in here

| Area | Files in `src/` | Entry points |
|---|---|---|
| **Lifting** TypeScript and JavaScript to graphs | `lift.ts`, `scopes.ts`, `fidelity.ts` | `liftAtom` |
| **Identity and storage** | `canonical.ts`, `root.ts`, `store.ts`, `compact.ts`, `line-form.ts` | `canonicalizeGraph`, `graphIdentity`, `graphRoot`, `ducBlockRoot`, `packGraph`, `unpackGraph` |
| **Leaves and operations** | `leaves.ts`, `ops.ts`, `operations.ts`, `by-meaning.ts`, `base-set.ts`, `atoms/` | `LEAF_FUNCTIONS`, `LEAF_OPERATIONS`, `byMeaning`, `atomGraph`, `ECMASCRIPT`, `NODE`, `WEB` |
| **Analyses** | `wellformed.ts`, `influence.ts`, `ni.ts`, `compose.ts`, `guard.ts`, `authority.ts`, `closure.ts`, `infer-types.ts` | `isWellFormed`, `mayInfluence`, `usupp`, `graphNI`, `refinesInfluence`, `closureOf`, `inferTypes` |
| **Front ends** for other languages | `raise-c.ts` (C, C++), `raise-cpp-v8.ts`, `raise-turbofan.ts` (V8 built-ins), `raise-llvm.ts` (Rust through LLVM IR), `raise-py.ts` | `shaveCUnit`, `raiseCFunction`, `turbofanToCpp`, `llvmToC`, `raisePythonFunction` |
| **Backends** | `emit-ts.ts`, `emit-llvm.ts`, `emit-llvm-boxed.ts`, `emit-wasm.ts`, `emit-wasm-gc.ts`, `emit-jvm.ts`, `lower-stack.ts`, `emit-py.ts`, `emit-go.ts`, `emit-rust.ts` | `emitTypeScript`, `emitLlvm`, `emitLlvmBoxed`, `emitWasmGc`, `emitJvm`, `emitPython`, `emitGo`, `emitRust` |
| **Native build** | `native.ts`, `build.ts`, `program.ts`, `ir-split.ts`, `native-*.ts`, `runtime/` | `compileObject`, `buildProgram`, `programRecord` |
| **Proofs** | `coq/` | `make verify` |

The front ends, and the JVM, Python, Go and Rust backends, are used from tests and scripts and
are not yet exported from `src/index.ts`.

## Example

```ts
import { liftAtom, isWellFormed, usupp, graphNI, labelBySymbol, emitTypeScript } from "@yakcc/duc";

const graph = liftAtom(
  `import { readFileSync } from "node:fs";
   export function loadFlag(path: string): string { return readFileSync(path); }`,
);

isWellFormed(graph).wellFormed; // true: the unresolved read is a ♦-source, not a dropped use
usupp(graph, graph.obs[0]);     // the unknowns the result depends on: readFileSync from node:fs

// Does a labeled secret reach a public output?
graphNI(graph, labelBySymbol(graph, new Set(["readFileSync"]), graph.obs)); // { holds: false, leaks: [...] }

emitTypeScript(graph);          // the graph written back as TypeScript
```

## What it promises

- **Nothing is dropped.** A use the lifter cannot resolve becomes an explicit source node that is
  counted and reported.
- **Analyses hold for every meaning of the nodes.** They read structure only.
- **Determinism.** The same atom gives the same canonical graph, identity and root, and the same
  graph gives the same output from every backend.
- **Refusal over approximation.** A front end or backend that cannot represent a construct
  exactly throws with a reason.

## What it does not do

- It does not prove that a lift is faithful in general. The conservation gate in `@yakcc/shave`
  tests it for each atom.
- The mechanized proofs in `coq/` cover straight-line graphs; branches, loops, closures and async
  are not mechanized.

## Vendored sources

`vendor/` holds the real sources the C and C++ front end shaves: Node 22 with its dependencies,
V8's base and built-in graphs, musl, zlib, ada and sqlite-vec. They are inputs to shaving, not
dependencies of the package.

## Scripts

- `pnpm build`: `tsc` to `dist/`.
- `pnpm test`: `vitest`. The whole suite is slow; see
  [docs/CONTRIBUTING.md](../../docs/CONTRIBUTING.md#testing-a-change) for running only what a
  change needs.
- `pnpm lint`: `biome`.
