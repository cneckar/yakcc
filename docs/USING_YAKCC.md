# Using yakcc

A walkthrough for using yakcc in your own project: install it, set a project up, search and reuse
atoms, shave your own code, share a registry with a team, and build a program. For the ideas
behind it, start at [ARCHITECTURE.md](ARCHITECTURE.md). For every flag and variable, see
[INTERFACES.md](INTERFACES.md).

## 1. Install

Requires Node 22 or later.

```bash
npm install -g @yakcc/cli
```

Or from a clone (needs pnpm 9):

```bash
git clone https://github.com/cneckar/yakcc.git && cd yakcc && pnpm install --frozen-lockfile && pnpm build
```

then put `packages/cli/dist` on your `PATH`, or call `node <clone>/packages/cli/dist/bin.js`.

Check it:

```bash
yakcc --help
```

## 2. Set up a project

From the project root:

```bash
yakcc init
```

This creates the project registry at `.yakcc/registry.sqlite`, seeds it, writes `.yakccrc.json`,
and wires any coding tools it detects. The full list of files it touches is in
[INTEGRATION.md](INTEGRATION.md#setting-up-a-project).

### Choose a mode first

`init` decides how the project talks to the network, and the default is the most connected one.

| Command | Mirrors atoms from the commons | Pushes atoms you shave to the commons | Sends hook telemetry |
|---|---|---|---|
| `yakcc init` | Yes | Yes | Yes |
| `yakcc init --peer <url>` | From that peer | Yes | Yes |
| `yakcc init --local` | No | Yes | Yes |
| `yakcc init --airgapped` | No | No | Yes, unless disabled below |

For no network use at all:

```bash
YAKCC_TELEMETRY_DISABLED=1 YAKCC_AIRGAPPED=1 yakcc init --airgapped
```

and keep `YAKCC_TELEMETRY_DISABLED=1` and `YAKCC_AIRGAPPED=1` exported in the shells and tools
that run yakcc afterwards. What is pushed and what telemetry contains are described in
[REGISTRY.md](REGISTRY.md#the-commons) and [INTEGRATION.md](INTEGRATION.md#telemetry). Atoms you
push become public-domain content; use airgapped mode for code you are not free to publish.

### Other `init` options

| Flag | Effect |
|---|---|
| `--target <dir>` | Set up a different directory |
| `--ide <list>` | Wire only these tools, for example `--ide claude-code,cursor` |
| `--skip-hooks` | Wire no tools |
| `--no-seed` | Start with an empty registry |

## 3. Check that it works

Search the seeded registry:

```bash
yakcc query "parse a bracketed list of integers" --top 5
```

You should get ranked atoms with scores. If you get none, see
[TROUBLESHOOTING.md](TROUBLESHOOTING.md).

If you use Claude Code, restart it in the project, ask it to write something, then:

```bash
yakcc telemetry --tail 5
```

A record per edit means the hook is running.

## 4. Reuse atoms while you code

With an agent, this happens through the MCP tools and the system prompt that `init` installs: the
agent searches before it writes. The loop it follows is in
[INTEGRATION.md](INTEGRATION.md#the-loop-an-agent-follows), and [AGENTS.md](../AGENTS.md) is a
short version to give an agent directly.

By hand:

1. Find an atom:

   ```bash
   yakcc query "validate an IBAN checksum"
   ```

2. Read its score against the [bands](REGISTRY.md#score-bands). At 0.85 or above it is a strong
   match; below 0.50, split your need into smaller ones and search again.

3. Get it as source. An agent does this with the `yakcc_compile` tool. From a shell, assemble a
   module from a contract file or contract id:

   ```bash
   yakcc compile my-contract.json --out src/vendor
   ```

A current limit: the IDE hook records what the agent does but does not yet stop it or substitute
an atom. Reuse depends on the agent following the prompt.

## 5. Shave your own code

One file:

```bash
yakcc shave src/util.ts
```

Each function that passes the [atom test](ATOMS.md#where-an-atom-ends) and the gates is stored
with a contract, tests and a graph, and is then findable by `yakcc query`. The command prints each
stored atom's root and a `stored:` count; `stored: 0` means nothing new went in. Shaving the same content
twice stores nothing new. Functions need a typed signature; a doc comment improves how they are
found.

Common outcomes:

- **Stored.** A new atom.
- **Pointer.** The registry already had it.
- **Rejected by a gate.** The property tests do not catch enough mutations, or the function does
  not lift faithfully. Add tests or simplify; see [SHAVING.md](SHAVING.md#the-gates).
- **`DidNotReachAtomError`.** A piece could not be split into atoms. See
  [TROUBLESHOOTING.md](TROUBLESHOOTING.md).

To write an atom directly instead of shaving it, see
[ATOMS.md](ATOMS.md#writing-an-atom-by-hand-or-by-model).

## 6. Share a registry

Serve yours:

```bash
yakcc federation serve --registry .yakcc/registry.sqlite --port 8787
```

Copy a teammate's or a team server's:

```bash
yakcc federation mirror --remote http://teammate.local:8787 --registry .yakcc/registry.sqlite
```

Every atom received is checked by recomputing its hash. To make a team server the place new atoms
are pushed, set `YAKCC_COMMONS_URL` to it.

Do not put one `registry.sqlite` on a network share for several people. Give each person a local
file and mirror between them.

## 7. Build a program

To a native executable (needs LLVM's `llc` and `clang`):

```bash
yakcc build --native src/main.ts -o main
```

Cross-compile with `--target`, for example `--target aarch64-linux`. Targets and their state are in
[EMISSION.md](EMISSION.md).

To a TypeScript module assembled from registry atoms, with a manifest naming every atom used:

```bash
yakcc compile examples/parse-int-list
```

## 8. Embedding providers

By default search uses a local model, `bge-small-en-v1.5`, downloaded once and then cached. It
needs no key and sends nothing anywhere.

To use a hosted model instead, set the provider before `init`:

```bash
export YAKCC_EMBEDDING_PROVIDER=openai YAKCC_EMBEDDING_MODEL=text-embedding-3-large OPENAI_API_KEY=<key>
```

Providers are `openai`, `voyage` (`VOYAGE_API_KEY`) and `openai-compatible` (also set
`YAKCC_EMBEDDING_BASE_URL` and `YAKCC_EMBEDDING_DIMENSION`; works with a local Ollama or vLLM). A
hosted provider receives the text of your contracts; yakcc prints a warning the first time, which
`YAKCC_EMBEDDING_DISCLOSURE_ACK=1` silences. `init` records the provider and model in
`.yakccrc.json`, never the key.

A registry is tied to the model that built it. After switching, re-embed:

```bash
yakcc registry rebuild
```

## 9. Running several processes

The registry is SQLite in write-ahead-log mode.

- **Readers never block.** Run as many `query`, `search`, `compile` and hook processes as you like.
- **One writer at a time.** `shave`, `bootstrap`, `registry rebuild`, `federation mirror` and
  `federation pull` take an advisory lock (`.yakcc/.write.lock`). A second writer waits up to 30
  seconds (`YAKCC_WRITE_LOCK_TIMEOUT_MS`) and then fails. A lock left by a killed process is
  detected and taken over; if that fails, delete the lock file.

## 10. See what it is doing

```bash
yakcc stats
```

summarizes hook activity: how many edits were seen, how many matched the registry, how many atoms
were created. `yakcc telemetry` lists the raw session files in `~/.yakcc/telemetry/`.

## 11. Remove yakcc

```bash
yakcc uninstall
```

removes everything `init` added to your tool configuration and keeps your data. Add `--purge` to
delete `.yakcc/` and `.yakccrc.json` too, which leaves the project as it was before `init`.

## Where to go next

- [TROUBLESHOOTING.md](TROUBLESHOOTING.md) when something does not work.
- [INTEGRATION.md](INTEGRATION.md) to wire yakcc into an agent or another tool.
- [ROADMAP.md](ROADMAP.md) for what is not finished.
