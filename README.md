# Yakcc

[![PR CI](https://github.com/cneckar/yakcc/actions/workflows/pr-ci.yml/badge.svg)](https://github.com/cneckar/yakcc/actions/workflows/pr-ci.yml)

**Shave once, reuse forever.** Yakcc treats software as a graph of small, content-addressed
**atoms**. Any project can be shaved down to its atoms, the atoms go into a shared, searchable
registry, coding agents look there before they write anything, and any root in the graph can be
emitted again as a program in the language or binary format you need.

The name is a yak-shave joke that is also the thesis: do the shave once, for everyone.

## In two minutes

In your project, with Node 22:

```sh
npx @yakcc/cli init
```

1. `init` seeds a local registry with the starter pack (functions shaved from published npm
   packages, each checked against the package it came from) and wires up the coding agents it
   finds. Each agent is one of three things ([INTEGRATION](docs/INTEGRATION.md#ide-support)):
   - **Supported:** Claude Code. `init` writes the MCP server, the hooks and a short set of rules
     in the project, and yakcc is run in Claude Code on every change.
   - **Set up, not run in the agent:** Windsurf (now Devin Desktop) and Cursor (now Grok Build),
     with `init --ide windsurf` or `--ide cursor`. The MCP server and the same rules are written
     where each one's documentation of 2026-12-28 says it reads them, and a server started from
     those files answers. No one has watched the agents use them yet.
   - **Not set up:** Cline, Continue and Aider. `init` does not write the MCP and rules
     files they read: add the MCP server to them by hand.
2. Open your agent and ask for something generic: format a byte count, format a duration, escape
   a JSON Pointer token.
3. The agent looks it up first. A match is run on example calls from your task, when it gives
   some, before it is offered, and the agent writes it into your file. What it writes that is new
   can go back as an atom.

Trying it for the first time, with Claude Code? [The first ten minutes](docs/FIRST-TEN-MINUTES.md)
walks you through it: install, what you will see, three requests to try, how to tell it is working,
what is sent, and how to leave.

By default, atoms your project stores are sent to the public commons, dedicated to the public
domain, along with hook telemetry (hashes, scores and counts, never source or prompt text).
About one session in ten runs without yakcc, to measure what it saves.
`yakcc init --local` sends nothing, and has no such sessions. `yakcc init --airgapped` also fetches nothing, so it takes the
seed from `--seed-file`; once `init` is done, the agent's lookups need no network. A download of the seed that
goes 30 s without a byte is given up, with the reason and how to pass the file instead.

### What this release does, and does not do yet

**Each claim this release makes, its bar and its latest result, misses included:**
[yakcc.com/numbers](https://yakcc.com/numbers), generated from the measurements.

**Works, and is gated** ([bench/ship-gate](bench/ship-gate/README.md)):
`init` on macOS, Linux and Windows; lookup and fetch through MCP; shaving TypeScript and
JavaScript; emitting a root as one TypeScript module with its provenance; mirroring the public
commons, and running with no network at all.

**Experimental:** in the code, but outside this release's promise and gates. This covers native
executables on Linux, the other emit targets (LLVM IR, WasmGC, JVM, Python, Go, Rust), and
shaving C.

**Planned:** shaving C++, Rust and Python; machine-checked proofs (in this release, a starter atom
is tested against the published function it was shaved from); federation between registries;
[findings](docs/FINDINGS.md) and [improvements](docs/IMPROVEMENTS.md).

## The four parts

| | Part | What it does | Start here |
|---|---|---|---|
| 1 | **Shave and catalog** | Take a project apart into atoms, record the graph between them, index every useful root with a vector embedding, and store it in a registry that mirrors to a shared commons. | [docs/SHAVING.md](docs/SHAVING.md), [docs/REGISTRY.md](docs/REGISTRY.md) |
| 2 | **Discover while building** | An MCP server, IDE hooks and a system prompt make a coding agent search the registry before it generates code, and contribute what it does write back as atoms. | [docs/INTEGRATION.md](docs/INTEGRATION.md) |
| 3 | **Emit anywhere** | Lower a graph deterministically to TypeScript, LLVM IR and native executables (standard `llc` and linker), WasmGC, JVM class files, and Python, Go or Rust source. | [docs/EMISSION.md](docs/EMISSION.md) |
| 4 | **Measure** | Benchmarks that hold the project to its goals: no workflow change, cheaper than generating code, less code, less attack surface. | [docs/BENCHMARKS.md](docs/BENCHMARKS.md) |

The model underneath all four is in three short documents:

- [docs/ATOMS.md](docs/ATOMS.md): what an atom is, how it is identified, and where shaving stops.
- [docs/GRAPH.md](docs/GRAPH.md): the graph an atom lifts to, its identity and root, and how atoms link.
- [docs/LEAVES.md](docs/LEAVES.md): the small fixed set of operations at the bottom of every graph, and why it is that set.

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) shows how the packages fit together.
[docs/ROADMAP.md](docs/ROADMAP.md) says what works today, what is partial, and what is next.
Two planned extensions are designed there: [findings](docs/FINDINGS.md) (known bugs and
vulnerabilities attached to the atoms that exhibit them) and
[improvements](docs/IMPROVEMENTS.md) (a better root registered against the one it replaces, with
proof).

## Quick start

Requires Node 22. The CLI is published as `@yakcc/cli`, an alpha (`npm view @yakcc/cli version` gives the current one):

```sh
npm install -g @yakcc/cli
```

To run from a clone instead (needs pnpm 9), build and put `packages/cli/dist` on your `PATH`:

```sh
pnpm install && pnpm build
```

Set up a project (creates `.yakcc/`, wires detected IDE integrations, seeds the registry):

```sh
yakcc init
```

Search what the registry already holds. Each line is a package's function (a root), nearest first:

```sh
yakcc query "format a number of bytes as a human-readable string"
```

```sh
yakcc query "parse a cookie header into an object"
```

```sh
yakcc query "validate an email address"
```

Shave a file into atoms and search for them:

```sh
yakcc shave src/my-module.ts
```

```sh
yakcc query "parse a bracketed list of integers"
```

Assemble a module from registry atoms, from a directory holding a contract (`spec.yak`; this
repository's `examples/parse-int-list` is one, copy it to try), or build a program to a native
executable (needs LLVM's `llc` and `clang`; the first build on a machine also builds the runtime,
about four minutes):

```sh
yakcc compile examples/parse-int-list
```

```sh
yakcc build --native src/main.ts -o main
```

The full walkthrough is [docs/USING_YAKCC.md](docs/USING_YAKCC.md). Every command, MCP tool,
HTTP endpoint and environment variable is listed in [docs/INTERFACES.md](docs/INTERFACES.md).

### What `init` turns on

By default a project runs in **global** mode: it mirrors atoms from `https://registry.yakcc.com`,
sends atoms you shave back to it as public-domain content, and sends anonymized hook telemetry
(hashes and scores, never source or prompt text) to `https://metrics.yakcc.com`. About one
session in ten runs without yakcc, to measure what it saves
([the holdout](docs/INTEGRATION.md#the-holdout)). `init` says so once. `yakcc init --local` sends nothing; `yakcc init --airgapped`, or `YAKCC_AIRGAP=1`, also
fetches nothing. See [docs/REGISTRY.md](docs/REGISTRY.md#the-commons) and
[docs/INTEGRATION.md](docs/INTEGRATION.md#telemetry).

## Why you can trust a reused atom

An atom is not offered because it looks right. It is offered because it ran right, on your inputs.

- **It says what it does.** Every atom has a contract: typed inputs and outputs, pre- and
  postconditions, and its effects. The effects are derived from its code, not written by hand; an
  empty list means it touches nothing outside its arguments.
- **It carries its tests, and says whether they ran.** Every atom ships property tests
  (fast-check), and a registry re-runs them before it calls the atom `conforming`. The header of
  emitted code gives the atom's recorded test runs; an atom whose tests never ran says
  `no recorded tests`, which today is every atom shaved from a package.
- **Its name is its content.** An atom's id is a hash of its code. The same id is always the same
  bytes, and a registry recomputes the hash of everything it receives and refuses a mismatch.
- **It is run on your examples before it is offered.** When your agent searches with example calls
  from the task, candidates are run on them, in a separate context, before any is offered as a
  match. One that fails an example is not offered. One that could not be run in time is shown as
  not run, never as passing. A description can be wrong or planted; your own examples cannot.
- **A stranger's word is labelled.** An atom from a peer that has not reproduced its own evidence is
  marked `claimed` and ranked last.
- **What lands in your project is readable.** The emitted TypeScript imports nothing, and is headed
  with the atom's hashes and contract, which any registry holding the atom writes the same; it is
  recorded in `yakcc.lock.json` with its verification status, so a reviewer sees where each line
  came from.
- **What it reaches is named.** The header names every global the emitted code reads beyond the
  language (`uses: Date, TextEncoder`), or says it is pure. A starter-pack atom is either pure, or reads only a
  deterministic standard global or `Date` on a value passed in, and says so on its card
  (`uses: TextEncoder`). Neither is called pure.

What this does not give you:

- **A proof.** Property tests and your examples check behaviour on the inputs they try.
  Machine-checked proofs are planned, not part of this release.
- **Isolation.** Running a candidate on your examples is running code from the registry, in a
  `node:vm` context inside the yakcc process. That context has no host globals and a time limit,
  but it is not a security boundary.

## Principles

1. **Content is identity.** An atom is named by the hash of what it is. There are no versions, no
   package names and no owners. A better implementation is a new atom that wins selection; the old
   one is never deleted.
2. **The embedding is only an index.** Vector search finds candidates. It never decides that two
   things are the same or that one is correct.
3. **Shave everything, write nothing by hand.** Every operation above the leaves is an atom shaved
   from the source that really implements it, including the language runtime itself.
4. **Refuse, do not guess.** A front end that cannot represent a construct faithfully says so. A
   reference it cannot resolve is recorded in the graph, never dropped.
5. **Same graph, same bytes.** Lifting, canonical form, identity and every lowering are
   deterministic.
6. **Minimum surface.** A program carries only the atoms it reaches.

## Repository layout

| Path | Contents |
|---|---|
| `packages/` | The engine. See the package map in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#package-map). |
| `bench/` | Benchmark suites. See [docs/BENCHMARKS.md](docs/BENCHMARKS.md). |
| `bootstrap/` | The manifest of yakcc shaved by itself (`expected-roots.json`) and a seed registry. |
| `examples/` | Small end-to-end demos. |
| `docs/` | This documentation, the [decision records](docs/decisions/README.md) and the discovery [system prompt](docs/system-prompts/yakcc-discovery.md). |
| `website/` | The public site. |

## Contributing

See [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md). Agents working in this repository or wiring
yakcc into their own workflow should read [AGENTS.md](AGENTS.md).

## License

- **The engine** (everything that shaves, stores, searches and emits) is under the
  [Apache License 2.0](LICENSE).
- **Atom content** (anything in a registry, including `packages/seeds/src/blocks/**` and what
  `bootstrap/expected-roots.json` refers to) is dedicated to the public domain under
  [The Unlicense](LICENSE-ATOMS).

- **Other projects' code** kept here to be shaved, and the atoms shaved from it, stay under their
  own licenses: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

The engine is a tool with conventional copyright. The registry is a commons.
[docs/PRIOR_ART.md](docs/PRIOR_ART.md) is a dated description of ten early mechanisms, published as
prior art against third-party claims.
