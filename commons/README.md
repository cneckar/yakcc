# The commons' next packages

`candidates.json` is the list DEC-COMMONS-BREADTH-001 produced (#2130). Each round gets its own
file, from `node scripts/commons-candidates.mjs --out commons/<file>.json`. It holds:

- `queriedAt`: when npm was read.
- `list`: the candidates in rank order, each with its version, category, licence, dependents,
  monthly downloads, unpacked size with its dependencies, and its runtime dependencies with their
  licences.
- `refused`: what the filters left out, and why.
- `searched`: every search result read, by keyword, as the rule saw it.

`admitted.json` is what admission made of the list (`node scripts/commons-admit.mjs`): each
candidate, in rank order, installed from npm at its exact version into `install/`, shaved with
nothing sent anywhere (`YAKCC_AIRGAP=1`), and admitted if the shave gives at most 20% of its named
roots no graph. It holds each admitted package's version, integrity, licence, roots, shave time,
registry bytes and dependencies; the refused ones with the reason; and, when the budget stopped
admission, the candidate that did not fit (`next`). `install/package.json` and its lockfile pin the
admitted packages; no `node_modules` is committed.

The nightly bootstrap installs them from that lockfile (`npm ci --ignore-scripts`) and shaves each
into the seed (`node scripts/commons-shave.mjs --registry <seed>`), until the hosted commons takes
them (#1886).

The first round (2026-12-16) admitted chalk and commander and stopped at bluebird on the 25 MB budget
(DEC-COMMONS-BREADTH-001).
