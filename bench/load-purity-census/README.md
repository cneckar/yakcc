# Load-time purity census

A held-out test of the shave's load-time purity rules (the steward, #2128, 01:00 UTC 2026-12-21).
Every rule of #2250 and #2258 was written from statements in validator, a B10 task. This census
asks whether each rule fires anywhere else.

## The packages, drawn before any was shaved

`draw.mjs` writes `list.json`: 20 npm packages whose built entry names `_interopRequireDefault` or
`_interopRequireWildcard` (Babel-style CommonJS), taken in order of dependents, excluding every
package B10 uses.

- **Order of dependents:** `npmTopDependents` of `npm-high-impact@1.14.0`, packages sorted by most
  dependents first (from ecosyste.ms's crawl of the npm registry; npm no longer serves the list).
- **B10's packages:** every package in `bench/B10-import-replacement/package-lock.json`.
- **Built entry:** the latest version's `exports["."]` (`require`, then `node`, then `default`),
  else `main`, else `index.js`, resolved as Node resolves a CommonJS file.

Of the first 230 ranked packages, 20 qualify; 188 have an entry naming neither helper, 15 have no
built entry (types and CLIs), 7 are B10's. `list.json` keeps every package looked at with why it
was taken or passed over.

## The decision, fixed before any number exists

- Per rule (each numbered rule of #2250 and #2258 separately): in how many of the 20 packages it
  discharges at least one load-time statement, and how many statements.
- Overall: of all load-time statements in the 20 packages' required modules, how many are shown to
  have no effect, and how many modules become droppable.
- A rule that fires in **fewer than 2 of the 20** packages is removed from the shave, and B10 is
  rerun without it. A rule that fires in 2 or more stays. No rule is added or widened during the
  census.
- Each package's own check runs on the sliced emit: its exports load, and one call returns what the
  unsliced package returns.
