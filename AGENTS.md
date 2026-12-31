# AGENTS

For coding agents: how to use yakcc while building software, and how to work in this repository.
People should start at [README.md](README.md).

## What yakcc is, in four sentences

Software is a graph of small content-addressed **atoms**. Projects are shaved into atoms and
cataloged in a searchable registry. Before writing code, you look there; what you do write, you
write as atoms and contribute. Any root of the graph can be emitted as a program in several
languages and binary formats.

## Using yakcc when you write code

If the `yakcc_*` tools are available, follow this for every generic operation (parsing,
validating, hashing, encoding, date math, data-structure helpers). The full instructions are
[docs/system-prompts/yakcc-discovery.md](docs/system-prompts/yakcc-discovery.md).

1. **Route by size.** If you can write it correctly in about 15 lines or fewer, write it now and
   call no tool. Otherwise name the capability, with no code.
2. **Search at module size.** `yakcc_find_modules { need, examples }`: the need in one or two
   sentences, and example calls from the task (`{ args, returns }` or `{ args, throws: true }`).
3. **Answer `PICK <n>` or `NONE`** after every search, before writing. Never widen a query to force
   a match.
4. **Decide by running, not by score.** With two or more examples the result carries a `decision`:
   reuse the one candidate it names; never reuse one that fails an example. Scores do not decide.
5. **Single functions:** `yakcc_resolve { intent: { title, description } }` only for a
   function-sized need over the 15-line rule that no module covers; reuse an atom only if its
   contract (`yakcc_get_atom`) states exactly your need.
6. **Use what you found.** `yakcc_reference { atom_id }` when the project has
   `.yakcc/manifest.json` (write only the import it returns, then run `yakcc build`); otherwise
   `yakcc_compile { atom_id }` and write the source it returns.
