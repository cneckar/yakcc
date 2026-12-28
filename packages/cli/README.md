# @yakcc/cli

> **Shave once, reuse forever.**

The `yakcc` command. Yakcc treats software as a graph of small, content-addressed atoms: shave a
project into atoms, catalog them in a searchable registry, have coding agents look there before
they write, and emit any root of the graph as a program.

## Install

```bash
npm install -g @yakcc/cli
```

Requires Node 22 or later.

## Quick start

```bash
yakcc init
```

creates `.yakcc/` in the project, seeds a local registry, and wires the coding tools it detects.

**Network use.** By default `init` mirrors atoms from `https://registry.yakcc.com`, pushes atoms
you shave back to it as public-domain content, and sends anonymized hook telemetry. Use
`yakcc init --local` to send nothing, `yakcc init --airgapped` to also fetch nothing, and
`YAKCC_TELEMETRY_DISABLED=1` to turn telemetry off: that variable stops only telemetry, so a
default project still sends the atoms you shave.

## Common commands

| Command | Does |
|---|---|
| `yakcc init` | Set up a project |
| `yakcc shave <file>` | Shave a source file into atoms |
| `yakcc query <text>` | Search the registry by meaning |
| `yakcc compile <entry>` | Assemble a module from registry atoms |
| `yakcc build --native <entry> -o <out>` | Build a program into a native executable |
| `yakcc emit-atom <dir>` | Validate and store a hand-written atom |
| `yakcc federation serve` / `mirror` / `pull` | Exchange atoms with another registry |
| `yakcc registry rebuild` | Re-embed after changing the embedding model |
| `yakcc stats` | Summarize what the hook has seen |
| `yakcc uninstall [--purge]` | Remove yakcc from a project |

`yakcc --help` lists everything. Exit code 0 is success, 1 is a usage or runtime error.

## Documentation

- Walkthrough: [docs/USING_YAKCC.md](https://github.com/cneckar/yakcc/blob/main/docs/USING_YAKCC.md)
- Every command, tool and variable: [docs/INTERFACES.md](https://github.com/cneckar/yakcc/blob/main/docs/INTERFACES.md)
- Troubleshooting: [docs/TROUBLESHOOTING.md](https://github.com/cneckar/yakcc/blob/main/docs/TROUBLESHOOTING.md)
- How it works: [docs/ARCHITECTURE.md](https://github.com/cneckar/yakcc/blob/main/docs/ARCHITECTURE.md)

## License

The engine (this package) is under the [Apache License 2.0](./LICENSE). Atom content in a registry
is public domain under [The Unlicense](./LICENSE-ATOMS).

`dist/` bundles three third-party packages: `@xenova/transformers` (Apache-2.0), `@huggingface/jinja`
(MIT) and `@noble/hashes` (MIT). Their notices are in [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md).
