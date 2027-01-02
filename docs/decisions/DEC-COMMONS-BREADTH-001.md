# DEC-COMMONS-BREADTH-001: which packages the commons takes next

**Status:** Accepted, revised 2026-12-16 by the owner's decision on where admitted packages are stored (#2130): the seed stays small, and breadth lives in the commons, fetched on demand. The rule is fixed and the list it produced is committed (`commons/candidates.json`, queried 2026-12-16 03:07 UTC). The first admission (`commons/admitted.json`) admitted chalk 6.0.1 and commander 15.1.0 into the seed (9.1 MB of registry, 77 s of shave) and stopped at bluebird 3.7.2, which alone adds 18.8 MB, on the seed's 25 MB budget. Those two stay in the seed; admission goes on in the rule's order from bluebird into the commons. The first commons round (`commons/admitted-commons.json`, `node scripts/commons-admit.mjs --into commons`) admitted 16 packages, ranks 3 to 19: bluebird, dayjs, minimist, qs, path, deepmerge, fast-glob, mime-types, diff, strip-ansi, cookie-parser, object-assign, mime, bignumber.js, query-string and string-width, every named root of each with a graph. It refused js-cookie (rank 15), whose one export is a value a call builds, so the shave names no roots (#1309). It took 1,224 s of shave and 95.8 MB of registry, and stopped at jose 6.3.1 (131 s) on 1,303 s: the 30 minutes less the 497 s the C libraries take in the same nightly step. The C libraries of `commons/c-libraries.json` go to the commons too: zlib 1.3.1 (101 of 101 functions stored, 3.5 min, 13.7 MB) and llhttp 9.4.4 (126 of 127, 4.6 min, 19.3 MB).
**Issue:** #2130

---

## Question

Outside yakcc's own code, the seed and the commons hold the 18 packages the benchmarks were written
around (`packages/shave/src/__fixtures__/module-graph`). B22 found "not in the library" to be one of
the largest reasons a need gets nothing tight. Which packages go in next, chosen how, so that the
choice is not made from any benchmark's answers?

## Decision

