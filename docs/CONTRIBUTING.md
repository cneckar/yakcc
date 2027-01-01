# Contributing

## Orientation

Read these first, in order:

1. [ARCHITECTURE.md](ARCHITECTURE.md): the map and the design rules.
2. [ATOMS.md](ATOMS.md), [GRAPH.md](GRAPH.md), [LEAVES.md](LEAVES.md): the model.
3. [ROADMAP.md](ROADMAP.md): what is unfinished, in priority order. Pick from the "Next" lists.

Open work is tracked in [GitHub issues](https://github.com/cneckar/yakcc/issues).

## Setup

Node 22 and pnpm 9.

```bash
pnpm install
```

```bash
pnpm build
```

Some suites need external tools: LLVM (`clang`, `llc`, `opt`, `lld`) for the C front end and
native backend, a JDK for the JVM backend, `python3`, `go` and `cargo` for the language front
ends. Tests that need a missing tool skip. The native harness tests also run the other Linux
targets under QEMU (`qemu-user` and each target's cross C library and GCC, as pr-ci's test job
installs them).

## Ways to contribute

| Contribution | Where | Read |
|---|---|---|
| Shave a new source language | A front end in `packages/duc/src/raise-*.ts` | [SHAVING.md](SHAVING.md#front-ends), [LEAVES.md](LEAVES.md#what-a-front-end-must-do) |
| Add an emission target | A backend in `packages/duc/src/emit-*.ts` | [EMISSION.md](EMISSION.md), [LEAVES.md](LEAVES.md#what-a-backend-must-do) |
| Replace part of the runtime with shaved atoms | `packages/duc/src/atoms/`, `native-*.ts` | [LEAVES.md](LEAVES.md#everything-else-is-an-atom) |
| Improve discovery | `packages/registry`, `packages/discovery-search` | [REGISTRY.md](REGISTRY.md#discovery) |
| Wire an agent or IDE | `packages/mcp-registry`, `packages/hooks-*` | [INTEGRATION.md](INTEGRATION.md) |
| Add or run a benchmark | `bench/` | [BENCHMARKS.md](BENCHMARKS.md#rules-for-a-suite) |
| Contribute atoms | `yakcc shave`, `yakcc emit-atom` | [ATOMS.md](ATOMS.md#writing-an-atom-by-hand-or-by-model) |

## Rules for changes

- **Follow the [design rules](ARCHITECTURE.md#design-rules).** In particular: refuse rather than
  guess, fail loudly, and never implement in a backend an operation that should be an atom.
- **Anything that changes an identity is a format change.** That includes the leaf set, labels,
  canonical form and the operation-naming inference. It needs a new format version, a migration
  and a decision record ([DEC-DUC-FORMAT-001](decisions/DEC-DUC-FORMAT-001.md)).
- **Record decisions that constrain future work** as a file in [decisions/](decisions/README.md):
  the question, the decision, the evidence and the consequences. Cite its id in code with a
  `@decision` comment where the decision is applied.
- **Keep the docs true.** If a change makes a statement in `docs/` false, fix the statement in the
  same pull request. State tables in [ROADMAP.md](ROADMAP.md) are part of this.
- **Atom implementations stay in the [strict subset](ATOMS.md#the-strict-typescript-subset).**

## Testing a change

A pull request runs the tests that prove *its* change. The whole suite and whole-corpus sweeps run
on a schedule, not on each pull request.

Before pushing, aim for under ten minutes:

1. For each package you changed, lint, then typecheck (in that order; lint fixes can break types):

   ```bash
   pnpm --filter <package> lint
   ```

   ```bash
   pnpm --filter <package> exec tsc --noEmit
   ```

2. Run the tests your change selects:

   ```bash
   node scripts/pr-tests.mjs
   ```

   It runs the test files you changed and those named for the source files you changed
   (`X.ts` selects `X.test.ts` and `X-*.test.ts`), and a test that checks files it is not named
   for when you change those files (the script's `WATCHES`: `packages/duc/runtime/*` selects the
   runtime inventory's test, the discovery prompt and its decision record select the prompt's
   test, the math atoms' roots and the format and lifter versions select `operations.test.ts`, and
   a change to duc's `lift*`, `canonical*` or `emit-*` selects the tests that assert the shape they
   produce, `branch-line-form`, `exits`, `line-form`, `line-form-leniency` and compile's
   `emit-root`, about 15 s together, #2131; a change under shave's `src/names`, the purity rules,
   the slicer's records and root graphs, selects every `packages/cli` emit test that shaves a
   fixture and compile's `emit-root` and `emit-roundtrip`, #1667 12-27 22:10; any change to a
   source under `packages/duc/src`, its stored atoms included but not its tests or fixtures,
   selects every test of `packages/shave`, which lifts every function it finds through duc: six
   of shave's tests import no duc file and went red on main after #2904, #1667 01-01 02:02). In duc, registry,
   contracts, compile and shave, the packages the others build on, a changed source file also
   selects every test that imports it: in its own package by its path (a change to `lift.ts`
   selects 97 of duc's test files, among them `store.test.ts`, which #2664's change to the lift
   turned red with no pull request running it; #1667, 12-27), and in any other package through
   the package's name, where the entry takes an imported name from that file (`import { slice }
   from "@yakcc/shave"` names `universalize/slicer.ts`; a whole-module import names every file
   the entry re-exports; type-only imports name none). The
   heavy suites below are still left out. A change to `scripts/pr-tests.mjs` runs its own tests
   (`node --test scripts/pr-tests.test.mjs`). `--list` shows the selection without running.
   CI runs the selection in two parts on two runners (`--shard 1/2`, `--shard 2/2`: every second
   file in path order), and a package's part over 40 files runs with two vitest workers, each
   fork's heap capped at 6 GB (#2763).

3. If your change needs a heavy suite (the C and C++ shaves `raise-c-*` and `raise-cpp-*`,
   V8's built-ins on Node's heap `raise-turbofan-node`, Rust's std `raise-llvm-std`,
   `emit-llvm-shaved`, `emit-llvm-program`, `emit-llvm-node`, `typescript-native`, `atoms-v8`),
   name it on a `Tests:` line in the pull request description. Name only the ones your change is
   about. CI runs what you name.

   A change to the C front end (`packages/duc/src/raise-c.ts` or `c-files.ts`) also runs the two
   checks of the shaved V8 libraries, `atoms-v8` and `atoms-v8-torque`, in pr-ci's own job,
   `shaved-v8`. That job restores clang's outputs from the nightly (`YAKCC_CLANG_CACHE`), so only
   the raise runs again (#1664). To run them locally the same way, set `YAKCC_CLANG_CACHE` to a
   directory; the first run fills it.

Not for a pull request: the whole suite (`node scripts/nightly-tests.mjs`, or all of `packages/duc`),
`yakcc bootstrap`, the self-shave, and whole-corpus sweeps such as the full test262 run. If a
change could reach further than its tests (identities, a shared front end), say so in the
description; the scheduled run checks it.

## Sending a pull request

- Branch from `main`; do not commit to `main` directly.
- Commit messages in the imperative, referencing the issue.
- Put `Closes #<n>` in the description so the issue closes on merge.
- `pr-ci` must be green: lint, typecheck, build, the selected tests, and the airgap benchmark. A
  green `pr-ci` means mergeable; advisory and scheduled workflows do not block.

## Releases

See [RELEASE.md](RELEASE.md).

## License of contributions

Engine code is contributed under [Apache-2.0](../LICENSE). Atom content is dedicated to the public
domain under [The Unlicense](../LICENSE-ATOMS). New source files start with
`// SPDX-License-Identifier: Apache-2.0`. Code vendored from another project keeps its own
license and is listed in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).
