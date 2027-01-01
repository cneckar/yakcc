# The graph

Every atom's implementation lifts to a **graph**. The graph, not the source text, is what yakcc
analyzes, compares, verifies, shares and lowers to other languages. This document describes the
graph, how it is named, how graphs link into programs, and what can be proved from a graph alone.

The graph layer is the package `@yakcc/duc` (def-use calculus). The format is version 9
([DEC-DUC-FORMAT-001](decisions/DEC-DUC-FORMAT-001.md)). A graph stored at versions 1 to 8 is still
read, under the root it was stored with.

Related: [ATOMS.md](ATOMS.md) for the triplet around the graph, [LEAVES.md](LEAVES.md) for the
operations at the bottom of it, [EMISSION.md](EMISSION.md) for lowering.

## The idea

A graph is a finite, single-assignment dataflow graph: **values**, **nodes** that produce them, and
the def-use edges between. That is all. There is no control-flow graph, no stored evaluation order
and no built-in meaning for any node. Two rules make a graph well formed:

- **Conservation.** Every use has a definition. A use the lifter cannot resolve is not dropped; it
  becomes an explicit source node that says what is missing and why.
- **Acyclicity.** Values do not depend on themselves. A loop is one node with a body region.

Everything else (ordering, what can influence what, whether a secret can reach an output) is
derived from the graph and holds for every possible meaning of its nodes. That is what makes the
graph a safe thing to share between parties who do not trust each other's code.

## Structure

Types are in `packages/duc/src/types.ts`.

A `DucGraph` has:

| Field | Meaning |
|---|---|
| `nodes` | The nodes, each with ordered `inputs` and `outputs` (value ids). |
| `values` | Every value. Each is the output of exactly one node. |
| `obs` | The observations: the values the atom returns, in order. |
| `branches` | The `if`s: an id, the condition value, and the region it sits in. |
| `mode` | `async`, `generator` or `async generator`, when not an ordinary function. |

There is no separate edge or port type. A port is a position in a node's `inputs` or `outputs`,
and an edge is a value appearing as one node's output and another's input.

### Node kinds

