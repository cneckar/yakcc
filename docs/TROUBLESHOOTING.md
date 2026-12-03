# Troubleshooting

Each entry gives the symptom, how to confirm the cause, and the fix. If your problem is not here,
[open an issue](https://github.com/cneckar/yakcc/issues/new/choose) with the output of
`yakcc --version` and `yakcc telemetry --tail 10`.

## `yakcc init` did not wire my coding tool

**Check**

```bash
grep -A5 yakcc .claude/settings.json
```

**Fix.** Run the installer for the tool directly, then restart the tool. Running it twice is
harmless.

```bash
yakcc hooks claude-code install
```

Only Claude Code is fully wired today. For other tools, register the MCP server by hand; see
[INTEGRATION.md](INTEGRATION.md#ide-support).

## The agent has no `yakcc_*` tools

`init` registers the MCP server in `.mcp.json` as the command `yakcc mcp`.

**Check.** Run it by hand; it should print `[mcp-registry] ready` and wait:

```bash
yakcc mcp
```

**Causes and fixes**

- `yakcc` is not on the `PATH` of the tool that spawns it (a global install the IDE's environment
  does not see). Put the full path to `yakcc` in the entry's `command`.
- The project was set up by an older version, whose entry was `npx -y yakcc-mcp-registry`, a
  package that does not exist. Run `yakcc init` again; it rewrites the entry.

## The agent ignores the registry

The discovery instructions reach the model through a section `init` adds to `CLAUDE.md`, which
imports `.yakcc/discovery-prompt.md`. Check that both exist; run `yakcc init` again if not.

The hook only observes. It does not stop or rewrite an edit, so reuse depends on the model following
those instructions.

## I cannot find the telemetry files

Telemetry is written under your **home** directory, `~/.yakcc/telemetry/`, not the project's
`.yakcc/`. One coding session can span several projects.

```bash
yakcc telemetry --path
```

If `yakcc telemetry` lists no sessions, the hook has not run: check the hook entry (first section)
and restart the tool.

## The registry is empty after `init`

**Check**

```bash
yakcc query "store a block by content address"
```

**Causes and fixes**

- You passed `--no-seed`, or the seed step failed. Load yakcc's own shaved atoms:

  ```bash
  yakcc seed --yakcc
  ```

  or the 26 small example atoms:

  ```bash
  yakcc seed
  ```

- The mirror from the commons timed out (it is given 60 seconds). Run it again:

  ```bash
  yakcc federation mirror --remote https://registry.yakcc.com --registry .yakcc/registry.sqlite
  ```

## Searches return nothing or nonsense after an upgrade or provider change

A registry is tied to the embedding model that built it.

**Fix**

```bash
yakcc registry rebuild
```

This regenerates the vectors and leaves atoms untouched.

## Every hook record says `passthrough` or `intent-too-broad`

The hook uses the code being written as its query, which is usually longer than the query-length
limit (20 words), so the first enforcement layer rejects it. This is a known limit of the hook
path, not a fault in your setup; see [ROADMAP.md](ROADMAP.md). Discovery through the MCP tools is
unaffected.

## Most lookups miss

Expected with a sparse registry. The registry only knows what has been shaved into it.

- Seed it and mirror from the commons (above).
- Shave the modules you reuse most: `yakcc shave <file>`.
- Search for whole capabilities with `yakcc_find_modules` before single functions.

## `federation mirror` fails with an integrity error

An atom received did not hash to the root it claimed. The receiver refuses it by design.

**Check.** Compare schema versions:

```bash
curl -s <remote>/schema-version
```

A peer on a different schema version is refused with a schema-mismatch error; upgrade the older
side. Otherwise the peer is serving corrupt or altered data; do not mirror from it.

## `yakcc shave` fails with `DidNotReachAtomError`

A piece of the file is neither an atom nor splittable into smaller pieces.

**Fix.** Break the offending function into smaller named functions with one loop or branch each,
or make sure the file passes the [strict subset](ATOMS.md#the-strict-typescript-subset). The error
names the node.

## `yakcc shave` rejects an atom at a gate

- **Mutation gate:** the tests found for the function do not kill enough mutants. Add tests that
  check edge cases.
- **Conservation gate:** the function did not lift to a faithful graph. Simplify the construct the
  message names. To see every rejection as a warning while investigating, run with
  `YAKCC_DUC_GATE=warn`.

## "Registry write lock held by PID …"

Another process is writing to the same registry. Wait for it, or raise the wait with
`YAKCC_WRITE_LOCK_TIMEOUT_MS`. If no such process exists, delete `.yakcc/.write.lock`.

Do not share one registry file over a network mount; mirror between local files instead.

## `yakcc build --native` fails

- **`llc` or `clang` not found.** Install LLVM and put both on the `PATH`.
- **A construct is refused.** The message names it. The native backend refuses what it cannot
  lower exactly; see [EMISSION.md](EMISSION.md).
- **Cross targets** need `lld` and that target's `libgcc`.

## Windows

- If the installed `yakcc` command does nothing, run it through Node:
  `node <path-to>/packages/cli/dist/bin.js`.
- Native builds are tested on Linux. Windows and macOS produce object files but are not tested end
  to end.
