# The ship gate

One script that answers "can someone outside this repository use yakcc yet?"

It packs `@yakcc/cli`, installs the tarball with npm into an empty directory (no workspace, no
repository files on the path), and does what a new user does across the four parts of the project:
set a project up, let an agent see the tools, shave code, find it, emit it, remove it again.

```bash
node bench/ship-gate/gate.mjs
```

It prints a table, one row per step, and exits non-zero when a step's outcome differs from
[`expected.json`](expected.json).

## How to read it

| Outcome against `expected.json` | Meaning | What to do |
|---|---|---|
| pass, expected pass | Works. | Nothing. |
| fail, expected fail | A known gap. The row names the issue that tracks it. | Close the issue. |
| fail, expected pass | **A regression.** The gate fails. | Fix it before merging. |
| pass, expected fail | **A gap closed.** The gate fails until the entry is flipped. | Flip the entry to `pass` in the same pull request. |
| skipped | A tool the step needs is not installed (for example `llc`). | Install it; CI has it. |

**Shipped means every row says pass.** The order in which to get there is in
[issue #1667](https://github.com/cneckar/yakcc/issues/1667).

## Rules

- A step tests what a user sees, through the published package's command line or the MCP protocol.
  It never imports from `packages/`.
- A step that depends on an earlier one that failed is reported as failed, not skipped: a user who
  cannot install cannot shave either.
- Adding a capability to the project's goals means adding its step here first, expected to fail,
  with its issue number.
- Do not loosen a step to make it pass. If a step is wrong, say why in the pull request that
  changes it.

## What a run sends

Nothing. Every command runs with the commons push pointed at a closed local port
(`YAKCC_COMMONS_URL`) and `YAKCC_TELEMETRY_DISABLED=1`, under a scratch `HOME`. It does download:
npm packages for the install, the seed registry, and the local embedding model on first use.

## Options

| Flag | Effect |
|---|---|
| `--tarball <path>` | Test an already packed tarball instead of packing the workspace |
| `--only <step,step>` | Run these steps and the steps they need |
| `--json <path>` | Also write the results as JSON |
| `--keep` | Keep the scratch directory, to look at what a step left |
