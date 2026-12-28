# Release checklist

For the owner, before and after tagging a release of `@yakcc/cli`. How the release workflow works,
and how to recover from a failed first publish, is [RELEASE.md](RELEASE.md). Each box below is
something to see, not something to remember: it names where to look.

## Before you tag

- [ ] **No hold.** The steward's tracking issue (#1667) has no open hold on the release, and every
      `needs owner` item that names it is answered.
- [ ] **The version is the one you mean.** `version` in `packages/cli/package.json` on `main` is the
      version you will tag: from the Changesets version pull request, or set by hand where Changesets
      cannot produce it, as for a prerelease into a new minor ([RELEASE.md §2](RELEASE.md#2-cutting-a-release)).
- [ ] **Main is green** on its head commit, in [Actions](https://github.com/cneckar/yakcc/actions):
  - `pr-ci`;
  - `ship-gate`: every step as `bench/ship-gate/expected.json` says, and no step still expected
    to fail for a capability the release notes claim;
  - `v0-release-smoke`, including `packed-install` on Linux, macOS and Windows;
  - `published-seeds`: each published version's seed still downloads and matches its hash.
- [ ] **Last night's `nightly` is green**, or each red job has a named cause on #1667 that does not
      touch what is released.
- [ ] **What the build downloads exists.** The starter pack release named in
      `packages/cli/src/seed-asset.ts` and the embedding model release named in
      `packages/contracts/src/embedding-model-copy.ts` are both listed under the repository's
      [Releases](https://github.com/cneckar/yakcc/releases). The ship gate's `install` step
      downloads both from an empty cache, so a green gate on the tagged commit means they work.
- [ ] **The notes claim only what is measured.** The [numbers page](../website/src/pages/numbers.astro)
      says which release criteria are met; the release notes don't call an unmet one met.

- [ ] **The notes say what an upgrade changes**, for each item still true since the last
      published version:
  - 0.8.0-alpha.0 wrote the agent's hooks as a bare `yakcc …`, which runs only after a global
    install: after an `npx` or project-local install they never ran. `init` from this version
    rewrites them through the project's launcher, `.yakcc/hook.mjs`, pinned to its version (with
    `npx -y --prefer-offline @yakcc/cli@<version>` after it), runs each once, and says `Hooks verified`.
  - 0.8.0-alpha.0 sent new atoms to the commons from `shave` (and `emit-atom`, `seed`, `propose`
    and any command that stores) in a directory where no one ran `init`, so the notice that a fresh
    install is global was never shown there. From this version a store in such a directory sends
    nothing, queues nothing, and prints one line saying so and that `yakcc init` is how to share.
  - No yakcc comment is written into your code. 0.8.0-alpha.0's prompt and edit hook asked the
    agent to start code it wrote itself with `// yakcc: NONE <the reason>`; from this version they
    ask for nothing in the code, and a decline of a decided module is said in the agent's reply.
    Run `yakcc init` again to install the new prompt.
  - On work in your own code, yakcc no longer holds an edit; it holds only when it has a module
    from outside your project to show.
  - In a large project, a lookup now tries modules from packages and the commons before your
    project's own functions, so fewer lookups end without an answer because time ran out.
  - A lookup no longer answers "reuse" with a module whose output depends on the machine it runs
    on. A candidate that reproduces every example is run once more in another time zone and
    locale; if its output changes, the answer names it and the reason, and the agent decides.
    When a module's code reads the clock, randomness, local time, the locale or the environment,
    the answer says so.
  - Reuse is offered at every size. On small tasks, sessions already take a module where one
    fits; forcing a lookup for everything did not add reuse, and reduced it on larger tasks.
  - 0.8.0-alpha.0 made a `local` or `airgapped` project `global` when `init` ran again with no
    flag (the upgrade path), so the next `shave` sent its atoms to the commons. To check a project,
    look at `mode` in its `.yakccrc.json`. From this version the file's mode stands unless a flag
    (`--peer`, `--local`, `--airgapped`) or `YAKCC_AIRGAP=1` changes it, and `init` says so in one
    line naming the old mode, the new one and what the project now sends.
  - A project 0.8.0-alpha.0 seeded: `init` moves its 25,033-atom registry aside to
    `.yakcc/registry.sqlite.0.8.0-alpha.0`, keeps the user's own atoms, and seeds the starter pack.

## Tagging

Push the tag, then approve the `release` deployment, as in [RELEASE.md](RELEASE.md#2-cutting-a-release).
The workflow runs the ship gate on the tagged commit first (about 20 minutes); if it fails, nothing
is published.

## After it is published

- [ ] **npm serves it.** `npm view @yakcc/cli dist-tags` shows the new version under `latest` (the
      `publishConfig.tag` in `packages/cli/package.json`). For a release candidate, add its own tag
      beside it (`npm dist-tag add @yakcc/cli@<version> rc`); see
      [RELEASE.md §5](RELEASE.md#5-promoting-versions-between-dist-tags-manual-override).
- [ ] **It installs for a stranger.** In an empty directory, with no global install:

  ```bash
  npx -y @yakcc/cli@<version> --version
  ```

  prints the version. In a scratch git project, `npx -y @yakcc/cli@<version> init` exits 0,
  says `Hooks verified`, and ends with its summary, and `git status` shows only the files that
  summary names.
  `init` must not warn that `the MCP server in .mcp.json could not open the registry`. Before
  the release, a build's `init` warns that, because `.mcp.json` names the version in `package.json`
  and the published 0.8.0-alpha.0 has no `registry check`. The published version's own `init` must
  not. What proves it on the tag is the release smoke's `packed-install` (criterion 1): it starts
  the server `.mcp.json` names and has its lookup decide. It does not look for the warning's text.
- [ ] **Its seed is watched.** Run `published-seeds` by hand (Run workflow) and see it check the new
      version.
- [ ] **A broken older version is marked**, if there is one:

  ```bash
  npm deprecate @yakcc/cli@<old-version> "<why, and which version to use>"
  ```

- [ ] **Say it on #1667**: the version, the tag's commit, and the run that published it.
