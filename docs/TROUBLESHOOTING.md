# Troubleshooting

Each entry gives the symptom, how to confirm the cause, and the fix. If your problem is not here,
[open an issue](https://github.com/cneckar/yakcc/issues/new/choose) with the output of
`yakcc --version`, `yakcc doctor` and `yakcc telemetry --tail 10`.

Start with `yakcc doctor` in the project: it names an empty registry, a second install in a parent
folder, another `yakcc` version on your PATH, and what the reuse gate does for a main session and a
subagent.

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

## `init` says a hook did not run

`init` runs each hook command it wrote once, through your shell, before it reports success, and
says `Hooks verified` or names the command that failed and why. Your agent runs the hooks the same
way: one that cannot start is skipped, and yakcc sees none of your requests or edits.

**Check.** The hooks are written as `node .yakcc/hook.mjs hook-… || npx -y --prefer-offline
@yakcc/cli@<version> hook-…`. Run the launcher by hand in the project's root:

```bash
node .yakcc/hook.mjs --version
```

**Fix.** `node` must be on your `PATH`; `npx` must work in the project, and reach the npm registry
the first time a version is used, unless the package is installed in the project. Then run
`yakcc init` again. A project set up with 0.8.0-alpha.0 or earlier has hooks written as a bare
`yakcc …`, which run only after a global install; `init` from a later version rewrites them.

`init` may instead warn that **the launcher did not run** and the hook falls back to npx: the hooks
work, 0.2 s to 0.7 s slower a call. `.yakcc/hook.mjs` is missing or `init` ran outside the project's
root; run `yakcc init` again in the root and commit `.yakcc/hook.mjs`.

## The agent has no `yakcc_*` tools

`init` registers the MCP server in `.mcp.json` as `npx -y --prefer-offline @yakcc/cli@<version> mcp`.

**Check.** Run the server by hand; it should print `[mcp-registry] ready` and wait:

```bash
yakcc mcp
```

**Causes and fixes**

- The project was set up by an older version, whose entry named a package that does not exist
  (`yakcc-mcp-registry`). Run `yakcc init` again; it rewrites the entry.
- The tool that spawns the server cannot find `npx`. Put the full path to `npx`, or to `yakcc`
  with the argument `mcp`, in the entry.

## The agent ignores the registry

The discovery instructions reach the model through a section `init` adds to `CLAUDE.md`, which
imports `.yakcc/discovery-prompt.md`. Check that both exist; run `yakcc init` again if not.

The hook only observes. It does not stop or rewrite an edit, so reuse depends on the model following
those instructions.

## A subagent's write is denied again and again ("yakcc reuse gate")

Before the fix in cneckar/yakcc#2957 (after `@yakcc/cli@0.9.0-rc.1`), the reuse gate read only the
main session's transcript. A lookup made inside a subagent was not seen, and the subagent's denials
were not counted, so its writes stayed denied; a background subagent's report also started a new
gate. On those versions, **make the lookup in the main session** before the subagent writes. From
the fix on, the gate reads what the session recorded (in `~/.yakcc/sessions/<id>.events.jsonl`),
so a subagent's own lookup counts, and no request is denied more than twice
([INTEGRATION.md](INTEGRATION.md#what-happens-before-each-edit)).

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

- `YAKCC_AIRGAP=1` was set when `init` ran (it says `Mode: airgapped for this run only`), so no
  starter pack was fetched, or the project is `airgapped` in `.yakccrc.json`. The agent's lookup
  names which. Unset the variable and run `yakcc init` again; for an airgapped project,
  `yakcc init --global` (or `--local` to send nothing).

- `init` stopped with a 404 on a `bootstrap-registry-2026-12-06-…` release: that is
  0.7.0-alpha.3, whose pinned seed no longer exists. `init` warns when the `yakcc` first on your
  PATH is another version than the one running. Install the current version
  (`npm install -g @yakcc/cli@latest`, or remove the old global install and use `npx @yakcc/cli`).

- The mirror from the commons stopped at its 60 seconds (`Note: mirror stopped at 60 s with …`). Run it again; it goes on from what it already added:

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

A project 0.8.0-alpha.0 set up held that version's 25,033-atom seed. `init` from a later version
moves that registry aside to `.yakcc/registry.sqlite.0.8.0-alpha.0`, unchanged, and seeds the
starter pack; atoms of your own that were in it are copied into the new registry first, and `init`
says how many. Delete the old file once you no longer want it.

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

## A fetch says the module is "being prepared", or wrote nothing

`yakcc_get_module` answered `ready: false` with `retryAfterSeconds`. The module is the right one for
the call. Its readable text was not ready within the fetch's budget (`YAKCC_READABLE_BUDGET_MS`,
15 s), and the emitter's own text could not be checked against the registry either, so nothing was
written. This is not an error. Fetching again after that many seconds, with the same arguments,
writes it; the server goes on making the text after it answers. It happens on a root of your own
shave the first time it is fetched, not on a starter-pack root, whose text is shipped ready.

If a second fetch answers `ready: false` again, the answer also says how long the passes have run
(`ranSeconds`) and about how long is left (`leftSeconds`, `null` once they are past their
estimate). When that is more than a minute, writing the code by hand is reasonable; the module is
still right for the call if you fetch it later.

## A fetched file's note says "types not checked" or "not yet made readable"

The fetch wrote the module and says which text it wrote (`written` in its answer):

- **`types-unchecked`:** `tsc --strict` refused the typed text, for the reason the note gives, so
  the fetch wrote the same code without the types it could not check. It is the text
  `yakcc emit` writes without `--strict`, and it means what the registry holds. Typical causes are
  a global no Node type declares (`window`) and a class whose members TypeScript cannot see.
- **`emitter`:** the readable text was not ready within the budget, so the fetch wrote the
  emitter's own text, which is longer and harder to read but checked against the registry. The
  next fetch of the same root writes the readable text. Raise `YAKCC_READABLE_BUDGET_MS` to wait
  longer instead.
- **`emitter`, "too large to make readable here":** the passes that make the readable text ran
  past their process's heap cap (`YAKCC_READABLE_HEAP_MB`, 512 MB unset), so the fetch wrote the
  emitter's text, and that server does not try the root again; a restarted server (a new session)
  tries it once more. `yakcc emit <root> --target ts --strict` makes the readable text without a
  cap.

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

## `npm install` or `npx @yakcc/cli` fails building `better-sqlite3`

The registry is SQLite through `better-sqlite3`, a native module. At install it downloads a prebuilt
binary for your platform and Node version from GitHub (`prebuild-install`), and where it cannot, it
builds one, which needs a C++ compiler and Python (`node-gyp`). With neither (GitHub blocked by a proxy
and no compiler), the install fails. Either allow `github.com` and `objects.githubusercontent.com`
for the install, point `npm_config_better_sqlite3_binary_host` at a mirror of its release binaries,
or install a compiler (`build-essential` and `python3` on Debian or Ubuntu, Xcode's command line tools
on macOS, Visual Studio's C++ build tools on Windows). Nothing else the CLI installs downloads at install
time: from 0.9.0 it no longer installs `sharp`, which failed the same way.

## Windows

- If the installed `yakcc` command does nothing, run it through Node:
  `node <path-to>/packages/cli/dist/bin.js`.
- Native builds are tested on Linux. Windows and macOS produce object files but are not tested end
  to end.