| Kind | What it is | Label |
|---|---|---|
| `param-source` | A parameter of the atom. | Its index; then `:prim` when it is declared a primitive, `...` for a rest parameter, `=` for one with a default. |
| `literal-source` | A literal. | Its normal form: canonical JSON for numbers and strings, cooked template parts. A regex literal makes a new object each time it is evaluated, so it lifts as `new RegExp(pattern, flags)` of the platform's `RegExp` (even where the program binds a `RegExp` of its own, which the literal does not read), with its flags sorted, made where it stands (#2367, #2398; ship-gate step `emit-regex-per-evaluation`). |
| `diamond-source` | A reference the atom does not own (written ♦). See below. | Reason, symbol, module. |
| `op` | An operation. | Its name: see [labels](#labels). |
| `sel` | A join. Its condition is an ordinary input, so control is data. | |
| `loop` | A loop, as one node with a body region. | `for-of`, `for-in`, `for-await-of` for iterations. |
| `carry-source` | Inside a loop body: a carried value, an invariant, or the current element. | `carry:<i>`, `invariant:<j>`, `element`. |

Sources (`param-source`, `literal-source`, `diamond-source`, `carry-source`) have no inputs. They
are where a graph begins. `op` nodes whose label is a [leaf](LEAVES.md) are where computation
bottoms out.

### ♦-sources: what the atom does not own

When a use has no definition inside the atom, the lifter adds a `diamond-source` with a
`DiamondLabel { reason, symbol, module?, spec? }`:

| Reason | Meaning | How it is resolved |
|---|---|---|
| `platform-primitive` | A name the target provides (`JSON`, `process`). | Checked against the target's [base set](LEAVES.md#the-platform-base-set). |
| `free-identifier` | A free name with no binding in the atom. | Linked to a sibling atom, or it is a [leaf function](LEAVES.md#leaf-functions). |
| `unlinked-reference` | A name a static import binds, relative imports included. | Its module. Linked to the atom that declares the name when that atom is shaved. |
| `unresolved-module` | A cross-module edge the resolver could not follow. | Same. |

`spec` is filled in when the reference is linked to an atom. A ♦-source that is neither linked, a
platform primitive, nor a leaf is a **hole**. The atom is still well formed, and the hole is
counted and reported, but the atom is not **closed** and cannot be selected for output until the
hole is filled (`closureOf`, `packages/duc/src/closure.ts`).

### Regions, closures, and order

- **Regions.** A node inside an `if` or a loop carries its region path, for example `b0.t/L3.b`
  (branch `b0`, then-side; loop `L3`, body). A value leaves a branch only through a `sel`.
- **Closures.** A closure is a node holding its own graph. That graph's first parameters are the
  captured values, which are the node's inputs. A closure is an atom in its own right.
- **Names.** A function's or class's `name` is observable, so it is structure: a closure node made by
  a function declaration, a function expression or an arrow, and a class node, carry `name` (#1825).
  It is the function's own name, else the one ECMAScript gives it where it is written
  (`const g = () => ..`, `{ p: function () {} }`, a field `f = () => ..`, `export default class {}`),
  and is absent when the name is "". A method's or accessor's name is its key in its object's or
  class's label. A function that is an object entry's value under a computed key
  (`{ [Symbol.iterator]: () => .. }`) is named by the key when the object is made: its node carries
  `namedByKey: 1`.
- **The heap token.** Operations that can observe or change shared state (a call, `new`, a member
  read or write, a throw, a conversion that may run user code) take the previous such operation's
  token as their last input and are marked `order: 1`. Their order is therefore structure in the
  graph, like every other dependency, and a lowering has nothing to guess.

### Labels

A label is part of a node's identity. The families:

| Family | Examples |
|---|---|
| Operations by meaning | Generic: `f64.add`, `str.concat`, `bool.*`, `list.*`, `rem.truncated`. ECMAScript-specific: `js.add`, `js.strict_eq`, `js.typeof`. |
| Member and element access | `.name`, `?.name`, `.name=`, `ElementAccess`, `[]=`, `delete.name`, `super.name` |
| Calls | `CallExpression`, `CallExpression?.`, `NewExpression`, `super` |
| Constructors | `ArrayLiteral`, `...`, `object:[keys]`, `template:[parts]`, `class:…`, `closure`, `function`, `function*`, `async closure` |
| Control and effect | `throw`, `AwaitExpression`, `YieldExpression`, `__yakccTry` |
| Module statement results | `declares:[names]`, `completes:[names]`, `binding`, `binding=` |
| Opaque summaries | `<Kind>#<hash>`: a construct kept as one node. Counted, and admitted only where the gate allows. |

**Operations are named by meaning, not by source language**
([DEC-DUC-CROSS-LANGUAGE-OPS-001](decisions/DEC-DUC-CROSS-LANGUAGE-OPS-001.md)). `byMeaning`
picks the generic name (`f64.add`) when type inference from the contract shows every operand has
the one kind that operation is defined on, and the language-specific name (`js.add`) otherwise. So
the same function shaved from Python and from TypeScript gets the same identity wherever its
operations are generic. The inference rules that make this choice are part of the format.

A receiver also checks that the inferred result fits the contract's output. That check reads the
result more closely than the per-value types do. A loop that returns carries a flag saying it
returned and the value it returned. The value starts as `undefined`, and after the loop it is read
only where the flag is true. So the result is what the loop returned, not that or `undefined`. A loop
that runs until it returns (`for (;;)`) has always returned when it ends. A path that has not
returned and reaches a `throw` (a branch that throws, or the throw that ends the function) is not a
result either: `if (x >= 0) return x * 2; throw …` returns `x * 2`, and so does a switch whose
cases return, followed by a throw. The check refuses only a
mismatch it can prove: an array literal the function only returns is held to a tuple by its length;
an instance of a class the inference does not model, and a value read from a variable the
function's closures share, prove nothing; and a branch chosen by a `typeof` test returns only what
the test allows ([DEC-DUC-TRUST-MODEL-001](decisions/DEC-DUC-TRUST-MODEL-001.md), check 7). This
reading applies to the result only. The per-value types that choose operations are unchanged, so no
identity changes.

## Identity and root

`canonicalizeGraph` (`packages/duc/src/canonical.ts`) renumbers values and nodes by structure,
orders commutative operands and loop invariants structurally, and hoists literals. Two lifts of the
same atom, or of two atoms that differ only in naming and statement order that does not matter,
give byte-identical canonical graphs.

```
identity   = BLAKE3(canonical JSON of the canonical structure)
graph_root = BLAKE3("yakcc-duc-graph" ‖ u32be format_version ‖ identity ‖ BLAKE3(sorted links))
block_root = BLAKE3(spec_hash ‖ graph_root ‖ proof_root)
```

| Name | Commits to | Used for |
|---|---|---|
| `identity` | Structure only. | Search and deduplication: equal structures share it whatever they link to. |
| `graph_root` | Structure, **links**, format version. | Verification: it says exactly which implementation of every referenced atom this graph uses. |
| `block_root` | Contract, graph root, evidence. | Naming the atom. |

Functions: `graphIdentity`, `graphRoot`, `ducBlockRoot`, `rootedGraph` in `@yakcc/duc`
([DEC-DUC-GRAPH-ROOT-001](decisions/DEC-DUC-GRAPH-ROOT-001.md)).

Reader annotations (`origin`: source kind, excerpt and the name the source declares) are never part of identity.

## Links: how atoms form programs

A **link** binds one reference in a graph to the atom that satisfies it:
`{ reason, symbol, module, spec }` (`target_spec` in the registry). Links live beside the graph, outside its identity and
inside its root.

There are two sources of links:

- **Composition.** A free identifier or import that another atom of the shave declares, linked to
  that atom's contract as each atom is stored (`linkedGraphOf`, `packages/shave/src/persist/atom-persist.ts`).
  A name that a module stored as its statements imports, and none of its statements declares,
  links to nothing: the module's record provides it (ship-gate steps `seed-links-close`, `emit-split-modules`).
- **Operations.** A non-leaf operation label such as `Math.sin` is itself a reference, linked with
  reason `operation` to the root of the atom that implements it. See
  [LEAVES.md](LEAVES.md#everything-else-is-an-atom).

Following links from any atom gives the **closure** of that atom: the subgraph of the corpus it
needs. An atom whose closure has no holes is a **graph root** that can be emitted on its own. A
program is the closure of its entry point; a library is the closure of each of its exports. The
*useful standalone roots* of a shaved project are its closed atoms that nothing inside the project
needs to explain: its exported functions and entry points.

In the registry, links are the `duc_links` table and whole shaved modules are `duc_modules`
(see [REGISTRY.md](REGISTRY.md#schema)). On the wire an implementation may name the module record it
is a top-level definition of; a receiver then counts the names that module provides as closed, and
keeps the claim (`duc_module_claims`). An implementation lifted from sloppy-mode source that does
something whose meaning differs by mode carries a mark (`duc_sloppy`), which the emit refuses.
A source that assigns a name bound `const` (or imported), by `=`, a compound or logical assignment,
`++`/`--`, a destructuring assignment or a `for (x of …)` head, is refused by the lift: the
assignment throws where it runs, and read as a cell it would lift to the graph of a `let` (#1667).
So is a source that refers to a `let`, `const` or class before its declaration has run, outside any
function or class that would run later (`let x = 1; { const x = x + 1; }`, `{ g(y); let y; }`):
JavaScript throws there, and the lift read the name as the outer binding of the same name, or as a
free name (#2895).

## What can be proved from the graph alone

These analyses read only the graph. They hold for every interpretation of its nodes, so they are
safe to run on code you did not write and have not executed.

| Question | Function | Notes |
|---|---|---|
| Is it well formed? | `isWellFormed` | Returns a conservation counterexample or an acyclicity ranking. |
| Can input X affect output Y? | `mayInfluence`, `influenceCone`, `mayInfluencePairs` | Sound; the least such relation computable from the graph. |
| Which unknowns does an output depend on? | `usupp`, `usuppOfObservations` | The ♦-sources in each observation's support. Stored per atom. |
| Why? | `witness`, `renderWitness` | A provenance term pointing at source positions. |
| Does a labeled secret reach a public output? | `graphNI`, `labelBySymbol` | Non-interference as reachability, implicit flows included, because a branch condition is an input to its `sel`. |
| Does a replacement add influence? | `refinesInfluence`, `boundaryType`, `paramSummaryMatrix` | An atom claiming to be a stricter replacement is rejected if it adds a parameter-to-output edge. |
| What authority does it reach? | `authorityDelta`, `primitiveReport`, `nondeterministicObservations` | Capabilities and nondeterminism from the base set's labels. |
| Is it closed? | `closureOf` | Unlinked references, platform primitives, links and leaves used. |

A Rocq development in `packages/duc/coq` proves, with no admits and no added axioms, that the
builder preserves conservation and single assignment, that may-influence is sound, and that graph
non-interference is sound. It covers straight-line graphs; branches, loops, closures and async are
not mechanized yet. CI checks it (`.github/workflows/duc-coq.yml`).

## Storage and exchange

`packGraph` (`packages/duc/src/store.ts`) takes the canonical structure, strips annotations and
link targets, compacts it, and Brotli-compresses it. It returns
`{ root, identity, formatVersion, lifterVersion, structure, links, annotations? }`. `unpackGraph`
reverses it and refuses format versions it does not know.

There is also a **line form** for reading and writing graphs as text: `printLineForm`,
`parseLineForm`. A function's or class's name ends its line: `function v3 with v1 named "compare"`,
`op class:[] -> v4 named "C"`, and `named [key]` for one an object entry's computed key names.

The lifter is versioned (`LIFTER_VERSION`) but not frozen. A graph is self-contained, so a graph
from an older lifter stays valid; a better lifter may produce a different, equally valid graph for
the same contract.

## Interfaces

| Need | Use |
|---|---|
| Source to graph | `liftAtom(source, options?)` |
| Graph to TypeScript (the reference lowering) | `emitTypeScript(graph, signature?)` |
| Canonical form and names | `canonicalizeGraph`, `graphIdentity`, `graphRoot`, `ducBlockRoot`, `rootedGraph` |
| Choose operation names from a contract | `byMeaning(graph, contractSignature(contract))` |
| Pack and unpack | `packGraph`, `unpackGraph`, `printLineForm`, `parseLineForm` |
| Closure and links | `closureOf`, `linkReferences`, `checkSubmission` |
| Analyses | See the table above |
| Types | `inferTypes`, `parseType`, `assignable` |
| Structural similarity | `retrievalSignature`, `structuralDistance`, `rankStructurally` |

All are exported from `@yakcc/duc` (`packages/duc/src/index.ts`).
