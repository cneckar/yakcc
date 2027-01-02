# Using yakcc

A walkthrough for using yakcc in your own project: install it, set a project up, search and reuse
atoms, shave your own code, share a registry with a team, and build a program. For the ideas
behind it, start at [ARCHITECTURE.md](ARCHITECTURE.md). For every flag and variable, see
[INTERFACES.md](INTERFACES.md). For a first try with Claude Code, [FIRST-TEN-MINUTES.md](FIRST-TEN-MINUTES.md) is
shorter.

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

`init` decides how the project talks to the network. There are three modes, and the default is the
connected one, because contributing back is the point of the project.

| Mode | Set by | Fetches | Sends |
|---|---|---|---|
| `global` | the default; `yakcc init --global`; `--peer <url>` | the seed, the embedding model; the commons when the agent's `yakcc_resolve` asks it | new atoms to the commons; hook telemetry |
| `local` | `yakcc init --local` | the seed, the embedding model | **nothing** |
| `airgapped` | `yakcc init --airgapped`; for one run, `YAKCC_AIRGAP=1` | **nothing** | **nothing** |

The rule to remember: **`local` means nothing leaves this machine; `airgapped` means nothing
leaves and nothing is fetched.**

- A `global` init prints, once, what will be sent and how to stop it. Atoms you send become
  public-domain content ([LICENSE-ATOMS](../LICENSE-ATOMS)), so use `--local` for code you are not
  free to publish.
- `YAKCC_AIRGAP=1` is the one offline switch. It overrides the project's mode for every command,
  the hook and the MCP server. It is not recorded: an `init` run under it is airgapped for that
  run and says so, and the project's file keeps its mode (a new one says `global`), so once the
  variable is gone the project is what it was. If the agent reports no module index, check for it
  in the shell that started the agent; the lookup's answer names it. An airgapped `init` seeds
  from `--seed-file <file>` and needs the embedding model already in `~/.yakcc/models` (or where
  `YAKCC_MODEL_CACHE` names).
- The mode is stored as `"mode"` in `.yakccrc.json`. A plain `init` keeps a `local` or
  `airgapped` it finds there and says so; `yakcc init --global`, `--local` or `--airgapped` changes
  it.

Check what a project does, and what it still has to send:

```bash
yakcc commons status
```

What is sent is described in [REGISTRY.md](REGISTRY.md#the-commons) and
[INTEGRATION.md](INTEGRATION.md#telemetry).

### Other `init` options

| Flag | Effect |
|---|---|
| `--target <dir>` | Set up a different directory |
| `--ide <list>` | Wire exactly these tools, for example `--ide claude-code,cursor`. Without it, only Claude Code is wired. A tool whose files live in the home directory (Cline, Continue, Aider) is wired only where its own directory already exists |
| `--skip-hooks` | Wire no tools |
| `--no-seed` | Start with an empty registry |

## 3. Check that it works

Search the seeded registry:

```bash
yakcc query "format a number of bytes as a human-readable string" --top 5
```

You should get the seeded packages' functions ranked by similarity, `bytes`' `format` first. A
registry with no root catalog says so and ranks atoms; `--atoms` ranks the atoms inside the
functions instead. If you get none, see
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

1. Find a function:

   ```bash
   yakcc query --roots "validate a UUID string"
   ```

   Each line names a root (`root=<package>@<version>/<file>#<name>`) and its similarity.

2. Read its score against the [bands](REGISTRY.md#score-bands). At 0.85 or above it is a strong
   match; below 0.50, split your need into smaller ones and search again.

3. Get it as source. An agent does this with `yakcc_get_module`. From a shell, emit the root
   the query printed, with everything it reads, as one TypeScript file:

   ```bash
   yakcc emit uuid@14.0.3/dist-node/validate.js#validate --target ts -o src/vendor
   ```

   `src/vendor/closure.ts` exports `validate`; `yakcc.lock.json` beside it records what it was
   written from.

`yakcc compile <block>` assembles a module from atoms as they are stored: a contract file, a
directory holding one (section 7), or a block's root. A block shaved from a package is its
function's source as shaved, without what its module gave it (a `require`'s binding, a module
constant). `compile` refuses such a block, naming each name it reads that no block defines, and
prints the `yakcc emit` command that brings them.

With Claude Code, the edit hook holds a code write until the agent has looked: fetched a module
it was shown, or searched by need (DEC-HOOK-REUSE-GATE-001). It never rewrites the write; what
the agent then writes is its choice.

## 5. Shave your own code

One file:

```bash
yakcc shave src/util.ts
```

Each function that passes the [atom test](ATOMS.md#where-an-atom-ends) and the gates is stored
with a contract, tests and a graph, and is then findable by `yakcc query`. Shaving the same content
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

Every atom received is checked by recomputing its hash. `yakcc init --peer <url>` records a team
server as the project's peer and mirrors from it at setup, within 60 s. To make it the commons a
`global` project sends new atoms to, set `YAKCC_COMMONS_URL` to it.

Do not put one `registry.sqlite` on a network share for several people. Give each person a local
file and mirror between them.

## 7. Build a program

To a native executable (needs LLVM's `llc` and `clang`). The first build on a machine also builds
the runtime, about four minutes (218 s measured on 12-23); later builds reuse it:

```bash
yakcc build --native src/main.ts -o main
```

Cross-compile with `--target`, for example `--target aarch64-linux`. Targets and their state are in
[EMISSION.md](EMISSION.md).

To a TypeScript module assembled from registry atoms, with a manifest naming every atom used, from a
directory holding a contract (`spec.yak`). `examples/parse-int-list` is in this repository; copy its
`spec.yak` into your project to try it:

```bash
yakcc compile examples/parse-int-list
```

## 8. Embedding providers

By default search uses a local model, `bge-small-en-v1.5`, downloaded once and then cached in
`~/.yakcc/models`, one copy for every install of the CLI on the machine. It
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

shows the reuse funnel of the project you are in, one row per session and a total: lookups by
decision (reuse, ambiguous, none, other), modules fetched, how many were still in the code when the
session ended, writes the reuse gate held, and overrides of a recommendation. Benchmark and ship-gate
runs are listed apart and left out of the total. `--all` counts every project on this machine;
`--hooks` shows what the edit hook found at each file write instead; `--funnel` gives the north
stars ([FIELD-REPORT.md](FIELD-REPORT.md)). `yakcc telemetry` lists the raw session files in
`~/.yakcc/telemetry/`.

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
