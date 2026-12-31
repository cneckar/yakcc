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

A failing row says why: a command that failed is shown by its exit code and the end of what it
printed. With `--shard`, a step the shard runs only because one of its own needs it (`init`, for
most) is reported by the shard that owns it; when it fails here, its line on stderr carries the
same detail, since that failure is what stops this shard's steps.

## How to read it

| Outcome against `expected.json` | Meaning | What to do |
|---|---|---|
| pass, expected pass | Works. | Nothing. |
| fail, expected fail | A known gap. The row names the issue that tracks it. | Close the issue. |
| fail, expected pass | **A regression.** The gate fails. | Fix it before merging. |
| pass, expected fail | **A gap closed.** The gate fails until the entry is flipped. | Flip the entry to `pass` in the same pull request. |
| skipped | A tool the step needs is not installed (for example `llc`). | Install it; CI has it. |

A step marked `computesExpected` (`first-fetch-fast`) works out its own expected outcome, and `expected.json` says `computed` for it; an edit there cannot change what it is held to. `first-fetch-fast` expects pass where the pinned seed holds a text under the key this build computes for the root (`readableKey`, worked out with the repository's built packages from the project's registry, as a fetch works it out), and nothing where it holds none (a change to the readable passes or to the lowering that runs ahead of its pin): there it computes `none`, its outcome is reported (`reported`) and decides nothing, since a fetch inside the bar is never a fault (the steward, #1667 12-26 12:30 and 13:20, and 12-29 12:45; DEC-BOOTSTRAP-SEED-ASSET-001). The root it fetches is the pinned root slowest to make afresh, so that a pass with the seed shows the seed is what made it fast. Until cneckar/yakcc#2833 that was email-validator's `findingReasonCode` (77 s afresh, 3 s once its unread parts were left out). On 12-29 the ten largest pinned roots by lines were each made afresh once (`yakcc emit --target ts`, main at cneckar/yakcc#2833, 4 cores). pure-xxhash's `xxh64` (76.6 s), `xxh64Pair` (74.7 s) and diff's `applyPatches` (64.1 s) led, and the next was glob-to-regex's `toRegex` (47.7 s). Those three were then timed ten times each, alternating:

| Root | Min | Median | Max |
|---|---:|---:|---:|
| `pure-xxhash/src/xxh64.ts#xxh64` | 76.0 s | 81.7 s | 85.0 s |
| `pure-xxhash/src/xxh64.ts#xxh64Pair` | 74.3 s | 80.2 s | 83.8 s |
| `diff/libcjs/patch/apply.js#applyPatches` | 61.4 s | 64.4 s | 69.5 s |

The step fetches `xxh64`. Its margin over `xxh64Pair` is 1.5 s (2%) at the median, with the ranges overlapping. The two share their closure, so either shows the same thing. Over `applyPatches` the margin is 17 s (27%). The step's detail gives the afresh time, 82 s, beside the fetch's.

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
| `--shard <i>/<n>` | Run the i-th of n parts of the steps and report only those (below) |
| `--plan` | Print the steps a run would report and those it would run for them, and stop |
| `--changed <file>` | The paths a pull request changes, one a line: a step that names the paths it reads is not run when none changed (below) |

## In CI: nine shards, joined

CI runs the gate as nine jobs side by side ([ship-gate.yml](../../.github/workflows/ship-gate.yml),
#2171). Each packs and installs once and runs `gate.mjs --shard i/9`: a slice of the steps, in their
order, with the steps the slice `needs` run again before it but reported by their own shard. The
slices are those whose slowest shard is shortest, by each step's seconds in
[`durations.json`](durations.json); a step not there counts a minute. Then the `gate` job runs
[`join.mjs`](join.mjs) over the nine results: the one table, every step once, against
`expected.json`. It fails as a whole run does, and also when a shard has no results or a step was
reported by no shard or by two.

## On a pull request: a step that names what it reads

The long steps (the crash test, the pack's emit and readable steps, the C shaves, the server and
lookup timing steps: 17 steps, about 140 of a run's 186 step-minutes) each name the paths they read
(`reads`). On a pull request, CI gives the
gate the paths the pull request changes (`--changed`), and a step none of whose paths changed is
reported `skipped`, with that reason, and takes no part in how the shards are cut. A change under
`bench/ship-gate/`, `.github/`, `scripts/` or to the workspace's manifests runs every step.

On main, on the schedule and at a release there is no `--changed` and every step runs; `join.mjs`
refuses a step skipped this way unless it is told the run is a pull request's (`--pull-request`).
So a crash that a lifter change causes, or an emit a server change breaks, is found on main after
the merge and not on the pull request. A step gets `reads` only when it is long and the packages it
cannot be changed by are plain.

What a pull request that touches only one package runs, by the recorded step times (a whole run is
186 step-minutes):

| Only this changes | Step-minutes | Not run |
|---|---:|---|
| `packages/cli`, the gate, a workflow, a root manifest | 186 | nothing |
| `packages/duc` | 118 | the crash test; the model, latency and registry-upgrade steps |
| `packages/mcp-registry` | 119 | the pack's emit and readable steps; the C shaves; the model and registry-upgrade steps |
| `packages/compile` | 90 | the crash test, the C shaves, the server steps |
| `packages/contracts`, a hooks package | 45 | every step that names what it reads (17) |

The packages whose changes run everything are the ones to keep still: `packages/cli`, and through
it the gate itself. A long step added to the gate names what it reads.

A step that reads what an earlier step left must name that step in `needs`: in another shard, the
earlier step has not run. Each result records its `seconds`; refresh `durations.json` from a run
when the shards drift apart.