7. **Write what is new as an atom**: a contract (`spec.yak`), an implementation in the
   [strict subset](docs/ATOMS.md#the-strict-typescript-subset), and property tests. Check it is
   not a duplicate with `yakcc_check_duplicates`, then store it with `yakcc emit-atom <dir>`.
   Checking again with `root` (the stored root) records the near and equivalent neighbors as
   links in the registry. `emit-atom` also fingerprints the stored atom, so a later check finds it.

Without the MCP tools, the same loop works from a shell: `yakcc query "<need>"`,
`yakcc compile <id>`, `yakcc emit-atom <dir>`.

### Things to know

- Discovery reads the **local** registry at `.yakcc/registry.sqlite`. An empty result on a fresh
  project usually means it was never seeded: run `yakcc init`.
- Atoms you store are **sent to a public commons** when the project is in `global` mode, the
  default. `"mode": "local"` or `"airgapped"` in `.yakccrc.json`, or `YAKCC_AIRGAP=1`, sends
  nothing. Do not store code the user is not free to publish in a `global` project.
- In Claude Code, the prompt hook searches the module library for every request and shows the
  top candidates with it; a search by the request's words need not be repeated. **A shown module
  that does what is asked is used, at any size**: `yakcc_get_module({ id, into: "<file>", append:
  "<code that calls it>" })` writes it into the file with everything it needs and no imports, then
  the code that calls it. If none fits or you cannot tell, search by need-spec,
  `yakcc_find_modules({ spec })`, before writing, and use the module it decides
  (DEC-NEED-SPEC-001). If none fits, write it, starting the code with
  `// yakcc: NONE <the reason>`. Until you fetch or spec-search, the edit hook denies a code write, a NONE included, and after a spec search that decided a module, until you fetch that module (DEC-HOOK-REUSE-GATE-001); it never
  rewrites an edit. On code over about 15 lines it may name existing atoms for you to answer
  `PICK <n>` or `NONE`.
- How to write a picked atom into the project, and how to emit a new one (steps 6 and 7), is
  returned by `yakcc_emission_guide`: call it once before either.
- The rules above are DEC-V3-DISCOVERY-D4-001 revision 6
  ([docs/decisions/DEC-V3-DISCOVERY-D4-001.md](docs/decisions/DEC-V3-DISCOVERY-D4-001.md)), from
  the B11–B14 measurements.

## Where to look things up

| Question | Document |
|---|---|
| Every command, tool, endpoint and variable | [docs/INTERFACES.md](docs/INTERFACES.md) |
| What an atom is and how to write one | [docs/ATOMS.md](docs/ATOMS.md) |
| The graph, identity, links | [docs/GRAPH.md](docs/GRAPH.md) |
| The leaf operations | [docs/LEAVES.md](docs/LEAVES.md) |
| How packages fit together | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| What works and what does not yet | [docs/ROADMAP.md](docs/ROADMAP.md) |

## Working in this repository

### Before you change anything

- Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#design-rules). The design rules are not
  negotiable inside a task; a change that needs to break one needs a decision record and the
  user's agreement first.
- Check [docs/ROADMAP.md](docs/ROADMAP.md) for whether what you are about to build already exists
  in partial form. Much does, in `packages/duc`.

### Rules that catch agents out

- **Refuse, do not guess.** When a front end or backend meets a construct it cannot represent
  exactly, throw a typed error with a reason. Do not emit an approximation, and do not drop it.
- **Do not implement an operation inside a backend.** If it is not a
  [leaf](docs/LEAVES.md), it is an atom, and atoms are shaved from real source, not written.
- **The hand-written native runtime is frozen.** Nothing is added to `packages/duc/runtime`: no
  built-in, no fast path, no engine feature. Speed and memory come from atoms shaved from real
  source or from how the lowering writes code. Its line count equals a ceiling that only falls
  (`runtime-inventory.test.ts`); deleting runtime code lowers the ceiling in the same change.
- **Do not change anything that feeds an identity** (leaf set, labels, canonical form, operation
  naming) without a format version bump. See
  [DEC-DUC-FORMAT-001](docs/decisions/DEC-DUC-FORMAT-001.md).
- **Do not weaken a gate to make a test pass.** If the conservation or mutation gate rejects, the
  atom is wrong or the gate has a bug; find out which.
- **Do not skip, disable or loosen a test to get green.**
- **Benchmarks:** state the bar before running, never build the corpus from the answers, and
  report a miss as a miss ([docs/BENCHMARKS.md](docs/BENCHMARKS.md#rules-for-a-suite)).
- **Keep the docs true** in the same change, including the state tables in the roadmap.
- **"Works" means the ship gate says so.** A capability a user reaches through the CLI or the MCP
  server has a step in [bench/ship-gate](bench/ship-gate/README.md), run against the packed
  package in an empty directory. When your change closes a gap, flip its entry in
  `expected.json` in the same pull request; when you add a user-facing capability, add its step.

### Commands

Build everything:

```bash
pnpm install && pnpm build
```

Lint and typecheck one package (lint first):

```bash
pnpm --filter <package> lint && pnpm --filter <package> exec tsc --noEmit
```

Run the tests your change selects:

```bash
node scripts/pr-tests.mjs
```

Do not run the whole suite, `yakcc bootstrap` or a whole-corpus sweep as part of a normal change;
they take a long time and run on a schedule. Details in
[docs/CONTRIBUTING.md](docs/CONTRIBUTING.md#testing-a-change).

### Git

- Work on a branch, never on `main`.
- One logical change per pull request, with `Closes #<n>`.
- `scripts/pre-pr-check.sh` runs in CI and checks branch hygiene. A pull request that deletes files
  says why in its description, on a line `Intentional deletions: <why>`.
- A pull request that touches the lift, the shave, canonical form or a contract's content says in
  its description, on a line of its own, `Shave output changes: <which kind>` or `Shave output does
  not change` ([DEC-VERIFY-CI-GATE-001](docs/decisions/DEC-VERIFY-CI-GATE-001.md)).
- A pull request that moves the pinned roots' readable key (`READABLE_VERSION`, the lifter's or the
  graph format's version, TypeScript's, or a lock or graph root in `bench/starter-pack/admitted.json`)
  says `Readable key changes` on a line of its own, and merges when it is green, at any hour. Whoever
  merges it opens the pin's pull request as soon as `starter-seed` has published that commit's seed:
  until the pin, no pinned root's seeded text is served (#1667).
