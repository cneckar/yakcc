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

1. **Route by size.** If it is a few trivial lines, write it. Otherwise search.
2. **Search for a whole capability first.** `yakcc_find_modules { need }` finds a root that covers
   it. This is where reuse pays off most.
3. **Search for a function.** `yakcc_resolve { intent: { title, description } }` with the most
   specific statement you can make.
4. **Act on the result:**

   | `confidence_tier` | Do |
   |---|---|
   | `auto_accept` | Use the returned atom. |
   | `candidate_list` | Read the top candidates' contracts; pick one only if it states exactly your need, otherwise treat as a miss. |
   | `no_candidates` | Split the need into two to four narrower needs and search each. |

5. **Never widen a query to force a match**, and never treat similarity as correctness. Read the
   contract.
6. **Use what you found.** `yakcc_reference { atom_id }` when the project has
   `.yakcc/manifest.json` (write only the import it returns, then run `yakcc build`); otherwise
   `yakcc_compile { atom_id }` and write the source it returns.
7. **Write what is new as an atom**: a contract (`spec.yak`), an implementation in the
   [strict subset](docs/ATOMS.md#the-strict-typescript-subset), and property tests. Check it is
   not a duplicate with `yakcc_check_duplicates`, then store it with `yakcc emit-atom <dir>`.

Without the MCP tools, the same loop works from a shell: `yakcc query "<need>"`,
`yakcc compile <id>`, `yakcc emit-atom <dir>`.

### Things to know

- Discovery reads the **local** registry at `.yakcc/registry.sqlite`. An empty result on a fresh
  project usually means it was never seeded: run `yakcc init`.
- Atoms you store are **pushed to a public commons** unless the project is airgapped
  (`"mode": "airgapped"` in `.yakccrc.json` or `YAKCC_AIRGAP=1`). Do not store code the user is not
  free to publish.
- The IDE hook records what you do but does not change your edits. Searching is your job.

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
- `scripts/pre-pr-check.sh` runs in CI and checks branch hygiene.
