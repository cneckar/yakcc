# The first ten minutes

For a developer trying yakcc for the first time, in their own repository, with Claude Code. It
takes about ten minutes, and needs no help from us. If something here does not happen as written,
that is our bug: [open an issue](https://github.com/cneckar/yakcc/issues) with what you typed and
what it printed.

**What yakcc does.** It gives your coding agent a library of small, tested, dependency-free
functions (shaved from published npm packages and checked against them). Before the agent writes a
generic function (a format, a parser, a checksum), it looks there and, when one fits, writes that
into your file instead of writing its own.

**You need:** Node 22 or later, [Claude Code](https://docs.claude.com/en/docs/claude-code) (used
at least once on this machine, so `~/.claude` exists), and a Git repository with TypeScript or
JavaScript in it. Start with a clean `git status`, so you can see what yakcc adds.

## 1. Decide what may leave your machine (30 seconds)

By default yakcc runs in `global` mode: it sends **hook telemetry** (hashes, scores and counts,
never your source or your prompts), and any atom you choose to store with `shave` or `emit-atom`
goes to a public commons as public-domain code. Functions your agent writes when no existing atom
fits are sent to the public commons at the end of the session, as public-domain code, with the atoms
they were written instead of: a function it wrote after a yakcc lookup found nothing that does it, or
after it turned the lookup's candidates down. Nothing else the session writes or edits is sent. About
one session in ten runs with yakcc silent, to measure what it saves.

- To send nothing, add `--local` to the `init` command below. Nothing leaves the machine, and no
  session is held out.
- To also fetch nothing (after the first setup), set `YAKCC_AIRGAP=1`.

## 2. Install (1 to 2 minutes)

In the repository's root:

```bash
npx @yakcc/cli init
```

It downloads the CLI, seeds `.yakcc/registry.sqlite` with the starter pack, and sets up Claude
Code. It also builds the search index and makes the starter pack's 205 modules runnable, about
half a minute on a laptop, so that your agent's first lookup is fast. npm may first print a deprecation notice for `prebuild-install`, which two of yakcc's dependencies
use; it is harmless. It ends like this:

```text
yakcc is set up in /path/to/your/repo: 521 small, tested pieces of code ready to reuse, in .yakcc/registry.sqlite.
Your coding agent (claude-code) now looks there before it writes a generic function (parsing, formatting, hashing, dates), and uses one that fits instead of writing it.
Hooks verified: the 3 commands in .claude/settings.json ran through the shell.
MCP server verified: `npx -y --prefer-offline @yakcc/cli@<version> registry check` opened the registry (205 roots at /path/to/your/repo/.yakcc/registry.sqlite).
Telemetry: counts and hashes of what the agent looked up, never your source or prompts, written to ~/.yakcc/telemetry.
Outside this project yakcc keeps only ~/.yakcc (telemetry, the embedding model) and ~/.cache/yakcc (the starter pack's download), shared by every project on this machine; `npx @yakcc/cli@<version> uninstall --purge` in the last of them removes both.
Commit .claude/settings.json, .mcp.json, .yakccrc.json, CLAUDE.md, .yakcc/ (with .yakcc/hook.mjs, which runs the hooks) so your team shares this setup (.yakcc/.gitignore keeps the registry and caches out). .yakcc/manifest.json lists the functions this project uses from yakcc; `yakcc build` writes them into .yakcc/atoms/.
Try it: npx @yakcc/cli@<version> query "format a number of bytes as a human-readable string" --roots
```

The gate's docs check runs `init` in a new project and compares this block with what it prints, so
it cannot go stale. Before it, `init` says what it seeded and built, and on its error output what
the project will send (section 1).

- `Hooks verified` is the line that matters. If it is a warning instead, see
  [TROUBLESHOOTING](TROUBLESHOOTING.md#init-says-a-hook-did-not-run).
- `MCP server verified` says the command in `.mcp.json`, which Claude Code will run, opened the
  registry. If it is a warning instead, your agent's lookups will say they cannot search until it can.
- If it says `No coding agent was found to set up`, run it again as
  `npx @yakcc/cli init --ide claude-code`.
- `yakcc` is not on your `PATH` after `npx`; every command on this page is written as
  `npx @yakcc/cli …`, and `init` prints its own the same way.

`git status` now shows the files it lists. Committing them gives your team the same setup; the
registry itself stays out of Git (`.yakcc/.gitignore`).

## 3. Open Claude Code (1 minute)

Start Claude Code in the repository's root, or restart it if it was open. It asks whether to use
the MCP server in this project's `.mcp.json`: allow `yakcc`. `/mcp` then shows `yakcc` connected.

## 4. Three requests to try (5 minutes)

Ask for each in your own project, in a file where it makes sense:

1. *Add a function that formats a byte count like 1337 as "1.31KB".*
2. *Add a helper that turns a duration in milliseconds into text like "1h 2m 3s".*
3. *Add a function that escapes a property name for use as a reference token in a JSON Pointer (RFC 6901).*

**What you will see.** With each request, Claude Code is shown the modules yakcc found for it. It
can run them on examples it writes for the request (`yakcc_lookup`), and where one reproduces every
example, fetch it with `yakcc_get_module`, which writes the module into your file, followed by the
code that calls it. The module is plain TypeScript with no imports, carrying everything it needs.

What each request did in twenty runs on the pinned starter pack (Haiku; ten on 12-26's first pin
and ten on its last, #2634):

- **Request 3 may reuse:** in 14 of 20 runs the agent fetched `rfc6902`'s `escapeToken`, the
  library's own one-line function, and kept it. It usually added `export` and deleted an unused
  line that came with it. In most of the others it wrote the two replacements itself.
- **Request 1 may reuse:** in 13 of 20 runs it fetched from `bytes` and kept it as written: its
  `format` (80 lines on today's pin), or in a few runs the whole `bytes` (116). In the others its
  examples asked for a format `bytes` does not write (`bytes` writes `1MB` where an agent may expect
  `1.00MB`), the lookup answered `none`, and it wrote its own.
- **Request 2 is written by the agent:** in 19 of 20 runs the lookup answered `none` (in the other,
  it ran out of time before deciding). No module in the pack writes `1h 2m 3s` in the format the
  agent's examples ask for, so yakcc says so, and the agent writes the helper itself.

Two sessions on today's pin (Haiku, Claude Code 2.1.358, 12-29) did the same. Request 1 fetched
`format`, 80 lines: in one session straight from the modules Claude Code was shown, and in the
other after the edit hook held its own version once and a lookup with four examples decided
`format`. In both, request 2's lookup answered `none` and the agent wrote the helper. Request 3
fetched `escapeToken` in both. The file passed `tsc --strict` in both, and returned `1.31KB`,
`1h 2m 3s` and `a~1b~0c`. `stats` then named the two modules under `Reused:`.

All three are yakcc working: it hands over a module only where one does what was asked, and
otherwise says that it has none.

Code the agent writes itself carries no comment about yakcc. If it tries to write a generic
function without looking first, the edit hook holds the write once and tells it what to call.

## 5. Is it working? (30 seconds)

```bash
npx @yakcc/cli stats
```

The first line is about the hooks: `Hooks: they ran in your last session in this project.` (or
in each of your last N sessions). If it says they did not run, run `init` again and read what it
says. The next lines count this project only (`stats --all` counts every project on the
machine): `Reused:` names each module the agent fetched, as soon as it fetched it, and once the
session ends, any it then removed as "fetched, then removed", which are not counted; the tables after
it count what the edit hook saw.

## 6. Leaving (30 seconds)

```bash
npx @yakcc/cli uninstall --purge
```

This removes the hooks, the MCP entry, the rules in `CLAUDE.md`, `.yakccrc.json` and `.yakcc/`,
and leaves `git status` as it was before `init` (apart from code the agent wrote into your files,
which is yours). If no other project on this machine uses yakcc, it also removes `~/.yakcc` and
`~/.cache/yakcc`, and says so (and `~/.cache` itself, if `init` made it and nothing else has
written there since); otherwise it keeps them and names a project that still uses them.
Without `--purge` it removes only the agent setup and keeps the registry.

## Next

- [USING_YAKCC](USING_YAKCC.md): searching by hand, shaving your own code, sharing a registry.
- [TROUBLESHOOTING](TROUBLESHOOTING.md): when something above did not happen.
- [INTERFACES](INTERFACES.md): every command, flag and variable.
