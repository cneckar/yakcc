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
goes to a public commons as public-domain code. About one session in ten runs with yakcc silent, to
measure what it saves. The agent does not store atoms on its own.

- To send nothing, add `--local` to the `init` command below. Nothing leaves the machine, and no
  session is held out.
- To also fetch nothing (after the first setup), set `YAKCC_AIRGAP=1`.

## 2. Install (1 minute)

In the repository's root:

```bash
npx @yakcc/cli init
```

It downloads the CLI, seeds `.yakcc/registry.sqlite` with the starter pack, and sets up Claude
Code. It ends like this:

```text
yakcc is set up in /path/to/your/repo: 382 small, tested pieces of code ready to reuse, in .yakcc/registry.sqlite.
Your coding agent (claude-code) now looks there before it writes a generic function (parsing, formatting, hashing, dates), and uses one that fits instead of writing it.
Hooks verified: the 3 commands in .claude/settings.json ran through the shell.
Commit .claude/settings.json, .mcp.json, .yakccrc.json, CLAUDE.md, .yakcc/ (with .yakcc/hook.mjs, which runs the hooks) so your team shares this setup (...).
Try it: npx @yakcc/cli@0.8.0-alpha.0 query "format a number of bytes as a human-readable string" --roots
```

- `Hooks verified` is the line that matters. If it is a warning instead, see
  [TROUBLESHOOTING](TROUBLESHOOTING.md#init-says-a-hook-did-not-run).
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

1. *Add a function that formats a byte count like 1337 as "1.34 kB".*
2. *Add a helper that turns a duration in milliseconds into text like "1h 2m 3s".*
3. *I need a CRC-32 checksum of a string.*

**What you will see.** With each request, Claude Code is shown the modules yakcc found for it
(`pretty-bytes`' `prettyBytes`, `pretty-ms`' `prettyMilliseconds`, `@allex/crc32`'s `crc32`). The
agent fetches one with `yakcc_get_module`, which writes the module into your file, followed by
the code that calls it. The module is plain TypeScript with no imports. It can be a few hundred
lines, since it carries everything it needs. Run your tests or the file itself: `prettyBytes(1337)`
gives `1.34 kB`.

If the agent writes its own code instead, it starts it with `// yakcc: NONE <reason>`. If it tries
to write a generic function without looking first, the edit hook holds the write once and tells
it what to call.

## 5. Is it working? (30 seconds)

```bash
npx @yakcc/cli stats
```

The first line is about the hooks: `Hooks: they ran in your last session in this project.` (or
in each of your last N sessions). If it says they did not run, run `init` again and read what it
says. The lines after it count what the agent looked up and reused.

## 6. Leaving (30 seconds)

```bash
npx @yakcc/cli uninstall --purge
```

This removes the hooks, the MCP entry, the rules in `CLAUDE.md`, `.yakccrc.json` and `.yakcc/`,
and leaves `git status` as it was before `init` (apart from code the agent wrote into your files,
which is yours). Without `--purge` it removes only the agent setup and keeps the registry.

## Next

- [USING_YAKCC](USING_YAKCC.md): searching by hand, shaving your own code, sharing a registry.
- [TROUBLESHOOTING](TROUBLESHOOTING.md): when something above did not happen.
- [INTERFACES](INTERFACES.md): every command, flag and variable.
