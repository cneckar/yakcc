# @yakcc/compile

Assembles a TypeScript module from atoms in a registry, with a manifest that names every atom
used.

This is the older, text-based emission path. Lowering graphs to native code, WebAssembly, JVM
bytecode and other languages lives in `@yakcc/duc`; see
[docs/EMISSION.md](../../docs/EMISSION.md). This package is still what `yakcc compile`,
`yakcc build` and the `yakcc_compile` MCP tool use.

## Interfaces

| Export | Does |
|---|---|
| `assemble(entry, registry, backend?, options?)` | Resolves an entry atom's composition from the registry, orders the atoms by dependency (cycles are an error), and has the backend (default `tsBackend()`) emit one artifact carrying a provenance manifest. |
| `resolveComposition` | The traversal alone, without emission. |
| `buildManifest` | Builds a provenance manifest from a resolution. |
| `tsBackend()` | The TypeScript backend. |
| `assemblyScriptBackend()` | Compiles through AssemblyScript to wasm. Due for retirement in favor of the WasmGC backend in `@yakcc/duc`. |
| `withGraphSources`, `graphSourceOf` | Serve an atom's source from its graph (`emitTypeScript`) instead of stored text. |
| `analyzeProgramInfluence` | Combines per-atom influence summaries for an assembled program. |

A backend is `{ extension, emit(blocks) }`. It must be stateless and deterministic.

## The provenance manifest

One entry per atom in the artifact: its root, the hash of the contract it satisfies, its parent in
the decomposition, and its property tests. No entry names an author.

## How `assemble` works

It does not generate code. It looks up the entry, resolves its implementation and everything it
depends on, sorts them, calls `backend.emit`, and builds the manifest. If a dependency is missing
from the registry it fails; it never fills a gap.
