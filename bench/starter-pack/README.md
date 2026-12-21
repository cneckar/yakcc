# Starter pack: candidate list

The candidate packages for the starter pack (cneckar/yakcc#2348, under the release plan #2345):
200–500 pure atoms in four categories (validation and formats; parsers and serializers; hashing
and encoding; reliability and collections). The list is drawn by a rule written down first, and
committed before any atom is admitted. Nothing here reads a benchmark's tasks.

## The rule (`draw.mjs` → `list.json`)

For each of the plan's 28 topics (email, UUID, IP/CIDR, semver, cron, slugs; CSV, INI, query
strings, canonical JSON, cookies, durations, byte sizes; CRC32, FNV, xxHash, base64url, hex,
constant-time compare, UTF-8; backoff, token bucket, toposort, LRU, structural diff, deep merge,
glob, path matching):

- **Candidates:** the first 50 results of the npm registry's own search for the topic's query
  (`/-/v1/search`), in the registry's order.
- **Qualifies** when its latest version:
  - has a permissive licence in the version's own licence field (MIT, ISC, BSD-2-Clause,
    BSD-3-Clause, Apache-2.0, 0BSD, Unlicense);
  - has no runtime `dependencies`;
  - is not deprecated and is not an `@types/` package;
  - names the topic: one of the topic's words is in its name, description or keywords.
- **Ranked** by the search result's count of dependents, most first. The first two of each topic
  are taken. A package taken for an earlier topic is not taken again.

`list.json` records every package looked at, with its version, licence, tarball integrity and why
it was taken or passed over. 56 packages are taken.

The rule was not changed after its results were seen. Some picks are poor fits for a pure pack,
which the yield below shows rather than hides:
- WebAssembly hashers: `hash-wasm`, `xxhash-wasm`, `@node-rs/xxhash`.
- Schedulers and servers: `p-queue`, `rate-limiter-flexible`, `node-cron`, `@elysiajs/server-timing`.
- A React wrapper: `react-email-validator`.

## The yield (`yield.mjs` → `yield.json`)

Each taken package is fetched at its pinned version, and the tarball's integrity is checked
against `list.json`. Its built entry and the modules that entry requires within the package are
split into top-level statements, as `YAKCC_SPLIT_MODULES=1` stores them. For each package:

- **functions**: the statements that declare a function, each an atom;
- **pure**: of those, the ones shown to touch no file system, network, clock, randomness or
  ambient global. Every free name such a function reads, transitively through its module's
  bindings and the package modules it requires, must be one of these:
  - a global of the language that duc's ECMAScript base set labels with no capability and not
    nondeterministic (`Math` but not `Math.random`; not `Date`, `process`, `Buffer` or `crypto`);
  - the module object.

  A module the shave stores whole counts as ambient. This is the purity half of the admission bar;
  the licence, the pin and property tests are the other half. It is not the stricter no-effect
  rule that `yakcc specialize` uses (`purityOf`), which also refuses a read of module data.
- **impure**: the first ambient name found for each of the others, counted.

### The decision, fixed before the full run

The yield script was tried on four packages (ms, toposort, semver, uuid) to check that it runs;
those counts were seen before this decision was written. No other package's count had been seen.

- The pack's atoms come only from the **pure** functions of the packages on this list. Each still
  needs its own property tests before it is admitted.
- If the list yields **at least 200** pure functions, it is the candidate set, and admission
  proceeds from it.
- If it yields fewer, that is a miss and is reported as one. The draw is then widened by the same
  rule with three, then four, packages per topic. The rule is not otherwise changed, and no
  package is picked by hand.
- No package is dropped from the list for yielding poorly. Its count is reported as it is.

## Results (2026-12-21)

**559 pure functions of 1210, from 56 packages: the list passes the bar of 200.**

| Category | Packages | Functions | Pure |
|---|---:|---:|---:|
| Validation and formats | 12 | 227 | 107 |
| Parsers and serializers | 14 | 92 | 71 |
| Hashing and encoding | 14 | 50 | 19 |
| Reliability and collections | 16 | 841 | 362 |

The yield is concentrated. Two packages give 216 of the 559: `rate-limiter-flexible` (128,
mostly class methods that pass the ambient check but keep state on `this`) and `diff` (88). Without
`rate-limiter-flexible`, the list gives 431. Hashing and encoding is thin: 19 pure, because
the drawn packages lean on Node's `Buffer`, the `crypto` module, WebAssembly or `TextEncoder`.
Those are host globals, not language ones, so the check refuses them.

