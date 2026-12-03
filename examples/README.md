# Examples

Small end-to-end demos. Each is a workspace package with its own README and tests.

| Example | Shows |
|---|---|
| [parse-int-list](parse-int-list/README.md) | Assembling a runnable module from registry atoms with `yakcc compile`. The best first example. |
| [json-schema-validator](json-schema-validator) | A JSON Schema validator written in atom style; the subject of the `B2-bloat` benchmark. |
| [v0.7-mri-demo](v0.7-mri-demo/README.md) | The shave pipeline end to end on a small argument parser: intent, decompose, slice, store, reassemble. |
| [v1-federation-demo](v1-federation-demo/README.md) | Two registries: shave on one, serve, mirror to the other, and compile byte-identical output on both. |
| [v2-self-shave-poc](v2-self-shave-poc/README.md) | yakcc recompiled from its own atoms (`yakcc compile-self`) and the two-pass equivalence check. |
| [v1-wave-3-wasm-lower-demo](v1-wave-3-wasm-lower-demo/README.md) | Test support for the AssemblyScript wasm backend in `@yakcc/compile`. Not a usage example; that backend is due for retirement. |

For native executables, WebAssembly and other targets, see [docs/EMISSION.md](../docs/EMISSION.md).