A rule, fixed before it was run (posted on #2130 at 03:04 UTC, before the query), applied by
`scripts/commons-candidates.mjs`. Its output is committed with the date of the query and every search
result it read, so the list can be checked against its inputs. The rule changes only by a revision of
this record, never to admit or drop a particular package.

### Candidates

npm's registry search for `keywords:<k>`, 250 results per keyword, for these keywords in this order. A
package's category is the category of the first keyword that found it.

| Category | Keywords |
|---|---|
| strings | `slug`, `camelcase`, `string`, `escape`, `truncate` |
| dates and times | `date`, `time`, `duration` |
| validation | `validate`, `validator` |
| parsing and formats | `csv`, `yaml`, `ini`, `querystring`, `url`, `json` |
| encoding | `base64`, `hex`, `utf8`, `encoding` |
| checksums | `hash`, `crc`, `checksum` |
| async control | `retry`, `debounce`, `throttle`, `promise`, `queue`, `memoize` |
| objects and collections | `merge`, `deep`, `clone`, `equal`, `object`, `array` |
| identifiers | `uuid`, `id` |
| versions | `semver`, `version` |
| text comparison | `diff`, `levenshtein` |
| colours | `color` |
| numbers and sizes | `bytes`, `number`, `format` |
| paths and patterns | `glob`, `path`, `match` |
| arguments | `argv`, `arguments` |
| web formats | `jwt`, `cookie`, `mime`, `header` |

The categories are kinds of utility code. None names a benchmark's task, and B10, B12 to B14, B18
and B22 keep their own registries.

### Filters

Read from the search result and from the manifest of the version found:

- **Licence:** `MIT`, `ISC`, `BSD-2-Clause`, `BSD-3-Clause`, `Apache-2.0`, `0BSD` or `Unlicense`.
  - An SPDX `OR` expression passes when one of its terms is allowed, since the user may take the
    code under that term. An `AND` expression passes only when all its terms are.
  - A string that is not an SPDX expression (`MIT/X11`) does not pass.
- **Not deprecated.**
- **No native code:** no `gypfile` and no `preinstall`, `install` or `postinstall` script.
- **Not types-only:** `@types/*` is left out.
- **No peer dependency on a UI framework:** `react`, `react-dom`, `vue`, `@angular/core`, `svelte`,
  `preact` or `solid-js`.
- **At most 5 runtime dependencies,** counted directly.
- **Every runtime dependency, transitively, passes the same licence, deprecation, native-code and
  peer filters.** Dependencies come with the package: jsonwebtoken's `decode` could not run without
  `jws`. Each dependency is resolved to the version npm would pick for its range.
- **At most 1 MB unpacked, with all its runtime dependencies counted in.** The size is the
  manifest's `dist.unpackedSize`. An older manifest without one is measured by adding up the files in
  its tarball.
- **Not already in the corpus.**

### Rank

By npm's `dependents` count, descending, across all categories, with ties going to monthly
downloads. At most 5 per category, so the list spans the categories. With 16 categories that is at
most 80 candidates, and the query on 2026-12-16 reached all 80.

### Admission

In rank order, each candidate is installed from npm at its exact version, with its dependencies as
npm resolves them and its integrity pinned in the admitted list, into a directory of its own, and
shaved, then each dependency shaved as its own package so the package's requires link to it. It is
not vendored into `packages/shave/src/__fixtures__/module-graph`: B11 and B12 read every package
there as their corpus, and the benchmarks keep their own registries. The nightly bootstrap shaves
the admitted list into the seed the same way, until the hosted commons takes them (#1886).

- It goes in if the shave refuses at most 20% of its functions: of the roots the shave names in the
  package, at most 20% have no graph.
- Otherwise it is listed as refused, with the shave's reasons, and the next candidate is taken.

### Where an admitted package is stored

Revised 2026-12-16 (the owner, #2130). The seed holds the packages `commons/install` pins: chalk and
commander, the first round's. Every package admitted after them is pinned in
`commons/install-commons` and stored in the commons, as the C libraries are: the nightly shaves them
into a registry of their own (`scripts/commons-shave.mjs --into commons`), flushes it to the commons
(#1886's path) and never packages it as the seed. A client finds them in the commons' catalog and
fetches a module's files when a search runs or fetches it (#1885), then keeps them. Until the
receiver is redeployed, nothing reaches the hosted commons.

### Budget

Admission stops at 50 packages. Into the seed, it stops earlier if, against the last green nightly,
the seed grows by more than 25 MB; that budget is the seed's and stays. Into the commons, it stops
earlier if the nightly's shave grows by more than 30 minutes, less the measured time of the C
libraries that the same step shaves, and each package's registry bytes are reported. What is left stays listed, in rank order, for the next round.

The budget is a cap. `scripts/commons-admit.mjs` shaves the admitted packages into a registry of
their own and measures its size uncompressed, with the time each shave takes. When a package takes
either total past the budget, it is rolled back, admission stops there, and the package is named as
the next to go in (`next`). The order is fixed, so no smaller package behind it is taken instead.

### Licences

Each package's licence, and each of its dependencies', is recorded in the list. The shave records
it too, from the package's `package.json`, beside the version in `shaved_sources` (schema 34), and
`yakcc_find_modules`, `yakcc_get_module`, the prompt hook's cards and `GET /v1/roots` show it with
every module of the package (`unknown` where none is recorded) (#2130, ask 3). A catalog fed to
the hosted commons (`POST /v1/roots/submit`) does not carry it yet, so until the commons records it,
its modules read `unknown` there.

An SPDX id is not what a copy must carry: MIT, BSD, ISC and Apache each require the copyright notice
and the permission notice in copies, and six modules shaved from MIT packages were fetched into a
project with neither (cneckar/yakcc#2960 row 6, ruled for 0.9.0). So the shave also records each
package's notice, once per package, in `package_notices` (schema 39): its LICENSE, LICENCE or
COPYING file's text and the copyright lines its licence and NOTICE files state, with its
`package.json` author kept apart. It is metadata outside every identity; the hosted commons stays
at schema 38, and a mirror refuses only a newer peer. `yakcc_get_module` heads the module it writes
with the package's `name@version`, SPDX id and each copyright line, and with `into` writes the
licence text into `THIRD-PARTY-NOTICES.md` at the project root (it ships with the project, where
`.yakcc/` does not), in a section between yakcc's marker comments, touching nothing else in the
file. Nothing is made up: a package whose files state no copyright line has none recorded, and the
header says so (`copyright notice not recorded at its shave`), as it says `licence not recorded`
for a package that declares none; an author is never turned into a copyright line.

### C libraries

The C libraries lane:c already shaves (#2130, ask 5) are not chosen by this rule: they are the ones
`yakcc audit` reasons over, vendored in this repository with their licences. They are listed in
`commons/c-libraries.json`, each shaved with `yakcc shave --licence <spdx>` (a C library declares no
licence in a `package.json`), into the commons with the packages admitted after the seed's, under
the same 30 minutes. A shaved C
function is offered as a module is: the TypeScript backend defines the C value leaves, and the
memory and static leaves with the closure's statics, so search runs it on examples and
`yakcc_get_module` writes it into a file. A string or byte example is passed through the C memory
(`ykBytes`) to a pointer parameter, and a pointer result is read back as a C string. The shave
stores each unit's roots as one module file emitted to TypeScript, flushed to the commons with the
catalog, since the catalog's text for a root holds no statics. A root that needs the C library's
startup (zlib's `compress`: malloc sets errno through the thread pointer) or a system call is still
found but not run (#1852).

## Consequences

- The list is not what a person would pick by hand. Keyword search puts some packages in odd
  categories (`diff` under parsing, by the keyword `json`), and some are tools more than libraries
  (`eslint-plugin-promise`, `consola`). Admission's shave filters some of them. The rest are the
  rule's answer, and a revision of the rule, not an edit of the list, is how that changes.
- The query reads npm as it was at one moment. The next round re-runs it and commits a new list
  beside this one.
- The seed's 25 MB and the nightly's 30 minutes are the owner's to raise; the order under them is
  fixed.
