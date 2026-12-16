# The commons' next packages

`candidates.json` is the list DEC-COMMONS-BREADTH-001 produced (#2130). Each round gets its own
file, from `node scripts/commons-candidates.mjs --out commons/<file>.json`. It holds:

- `queriedAt`: when npm was read.
- `list`: the candidates in rank order, each with its version, category, licence, dependents,
  monthly downloads, unpacked size with its dependencies, and its runtime dependencies with their
  licences.
- `refused`: what the filters left out, and why.
- `searched`: every search result read, by keyword, as the rule saw it.

`admitted.json` is what admission made of the list (`node scripts/commons-admit.mjs --into seed`): each
candidate, in rank order, installed from npm at its exact version into `install/`, shaved with
nothing sent anywhere (`YAKCC_AIRGAP=1`), and admitted if the shave gives at most 20% of its named
roots no graph. It holds each admitted package's version, integrity, licence, roots, shave time,
registry bytes and dependencies; the refused ones with the reason; and, when the budget stopped
admission, the candidate that did not fit (`next`). `install/package.json` and its lockfile pin the
admitted packages; no `node_modules` is committed.

The nightly bootstrap installs them from that lockfile (`npm ci --ignore-scripts`) and shaves each
into the seed (`node scripts/commons-shave.mjs --into seed --registry <seed>`).

The first round (2026-12-16) admitted chalk and commander into the seed and stopped at bluebird on
the seed's 25 MB budget. The seed stays small: every package admitted after them is pinned in
`install-commons/` and stored in the commons, not the seed (the owner, #2130;
DEC-COMMONS-BREADTH-001). The nightly shaves those, and the C libraries below, into a registry of
their own (`--into commons`), flushes it to the commons (#1886) and deletes it; a client finds them
in the commons' catalog and fetches them on demand (#1885). The first commons round
(`node scripts/commons-admit.mjs --into commons`, recorded in `admitted-commons.json`) admitted 16
packages and refused one, and stopped at jose on the nightly's 30 minutes of shave, less the C
libraries' measured time.

`c-libraries.json` lists the C libraries lane:c has shaved, offered the same way (#2130 ask 5):
each one's vendored sources in this repository, its version, its licence (passed to the shave as
`--licence`, since a C library has no `package.json`), the include directories its files need (a
compile database is then written for it), and what its shave stored and cost when it was measured.
They are stored in the commons, never the seed.
