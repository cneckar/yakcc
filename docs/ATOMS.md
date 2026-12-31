# Atoms

An **atom** is the unit yakcc stores, searches for, verifies and emits. This document says what an
atom is, how it gets its name, and how shaving decides where one atom ends.

Related: [GRAPH.md](GRAPH.md) for the graph an atom's implementation lifts to,
[LEAVES.md](LEAVES.md) for what sits at the bottom of that graph.

## What an atom is

An atom is a **triplet**:

| Part | File in a block directory | What it holds |
|---|---|---|
| **Contract** | `spec.yak` | What the atom does: name, typed inputs and outputs, preconditions, postconditions, invariants, effects, verification level. |
| **Implementation** | `impl.ts` | One implementation of the contract, in the strict TypeScript subset. It lifts to a [graph](GRAPH.md), which is what every backend lowers. |
| **Evidence** | `proof/manifest.json` plus artifacts | Why to believe the implementation meets the contract: property tests at minimum. |

Several atoms can share one contract. They are interchangeable from a caller's point of view, and
selection picks among them.

### The contract (`SpecYak`)

Defined in `packages/contracts/src/spec-yak.ts`.

| Field | Meaning |
|---|---|
| `name` | Short human name. Not an identifier; two atoms may share it. |
| `inputs`, `outputs` | `{ name, type, description? }` each. Types are TypeScript type text. An input written optional (`x?: T`) has `optional: true`, and the TypeScript emit writes it `x?: T`; a parameter with a default does not (#1667). For a JavaScript root, `yakcc shave` takes the types from the package's own declaration file, a declared interface or alias written as its structure, and gives the module statement that binds the root the same types (#2348; ship-gate step `roots-declared-types`). |
| `preconditions`, `postconditions`, `invariants` | Statements about behavior. |
| `effects` | What the atom may do beyond computing its result (for example `network:api.example.com`, `nondeterministic`). An empty list means pure. `yakcc shave` derives them from the graph: the capabilities its platform names grant on the smallest base set it closes on, and `nondeterministic` when a result or an effect can differ between runs (#1770; the effect half from graph format version 8, [DEC-DUC-FORMAT-001](decisions/DEC-DUC-FORMAT-001.md)): a result that depends on a nondeterministic value, or a nondeterministic value that reaches an operation the atom runs for its effect, such as a store into state (`msecs ??= Date.now()`). Before version 8 it meant only the first. |
| `level` | `L0` to `L3`, the verification level claimed. See [VERIFICATION.md](VERIFICATION.md). |
| `names` (optional) | The source's names for the implementation's values, from the emitter's name for each (`$v12`, `$n15_v1` inside closure `n15`) to the source's (`total`). `yakcc shave` fills it for a package's roots and for each statement of a module stored as its statements, and the TypeScript emit writes the names (ship-gate step `roots-source-names`). It is covered by the spec hash and is never part of the graph's identity. Each name must be a plain ASCII identifier, or the contract is refused ([DEC-CONTRACT-SOURCE-NAMES-001](decisions/DEC-CONTRACT-SOURCE-NAMES-001.md)). |
| `overloads` (optional) | The overloads the package declares for a root, in order, two or more: each `{ inputs: [{ type, optional?, rest? }], output }`. `inputs` and `outputs` are then the implementation's, each parameter the union of the overloads' at its position and the return the union of theirs, as TypeScript requires of an implementation. The TypeScript emit writes each overload as a declaration above the implementation's signature (EMISSION.md). `yakcc shave` fills it from a JavaScript root's declaration file. Covered by the spec hash, never by the graph's identity (#2348). |
| optional | `behavior`, `guarantees`, `errorConditions`, `nonFunctional { purity, threadSafety, time, space }`, `propertyTests`, `theory`, `bounds`, `totality_witness`, `proof_kind`, `constant_time`. |

### The evidence (`ProofManifest`)

Defined in `packages/contracts/src/proof-manifest.ts`: a list of artifacts, each
`{ kind, path, theory?, checker?, generator? }`. The kinds are `property_tests`, `property_spec`,
`smt_cert`, `lean_proof`, `coq_proof` and `fuzz_bounds_witness`. An `L0` atom carries exactly one
`property_tests` artifact (fast-check tests). `fast-check` is installed with the CLI, so an atom
directory anywhere in the project resolves it when `yakcc emit-atom` runs its tests.

## Identity

Every name in yakcc is a BLAKE3-256 hash of canonical bytes. Canonical JSON means keys sorted at
every depth, one number form, UTF-8 (`packages/contracts/src/canonicalize.ts`).

| Name | Computed as | Used for |
|---|---|---|
| `SpecHash` | `BLAKE3(canonical JSON of the contract)` | The index key. All atoms satisfying one contract share it. Embeddings are keyed by it. |
| `CanonicalAstHash` | `BLAKE3` of the implementation printed with comments stripped and private locals renamed `__v0`, `__v1`, ... | Deduplication during shaving: renaming variables does not make a new atom. |
| `proof_root` | `BLAKE3(canonical manifest ‖ BLAKE3(artifact) for each artifact, in order)` | Commits to the evidence. |
| `BlockMerkleRoot` | `BLAKE3(spec_hash ‖ graph_root ‖ proof_root)` for an atom whose graph is stored (`ducBlockRoot`, [DEC-DUC-GRAPH-ROOT-001](decisions/DEC-DUC-GRAPH-ROOT-001.md)); `BLAKE3(spec_hash ‖ BLAKE3(impl.ts bytes) ‖ proof_root)` for one the lifter refuses, and for an atom stored by `yakcc emit-atom` | **The atom's identity.** References, attestations and federation transfers name this. |
| `graph_root` | See [GRAPH.md](GRAPH.md#identity-and-root) | Commits to the lifted graph and its links. |

Functions: `specHash`, `blockMerkleRoot`, `proofRoot`, `canonicalAstHash` in `@yakcc/contracts`.

A foreign dependency that has not been shaved is recorded as a **foreign block**
`{ kind: "foreign", pkg, export, dtsHash? }` whose root is the hash of that record.

### What identity rules out

- **No versions.** A fix or a faster implementation is a new atom with a new root. Nothing is
  upgraded in place, so nothing that referred to the old root changes meaning.
- **No deletion.** A registry only gains atoms. An atom that stops winning selection is still
  there for whatever references it.
- **No owners.** Nothing in an atom or on the wire names an author or an account.

## Where an atom ends

Shaving walks a source file top-down and asks at each node "is this an atom yet?"
(`isAtom`, `packages/shave/src/universalize/atom-test.ts`). A node is an atom when both hold:

1. **At most one control-flow boundary** inside it. Boundaries are `if`, `for`, `for…in`,
   `for…of`, `while`, `do`, `switch`, `try` and the ternary.
2. **No top-level statement of it is already in the registry**, matched by `CanonicalAstHash`. If
   one is, the node contains a known atom and so is a composite.

A node that fails either test is split into its decomposable children and the test repeats. A loop
whose body uses `break` or `continue` that escape it is kept whole: the loop is the atom. So is a
`switch` whose cases `break` out of it or `continue` an outer loop: a case's statements cut from
their `break` mean nothing alone. If a
node is not an atom and cannot be split further, shaving fails loudly with
`DidNotReachAtomError`.

A **granularity dial** (`Granularity`, 1 tightest to 5 loosest, default 3, in
`@yakcc/contracts`) is plumbed through the API so that this stopping rule can be tuned. What each
level changes is not calibrated yet; that is one of the things the
[benchmarks](BENCHMARKS.md) exist to decide.

### What each piece of a shaved file becomes

After decomposition the slicer (`slice`, `packages/shave/src/universalize/slicer.ts`) classifies
every leaf of the decomposition:

| Kind | Meaning | Stored? |
|---|---|---|
| **pointer** | Already in the registry (same `CanonicalAstHash`). The file refers to the existing atom. | Reference only |
| **novel atom** | New code that passes the strict-subset check or lifts whole to a graph. | Yes: contract, implementation, evidence, graph |
| **foreign leaf** | A static import from a package outside the project. | As a foreign block, until that package is shaved |
| **glue** | Code that neither passes the strict subset nor lifts. Kept verbatim in the file. | No |

The goal over time is that the glue and foreign columns go to zero: every dependency is shaved,
and everything lifts.

## The strict TypeScript subset

Atom implementations are written in a restricted TypeScript so they can be analyzed and lifted
without guessing. `validateStrictSubset` in `@yakcc/ir` enforces these rules:

| Rule | Forbids |
|---|---|
| `no-any` | The `any` type |
| `no-eval` | `eval`, `new Function` |
| `no-runtime-reflection` | Reflection that defeats static analysis |
| `no-with` | `with` statements |
| `no-mutable-globals` | Module-level mutable state |
| `no-throw-non-error` | Throwing values that are not `Error`s |
| `no-top-level-side-effects` | Work done at import time |
| `no-untyped-imports` | Imports without types |

Shaved code is lifted whole whether or not it is in the subset: `validateStrictSubset` checks what
`yakcc emit-atom` stores. A shaved atom from sloppy-mode source (CommonJS with no `"use strict"`)
that does something whose meaning differs by mode is marked so, the mark travels with its graph,
and the emit, which writes strict code, refuses the atom and says why (ship-gate step `emit-sloppy-refused`).

Code from other languages reaches this form through a front end; see
[SHAVING.md](SHAVING.md#front-ends). A construct with no faithful form in the subset is refused
with a typed error (`CannotRaiseToIRError`, `AmbiguousPurityError`), never approximated.

## Writing an atom by hand or by model

An agent that cannot find an atom writes one as a block directory:

```
my-atom/
  spec.yak
  impl.ts
  proof/
    manifest.json
    tests.fast-check.ts
```

and stores it with:

```bash
yakcc emit-atom my-atom/
```

`emit-atom` validates the contract, checks the implementation against the strict subset, runs the
property tests, and stores the triplet. The 26 blocks under `packages/seeds/src/blocks/` are worked
examples of the layout.

## Interfaces

| Need | Use | Package |
|---|---|---|
| Hash a contract or a triplet | `specHash`, `blockMerkleRoot`, `proofRoot`, `canonicalAstHash` | `@yakcc/contracts` |
| Validate a contract or manifest | `validateSpecYak`, `validateProofManifestL0`, `validateProofManifestForLevel` | `@yakcc/contracts` |
| Check the strict subset | `validateStrictSubset`, `validateStrictSubsetFile`, `validateStrictSubsetProject` | `@yakcc/ir` |
| Read a block directory | `parseBlockTriplet(dir)` | `@yakcc/ir` |
| Test whether a node is an atom | `isAtom` | `@yakcc/shave` |
| Store an atom | `Registry.storeBlock(row)` or `yakcc emit-atom <dir>` | `@yakcc/registry`, CLI |
