# Architecture

How the parts of yakcc fit together, and which package does what. Each part has its own document
with detail and interfaces; this one is the map.

## The flow

```
        source code                      a described need
   (TS, JS, C, C++, Rust, Python)        (from an agent or a person)
              │                                   │
              ▼                                   ▼
   ┌─────────────────────┐              ┌───────────────────┐
   │  1. SHAVE           │              │  2. DISCOVER      │
   │  front end → lift   │              │  MCP tools, hook, │
   │  decompose → gates  │              │  system prompt    │
   └──────────┬──────────┘              └─────────┬─────────┘
              │ atoms + graphs + links            │ query
              ▼                                   ▼
   ┌───────────────────────────────────────────────────────┐
   │  REGISTRY  (one SQLite file)                          │
   │  atoms · graphs · links · vector index · evidence     │
   └──────────┬──────────────────────────────┬─────────────┘
              │ mirror / push                │ a root and its closure
              ▼                              ▼
   ┌─────────────────────┐        ┌─────────────────────────┐
   │  COMMONS and peers  │        │  3. EMIT                │
   │  (HTTP federation)  │        │  TypeScript · LLVM IR → │
   └─────────────────────┘        │  native · WasmGC · JVM ·│
                                  │  Python · Go · Rust     │
                                  └─────────────────────────┘

   4. MEASURE: benchmarks and CI hold every arrow above to the project's goals.
```

New code an agent writes re-enters at the top left: it is written as atoms and shaved like
anything else.

## The model in one paragraph

An [atom](ATOMS.md) is a contract, an implementation and evidence, named by the hash of its
content. Its implementation lifts to a [graph](GRAPH.md) of values and operations. Operations are
either [leaves](LEAVES.md), a small fixed set every backend implements exactly, or references to
other atoms. Links between atoms make a project one large graph; any closed atom is a root that can
be emitted alone. Nothing has a version, an owner, or a name other than its hash.

## The layers

Each layer depends only on those below it.

| Layer | Packages | Role |
|---|---|---|
| **Applications** | `cli`, `mcp-registry`, `hooks-*` | What people and agents run. |
| **Pipelines** | `shave`, `compile`, `federation`, `hooks-base` | Shaving, assembling, exchanging, integrating. |
| **Store and search** | `registry`, `discovery-search` | Persistence, indexing, ranking. |
| **Graph** | `duc` | Lifting, identity, analyses, every backend. Depends on nothing else in the workspace. |
| **Vocabulary** | `contracts`, `ir` | Contracts, hashes, embeddings, the strict subset. |

## Package map

### Vocabulary

| Package | Role | Main interfaces |
|---|---|---|
| `@yakcc/contracts` | The data model: contracts, evidence manifests, canonical JSON, BLAKE3 addresses, embedding providers. | `specHash`, `blockMerkleRoot`, `canonicalAstHash`, `validateSpecYak`, `createLocalEmbeddingProvider` |
| `@yakcc/ir` | The strict TypeScript subset and the block-directory parser. | `validateStrictSubset`, `parseBlockTriplet` |

### Graph

| Package | Role | Main interfaces |
|---|---|---|
| `@yakcc/duc` | The graph layer: lifting, canonical form and roots, the leaf set, analyses, front ends for C, C++, Rust, Python and V8 built-ins, and every emission backend. The largest package. | `liftAtom`, `graphRoot`, `closureOf`, `LEAF_FUNCTIONS`, `emitTypeScript`, `emitLlvmBoxed`, `emitWasmGc`, `buildProgram` |
| `@yakcc/node-platform` | Shaves Node's own built-in library and classifies its internal bindings. | `shaveNodeModule`, `BINDINGS` |

### Store and search

| Package | Role | Main interfaces |
|---|---|---|
| `@yakcc/registry` | SQLite storage with a vector index: atoms, graphs, links, occurrences. | `openRegistry`, `Registry.storeBlock`, `Registry.findCandidatesByQuery` |
| `@yakcc/discovery-search` | Scoring, banding and ranking that also runs in a browser; module-scale search. | `rankCandidates`, `assignScoreBand`, `deriveConfidenceTier`, `searchModules` |
| `@yakcc/seeds` | 26 hand-written example atoms and a loader. | `seedRegistry` |

### Pipelines

| Package | Role | Main interfaces |
|---|---|---|
| `@yakcc/shave` | Source to atoms: intent, decompose, slice, gates, store, link. | `shave`, `universalize`, `shavePackage`, `isAtom` |
| `@yakcc/variance` | Mutation testing and ranking between competing atoms. | `runMutationTesting`, `varianceScore` |
| `@yakcc/federation` | Registry exchange over HTTP, the wire format, receiver checks. | `serveRegistry`, `mirrorRegistry`, `pullBlock`, `checkSharedSubmission` |
| `@yakcc/compile` | Assembles a TypeScript module from registry atoms with a provenance manifest. | `assemble`, `resolveComposition` |
| `@yakcc/hooks-base` | The integration library: resolve, substitute, atomize, enforcement, telemetry. | `yakccResolve`, `executeRegistryQueryWithSubstitution`, `atomizeEmission` |