The shave itself loses some candidates. 17 modules are stored whole:
- each of the one-module packages ipaddr.js, compare-versions, cronstrue, slugify, utf8,
  hi-base32, hash-wasm, toposort-class and confbox, mostly UMD wrappers;
- escape-string-regexp's one ES module;
- four of uuid's modules, two of picoquery's and one of p-queue's. Nothing lifts from `csv-parse`'s or `as-hex`'s
entry, and the shave throws on `node-cron`. Each of these is a gap in the shave, reported on #2348,
and none counts as a pure function here.

The first full run counted only statements that declare a name, which missed
`exports.validate = function …` and objects of methods. It read 325 of 514. The count was
corrected to every function a statement makes at its top level, then rerun; the bar and the rule
were not changed. A statement's functions share its verdict.

| Topic | Package | Functions | Pure | Most common reasons not pure | Shave |
|---|---|---:|---:|---|---|
| base64url | `base64url@3.0.1` | 6 | 1 | reads the host global Buffer (5) |  |
| base64url | `base64-url@3.0.1` | 8 | 4 | requires node:buffer (4) |  |
| constant-time | `tsscmp@1.0.6` | 2 | 0 | requires crypto (2) |  |
| constant-time | `@elysiajs/server-timing@1.4.1` | 7 | 4 | requires elysia (3) |  |
| crc32 | `buffer-crc32@1.0.0` | 7 | 1 | reads the host global Buffer (6) |  |
| crc32 | `hash-wasm@4.13.0` | 0 | 0 |  | 1 module(s) stored whole |
| fnv | `fnv-plus@1.3.1` | 1 | 1 |  |  |
| fnv | `@sindresorhus/fnv1a@4.0.0` | 3 | 1 | reads the host global TextEncoder (2) |  |
| hex | `hex-encode-decode@1.0.0` | 3 | 3 |  |  |
| hex | `as-hex@1.0.1` | 0 | 0 |  |  |
| utf8 | `utf8@3.0.0` | 0 | 0 |  | 1 module(s) stored whole |
| utf8 | `hi-base32@0.7.0` | 0 | 0 |  | 1 module(s) stored whole |
| xxhash | `xxhash-wasm@1.1.0` | 1 | 0 | reads the host global WebAssembly (1) |  |
| xxhash | `@node-rs/xxhash@1.7.8` | 12 | 4 | reads the host global process (8) |  |
| byte-size | `bytes@3.1.2` | 3 | 3 |  |  |
| byte-size | `pretty-bytes@7.2.0` | 11 | 11 |  |  |
| canonical-json | `json-stable-stringify-without-jsonify@1.0.1` | 3 | 3 |  |  |
| canonical-json | `fast-json-stable-stringify@2.1.0` | 1 | 1 |  |  |
| cookie | `cookie@2.0.2` | 10 | 9 | reads Date (nondeterministic) (1) |  |
| cookie | `js-cookie@3.0.8` | 4 | 3 | reads Date (nondeterministic) (1) |  |
| csv | `csv-parse@7.0.3` | 0 | 0 |  | nothing lifted from the entry |
| csv | `papaparse@5.7.2` | 22 | 8 | reads the host global window (8); reads the host global Blob (2) |  |
| duration | `pretty-ms@10.0.0` | 6 | 6 |  |  |
| duration | `ms@2.1.3` | 5 | 5 |  |  |
| ini | `confbox@0.3.2` | 0 | 0 |  | 1 module(s) stored whole |
| ini | `ini@7.0.0` | 6 | 5 | reads the host global process (1) |  |
| query-string | `picoquery@3.0.2` | 17 | 13 | reads Date (nondeterministic) (4) | 2 module(s) stored whole |
| query-string | `querystringify@2.2.0` | 4 | 4 |  |  |
| backoff | `exponential-backoff@3.1.3` | 19 | 10 | reads the host global setTimeout (7); reads Math.random (nondeterministic) (2) |  |
| backoff | `@lifeomic/attempt@3.1.0` | 4 | 1 | reads Math.random (nondeterministic) (2); reads the host global setTimeout (1) |  |
| deep-merge | `ts-deepmerge@8.0.0` | 3 | 3 |  |  |
| deep-merge | `deepmerge-json@1.5.0` | 15 | 15 |  |  |
| diff | `diff@9.0.0` | 117 | 88 | reads Date (nondeterministic) (12); reads the host global TextEncoder (11) |  |
| diff | `diff-sequences@29.6.3` | 11 | 11 |  |  |
| glob | `ignore@7.0.18` | 67 | 50 | reads TMP_KEY_IGNORE, a binding its module reassigns (17) |  |
| glob | `picomatch@4.0.7` | 40 | 27 | reads the host global process (13) |  |
| lru | `@alloc/quick-lru@5.3.0` | 23 | 0 | reads Date (nondeterministic) (23) |  |
| lru | `quick-lru@8.0.0` | 42 | 2 | reads Date (nondeterministic) (40) |  |
| path-match | `path-to-regexp@9.0.1` | 18 | 18 |  |  |
| path-match | `escape-string-regexp@5.0.0` | 0 | 0 |  | 1 module(s) stored whole |
| token-bucket | `rate-limiter-flexible@11.9.0` | 384 | 128 | reads the host global setTimeout (192); reads Date (nondeterministic) (37) |  |
| token-bucket | `p-queue@10.0.0` | 93 | 4 | reads the host global EventTarget (77); requires p-queue/dist/lower-bound.js, stored whole (11) | 1 module(s) stored whole |
| toposort | `toposort@2.0.2` | 5 | 5 |  |  |
| toposort | `toposort-class@1.0.1` | 0 | 0 |  | 1 module(s) stored whole |
| cron | `cronstrue@3.71.0` | 0 | 0 |  | 1 module(s) stored whole |
| cron | `node-cron@4.6.0` | 0 | 0 |  | shave fails: The "buffer" argument must be of type string or an instance of Buffer, |
| email | `react-email-validator@1.0.2` | 1 | 0 | reads res, a binding its module reassigns (1) |  |
| email | `email-validator@2.0.4` | 1 | 1 |  |  |
| ip-cidr | `ip@2.0.1` | 21 | 20 | requires os (1) |  |
| ip-cidr | `ipaddr.js@2.5.0` | 0 | 0 |  | 1 module(s) stored whole |
| semver | `semver@7.8.6` | 109 | 35 | reads the host global process (73); reads makeSafeRegex, a binding its module reassigns (1) |  |
| semver | `compare-versions@6.1.1` | 0 | 0 |  | 1 module(s) stored whole |
| slug | `slugify@1.6.9` | 0 | 0 |  | 1 module(s) stored whole |
| slug | `transliteration@2.7.0` | 21 | 10 | reads Date (nondeterministic) (11) |  |
| uuid | `uuid@14.0.3` | 26 | 7 | requires uuid/dist-node/regex.js, stored whole (11); reads Date (nondeterministic) (3) | 4 module(s) stored whole |
| uuid | `react-native-uuid@3.0.0` | 48 | 34 | reads nativeSource, a binding its module reassigns (9); reads Date (nondeterministic) (3) |  |

