# The commons' next packages

`candidates.json` is the list DEC-COMMONS-BREADTH-001 produced (#2130). Each round gets its own
file, from `node scripts/commons-candidates.mjs --out commons/<file>.json`. It holds:

- `queriedAt`: when npm was read.
- `list`: the candidates in rank order, each with its version, category, licence, dependents,
  monthly downloads, unpacked size with its dependencies, and its runtime dependencies with their
  licences.
- `refused`: what the filters left out, and why.
- `searched`: every search result read, by keyword, as the rule saw it.

Admission, in rank order, is the next step: each candidate installed from npm at its exact version
with its integrity pinned, in a directory of its own (not the benchmarks' corpus), and shaved.