### Applications

| Package | Role |
|---|---|
| `@yakcc/cli` | The `yakcc` command. Bundles the packages above. The only package the release workflow publishes. |
| `yakcc` | An unscoped wrapper around the CLI. Not published. |
| `@yakcc/mcp-registry` | The MCP server. Bundled into the CLI and run as `yakcc mcp`. |
| `@yakcc/hooks-claude-code`, `-cursor`, `-windsurf`, `-cline`, `-continue`, `-aider`, `-codex` | Per-IDE adapters over `hooks-base`. See [INTEGRATION.md](INTEGRATION.md#ide-support) for which do anything yet. |

### Verification

| Package | Role | State |
|---|---|---|
| `@yakcc/verify-l2` | Proves a contract over its graph with Z3. | Built; not called by the product. |
| `@yakcc/proof-verifier` | Verifier identity, proof runners, signed attestations. | Library only. |
| `@yakcc/proof-market` | Bounty state machine. | Three CLI verbs; economics not connected. |

### Older language paths

These predate the graph front ends and backends in `@yakcc/duc` and work on strict-subset
TypeScript text. New work does not go here.

| Package | Role | State |
|---|---|---|
| `@yakcc/shave-python`, `@yakcc/shave-rust` | Raise one function to strict-subset TypeScript. | Used by `yakcc shave --target`. |
| `@yakcc/shave-go` | The same for Go. | No callers. |
| `@yakcc/compile-python` | Lower strict-subset TypeScript to Python. | Used by `yakcc compile --target python`, `yakcc roundtrip`. |
| `@yakcc/compile-go`, `@yakcc/compile-rust` | The same for Go and Rust. | No callers. |

## Where things are stored

| Location | Contents |
|---|---|
| `<project>/.yakcc/registry.sqlite` | The project registry |
| `<project>/.yakcc/manifest.json`, `.yakcc/atoms/` | By-reference manifest and the atoms `yakcc build` materializes from it |
| `<project>/.yakcc/enforcement.json` | Optional hook enforcement overrides |
| `<project>/.yakcc/shave-cache/` | Cached intent extraction |
| `<project>/.yakccrc.json` | Project mode, peers, installed hooks, embedding provider |
| `~/.yakcc/telemetry/` | Hook telemetry, one file per session |
| `bootstrap/expected-roots.json` | The manifest of yakcc shaved by itself |

## Design rules

These hold across every package. A change that breaks one needs a decision record.

1. **Content is identity.** No versions, names or owners.
2. **Registries only grow.**
3. **The embedding is an index, never a verdict.**
4. **Leaves are few, exact and listed in one place.** Everything else is a shaved atom.
5. **A front end raises; it does not decompose.** Decomposition happens once, in shave.
6. **Refuse with a reason. Never guess, never drop.**
7. **Determinism everywhere**: lift, canonical form, identity, lowering.
8. **Trust by recomputing.** A receiver checks; it does not believe.
9. **Loud failure.** A backend that cannot lower a construct throws a typed error. It never emits
   something approximately right.

Decisions that shaped the graph layer are recorded in [decisions/](decisions/README.md).

## Reading order

| If you want to | Read |
|---|---|
| Understand the model | [ATOMS.md](ATOMS.md), [GRAPH.md](GRAPH.md), [LEAVES.md](LEAVES.md) |
| Shave a project | [SHAVING.md](SHAVING.md) |
| Search or run a registry | [REGISTRY.md](REGISTRY.md) |
| Wire yakcc into an agent | [INTEGRATION.md](INTEGRATION.md), [../AGENTS.md](../AGENTS.md) |
| Emit code or add a backend | [EMISSION.md](EMISSION.md), [LEAVES.md](LEAVES.md#what-a-backend-must-do) |
| Add a source language | [SHAVING.md](SHAVING.md#front-ends), [LEAVES.md](LEAVES.md#what-a-front-end-must-do) |
| Know what is trusted | [VERIFICATION.md](VERIFICATION.md) |
| See what is planned beyond the four parts | [FINDINGS.md](FINDINGS.md), [IMPROVEMENTS.md](IMPROVEMENTS.md) |
| Add or run a benchmark | [BENCHMARKS.md](BENCHMARKS.md) |
| Look up a command, tool, endpoint or variable | [INTERFACES.md](INTERFACES.md) |
| See what is unfinished | [ROADMAP.md](ROADMAP.md) |
| Use yakcc in a project | [USING_YAKCC.md](USING_YAKCC.md), [TROUBLESHOOTING.md](TROUBLESHOOTING.md) |