## Running it

```bash
node bench/starter-pack/draw.mjs
```

```bash
pnpm --filter @yakcc/shave... build && node bench/starter-pack/yield.mjs
```

`draw.mjs` needs the npm registry's search. `yield.mjs` needs the registry for the tarballs, and
keeps them in `bench/starter-pack/tmp/` (or `--work`).

## From the pack to the seed

The seed `yakcc init` installs in this release is the starter pack (the steward's decision on
cneckar/yakcc#1667, 2026-12-21). The `starter-seed` workflow, run by hand, builds it and
publishes it:

1. `build-seed.mjs <out.sqlite>`, the recipe, writes the admitted atoms into an empty registry.
   It is not written yet (#2348).
2. `check-seed.mjs <registry.sqlite> [--max-mb <n>]` must pass before anything is published.
   It checks three things:
   - the root catalog is not empty;
   - every catalogued root's package is one `list.json` took, at the version it pinned;
   - the file is at most 64 MB, since `init` downloads it.
3. The registry is published Brotli-compressed under an immutable release,
   `starter-pack-<date>-<run id>`, with both sha256s. `packages/cli/src/seed-asset.ts` then pins
   that tag. The pin changes only after `init`'s 90 s bar and the first-lookup bar have been
   measured on the pack.

```bash
node bench/starter-pack/check-seed.mjs .yakcc/registry.sqlite
```
