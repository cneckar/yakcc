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
  - the module object. A read of `exports.m` is as pure as the statements that write `exports.m`
    or declare `m`, and a member of `globalThis` counts as the global of that name.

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

### The draw, widened (`widen.mjs`)

The widening above was written for a yield under 200. The yield passed, but the six-stage
admission (below) admitted fewer than 200 roots, and the steward's ruling was to widen only by
this rule. So the draw was widened to three, then four, packages per topic. `widen.mjs --take
<n>` does it without searching again: the registry's search order moves from day to day, and
`list.json` already records every package each topic looked at, with its dependents and whether
it qualified. It re-takes from that record by the same ranking. Run with `--take 2`, it gives back
the original 56 exactly. Three per topic takes 83 packages, four takes 109. `list.json` is
committed at four per topic.

### The draw for declared functions (`draw-declared.mjs`), stated before it was run

The steward's ruling of 06:35 UTC 2026-12-22 on cneckar/yakcc#2348 made the pack's unit a
package's exported, declared functions (below, "The pack's unit"). It allowed a new draw rule,
provided it was stated and committed before it was run. The rule was stated on #2348 and is
committed in this file and in `draw-declared.mjs` before any run:

- **Per topic**, among the packages `list.json` records as qualifying (licence, the topic's words,
  no runtime dependency), keep those that **publish declarations for their exports**. That means:
  - at the pinned version, a `types` or `typings` field in `package.json`, a `types` condition in
    its `exports` map, or an `index.d.ts` at the top of its tarball;
  - otherwise, `@types/<package>` at the version the surface stage pairs with it.
- Rank them by dependents and **take the top N = 8**. A package taken for an earlier topic is not
  taken again.
- Nothing is searched again: the rule re-takes from the draw's record, as `widen.mjs` does.
- N was fixed at 8 before any run: twice the last take, at most 224 packages, which one run
  measures in a working session.

The admission stages and their bars do not change. The result is reported as the funnel of
declared functions, a miss as a miss.

### The draw doubled for 200 (2026-12-23), stated before it was run

The steward's ruling of 06:45 UTC 2026-12-23 (cneckar/yakcc#1667): the pack grows to 200 by more
packages of the same committed draw, not looser stages. The rule was stated on cneckar/yakcc#2348
before anything was drawn or shaved:

- `draw-declared.mjs --take 16`: the same rule, ranks 9 to 16 of each topic. Each taken package
  records its rank. Nothing is searched again.
- The new packages are measured rank by rank: every topic's 9th, in `list.json`'s topic order, then
  the 10ths, and so on. Each goes through the same stages. The measurement stops when the unit
  reaches 200 admitted roots or every new package has been measured.
- The bar is 200 admitted; a miss is reported with the funnel, and the number goes to the owner.

The draw's record holds 114 more packages that qualify and publish declarations: 319 in all, not
the 410 a full doubling would take. No package of the first 205 changed rank or declarations. By
rank: 20 ninths, 18 tenths, 16, 15, 13, 12, 11 and 9 sixteenths.

## Results for the declared draw (2026-12-22, eight per topic)

The draw for declared functions (above) took **205 packages**: 48 for validation and formats, 48
for parsers and serializers, 45 for hashing and encoding, 64 for reliability and collections.

First measured on main at cneckar/yakcc#2419, with lane:core's cneckar/yakcc#2414 (revealing
modules). Measured again for item 3 of the steward's ruling of 13:40 UTC 12-22 and lane:core's
finding of 14:10 on #2348, on main at cneckar/yakcc#2420, with three corrections to the
measurement:
- the exercise stage's harness ("The exercise stage, measured again", below);
- the modules read, now every public entry point's, followed through minified imports (below);
- how `declared.mjs` matches a declared function to its roots ("The pack's unit", below).

The 73 packages these change were run again. Every other package stops before the differential,
where none of the three applies, and keeps its row. Rebuilding the seed on #2420 reproduced all 105
locks of the first run (cneckar/yakcc#2422).

**The bar is missed. 105 of the pack's unit are admitted: 105 of 792 declared functions (13.3%),
against a bar of 200.** It was 71 (9.0%). Counting every admitted root, declared or not, it is 144
roots from 47 packages; it was 105 from 43.

**`admitted.json` is not changed by this run: it stays the 105 the seed holds.** The steward's
ruling of 16:36 UTC 12-22 puts the emitted text's readability ahead of growing the pack, and
`admitted.json` is what the seed is built from. The 144 the run admits are each package's
`admitted` count and the roots no failure names, in `emit-check.json`. The seed built from them
reproduces all 144 locks (19.0 MB, 595 atoms).

**The modules read.** `yield.mjs`, `emit-check.mjs` and `declared.mjs` read the modules every
public entry point reaches:
- the main entry (`entryOf`);
- each other subpath of the `exports` map, by the same conditions (`entriesOf` in `ambient.mjs`).

The walk follows `from"./a.mjs"` as well as `from "./a.mjs"`. Before, it read the main entry only,
and a minified ES module's imports (no space after `from`) were not followed. confbox and
@visulima/string yielded nothing. @magikmaker/email-validator's `./disposable` and
@chainsafe/is-ip's `./parse` were not read. 15 packages change.

**Yield** (`yield.json`): 3,979 pure functions of 6,127, from 179 packages with any (2 packages
fail to shave). It was 2,990 of 4,748. Some of the growth is the same code in a package's two
builds, which a subpath reaches (csv-parse, hi-base32).

| Category | Packages | Functions | Pure |
|---|---:|---:|---:|
| Validation and formats | 48 | 1329 | 905 |
| Parsers and serializers | 48 | 1811 | 1382 |
| Hashing and encoding | 45 | 756 | 477 |
| Reliability and collections | 64 | 2231 | 1215 |

**Admission, by root** (`emit-check.json`, `admitted.json`): 2,503 pure roots in the catalog
(+438 unnamed), from 179 packages.

| Stops at | Roots |
|---|---:|
| catalog | 386 |
| emit | 248 |
| deterministic | 1 |
| imports | 98 |
| strict | 616 |
| untyped surface | 829 |
| differential | 8 |
| exercise | 173 |
| **admitted** | **144** |

Most of the growth at catalog, emit and strict is the newly read modules. @visulima/string alone
has 142 roots, none admitted: the shave leaves holes in its closures (emit), and the emitted text
of its chunks does not pass `tsc --strict` (TS2769).

Of the emit stops, most are still lane:core's sloppy-mode refusal (cneckar/yakcc#2391): a member
write in CommonJS with no `"use strict"`, which sloppy mode does differently on a primitive.
fnv-plus's 42 (its `fnvConstants[…]`) and @magikmaker/email-validator's are that.

Of the 8 at the differential, 4 do not finish within the two minutes, run alone as well as in
parallel (`cron-schedule`'s `findOffsetTransition`, `diff-sequences`' `diffSequence`, `diff`'s
`applyPatch`, `rfc6902`'s `diffArrays`). That is a miss at the stage's limit, not a disagreement.

Of the 144, 13 carry `uses` on the card: `Date on its argument` (8), `TextEncoder` (3), `URL` (1),
`btoa` (1). The most admitted come from @orcish/dag (13, from 1), diff (13), react-native-uuid
(12, from 8), ip-address (9), uuid (7, from 1) and cron-schedule (7).

The one at deterministic is @js-fns/xxhash's `xxh64`. It passed every stage here, and then the seed
build refused it: emitted from the seed's registry, its header names another contract. The shave
stores other contracts and links for its graph when other packages were shaved first
(cneckar/yakcc#2437, lane:core's). The stage emits twice from one registry, so it cannot see
this. The root is refused here on the seed build's evidence, and the seed's 144 reproduce their
locks.

**The unit** (`declared.json`) is below, under "The pack's unit".

## Results of the earlier draw (2026-12-22, four per topic)

**1,065 pure functions of 2,079, from 109 packages.** At two per topic, as first drawn, the
list gave 659 of 1,404 on the same build (556 of 1,210 on the first run; the shave has since
lifted more of the UMD and IIFE packages).

| Category | Packages | Functions | Pure |
|---|---:|---:|---:|
| Validation and formats | 24 | 392 | 219 |
| Parsers and serializers | 26 | 414 | 303 |
| Hashing and encoding | 27 | 261 | 111 |
| Reliability and collections | 32 | 1012 | 432 |

The yield is concentrated. `rate-limiter-flexible` (mostly class methods that pass the ambient
check but keep state on `this`) and `diff` give a large share. Hashing and encoding is thin,
because the drawn packages lean on Node's `Buffer`, the `crypto` module, WebAssembly or
`TextEncoder`: host globals, not language ones, so the check refuses them.

A pure function is the purity half of the admission bar only. How many of these become atoms is
the admission's count, below.

`Taken as` is the package's rank by dependents within its topic: 1 and 2 were drawn first, 3
and 4 by the widening.

| Topic | Package | Taken as | Functions | Pure | Most common reasons not pure | Shave |
|---|---|---:|---:|---:|---|---|
| email | `react-email-validator@1.0.2` | 2 | 1 | 0 | reads res, a binding its module reassigns (1) |  |
| email | `email-validator@2.0.4` | 1 | 1 | 1 |  |  |
| email | `node-email-validation@1.0.4` | 3 | 1 | 1 |  |  |
| email | `all-good-emails@0.0.5` | 4 | 1 | 1 |  |  |
| uuid | `uuid@14.0.3` | 1 | 26 | 7 | requires uuid/dist-node/regex.js, stored whole (11); reads Date (nondeterministic) (3) | 4 module(s) stored whole |
| uuid | `uuid-validate@0.0.3` | 4 | 0 | 0 |  | 1 module(s) stored whole |
| uuid | `uuidv7@1.2.1` | 3 | 31 | 16 | reads Date (nondeterministic) (10); reads the host global crypto (2) |  |
| uuid | `react-native-uuid@3.0.0` | 2 | 48 | 32 | reads nativeSource, a binding its module reassigns (7); reads the host global crypto (4) |  |
| ip-cidr | `ip@2.0.1` | 1 | 21 | 20 | requires os (1) |  |
| ip-cidr | `address@2.0.3` | 3 | 15 | 13 | reads the host global process (2) |  |
| ip-cidr | `ipaddr.js@2.5.0` | 2 | 33 | 33 |  |  |
| ip-cidr | `request-ip@3.3.0` | 4 | 9 | 9 |  |  |
| semver | `semver@7.8.6` | 1 | 109 | 35 | reads the host global process (73); reads makeSafeRegex, a binding its module reassigns (1) |  |
| semver | `semver-regex@5.0.0` | 4 | 0 | 0 |  | 1 module(s) stored whole |
| semver | `semver-compare@1.0.0` | 3 | 1 | 1 |  |  |
| semver | `compare-versions@6.1.1` | 2 | 12 | 12 |  |  |
| cron | `cron-schedule@8.0.1` | 4 | 42 | 10 | reads _Cron_timeZone, a binding its module reassigns (21); reads Date (nondeterministic) (7) | 1 module(s) stored whole |
| cron | `cronstrue@3.71.0` | 2 | 0 | 0 |  | 1 module(s) stored whole |
| cron | `cron-validator@1.4.0` | 3 | 17 | 17 |  |  |
| cron | `node-cron@4.6.0` | 1 | 0 | 0 |  | shave fails: The "buffer" argument must be of type string or an instance of Buffer, TypedArra |
| slug | `slugify@1.6.9` | 1 | 0 | 0 |  | 1 module(s) stored whole |
| slug | `transliteration@2.7.0` | 2 | 21 | 10 | reads Date (nondeterministic) (11) |  |
| slug | `github-slugid@1.0.1` | 3 | 1 | 1 |  |  |
| slug | `cozy-slug@0.2.2` | 4 | 2 | 0 | reads removelist, a binding its module reassigns (1); reads slug, a binding its module reassigns (1) |  |
| csv | `csv-parse@7.0.3` | 1 | 22 | 4 | reads the host global Buffer (15); requires stream (3) |  |
| csv | `papaparse@5.7.2` | 2 | 22 | 8 | reads the host global window (8); reads moduleFactory, a name nothing in the package declares (2) |  |
| csv | `csv-stringify@6.9.0` | 3 | 19 | 12 | requires stream (4); reads the host global Buffer (3) |  |
| csv | `csv-parser@3.2.1` | 4 | 11 | 3 | reads the host global Buffer (8) |  |
| ini | `confbox@0.3.2` | 2 | 0 | 0 |  | 1 module(s) stored whole |
| ini | `@leonsilicon/confbox@0.2.5` | 4 | 90 | 48 | reads Date (nondeterministic) (29); reads ParseOptions, a binding its module reassigns (4) | 2 module(s) stored whole |
| ini | `ini@7.0.0` | 1 | 6 | 5 | reads the host global process (1) |  |
| ini | `cool-ini-parser@1.1.2` | 3 | 16 | 12 | reads State, a binding its module reassigns (4) |  |
| query-string | `picoquery@3.0.2` | 2 | 17 | 13 | reads Date (nondeterministic) (4) | 2 module(s) stored whole |
| query-string | `querystringify@2.2.0` | 1 | 4 | 4 |  |  |
| canonical-json | `json-stable-stringify-without-jsonify@1.0.1` | 2 | 3 | 3 |  |  |
| canonical-json | `fast-json-stable-stringify@2.1.0` | 1 | 1 | 1 |  |  |
| canonical-json | `safe-stable-stringify@3.0.1` | 4 | 19 | 16 | reads the host global process (3) |  |
| canonical-json | `fast-safe-stringify@2.1.1` | 3 | 8 | 8 |  |  |
| cookie | `cookie@2.0.2` | 2 | 10 | 9 | reads Date (nondeterministic) (1) |  |
| cookie | `set-cookie-parser@4.1.1` | 4 | 11 | 8 | reads the host global console (3) |  |
| cookie | `cookie-signature@1.2.2` | 3 | 2 | 0 | requires crypto (2) |  |
| cookie | `js-cookie@3.0.8` | 1 | 4 | 3 | reads the host global document (1) |  |
| duration | `pretty-ms@10.0.0` | 2 | 6 | 6 |  |  |
| duration | `parse-duration@2.2.0` | 4 | 3 | 2 | reads group, a binding its module reassigns (1) |  |
| duration | `humanize-duration@3.36.1` | 3 | 88 | 87 | reads define, a name nothing in the package declares (1) |  |
| duration | `ms@2.1.3` | 1 | 5 | 5 |  |  |
| byte-size | `bytes@3.1.2` | 1 | 3 | 3 |  |  |
| byte-size | `pretty-bytes@7.2.0` | 2 | 11 | 11 |  |  |
| byte-size | `object-sizeof@3.0.1` | 3 | 13 | 12 | reads Date (nondeterministic) (1) |  |
| byte-size | `magic-bytes.js@1.14.2` | 4 | 20 | 20 |  |  |
| crc32 | `buffer-crc32@1.0.0` | 1 | 7 | 1 | reads the host global Buffer (6) |  |
| crc32 | `@node-rs/crc32@1.10.8` | 3 | 12 | 4 | reads the host global process (8) |  |
| crc32 | `cyclic-32@1.2.0` | 4 | 8 | 3 | requires stream (5) |  |
| crc32 | `hash-wasm@4.13.0` | 2 | 107 | 38 | reads _a, a binding its module reassigns (65); reads SuppressedError, a name nothing in the package declares (1) |  |
| fnv | `hash.fnv@1.0.10` | 4 | 1 | 1 |  |  |
| fnv | `fnv-plus@1.3.1` | 1 | 1 | 1 |  |  |
| fnv | `@sindresorhus/fnv1a@4.0.0` | 2 | 3 | 1 | reads the host global TextEncoder (2) |  |
| fnv | `fnv1a@1.1.1` | 3 | 1 | 1 |  |  |
| xxhash | `xxhash-wasm@1.1.0` | 1 | 1 | 0 | reads the host global WebAssembly (1) |  |
| xxhash | `@node-rs/xxhash@1.7.8` | 2 | 12 | 4 | reads the host global process (8) |  |
| xxhash | `js-xxhash@5.0.1` | 3 | 5 | 3 | reads encoder, a binding its module reassigns (2) |  |
| xxhash | `@ohos-ports/node-rs-xxhash@1.7.8-beta.0` | 4 | 12 | 4 | reads the host global process (8) |  |
| base64url | `base64url@3.0.1` | 1 | 6 | 1 | reads the host global Buffer (5) |  |
| base64url | `@hexagon/base64@2.0.4` | 3 | 15 | 7 | reads the host global TextDecoder (7); reads the host global TextEncoder (1) |  |
| base64url | `base64-url@3.0.1` | 2 | 8 | 4 | requires node:buffer (4) |  |
| base64url | `b2a@1.1.2` | 4 | 11 | 3 | reads the host global btoa (4); reads the host global atob (4) |  |
| hex | `hex-encode-decode@1.0.0` | 1 | 3 | 3 |  |  |
| hex | `as-hex@1.0.1` | 2 | 0 | 0 |  |  |
| hex | `string-hexer@0.0.2` | 3 | 1 | 1 |  |  |
| constant-time | `tsscmp@1.0.6` | 1 | 2 | 0 | requires crypto (2) |  |
| constant-time | `compare-timing-safe@2.1.2` | 4 | 2 | 0 | requires crypto (2) |  |
| constant-time | `timing-safe-equal@1.0.0` | 3 | 1 | 0 | reads the host global Buffer (1) |  |
| constant-time | `@elysiajs/server-timing@1.4.1` | 2 | 7 | 4 | requires elysia (3) |  |
| utf8 | `encode-utf8@2.0.0` | 3 | 0 | 0 |  | 1 module(s) stored whole |
| utf8 | `utf8@3.0.0` | 1 | 9 | 6 | reads byteCount, a binding its module reassigns (1); reads byteIndex, a binding its module reassigns (1) |  |
| utf8 | `@borewit/text-codec@0.2.3` | 4 | 17 | 13 | reads the host global TextDecoder (2); reads the host global TextEncoder (2) |  |
| utf8 | `hi-base32@0.7.0` | 2 | 9 | 8 | reads define, a name nothing in the package declares (1) |  |
| backoff | `exponential-backoff@3.1.3` | 1 | 19 | 10 | reads the host global setTimeout (7); reads Math.random (nondeterministic) (2) |  |
| backoff | `@lifeomic/attempt@3.1.0` | 2 | 4 | 1 | reads Math.random (nondeterministic) (2); reads the host global setTimeout (1) |  |
| backoff | `@ide/backoff@1.1.0` | 4 | 2 | 1 | reads Math.random (nondeterministic) (1) |  |
| backoff | `backo2@1.0.2` | 3 | 6 | 5 | reads Math.random (nondeterministic) (1) |  |
| token-bucket | `limiter@4.1.0` | 3 | 31 | 4 | reads the host global performance (26); reads the host global setTimeout (1) |  |
| token-bucket | `rate-limit-redis@6.0.2` | 4 | 19 | 2 | reads Date (nondeterministic) (17) |  |
| token-bucket | `rate-limiter-flexible@11.9.0` | 2 | 384 | 128 | reads the host global setTimeout (192); reads Date (nondeterministic) (37) |  |
| token-bucket | `p-queue@10.0.0` | 1 | 93 | 3 | reads the host global process (78); requires p-queue/dist/lower-bound.js, stored whole (11) | 1 module(s) stored whole |
| toposort | `tsort@0.0.1` | 3 | 4 | 3 | requires util (1) |  |
| toposort | `toposort@2.0.2` | 1 | 5 | 5 |  |  |
| toposort | `graph-data-structure@4.5.0` | 4 | 37 | 7 | reads the host global console (30) |  |
| toposort | `toposort-class@1.0.1` | 2 | 2 | 2 |  |  |
| lru | `simple-lru-cache@0.0.2` | 3 | 12 | 12 |  |  |
| lru | `weak-lru-cache@1.2.3` | 4 | 20 | 2 | reads WeakRef (nondeterministic) (17); reads the host global setInterval (1) |  |
| lru | `@alloc/quick-lru@5.3.0` | 2 | 23 | 0 | reads Date (nondeterministic) (23) |  |
| lru | `quick-lru@8.0.0` | 1 | 42 | 2 | reads Date (nondeterministic) (40) |  |
| diff | `arr-diff@4.0.0` | 3 | 2 | 2 |  |  |
| diff | `diff@9.0.0` | 1 | 117 | 88 | reads Date (nondeterministic) (12); reads the host global TextEncoder (11) |  |
| diff | `fast-diff@1.3.0` | 4 | 19 | 19 |  |  |
| diff | `diff-sequences@29.6.3` | 2 | 11 | 11 |  |  |
| deep-merge | `ts-deepmerge@8.0.0` | 1 | 3 | 3 |  |  |
| deep-merge | `deepmerge-json@1.5.0` | 2 | 15 | 15 |  |  |
| deep-merge | `putil-merge@3.13.0` | 3 | 5 | 1 | reads Function (dynamic-code) (4) |  |
| deep-merge | `extend-merge@1.0.6` | 4 | 4 | 4 |  |  |
| glob | `ignore@7.0.18` | 1 | 67 | 50 | reads TMP_KEY_IGNORE, a binding its module reassigns (17) |  |
| glob | `glob-to-regexp@0.4.1` | 3 | 1 | 1 |  |  |
| glob | `glob-promise@6.0.7` | 4 | 1 | 0 | requires glob (1) |  |
| glob | `picomatch@4.0.7` | 2 | 40 | 27 | reads the host global process (13) |  |
| path-match | `path-to-regexp@9.0.1` | 1 | 18 | 18 |  |  |
| path-match | `unicode-match-property-value-ecmascript@2.2.1` | 3 | 1 | 1 |  |  |
| path-match | `escape-string-regexp@5.0.0` | 2 | 0 | 0 |  | 1 module(s) stored whole |
| path-match | `wildcard-match@5.1.6` | 4 | 5 | 5 |  |  |

## Admission (`emit-check.mjs` → `emit-check.json`, `admitted.json`)

A pure function joins the pack only if what yakcc emits from it is the code the issue asks for,
typed as its package types it, and computes what the package computes on calls that reach its
logic. Each root goes through six stages in order and stops at the first it fails:

1. **catalog**: the shave catalogs it as a root, `<package>/<file>#<name>`, a pure statement that
   declares a function by name. A pure function made without a name (`exports.f = function`) has
   no root to emit by and is counted apart, as *unnamed*.
2. **emit**: `yakcc emit <root> --target ts`, twice. It succeeds, the text has no import
   (`imports`), and both emits are the same bytes (`deterministic`). Both emits read one
   registry, so a root `build-seed.mjs` refuses for emitting other bytes from the seed's registry
   is also refused here, with that as the reason (cneckar/yakcc#2437).
3. **strict**: `yakcc emit --strict`'s pass accepts it: TypeScript's checker with every strict
   option, for ES2024 and Node's own types (`@types/node`).
4. **untyped surface** (the steward's rulings of 21:55 UTC 12-21 and 01:35 UTC 12-22): the
   root's parameters and return are typed, read in this order (`surface.mjs`):
   - **bundled**: the package's own declarations at the pinned version, either a `.d.ts` beside
     the file, one its `exports` map pairs with the file's directory, or its types entry, matched
     by the export's name (`export =` is the function itself);
   - **`@types/<package>`**: the version with the same major and minor, else the highest lower
     minor of the same major, recorded with its integrity;
   - **the contract**, when it types every parameter and the return with no `unknown` or `any`.

   A declared signature must have one call signature with no `any`, and **the emitted body must
   type-check against it**: the root's function is given the declared parameter and return types
   and `tsc --strict` checks it. A local `let` of the lowering that an error traces to is widened
   to `any` and counted, as is a parameter the lowering writes `p = undefined` (a default kept for
   the function's length, `params = {}` in the source) of a function the body makes and names; an
   error that traces to the root's parameters or its return refuses the root. A
   root no source types is refused.
5. **differential**: the emitted function against the package's published one: 200 runs of
   fast-check (seed 2348) on arguments drawn from the declared types (else the contract's). Both get
   the same cloned arguments, and their results, or the fact that both throw an error of the same
   kind with the same message, must agree, as must the calls each makes of a function it is given. A call that does not return within two minutes
   fails. The published function is the root's file loaded as a user loads it (`require`, or
   `import` for an ES module) and the function it exports by the root's name, or under another name
   by the function's own name, or the module itself where the module is the function (the
   steward's ruling of 01:05 UTC 12-23 on #1667). A file that exports no such function is **not
   loadable**, and the root is not admitted. Before that ruling the reference was the root's
   definition in its source, run with its module: an emit that dropped a member the module sets on
   the function agreed with it (`fnv1a`'s `hash`, #2460). That comparison is still made as a
   weaker check, recorded as `sourceCheck` (`agrees`, `differs`, `does not run alone`), and decides
   nothing. `differential.test.mjs` is the test of the test: a fixture whose emit drops such a
   member fails the stage.
6. **exercise** (the steward's ruling of 21:30 UTC 12-21): at least 50 of the 200 calls reach a
   result that is not an error and not the run's most frequent result. Where the typed arguments
   reach fewer, the run is repeated with arguments seeded from the package's own examples in the
   pinned tarball (literal arguments of calls to the function in its README code blocks, test
   files and `@example` documentation, and small mutations of them), mixed with typed ones. Nothing
   is written for the pack. The seeded run must agree too and reach 50.

`any` inside an admitted root's body is counted and recorded (`bodyAny`).

**Every night, again** (the steward's ruling of 02:26 UTC 12-30 on #1667). A root passes these
stages once, when it joins the pack. The nightly's `starter-pack-admission` job runs them again
on every pinned root: `admission-check.mjs` runs `yield.mjs` and `emit-check.mjs --pinned
admitted.json` (only the roots that list holds) in 4 shards, split by the time each package
took (`admission-shards.mjs`, with the times in `admission-times.json`: the longest first, each to
the shard with the least time so far; the steward, 04:25 UTC 01-01 on #1667). By every 4th
package, shard 1 drew the four slowest, 38 of the 97 minutes, and on 01-01 reached its 60-minute
limit with one package left while the others took 11 to 19 minutes; by time, each shard has about
27 minutes. It fails with each pinned root that is no longer admitted, with its stage and
reason, or `not reached` when emit-check never named it. With `--pinned`, emit-check shaves each
package with the `@types` tarball its roots were typed from (`surface.types`), as the recipe does
(`pinned-tarball.mjs`, shared by both), and a root admitted from a graph other than its lock's fails
at stage `lock` (`admission-losses.mjs`): the admission checks the graph the seed carries, which
for is-uuid, uuid4, bytes and b2a it did not until the steward's ruling of 09:27 UTC 12-30 on
#1667. Before this job, only a run by hand saw a
pinned root stop passing: the surface and imports stages refused five pinned roots (#2851). Its
first three nights (12-31 to 01-02) are its trial: a red is read and reported the same morning
and does not count against the night.

### The levers for declared functions (the steward's rulings of 06:55 and 07:35 UTC 12-22)

The funnel of the pack's unit ("The pack's unit" below) put the work inside the stages. These change
how a stage measures, not what it requires:

- **Arguments from the declared type, written out.** The surface stage writes each declared
  parameter's type out for the generator (`shapeOf` in `surface.mjs`):
  - a named object type (an options interface, a record the function reads) as the object type of
    its properties;
  - a string-indexed one as a `Record`;
  - an array of one by its element, and a union member by member;
  - a function type by its parameters and return;
  - to a depth of six.

  The generator (`differential.mjs`) draws a record for an object type, leaving optional
  properties out at times, and a function of its arguments for a function type (fast-check's
  `func`, the same function on both sides). A number is drawn small (−2 to 16) as often as wide:
  an index, a count or a length is most often small. Before, a name the generator did not know
  was `undefined` or any value, and a function reading it threw on almost every call.
- **Overloads.** A declaration with overloads is no longer refused. It is now checked as the
  steward ruled at 20:40 UTC 12-23 on #1667.
  - **The body against the implementation signature.** TypeScript checks the body of an
    overloaded function only against its implementation signature, so the stage checks it against
    the overloads' union. Each parameter is the union of what the overloads take at its position,
    and the return the union of their returns. Before, the stage checked the body against each
    overload in turn. That is not TypeScript's rule, and it refused react-native-uuid's
    `v6ToV1`/`v1ToV6`, whose one body returns a string for a string and bytes for bytes.
  - **The differential, per overload.** It runs the property on each overload's own calls, drawn
    from that overload's parameters. Every value a call gives must be of that overload's declared
    return type at run time (by `typeof`, by constructor, through unions, arrays and object
    literals), as well as equal to the published function's: a string in, a string out.
  - **Each overload exercised.** Each overload needs at least 50 exercising calls. Where the
    typed calls fall short, the package's examples whose arguments are of the overload's types
    seed it.
  - **On the card.** An overloaded root's `differential.overloads` in `admitted.json` is each
    overload's count of exercising calls, and `exercised` the least of them. Re-admitted so, the
    five unit packages with overloads keep their 32 roots with no lock moved:
    react-native-uuid's `v6ToV1` and `v1ToV6` count 69 (string) and 164 (bytes), where one count
    over both was 136; bytes' `bytes` counts 138 (number) and 76 (string), where it was 122.
  - **No check is a refusal.** A return type no run-time check decides is refused, not passed.
  - **Callbacks.** A call that gives `undefined` and answers through a callback it was given
    (diff's callback overloads answer from a timer) is waited for, 20 turns of the event loop at
    most, and its result is what the callback was given.
  - **Intersections.** An intersection of object types
    (`DiffLinesOptions & CallbackOptionAbortable<string>`) is written as one object of all their
    properties, so the generator draws values of it.
  - **Arity.** A parameter past the overload's arity is passed as `undefined`, which is what a
    call by it passes.
- **Reach on the card.** Groups (i) and (ii) of what an impure function reaches are admitted,
  with their reach on the card, not called pure (`ambient.mjs`, `usesOf`):
  - (i) a deterministic standard global (`TextEncoder`, `TextDecoder`, `URL`, `URLSearchParams`,
    `atob`, `btoa`, `structuredClone`);
  - (ii) `Date` as arithmetic on a value passed in. A `new Date()` with no argument or
    `Date.now()` is the clock. A date's local-time members (`getHours`, `toLocaleString`, …) read
    the host's time zone. Either keeps the function out, and so does every other read of the
    machine (below, "What the stage reads of the machine").

  An admitted root that reads one carries `uses` in `admitted.json` (`["Date on its argument",
  "TextEncoder"]`).

- **Functions in and out.** Each side gets its own copy of the arguments. A function among them is
  wrapped to record what it is called with, and the calls each side makes are compared as well as
  its result. (Before, `structuredClone` threw on a function argument, so a function taking a
  callback was never exercised.) When the declared return is a function type, the function a call
  returns is called with arguments drawn from that type, and what it gives is compared. (Before,
  two returned functions compared equal as functions, and nothing in them was exercised.)
- **Strings from the function's own patterns.** When the emitted closure tests or matches a string
  (`.test`, `.exec`, `.match`, `.matchAll`, `.search`), each regular expression in it (a literal, or
  `RegExp` of constant text) becomes a generator of strings it matches (fast-check's
  `stringMatching`). Strings are drawn from those as well as at random. This is the steward's
  "derived from the function's own name-independent structure"; nothing is written for the pack.
- **The literals the function compares with (12-25).** A random string is never one of a
  function's own case labels: `@tinyhttp/cookie`'s `serialize` was admitted with a wrong answer on
  `sameSite: "none"`, which no call drew (the steward, #1667 12-25 06:45 and 07:40).
  - What is seeded: each string or number literal the emitted closure compares a value against
    (`===`, `!==`, `==`, `!=`, `<`, `<=`, `>`, `>=`) or switches on (`case "none":`).
  - Where it goes: the literal is traced back through the root's own bindings, a conditional's
    arms and `.toLowerCase()`-like calls to the parameter, or the field of a parameter, it is
    compared with, and seeded there. A number is seeded with its two neighbours.
  - What is not: a `typeof` test's string, which names a type. A literal that traces to no
    parameter (compared in a helper on its own parameters) is seeded loose into every parameter
    that may take a value of its kind.
  - How it runs: once the property has passed, a further 200 calls draw each seeded parameter
    from its literals two times in three, and the two sides must agree on every one. This run
    decides no exercise count. A disagreement fails the root with its input, as
    `computes otherwise (on the literals the function compares with)`. The result says how many
    literals were drawn from (`literals`).
  - Where it reaches little (measured over the 93 pinned roots on main, 12-25; #2348). Five roots
    draw literals but fewer than 10 of the 200 literal calls give anything but the most frequent
    result, so for them the run passed without testing much:

    | root | literals | literal calls exercising |
    |---|---:|---:|
    | `@tinyhttp/cookie`'s `parse` | 5 | 1 |
    | `iso8601-duration`'s `parse` | 4 | 0 |
    | `magic-bytes.js`' `filetypename` | 33 | 1 |
    | `react-native-uuid`'s `unsafeStringify` | 3 | 7 |
    | `react-native-uuid`'s `unparse` | 3 | 7 |

    Their literals are compared with a character of a string (`c === "="`) or an element of an
    array, not with a parameter or a field, which is all a whole-value seed reaches. What would
    reach them is the package's own test inputs, where it ships tests: of the four packages only
    `magic-bytes.js` does (`dist/index.spec.js`); the others keep theirs in their repositories,
    outside the published package. Seeding the literals into the characters of a drawn string,
    or the elements of a drawn array, would also reach them; neither is done yet.

`declared.mjs` records, for each impure declared function, everything it reaches (`reaches`), not
only the first cause, and the group it falls in (`group`).

### The exercise stage, measured again (item 3 of the steward's ruling of 13:40 UTC 12-22)

The 95 declared functions stopped at exercise were sorted by cause, @orcish/dag's 23 first. Most
were faults in the harness, not in the functions; each made a whole class unreachable:

- **A record holding a function was not copied.** fast-check draws an object type as a record
  with no prototype at times. The copy for each side took only records with the language's
  prototype apart, and handed the rest to `structuredClone`, which cannot copy a function and threw
  on both sides alike. Every @orcish/dag state (`{ nodes, out, in, idOf }`, `idOf` a function) was
  such a record: all 200 calls "threw the same", so none exercised anything. A record of either
  prototype is now copied property by property.
- **Every regular expression compared as `{}`.** A function that builds one (`cidr-regex`,
  `glob-to-regex.js`, `node-match-path`) gave 200 results with one key, so it never had 50
  exercising calls. A RegExp is now keyed by its source and flags, and a date by its time.
- **Every error compared as `{}`, and a thrown one by its kind alone** (#2793, the steward's ruling
  of 19:45 UTC 12-28 on #1667). A function that returns errors (P1's `invalid`, which names its
  input) gave one key for every call, so none exercised it; one that throws was compared by its
  constructor's name, whatever the message said; an error of a class the package defines, whose
  message is not an enumerable property, compared as `{}`. An error is now keyed and compared by its
  kind and its message, thrown or returned, except an error the engine raises itself: its message
  quotes how the code is written (`op is not iterable` for a destructuring, `op[Symbol.iterator]
  is not a function` for the protocol the emit writes in its place), so two such errors of one kind
  agree. The engine's messages are a listed set (`ENGINE_MESSAGES`); one not listed is compared as
  written, which refuses a root and admits none. On the 200 admitted roots nothing moved: 55 of
  them throw on some call, 26 with two or more messages, and every message agrees.
- **A case-insensitive pattern was dropped.** fast-check's `stringMatching` refuses the `i` flag;
  the pattern was left out, so uuid's `validate` saw only random strings. The flag is dropped for
  drawing: a string the pattern matches as written, it matches case-insensitively too.
- **`Uint8Array<ArrayBufferLike>` was not read as bytes.** TypeScript 5.7 writes the buffer type
  after it; the generator knew only `Uint8Array` and drew any value. Bytes are drawn for both forms,
  and for `Uint8ClampedArray`.
- **A module's kind was guessed from its text.** A minified ES module (`export{…}` with no space)
  was run as CommonJS and did not run at all; a CommonJS file holding an `export ` line was run as
  an ES module. The kind is now Node's: the extension, else the nearest `package.json`'s `type`,
  else the text.

Two levers come from the declared types, as the 06:55 ruling allows:

- **Maps, sets and type parameters.** The surface stage writes a `Map`/`ReadonlyMap` or
  `Set`/`ReadonlySet` by its type arguments, and a type parameter by its default or constraint. One
  bounded by `PropertyKey` (a key) is written `PropertyKey`. The generator draws a map of entries and
  a set of elements of those types, and a key from a small set, so that a key and a map drawn the
  same way can meet. Half the time a key argument is one of the keys of the maps among the other
  arguments: a function given a map keyed by `K` and a `K` looks one up in the other.
- **Strings from the function's own patterns, three times in four.** When the function tests
  against patterns, a random string takes the one path that rejects it, and a function of two such
  strings reaches its accepting paths only when both match. Strings are drawn from the patterns
  three times in four, not one in two.

What is left at exercise is listed under "The pack's unit" below.

The bar, stated before the run: **at least 200 roots admitted.**

**Result: 20 admitted, from the list widened to four packages per topic. The bar is missed.** At
two per topic, on the original 56 packages, 16 are admitted.

| Stage | 2 per topic | 3 per topic | 4 per topic |
|---|---:|---:|---:|
| Packages with pure roots | 46 | 70 | 91 |
| Pure roots in the catalog (+ unnamed) | 394 (+228) | 512 (+255) | 677 (+266) |
| failed at catalog | 66 | 87 | 94 |
| failed at emit | 7 | 15 | 19 |
| failed at deterministic | 0 | 0 | 0 |
| failed at imports | 12 | 17 | 19 |
| failed at strict | 25 | 53 | 93 |
| failed at untyped surface | 232 | 284 | 386 |
| failed at differential | 0 | 0 | 0 |
| failed at exercise | 36 | 40 | 46 |
| **Admitted** | **16** | **16** | **20** |

Of the 245 roots that passed the first four stages before (the run of 2026-12-21), 244 are still
catalogued. 169 have fewer than 50 exercising calls, 243 have `unknown` on their contract's
surface, 181 have no declared type from any source, and 17 do not check against their
declaration. 14 of them are admitted.

What stops the rest:

- **untyped surface (386)**: 366 roots have no declared type and an `unknown` contract. Almost all
  are a package's internal helpers, which no declaration file exports; only 4 of the 452 roots that
  pass strict have a contract that types them. The other 20 have a declaration but their body does
  not check against it:
  - narrowing the lowering loses: the graph threads an object through join values, where the source
    narrows it in place (`state.msecs ??= …`), or splits a condition into a join variable
    (TS18048; 4);
  - tuples and literal arrays the lowering widens to arrays (TS2322, TS2493; 8);
  - declared unions the body reads one member of (TS2339, TS2345; 6);
  - a rest parameter, which the check does not place yet, and a root not found as a function (2).
- **exercise (46)**: roots that agree with their package but whose typed arguments rarely reach
  their logic, and whose package has no examples of them: validators that answer `false` to every
  random string, byte-array functions that throw below 16 bytes, whitespace helpers that return
  `""`.
- **strict (93)**: free names a Node project does not declare (`window`, `define`; TS2304,
  TS2552), possibly-undefined reads (TS2532), setters that return a value (TS2408), functions
  assigned to their own name (TS2630), and redeclarations (TS2323, TS2451). Most of the growth from
  25 to 93 is in the widened packages.
- **catalog (94) and unnamed (266)**: the root is not found under its name, or has no name.
- **emit (19) and imports (19)**: closures that are not closed (a native `.node` loader, a package
  not in the pack) or that reach `node:buffer`, `node:crypto` or `node:async_hooks`.

By package (roots that pass strict are the ones measured for surface, exercise and `any`):

| Package | Roots | Unnamed | Emitted | Strict | Typed (bundled / @types / contract / none) | Fails its declaration | ≥ 50 exercising | Body `any` | Admitted |
|---|---:|---:|---:|---:|---|---:|---:|---:|---:|
| `email-validator@2.0.4` | 0 | 1 | 0 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `node-email-validation@1.0.4` | 0 | 1 | 0 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `all-good-emails@0.0.5` | 1 | 0 | 1 | 1 | 1 / 0 / 0 / 0 | 0 | 0 | 12 | 0 |
| `uuid@14.0.3` | 7 | 0 | 7 | 7 | 4 / 0 / 0 / 3 | 2 | 1 | 152 | 1 |
| `uuidv7@1.2.1` | 3 | 0 | 3 | 1 | 0 / 0 / 0 / 1 | 0 | 0 | 27 | 0 |
| `react-native-uuid@3.0.0` | 17 | 15 | 16 | 16 | 12 / 0 / 0 / 4 | 1 | 1 | 362 | 1 |
| `ip@2.0.1` | 1 | 19 | 0 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `address@2.0.3` | 12 | 0 | 0 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `ipaddr.js@2.5.0` | 4 | 29 | 4 | 4 | 0 / 0 / 0 / 4 | 0 | 1 | 916 | 0 |
| `request-ip@3.3.0` | 9 | 0 | 9 | 5 | 0 / 0 / 0 / 5 | 0 | 1 | 55 | 0 |
| `semver@7.8.6` | 32 | 0 | 32 | 32 | 0 / 2 / 0 / 30 | 2 | 18 | 1270 | 0 |
| `semver-compare@1.0.0` | 0 | 1 | 0 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `compare-versions@6.1.1` | 12 | 0 | 12 | 11 | 5 / 0 / 0 / 6 | 0 | 2 | 151 | 2 |
| `cron-schedule@8.0.1` | 10 | 0 | 8 | 8 | 4 / 0 / 0 / 4 | 0 | 2 | 100 | 1 |
| `cron-validator@1.4.0` | 16 | 1 | 15 | 15 | 0 / 0 / 0 / 15 | 0 | 0 | 334 | 0 |
| `transliteration@2.7.0` | 10 | 0 | 10 | 10 | 0 / 0 / 0 / 10 | 0 | 2 | 3170 | 0 |
| `github-slugid@1.0.1` | 1 | 0 | 1 | 1 | 0 / 0 / 0 / 1 | 0 | 1 | 7 | 0 |
| `csv-parse@7.0.3` | 4 | 0 | 4 | 4 | 0 / 0 / 0 / 4 | 0 | 1 | 21 | 0 |
| `papaparse@5.7.2` | 8 | 0 | 0 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `csv-stringify@6.9.0` | 12 | 0 | 7 | 7 | 0 / 0 / 0 / 7 | 0 | 3 | 23 | 0 |
| `csv-parser@3.2.1` | 2 | 0 | 0 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `@leonsilicon/confbox@0.2.5` | 38 | 7 | 35 | 35 | 1 / 0 / 1 / 33 | 0 | 9 | 1697 | 0 |
| `ini@7.0.0` | 5 | 0 | 5 | 5 | 0 / 0 / 0 / 5 | 0 | 2 | 55 | 0 |
| `cool-ini-parser@1.1.2` | 6 | 6 | 3 | 3 | 3 / 0 / 0 / 0 | 0 | 0 | 20 | 0 |
| `picoquery@3.0.2` | 13 | 0 | 12 | 11 | 6 / 0 / 0 / 5 | 1 | 5 | 212 | 3 |
| `querystringify@2.2.0` | 4 | 0 | 4 | 4 | 0 / 0 / 0 / 4 | 0 | 3 | 36 | 0 |
| `json-stable-stringify-without-jsonify@1.0.1` | 2 | 1 | 0 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `fast-json-stable-stringify@2.1.0` | 0 | 1 | 0 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `safe-stable-stringify@3.0.1` | 16 | 0 | 16 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `fast-safe-stringify@2.1.1` | 8 | 0 | 8 | 8 | 0 / 0 / 0 / 8 | 0 | 3 | 200 | 0 |
| `cookie@2.0.2` | 9 | 0 | 8 | 8 | 3 / 0 / 0 / 5 | 1 | 5 | 86 | 1 |
| `set-cookie-parser@4.1.1` | 8 | 0 | 8 | 8 | 1 / 0 / 0 / 7 | 1 | 1 | 59 | 0 |
| `js-cookie@3.0.8` | 2 | 0 | 1 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `pretty-ms@10.0.0` | 6 | 0 | 6 | 6 | 1 / 0 / 0 / 5 | 0 | 4 | 83 | 1 |
| `parse-duration@2.2.0` | 2 | 0 | 2 | 2 | 0 / 0 / 0 / 2 | 0 | 0 | 23 | 0 |
| `humanize-duration@3.36.1` | 22 | 0 | 18 | 1 | 0 / 0 / 0 / 1 | 0 | 0 | 1 | 0 |
| `ms@2.1.3` | 4 | 1 | 4 | 4 | 0 / 0 / 0 / 4 | 0 | 3 | 41 | 0 |
| `bytes@3.1.2` | 3 | 0 | 3 | 3 | 0 / 2 / 0 / 1 | 1 | 3 | 36 | 1 |
| `pretty-bytes@7.2.0` | 11 | 0 | 11 | 11 | 1 / 0 / 0 / 10 | 0 | 2 | 112 | 1 |
| `object-sizeof@3.0.1` | 12 | 0 | 11 | 9 | 0 / 0 / 0 / 9 | 0 | 2 | 144 | 0 |
| `magic-bytes.js@1.14.2` | 20 | 0 | 20 | 6 | 3 / 0 / 0 / 3 | 1 | 3 | 35 | 2 |
| `buffer-crc32@1.0.0` | 1 | 0 | 1 | 1 | 0 / 0 / 0 / 1 | 0 | 1 | 17 | 0 |
| `@node-rs/crc32@1.10.8` | 4 | 0 | 0 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `cyclic-32@1.2.0` | 1 | 2 | 0 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `hash-wasm@4.13.0` | 36 | 0 | 0 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `hash.fnv@1.0.10` | 1 | 0 | 1 | 1 | 0 / 0 / 0 / 1 | 0 | 0 | 8 | 0 |
| `fnv-plus@1.3.1` | 1 | 0 | 0 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `@sindresorhus/fnv1a@4.0.0` | 1 | 0 | 1 | 1 | 0 / 0 / 0 / 1 | 0 | 0 | 9 | 0 |
| `fnv1a@1.1.1` | 1 | 0 | 1 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `@node-rs/xxhash@1.7.8` | 4 | 0 | 1 | 1 | 0 / 0 / 0 / 1 | 0 | 0 | 1 | 0 |
| `js-xxhash@5.0.1` | 3 | 0 | 3 | 3 | 0 / 0 / 0 / 3 | 0 | 2 | 60 | 0 |
| `@ohos-ports/node-rs-xxhash@1.7.8-beta.0` | 4 | 0 | 0 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `base64url@3.0.1` | 1 | 0 | 1 | 1 | 0 / 0 / 0 / 1 | 0 | 1 | 23 | 0 |
| `@hexagon/base64@2.0.4` | 7 | 0 | 7 | 5 | 0 / 0 / 1 / 4 | 0 | 2 | 225 | 0 |
| `base64-url@3.0.1` | 4 | 0 | 4 | 4 | 3 / 0 / 0 / 1 | 0 | 2 | 25 | 2 |
| `b2a@1.1.2` | 3 | 0 | 3 | 3 | 0 / 0 / 0 / 3 | 0 | 1 | 59 | 0 |
| `hex-encode-decode@1.0.0` | 1 | 2 | 1 | 1 | 0 / 0 / 0 / 1 | 0 | 0 | 4 | 0 |
| `string-hexer@0.0.2` | 1 | 0 | 1 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `@elysiajs/server-timing@1.4.1` | 4 | 0 | 1 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `utf8@3.0.0` | 6 | 0 | 6 | 6 | 0 / 0 / 0 / 6 | 0 | 1 | 138 | 0 |
| `@borewit/text-codec@0.2.3` | 13 | 0 | 13 | 13 | 0 / 0 / 0 / 13 | 0 | 5 | 213 | 0 |
| `hi-base32@0.7.0` | 8 | 0 | 8 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `exponential-backoff@3.1.3` | 10 | 0 | 0 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `@lifeomic/attempt@3.1.0` | 1 | 0 | 1 | 1 | 0 / 0 / 0 / 1 | 0 | 0 | 5 | 0 |
| `@ide/backoff@1.1.0` | 1 | 0 | 0 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `backo2@1.0.2` | 1 | 4 | 1 | 1 | 0 / 0 / 0 / 1 | 0 | 0 | 19 | 0 |
| `limiter@4.1.0` | 3 | 0 | 0 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `rate-limit-redis@6.0.2` | 2 | 0 | 2 | 2 | 0 / 0 / 0 / 2 | 0 | 1 | 0 | 0 |
| `rate-limiter-flexible@11.9.0` | 9 | 118 | 5 | 1 | 0 / 0 / 0 / 1 | 0 | 0 | 20 | 0 |
| `p-queue@10.0.0` | 3 | 0 | 3 | 3 | 0 / 0 / 0 / 3 | 0 | 0 | 576 | 0 |
| `tsort@0.0.1` | 1 | 2 | 0 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `toposort@2.0.2` | 4 | 1 | 4 | 4 | 0 / 1 / 0 / 3 | 1 | 1 | 45 | 0 |
| `graph-data-structure@4.5.0` | 7 | 0 | 7 | 2 | 0 / 0 / 0 / 2 | 0 | 0 | 300 | 0 |
| `toposort-class@1.0.1` | 2 | 0 | 2 | 2 | 0 / 0 / 1 / 1 | 0 | 0 | 88 | 0 |
| `simple-lru-cache@0.0.2` | 2 | 10 | 2 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `weak-lru-cache@1.2.3` | 1 | 0 | 1 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `quick-lru@8.0.0` | 2 | 0 | 2 | 2 | 0 / 0 / 0 / 2 | 0 | 0 | 116 | 0 |
| `arr-diff@4.0.0` | 1 | 1 | 1 | 1 | 0 / 0 / 0 / 1 | 0 | 1 | 13 | 0 |
| `diff@9.0.0` | 58 | 21 | 48 | 48 | 18 / 0 / 0 / 30 | 3 | 5 | 2671 | 1 |
| `fast-diff@1.3.0` | 19 | 0 | 19 | 19 | 1 / 0 / 0 / 18 | 0 | 2 | 994 | 1 |
| `diff-sequences@29.6.3` | 11 | 0 | 11 | 11 | 1 / 0 / 0 / 10 | 0 | 0 | 464 | 0 |
| `ts-deepmerge@8.0.0` | 2 | 1 | 2 | 2 | 1 / 0 / 0 / 1 | 1 | 1 | 17 | 0 |
| `deepmerge-json@1.5.0` | 11 | 2 | 10 | 2 | 0 / 0 / 0 / 2 | 0 | 0 | 8 | 0 |
| `putil-merge@3.13.0` | 1 | 0 | 1 | 1 | 0 / 0 / 0 / 1 | 0 | 1 | 5 | 0 |
| `extend-merge@1.0.6` | 2 | 2 | 2 | 2 | 0 / 0 / 0 / 2 | 0 | 1 | 13 | 0 |
| `ignore@7.0.18` | 31 | 1 | 30 | 29 | 1 / 0 / 0 / 28 | 0 | 10 | 5090 | 1 |
| `glob-to-regexp@0.4.1` | 0 | 1 | 0 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `picomatch@4.0.7` | 12 | 15 | 12 | 12 | 0 / 1 / 0 / 11 | 1 | 3 | 2830 | 0 |
| `path-to-regexp@9.0.1` | 17 | 0 | 16 | 16 | 5 / 0 / 1 / 10 | 3 | 3 | 509 | 1 |
| `unicode-match-property-value-ecmascript@2.2.1` | 1 | 0 | 1 | 0 | 0 / 0 / 0 / 0 | 0 | 0 | 0 | 0 |
| `wildcard-match@5.1.6` | 5 | 0 | 5 | 5 | 1 / 0 / 0 / 4 | 1 | 2 | 48 | 0 |

`admitted.json` has, for each admitted root:

```
{ root, package, licence, integrity, lock,
  differential: { runs, seed, exercised, seededFromExamples, reference: "published", sourceCheck },
  surface: { source: "bundled" | "@types@<version>" | "contract", types?: { name, version, integrity }, signature },
  bodyAny }
```

It is the recipe the seed is built from (lane:c, #2348). The ship gate's `starter-pack-emit` step
emits every admitted root from the seeded registry. It is expected to fail until the seed carries
the pack.

 | 2 | 2 | 2 |
| `deepmerge-json@1.5.0` | 11 | 2 | 0 | 0 | 0 |
| `ignore@7.0.18` | 31 | 1 | 30 | 29 | 29 |
| `picomatch@4.0.7` | 12 | 15 | 12 | 12 | 12 |
| `path-to-regexp@9.0.1` | 17 | 0 | 16 | 16 | 16 |

`admitted.json` has, for each admitted root, its package and version, licence, the tarball's
integrity from `list.json`, the emit's `yakcc.lock.json` entry, and the differential's runs and
seed. It is the recipe the seed is built from (lane:c, #2348). The ship gate's
`starter-pack-emit` step emits every root of the pack the pinned seed holds (`seeded.json`, below)
from the seeded registry.

### The re-pin of 12-23: the published function, and the shave's new graphs

`admitted.json` is re-recorded on main at b3a6234f, with the shave's typed and structural
contracts (#2449, #2454, #2456), the members set on a function (#2458, #2460), and this pull
request's emitter. The unit holds the same 105 roots, and no root was added: each root's entry is
taken from one full pass of `emit-check.mjs` over the 43 packages that hold them.

The differential's reference is now the package's published function, as ruled at 01:05 UTC 12-23
on #1667 (stage 5 above). Every one of the 105 was run against it:

| Against the published function | Roots |
|---|---:|
| agrees | 105 |
| differs | 0 |
| not loadable | 0 |

The weaker comparison against the root's own source also agrees on all 105. Among the candidates
outside the unit, 2 are not loadable (`KickboxRetryError` and `DISPOSABLE_DOMAINS` of
`@magikmaker/email-validator`, which its files do not export as functions). Five do not finish
within two minutes or run out of memory, and none shows a counterexample.

**104 of the 105 are admitted. The miss is `diff`'s `diffSentences`:** it agrees with the
package, but only 47 of the 200 calls on its new graph reach a result that is not an error and not
the most frequent one, against a bar of 50, and `diff` has no examples to seed from. It leaves the
pack, and the pack is 104.

Of the 104, 90 have another graph than their lock had, and all 104 have another contract and other
emitted bytes. 79 contracts that had an `unknown` have none now. 37 roots the pass admits that are
not in the unit were not added (the ruling of 18:35 UTC 12-22). `build-seed.mjs --check-locks`
(lane:c, #2455) on the new `admitted.json` prints that all 104 match their locks: graph, contract
and emitted bytes.

### A require the ambient stage did not follow (12-23): diff's nine leave the pack

The ambient stage (`ambientOf`, stage 1) follows a statement's `require` to the module it runs,
and keeps a function out when that module reaches the clock, the host or a name nothing declares.
It took the modules a statement runs from the record's `runs`. The shaver writes `runs` only
where it proved the statement's effects, so a statement it could not prove listed none:
`const base_js_1 = __importDefault(require("./base.js"))`, TypeScript's form of an import of a
default export. The stage then followed nothing that statement requires.

diff's `Diff` class in `base.js` reads the clock: `Date.now()` against the caller's
`options.timeout`. The stage marked `Diff` as reading `Date`. The nine roots that reach it through
`__importDefault` were still taken as pure, and admitted.

The stage now reads the modules a statement requires from its graph, its own and its functions':
each call of the free `require` on a string literal, with the record's `runs`. A statement that
reads `require` any other way is kept out (`reads require other than called on a string`).
`reachOf` reads the same.

**The unit goes from 104 to 95.** The nine roots leave it, each for `reads Date (nondeterministic)`,
and they are reported as misses:

- `createTwoFilesPatch` and `createPatch`
- `diffLines` and `diffTrimmedLines`
- `diffArrays`, `diffJson` and `diffCss`
- `diffWordsWithSpace` and `diffChars`

**How this was measured.** The old and the new stage were run over the 43 unit packages. These
nine are the only roots the new one keeps out, and no other admitted root's reach changes. No
lock moves: the other 95 rows are as they were. The per-overload differential (the steward's
ruling of 20:40 UTC 12-23 on #1667) found the same nine on its own. Where an option set a
`timeout` of a few milliseconds, the published function and the emitted one gave different
answers.

**Readability.** `readable.json` drops the nine rows and its totals are summed again
(`summarize`). The totals fall because diff's closures, the largest in the pack, leave it, not
because any emit changed:

| | 104 | 95 |
|---|---:|---:|
| Lines | 18,373 | 11,813 |
| `$` locals | 6,356 of 8,387 | 3,996 of 5,344 |
| Files over the `$` share | 98 | 89 |
| Module-replay wrappers | 21 | 12 |
| Empty blocks | 109 | 76 |
| `(0 as any…)` | 40 | 30 |

`ambient.test.mjs` holds a fixture of this shape. It passes with the fix, and both of its tests
fail on the stage as it was.

### What the stage reads of the machine (12-24): every reachable node

lane:reuse's machine check over the 95 found two admitted roots that read the machine
(cneckar/yakcc#2346). The steward's ruling of 22:15 UTC 12-24 on #2348: both leave the pack, and
the ambient stage refuses such reads wherever a function reaches them.

**Why the stage let them through.** cookie-es's `parseSetCookie` reads `Date.now()` in a loop. A
loop's body reads a value from outside the loop through the loop's invariant, under an id of its
own, and a function reads its maker's values through its captures. The stage matched ids, so it
saw no `Date` there. It also took `new Date()` as a `new` with one input, which holds only where
no ordered operation comes before it: otherwise a `new` carries that operation's heap token as an
input. `pretty-bytes` reads the default locale (`toLocaleString(undefined)`), which the stage did
not count, and `new Date(<string>)` was "Date on its argument". Of the fixture's 13 `no…`
functions, the stage as it was admitted 9.

**What the stage refuses now** (`machineReads` in `ambient.mjs`), at every node a function
reaches (`reached`: its loops, arms and functions, each value followed through invariants and
captures to what makes it):

- **The clock:** `Date.now()`, `new Date()`, `Date()`, `performance.now()`.
- **Local time:** `new Date(x)` unless `x` is a number on every path (a literal, arithmetic,
  `.length`, `getTime()`, `Date.UTC`, `Math.*`, `Number`), `new Date` of parts, `Date.parse`, and
  `Intl.DateTimeFormat`. A date string without a zone is parsed in the host's zone.
- **The default locale:** `toLocaleString`, `toLocaleDateString`, `toLocaleTimeString`,
  `toLocaleUpperCase`, `toLocaleLowerCase` and `localeCompare` where the locale argument is not a
  named locale (a string literal, or an array of them), and `Intl.*` the same way. A locale taken
  from an argument may be `undefined`, so it does not count as named.
- **Randomness:** `Math.random`, read anywhere a function reaches.

A read of any of these refuses the function, whatever the differential's calls show.
`ambient.test.mjs` holds one fixture function per rule (`fixtures/ambient/machine`), named `ok…` or
`no…`. Two of its tests fail on the stage as it was.

**Rerun over the pack** (`ambient-rerun.mjs`, result in `ambient-rerun.json`):

- **The 95 pinned roots:** 2 leave, the two lane:reuse found, and no others:
  - `cookie-es/dist/index.mjs#parseSetCookie`: local time (`new Date` of a value that may be a
    string);
  - `pretty-bytes/index.js#prettyBytes`: the default locale (`toLocaleString`).

  Both are out of `admitted.json`, which pins 93 roots. The README's first example (the byte
  count) and the gate's fixtures that reused `prettyBytes` (`readme-examples`, `lookup-decides`,
  `query-finds-roots`, `model-one-cache`) ask for `bytes`, whose `bytes` and `format` format 1337
  as `1.31KB`; the lookup decides `bytes`.
  Both functions stay shaveable and findable in the commons, where the lookup's static mark says
  what they read; they are not starter-pack atoms.
- **The fill's rows so far** (130 admitted roots): 1 leaves, reported as a miss:
  `cron-schedule/dist/utils.js#getInstantsForWallTime`, local time. It makes `new Date(instant)`
  from a sum with the result of `timeZone.getOffset(…)`, a method of an argument, so `instant` is
  not a number on every path.

### The machine stage (12-24): the differential's calls under other time zones and locales

The ruling adds a fifth setup. Once a root agrees with its package, the differential runs its
calls again with its log on (`YAKCC_DIFFERENTIAL_LOG=1`), five times (`machine.mjs`). The log
holds each call's arguments and the emitted atom's outcome, in order. The five setups are:

- UTC with en-US: the base run;
- America/St_Johns, a half-hour offset, with en-US;
- Pacific/Chatham, a quarter-hour offset across the date line, with en-US;
- UTC with tr-TR: a decimal comma and a dotted capital I;
- UTC with en-US again, after the others, so that a read of the clock shows.

Each run is compared with the base run call by call. One difference refuses the root at the stage
`machine`, naming the call and the setup. So does a run that agrees with the package under one
setup and not under another. This is lane:reuse's harness from #2346 (cneckar/yakcc#2601),
brought into the stage. The log is three lines in `differential.mjs`, not a copy of it.

What the reruns can show is bounded by the calls. lane:reuse's run over the 95 found no
difference: the generator never reached cookie-es's or pretty-bytes's failing paths. The static
mark above is what refuses them. The reruns are also bounded by Node's own build: it maps case by
the root locale whatever `LC_ALL` says (`"i".toLocaleUpperCase()` is `"I"` under tr-TR). So a
`toLocaleUpperCase()` passes the reruns, and only the static mark refuses it.
`machine.test.mjs` covers each case:

- one atom passes every setup;
- one reading the time zone, one reading the locale and one reading the clock are refused;
- the case-mapping read passes the reruns, as described above.

**Rerun over the fill's rows so far** (`machine-rerun.mjs`, the same calls from each row's work
directory, in `machine-rerun.json`): of the 130 admitted roots, **none leave**. Each root's file is
the one emit-check compared it against: a root named by its source file is found among the
package's build files, as the first whose export agrees with the closure under the base setup.
All 130 were found. The one fill root that leaves the pack, cron-schedule's
`getInstantsForWallTime`, leaves by the static mark above; its calls do not differ. emit-check
records the file in each row's `differential.file` from now on.

### The fill to 200 (12-25)

The steward's rule: the pack grows to 200 with the doubled draw, ranks 1–8 as one stage, then ranks
9–16 rank by rank in `list.json`'s topic order, until 200 roots are admitted or 18:00 UTC 12-25.
The re-pin then re-admits only the roots admitted (strict, surface, differential, machine) on the
final build, and a drop is a miss.

**Result: 200 admitted, from 58 packages. The bar is met inside rank 9**, at
`@theholocron/object-utils@2.0.2`.

**The measurement** (`emit-check.mjs`, over the 183 packages in rule order up to where the count
first passed 200, on the builds of 12-24 and 12-25):

| Stage | Roots |
|---|---:|
| Pure roots in the catalog (+ unnamed) | 2,469 (+408) |
| failed at untyped surface | 814 |
| failed at strict | 637 |
| failed at emit | 224 |
| failed at catalog | 208 |
| failed at exercise | 206 |
| failed at imports | 102 |
| failed at not loadable | 62 |
| failed at differential | 15 |
| **Admitted** | **201** |

Ranks 1–8 (179 packages) gave 190 of them, rank 9's first four packages the other 11. The catalog
failures were about 400 before emit-check named a build's root by the source file the shave
cataloged (#2563, 12-24); they are 208 now. No two admitted roots share a graph or a contract.

**The re-pin, on main at f2268d34** (the final build: the lift-back refusal in `yakcc emit` and its
counterexamples), then the locks checked again on main at 6090b20d, after the shave's
labelled-block change (#2644):

- **198 of the 201 are admitted again.** Their locks are re-recorded: 113 of them emit other bytes
  than on the build they were measured on, from the readability changes of 12-24 and 12-25.
- **3 drop, each now read as reading the machine** by the ambient stage (`machineReads`, 12-24),
  which the build they were measured on did not yet have:
  `cookie-es/dist/index.mjs#parseSetCookie` (local time), `pretty-bytes/index.js#prettyBytes` (the
  default locale) and `cron-schedule/dist/utils.js#getInstantsForWallTime` (local time). The first
  two had already left the 95 for that reason (above).
- **The rule then went on** past `semver-parser@4.2.2`, on the final build: rank 9's next 11
  packages were measured whole, in order. `format-duration`'s `formatDuration` and
  `@theholocron/object-utils`' `isPlainObject` are admitted; the other nine admit none.
- **One root pinned before is a miss: `lru.min/lib/index.js#createLRU`.** Its body does not check
  against its bundled declaration (TS2322: a method taking a callback returns `void` where the
  declaration says `undefined`), on the build it was measured on and on the final one.

- **The lock check on 6090b20d** (`build-seed.mjs --check-locks`, the recipe the seed is built by)
  moved 12 roots, no byte of the other 188: exactly the 12 typed from DefinitelyTyped
  (`bytes`' three, `b2a`'s `btoau`, `uuid4`'s `valid`, `is-uuid`'s seven). The measuring rows shaved
  them without their `@types` package beside them, and the recipe installs it, so their contracts
  are now the declared ones (`btoau(input: string): string`, where the rows had `unknown`). Their
  locks are re-recorded from the recipe.

**Every one of the 200 has passed admission on the final build**, not on the day it was drawn: 198
by the re-pin, 2 measured whole on it, and the lock check on main since changed only the 12
contracts above.

By category against the plan's four (#2345), and by topic:

| Category | Roots | Topics |
|---|---:|---|
| Validation and formats | 84 | email 17, UUID 29, IP and CIDR 16, semver 8, cron 7, slugs 7 |
| Reliability and collections | 52 | backoff 7, token bucket 0, topological sort 19, LRU 0, diff 14, deep merge 2, glob 3, path matching 7 |
| Hashing and encoding | 33 | CRC32 3, FNV 6, xxHash 21, base64url 3, hex 0, constant-time compare 0, UTF-8 0 |
| Parsers and serializers | 31 | CSV 2, INI 6, query strings 0, canonical JSON 0, cookies 7, durations 6, byte sizes 10 |

Seven of the plan's 28 topics have none: token bucket, LRU (its one root is the miss above), hex,
constant-time compare, UTF-8, query strings and canonical JSON.

**Readability over the 200** (`readable.json`, main at 6090b20d, before the readability stack,
which waits for the pin): every bar but size is missed, as on the 93.

| Bar | The 93 | The 200 | Bar |
|---|---:|---:|---:|
| Declared surface | 48 of 93 | 65 of 200 | all |
| `$` parameters | 5 | 10 | 0 |
| Files over 10% `$` locals | 61 | 140 | 0 |
| Empty blocks | 1 | 38 | 0 |
| `(0 as any, …)` | 25 | 66 | 0 |
| Module-replay wrappers | 2 | 23 | 0 |
| Size, median emitted per source line | 1.43 | 1.50 | 1.5 |

Of the 135 roots short of the declared surface: 58 have `any` or `unknown` on it, 43 other types,
16 are not a function, 15 other names, 3 no declared signature.

By rank, the 200: rank 1 25, rank 2 18, rank 3 33, rank 4 14, rank 5 12, rank 6 11, rank 7 23,
rank 8 51, rank 9 13.

### A package unpublished from npm (12-29): @nodii/retry leaves, 195

**`@nodii/retry@0.1.1` is no longer on npm.** Its package document and its tarball answer 404 since
the afternoon of 12-29; the other 57 packages' tarballs answer 200. The recipe (`build-seed.mjs`)
re-shaves every root from its published tarball, so the lock check, the pin (`starter-seed`) and
`bootstrap-accumulate` stopped at it (#1667, lane:c 18:31).

- **Its 5 roots leave `admitted.json`:** `baseDelayForAttempt`, `applyJitter`, `isFinalAttempt`,
  `isFinalAttemptFromAttemptsMade` and `remainingAttempts` (`dist/policy.js`). The pack is 195
  roots from 57 packages.
- **That is a miss against the bar of 200** ("The draw doubled for 200", above), and below track
  C's 200 to 500. The way back is the same draw, not a new search: rank 9's next packages in
  `list.json`'s topic order after `@theholocron/object-utils` (`path-to-glob-pattern@2.0.1`,
  `pcre-to-regexp@1.1.0`), then rank 10, through the same stages, until 200.
- **`readable.json`** loses the 5 rows; its summary is recomputed by `readable.mjs`'s `summarize`
  (surfaceDeclared 194 of 195, lines 17,292, `$` locals 3,507, strict fallbacks 0). Records of
  earlier runs (`emit-check.json`, `recall.json`, `machine-check/`, the held-out sets' rows) stay
  as they were measured; `seeded.json` is rewritten by the next pin.

### The refill (12-30): the same draw's next packages, 205

The steward's ruling (#1667, 12-29 20:25): back to the bar by the written draw, not a new search;
@rotorsoft/act-patch's `patch` leaves in the same change (its surface is `not a function`: the graph
holds its binding as a cell); a package is measured and admitted whole, as the fill of 12-25 did.

**The order:** rank 9's packages after `@theholocron/object-utils`, then rank 10, in `list.json`'s
topic order, through the same stages (`yield.mjs`, then `emit-check.mjs`: emit, strict, surface,
exercise, differential, machine), on main at 20fe1c56:

| Package | Admitted |
|---|---:|
| path-to-glob-pattern@2.0.1 (rank 9) | 0 |
| pcre-to-regexp@1.1.0 (rank 9) | 0 |
| is-it-email@1.0.1 | 1: `removeComment` |
| pure-uuid@2.0.0 | 0 (stored whole) |
| ip-subnet-calculator@2.0.1 | 0 |
| @pnpm/semver-diff@2.0.0 | 1: `semverDiff` |
| @trdaya/cron-parser@0.1.3 | 0 |
| slugify-bg@0.1.0 | 0 |
| csv-reader@1.0.12 | 0 (no pure function: each requires `stream`) |
| json-stringify-stable-replacer@0.0.1 | 1: `replacer` |
| tinyduration@3.4.1 | 0 |
| @javascriptcommon/react-native-xxhash@0.1.11 | 0 |
| b64web@1.1.0 | 2: `encode`, `stob` |
| @billdaddy/retryfn@0.1.1 | 0 |
| @vercel/firewall@2.0.2 | 0 |
| @billdaddy/dagkit@0.1.0 | 0 |
| quick-lru-ts@1.0.0 | 0 |
| just-diff-apply@5.5.0 | 0 |
| @trojs/deep-merge@1.1.7 | 0 (stored whole) |
| @remix-run/route-pattern@1.1.0 | 6: `decodePercentChunk`, `canonicalizeSimpleSegmentText`, `serializeProtocol`, `serializePort`, `serializeSearch`, `split` |

Without `patch`, b64web brings the count to 199; route-pattern, the next package that admits
anything, brings it to **205**, inside track C's 200 to 500. Cutting route-pattern to one root to
land on 200 would choose roots, which the rule does not.

- **Locks:** the 11 roots checked by `build-seed.mjs --check-locks` on main at af859878: all match.
- **`readable.json`:** their 11 rows in, `patch`'s out, summary recomputed (`summarize`):
  surfaceDeclared 203 of 205 (b64web's `encode` and `stob` read `any or unknown`), wrappers 8,
  lines 17,569, `$` locals 3,546, strict fallbacks 0.

### The refill for set 7 (12-31): ranks 11 to 16, 252

The steward's ruling (#1667, 12-30 18:56): sets 4 to 6 used every pinned root that is not
by-hand-sized, so the refill goes on by the same written draw, whole packages in order, until the
pack holds at least 8 unused roots that are not by-hand-sized, each through admission. Set 7 is drawn
from those.

**The order:** ranks 11 to 16, in `list.json`'s topic order, after rank 10's last package
(`@remix-run/route-pattern`), through the same stages (`yield.mjs`, then `emit-check.mjs`, one package
at a time with a 30-minute cap). That is the whole written list: 77 packages. Every admitted package
was then put through both stages again on main 4fb6b66f, graph format 8, so the 47 locks here are
version 8's and none is carried from an earlier build. On version 8 `semver-ts` admits one root more
than it did on 72f1ea13, `compareIdentifiers`.

**Not measured:** a package past its cap gives no result and is not admitted (the steward, 12-31
08:25 and 11:26: the refill ends with the written list, and the retries are named, not waited for).
`@visulima/cron-parser` emitted 21 of its 59 roots in 2 hours (a minified bundle, each root emitting
the whole of it); `@h8io/psi` did not finish in 2 hours; `ip-toolkit`, `@cjser/csv-parse` and
`@depup/csv-parse` did not finish in 30 minutes and their 2-hour retries were stopped by that ruling.
`@zbcdo/cronlint` and `@se-oss/ip-address` also passed 30 minutes on their first run, under load, and
finished on retry (25 minutes and 13 admitted, and 0).

**Rank 11**

| Package | Admitted | Roots (emitted lines) |
|---|---:|---|
| korean-email-validator@1.0.6 | 0 |  |
| uuid-parse@1.1.0 | 0 (no function) |  |
| neoip@3.1.0 | 0 |  |
| semver-ts@1.0.3 | 6 | `parse` 167, `clean` 143, `compareIdentifiers` 25, `coerce` 209, `prerelease` 143, `valid` 142 |
| @visulima/cron-parser@2.0.1 | not measured: past 2 hours (21 of 59 roots emitted) |  |
| slugify-lib@1.1.0 | 1 | `slugify` 3 |
| @firecrawl/anydoc@0.2.5 | 0 |  |
| duration-fns@3.0.2 | 2 | `cleanDurationObject` 49, `isNegativelySigned` 3 |
| minixxh@0.4.0 | 0 |  |
| from-base64@0.1.0 | 0 |  |
| @codessy/fetch-shield@0.1.1 | 0 |  |
| graphql-rate-limit-directive@2.0.6 | 0 |  |
| @billdaddy/graphkit@0.1.0 | 0 |  |
| diff-match-patch-es@2.0.1 | 3 | `diffLinesToChars` 41, `matchAlphabet` 11, `patchFromText` 148 |
| deep-fusion@2.0.0 | 0 |  |
| path-to-regexp-typed@8.0.0 | 0 (no function) |  |

**Rank 12**

| Package | Admitted | Roots (emitted lines) |
|---|---:|---|
| @deepseek-ai/dsh-util-crypto@0.1.2-alpha.2 | 1 | `bytesToBase64` 7 |
| cidr-calc@1.0.4 | 0 |  |
| comver-to-semver@2.0.0 | 0 (no function) |  |
| @zbcdo/cronlint@0.1.0 | 13 | `getField` 33, `fieldSpan` 13, `docsUrl` 3, `finding` 28, `hasInvalidStep` 47, `ordinal` 8, `listWords` 6, `describeDays` 28, `describeWeekdays` 25, `describeMonths` 16, `pad2` 3, `nonportableShortcut` 25, `dowSunday7` 71 |
| slugify-pl@1.0.1 | 1 | `slugify` 25 |
| @vanillaes/csv@4.1.3 | 0 |  |
| parse-iso-duration@1.1.0 | 0 |  |
| react-native-xxhash@0.1.10 | 0 (no function) |  |
| @giakki/base64url@0.1.1 | 0 |  |
| @cryptoteep/llm-retry@1.0.0 | 0 |  |
| rate-limit-threshold@0.2.1 | 0 (no function) |  |
| @centient/dag@0.1.0 | 0 |  |
| @jest/diff-sequences@30.5.0 | 0 (no function) |  |
| @h8io/psi@0.10.2 | not measured: past 2 hours |  |
| @qixian.cs/path-to-regexp@6.1.0 | 3 | `parse` 365, `tokensToRegexp` 115, `pathToRegexp` 498 |

**Rank 13**

| Package | Admitted | Roots (emitted lines) |
|---|---:|---|
| random-uuid-v4@0.0.9 | 0 (no function) |  |
| @se-oss/ip-address@1.1.2 | 0 |  |
| cron-expression-parser@0.1.0 | 1 | `expand` 25 |
| typescript-slugify@1.0.1 | 1 | `slugify` 4 |
| csv-walker@0.2.1 | 0 |  |
| enhanced-ms@5.0.0 | 0 |  |
| @hazae41/alocer@1.0.9 | 0 |  |
| @ekaone/retry@0.0.4 | 0 |  |
| simple-token-bucket@3.0.0 | 0 |  |
| @robinpath/graph@0.3.0 | 0 |  |
| deep-object-diff-array@1.2.3 | 0 (no function) |  |
| @henry781/deep-merge@0.4.0 | 0 |  |
| @msw/url@0.1.3 | 0 |  |

**Rank 14**

| Package | Admitted | Roots (emitted lines) |
|---|---:|---|
| graphql-type-uuid@0.2.0 | 0 |  |
| ip-toolkit@1.0.20 | not measured: past 30 minutes |  |
| cron-fast@3.17.0 | 0 |  |
| @cjser/csv-parse@7.0.3-cjser.2 | not measured: past 30 minutes |  |
| @sindresorhus/to-milliseconds@2.0.0 | 1 | `toMilliseconds` 54 |
| @lp-labs/base64url-text-codec@0.1.0 | 1 | `encodeBase64Url` 10 |
| @ferrow/websocket-client@2.0.0 | 0 (no function) |  |
| @ws-kit/rate-limit@0.10.0 | 0 |  |
| @seriouscoderone/toposort@2.1.2 | 6 | `makeOutgoingEdges` 12, `makeIncomingEdges` 12, `getStartNodes` 20, `makeNodesHash` 5, `uniqueNodes` 10, `getAdjacencyMapOfIndirectedGraph` 13 |
| @2ltech/deep-object-diff@1.1.10 | 1 | `detailedDiff` 122 |
| @hsworks/deep-merge@0.1.0 | 1 | `deepMerge` 161 |
| type-level-regexp@0.1.17 | 0 |  |

**Rank 15**

| Package | Admitted | Roots (emitted lines) |
|---|---:|---|
| lil-uuid@0.1.1 | 1 | `isUUID` 12 |
| cidr-block@2.3.0 | 0 |  |
| cron-parser-lite@0.1.0 | 0 |  |
| @depup/csv-parse@7.0.3-depup.0 | not measured: past 30 minutes |  |
| @sapphire/duration@2.0.0 | 0 |  |
| arraybuffer-base64url@1.0.1 | 0 |  |
| @nds-stack/bun-retry@0.1.0-alpha.0 | 0 |  |
| @haatlabs-core/rate-limit@0.35.0 | 0 |  |
| graph-data-structure-tmp@3.4.0 | 0 |  |
| @airthium/deep-object-diff@1.0.71 | 1 | `detailedDiff` 122 |
| @hypernym/merge@0.10.0 | 0 |  |

**Rank 16**

| Package | Admitted | Roots (emitted lines) |
|---|---:|---|
| @braintree/uuid@2.0.0 | 0 (no function) |  |
| posix-cron-parser@1.0.0 | 2 | `parseCron` 121, `describeCron` 179 |
| @postman/csv-parse@4.0.2 | 0 |  |
| parse-duration-ms@0.1.0 | 1 | `parseDuration` 41 |
| @nodezor/smart-retry-ts@0.0.1 | 0 |  |
| @hono-rate-limiter/redis@0.1.4 | 0 |  |
| layered-topological-sort@0.0.4 | 0 (no function) |  |
| @dreamworld/deep-object-diff@1.1.1 | 0 |  |
| @jayjaybeeuk/deep-merge@1.0.0 | 0 |  |

**47 roots admitted,** 205 to 252. "Emitted lines" is the text's size, not the size class.

**Set 7's candidates.** The size class is set 6's reading of AGENTS.md's routing rule: whether the
*task* can be written correctly in about 15 lines (the steward, 12-31 06:56). At most two roots of
one package count, and the 8 come from at least five packages (06:56). A root whose job an earlier
set (B25 to B31) did does not count, checked against both their task ids and their modules (11:26).
Read that way, **6 from 4 packages count:**

| Root | Why it is not by-hand-sized |
|---|---|
| `semver-ts` `parse` | a strict semver 2.0 parse into its parts, prerelease and build included |
| `semver-ts` `coerce` | finding the first version-like run in arbitrary text and completing it |
| `diff-match-patch-es` `patchFromText` | parsing the patch text format, its hunk headers and percent-encoded lines |
| `diff-match-patch-es` `diffLinesToChars` | the line-hashing step of a line diff, with its shared line array |
| `@hsworks/deep-merge` `deepMerge` | a recursive merge of plain objects with three array strategies, skipping `undefined` and prototype keys |
| `posix-cron-parser` `describeCron` | a 5-field cron expression, aliases and ranges included, written as an English sentence |

`semver-ts`'s `clean`, `valid` and `prerelease` are not by-hand-sized either but are past the two of
one package. Not counted, with the reason:

- by-hand-sized: `compareIdentifiers`, `cleanDurationObject` (it turns `-0` into `0` in a duration's
  fields; its 49 emitted lines are the list of units), `isNegativelySigned`, `matchAlphabet`, the
  three slug roots, `bytesToBase64`, cronlint's 13 helpers, toposort's 6, `isUUID`;
- an earlier set's job: `@qixian.cs/path-to-regexp`'s three (set 1's `fill-route`, set 2's
  `route-match`, set 3's `route-params`, path-to-regexp's own); `expand` (set 5's
  `cron-field-values`, the same function under the scoped name); `parseCron` (each field's list is
  that same task); the two forks' `detailedDiff` (`object-detailed-diff`); `toMilliseconds` and
  `parseDuration` (set 4's `duration-to-ms`); `encodeBase64Url` (`base64url-utf8`).

6 from 4 is under the 8 from five the rule asks for, and the written list is used up. The steward's
ruling of 09:25: the draw is from what the pack holds if that is at least 6 from 4, and bar 1 is then
read on those at 30 seeds each.

### The refill by shape (01-02): item 1's shapes 4 and 5, 329

cneckar/yakcc#2876 item 1, step 2. This is the pack set 8 is drawn from (#2347), and the pack 0.9.0 is measured on.

**Topics:** shapes 4 (tables) and 5 (algorithms) of the plan. Their 19 topics were fixed in `shape-topics.json` before step 1 ran.

**Draw:** `draw.mjs` and `draw-declared.mjs` by shape, into `list.json`. 83 packages were drawn, 68 of them with pure functions.

**Admission:** each package went through `yield.mjs`, then `emit-check.mjs`, one package at a time, under these rules, stated on #2347 before the run:
- a 30-minute cap;
- one retry at 45 minutes for a package past it;
- no retry started after 08:00 UTC.

21 packages admitted 77 roots.

**Locks:** admission ran on the tag commit d6ee8a95. The emitter changed on main after that, so every admitting package went through `emit-check.mjs` again on main 49077557, and the locks here are that run's.
- The roots were the same in every package.
- Five locks moved, and only in the emitted bytes' hash; graph and contract are unchanged: `@handijitcom/tr` `sortKeyTr`, `html-entities` `decodeEntity`, `rfc-bcp47` `parse` and `canonicalize`, and `@useful-libs/mime` `extension`.
- `@accountable/jsvat` passed the 45-minute cap once while four packages ran in parallel. Run alone, it finished in 33 minutes with an identical lock.
- In `build-seed.mjs` on 49077557, all 329 admitted roots emit their locked bytes after the prune, and the prune moved none.

**Not measured (13):** a package past its cap gives no result and is not admitted. These go to a later refill, not this one.
- Past 30 minutes, then 45: `@kreiseck/validator`, `countries-list`, `country-codes-list`, `entities`, `etiket`.
- Past 30 minutes, with the retry past the 08:00 cutoff: `ibankit`, `iso-country-currency`, `jsvat-next`, `lean-qr`, `libphonenumber-js`, `phonetics`, `stdnum`, `wikitongues-db`.

**Topics with no admitted root:**
- `qr`: 8 drawn, none admitted, 2 not measured;
- `inflate`: 8 drawn, none admitted;
- `bip39`: its search found no package fit to draw.

**Readability (`readable.json`, 252 to 329):**
- No existing row changed.
- Surface declared: 242 to 305. Wrappers: 1 to 3 (`@accountable/jsvat`'s `checkVAT` and `phone`'s `phone`, each a CommonJS module replayed whole).
- Lines: 16,891 to 26,196. Size median: 1.11 to 1.03. Strict fallbacks: 0.
- **28 of the 77 new roots are marked readable.** So the mark over all rows is 227 of 329 (0.69), above 6d's floor of 0.6.
- The 49 that are not, each counted once:
  - 28: all of `@handijitcom/tr`'s roots. Each has 2 to 6 top-level bindings nothing reads (the rest of its module), and `sortKeyTr` also has 16 `$` locals.
  - 2: the two wrappers.
  - 14: other roots with more than three `$` locals, led by `double-metaphone`'s `doubleMetaphone` at 1,292.
  - 5: one top-level binding nothing reads, in `iban-ts` (`electronicFormat`, `printFormat`) and `i18n-postal-address` (`omitIfArgentineCpa`, `capitalize`, `toComparable`).

**Seed recipe:** at 329 roots, `build-seed.mjs`'s readable texts passed 13.5 GB resident with four worker threads, and the kernel killed the process on a 15 GB machine. `starter-seed` now uses one worker, which peaked at 5.6 GB and recorded 329 of 329 texts in 38 minutes, and the job's limit is 180 minutes.

**Shape 4, tables: iban**

| Package | Admitted | Roots (emitted lines) |
|---|---:|---|
| iban-validate@1.0.0 | 0 |  |
| @lemoncode/fonk-iban-validator@1.0.0 | 0 |  |
| @kinu01/validate-iban@1.0.1 | 2 | `normalize` 115, `format` 113 |
| ibankit@1.7.0 | not measured: past 30 minutes; its retry would have started after 08:00 |  |
| iban-ts@1.0.1 | 4 | `electronicFormat` 108, `isValid` 120, `toBBAN` 123, `printFormat` 125 |
| iban@0.0.14 | 0 (no function) |  |
| @stanzaapi/iban-validator@1.0.0 | 0 (no function) |  |
| @kreiseck/validator@0.17.1 | not measured: past 30 minutes, then past 45 minutes |  |

**Shape 4, tables: vat**

| Package | Admitted | Roots (emitted lines) |
|---|---:|---|
| @mlecoq/validate-vat-ts@1.3.1 | 0 |  |
| @codeshark/vat@1.0.0 | 1 | `digit` 3 |
| stdnum@1.20.2 | not measured: past 30 minutes; its retry would have started after 08:00 |  |
| eu-vat-rates-data@2026.12.17 | 0 |  |
| @accountable/jsvat@1.3.4 | 1 | `checkVAT` 1802 |
| jsvat-next@3.0.4 | not measured: past 30 minutes; its retry would have started after 08:00 |  |
| finnish-business-ids@3.1.1 | 0 (no function) |  |
| @handijitcom/tr@1.3.0 | 28 | `addVat` 70, `compareTr` 35, `foldTurkish` 40, `isIban` 36, `formatIban` 48, `formatLira` 71, `formatMoney` 96, `normalizePhone` 29, `formatPhone` 36, `formatPhoneInput` 63, `isLicensePlate` 21, `isPhone` 50, `isTckn` 37, `isVkn` 34, `liraInWords` 111, `normalizeImei` 39, `parseDateTr` 37, `parseLira` 32, `parseMoney` 87, `provinceByPlate` 35, `removeVat` 70, `slugify` 59, `sortKeyTr` 154, `toLowerTr` 34, `toTitleTr` 42, `toUpperTr` 34, `vatOf` 78, `whatsappNumber` 35 |

**Shape 4, tables: postal-code**

| Package | Admitted | Roots (emitted lines) |
|---|---:|---|
| swedish-postal-code-validator@0.1.1 | 0 |  |
| i18n-postal-address@2.0.1 | 3 | `omitIfArgentineCpa` 21, `capitalize` 14, `toComparable` 11 |
| postal-code-checker@2.4.0 | 0 |  |
| postal@3.2.0 | 0 |  |

**Shape 4, tables: phone**

| Package | Admitted | Roots (emitted lines) |
|---|---:|---|
| libphonenumber-js@1.13.19 | not measured: past 30 minutes; its retry would have started after 08:00 |  |
| @kokr/phone@0.4.0 | 0 |  |
| react-phone-hooks@0.1.23 | 1 | `jsonToCss` 7 |
| phone@3.1.75 | 1 | `phone` 273 |
| @reallyuseful/phonenumber@2.0.0 | 7 | `valid` 61, `validImpl` 46, `parseImpl` 21, `parse` 71, `formatStandard` 75, `formatFriendly` 75, `formatCompact` 75 |
| awesome-phonenumber@7.8.0 | 0 |  |
| react-international-phone@4.8.0 | 0 |  |
| libphonenumbers@1.3.0 | 0 (no function) |  |

**Shape 4, tables: html-entities**

| Package | Admitted | Roots (emitted lines) |
|---|---:|---|
| entities@9.0.0 | not measured: past 30 minutes, then past 45 minutes |  |
| @nodable/entities@3.1.0 | 0 |  |
| html-entities@2.6.3 | 1 | `decodeEntity` 167 |
| character-entities-legacy@3.0.0 | 0 (no function) |  |
| character-entities-html4@2.1.0 | 0 (no function) |  |
| character-entities@2.0.2 | 0 (no function) |  |
| html-escaper@3.0.3 | 2 | `escape` 9, `unescape` 9 |
| html-entity-codec@2.0.0 | 0 |  |

**Shape 4, tables: bcp47**

| Package | Admitted | Roots (emitted lines) |
|---|---:|---|
| @pie-players/pie-language-tags@1.0.0-beta.9 | 4 | `normalizeLanguageTag` 9, `toLanguageTag` 3, `languageTagLookupSequence` 28, `languageTagWithoutVariants` 23 |
| rfc-bcp47@1.5.0 | 6 | `parse` 135, `stringify` 75, `langtag` 106, `canonicalize` 305, `lookup` 47, `acceptLanguage` 31 |
| bcp-47-match@3.0.0 | 0 |  |
| @visulima/iso-locale@1.0.1 | 0 |  |
| wikitongues-db@0.2.11 | not measured: past 30 minutes; its retry would have started after 08:00 |  |
| cldr-canonicalize-locale@1.0.1 | 0 |  |

**Shape 4, tables: mime**

| Package | Admitted | Roots (emitted lines) |
|---|---:|---|
| @useful-libs/mime@0.1.0 | 2 | `lookup` 10, `extension` 10 |
| mrmime@2.0.1 | 1 | `lookup` 10 |
| mime@4.1.2 | 0 |  |
| mime-db@1.54.0 | 0 (no function) |  |
| @remix-run/mime@1.0.1 | 0 (no function) |  |
| mime-lite@1.0.3 | 0 |  |
| file-type-mime@0.4.9 | 0 |  |
| mimer@2.0.2 | 0 (no function) |  |

**Shape 4, tables: currency**

| Package | Admitted | Roots (emitted lines) |
|---|---:|---|
| iso-country-currency@1.0.0 | not measured: past 30 minutes; its retry would have started after 08:00 |  |
| locale-currency@1.1.0 | 4 | `getExponentForCurrency` 4, `convertToSmallestCurrencyUnit` 8, `getCurrency` 30, `getLocales` 11 |
| country-to-currency@3.0.2 | 0 (no function) |  |
| validate-currency-code@0.1.3 | 0 |  |
| countries-list@3.4.1 | not measured: past 30 minutes, then past 45 minutes |  |
| @checkdigit/currency@9.0.0 | 0 |  |
| parsecurrency@1.1.2 | 0 |  |
| country-codes-list@3.2.0 | not measured: past 30 minutes, then past 45 minutes |  |

**Shape 5, algorithms: qr**

| Package | Admitted | Roots (emitted lines) |
|---|---:|---|
| toqr@0.1.1 | 0 |  |
| @levischuck/tiny-qr@0.0.10 | 0 |  |
| qr-creator@1.0.0 | 0 |  |
| qrcode-generator@2.0.4 | 0 |  |
| etiket@1.1.0 | not measured: past 30 minutes, then past 45 minutes |  |
| @konnorr/qr-creator@1.1.0 | 0 |  |
| qr-image@3.2.0 | 0 |  |
| lean-qr@2.7.4 | not measured: past 30 minutes; its retry would have started after 08:00 |  |

**Shape 5, algorithms: inflate**

| Package | Admitted | Roots (emitted lines) |
|---|---:|---|
| @strawberrytech/react-native-nitro-zlib@0.3.1 | 0 (no function) |  |
| @klarna/react-native-zlib@1.0.1 | 0 (no function) |  |
| fflate@0.8.4 | 0 (no function) |  |
| inflation@2.1.0 | 0 (no function) |  |
| uzip@0.20201231.0 | 0 |  |
| is-deflate@1.0.0 | 0 |  |
| @lukeed/zlib@0.1.0 | 0 |  |
| @hazae41/foras@2.1.4 | 0 |  |

**Shape 5, algorithms: metaphone**

| Package | Admitted | Roots (emitted lines) |
|---|---:|---|
| double-metaphone@2.0.1 | 1 | `doubleMetaphone` 2769 |
| @depthbomb/double-metaphone@3.0.0 | 0 |  |
| phonetics@1.0.7 | not measured: past 30 minutes; its retry would have started after 08:00 |  |
| metaphone@2.0.1 | 1 | `metaphone` 242 |
| metaphone-ts@1.0.1 | 1 | `metaphone` 369 |

**Shape 5, algorithms: unicode-text**

| Package | Admitted | Roots (emitted lines) |
|---|---:|---|
| unicode-segmenter@0.17.3 | 1 | `surrogatePairToCodePoint` 3 |
| modern-ahocorasick@3.3.0 | 0 |  |
| emoji-aware@4.0.0 | 5 | `split` 12, `isEmoji` 26, `onlyEmoji` 25, `withoutEmoji` 27, `consoleFormat` 30 |
| clustr@1.0.2 | 0 |  |

## The pack's unit: exported, declared functions (`declared.mjs` → `declared.json`)

The steward's ruling of 06:35 UTC 2026-12-22 on cneckar/yakcc#2348: the pack is made of a
package's exported, declared functions, not its internal helpers, and the bar of 200 counts those.
A helper nobody exports travels inside the closure of the export that uses it; typing helpers
from their call sites or their bodies is parked.

`declared.mjs` counts the unit and where each one stops:

- **A declared function** is a function exported by the declaration of one of the package's public
  entry points. The entry points are each subpath of its `exports` map (its `types`, or the
  declaration beside or paired with the file it names), its `types` or `typings`, and its
  `index.d.ts`; an ambient `declare module "<package>"` counts. The declarations are the package's
  own, or `@types/<package>` at the paired version when it ships none. A function declared in both
  an ESM and a CJS copy (`libesm/`, `libcjs/`) is one.
- Each is matched to the package's roots in `emit-check.json` by the surface stage's own lookup,
  and takes the furthest stage any of its roots reached. A function the surface stage refused is
  split by its declaration: overloaded (the check takes one signature), typed `any`, or a body that
  does not check against it.
- A function the lookup does not match is matched by the roots it is exported as (lane:core's
  finding of 14:10 UTC 12-22 on #2348), by the shave's own records of the package (`namePackage`):
  - a root whose module exports it under the declared name (its record's `exportedAs`: fnv-plus's
    `_hash32_1a_fast`, exported as `fast1a32`);
  - for `export =` or `default`, the root the module's own export is: the function
    `module.exports` or `export default` names, or the one it defines, named after the file when
    it has no name (`ms`'s `index.js#index`).
- A function no pure root matches is looked up among the top-level statements of the package's
  modules, split as `yield.mjs` splits them:
  - impure, with the yield's reason. The statement is the one declaring a root it is exported as,
    else one declaring its name;
  - or no top-level statement declares it: a function made inside a factory, a member of an object
    a factory builds, or one only the package's other build names.

Of the 205 packages of the declared draw, 178 publish declarations. They declare 792 exported
functions. The first run is beside the second, measured as described above:

| Stops at | First run | Measured again |
|---|---:|---:|
| no pure root: impure | 236 | 287 |
| no pure root: no top-level declaration of that name | 272 | 168 |
| catalog | 21 | 22 |
| emit | 19 | 38 |
| deterministic | 0 | 1 |
| imports | 13 | 14 |
| strict | 10 | 11 |
| surface: the declaration has overloads | 3 | 4 |
| surface: the declaration types it `any` | 11 | 11 |
| surface: the body does not check against it | 29 | 30 |
| surface: the lookup missed it | 4 | 12 |
| surface: other | 5 | 5 |
| differential | 3 | 3 |
| exercise | 95 | 81 |
| **admitted** | **71** | **105** |

**105 of 792, a rate of 13.3%, against the bar of 200.** Of the 144 roots the run admits,
105 are in the unit. The rest are functions of files no entry point exports.

- **No top-level declaration (168):** 104 fewer, matched now by the roots they are exported as
  (to a stage, or to impure). What is left:
  - **roots the shave names that `emit-check.mjs` does not try.** The emit stage tries a root only
    where a top-level statement declares it. The shave's catalog also names a member a factory
    builds and a function assigned to a property: ipaddr.js's `lib/ipaddr.js#fromByteArray`,
    picomatch's `lib/picomatch.js#isMatch`. That is lane:native's next change: roots from the
    catalog's records;
  - **the other build.** graph-data-structure's 14 are `exports.f = function` in the CommonJS
    build the walk reads, and named only in its ES build;
  - **no root on main** (lane:core's list of 41): @visulima/string's case functions, regexp-tree,
    the napi addons.
- **Impure (287):** what they reach, by the 07:35 groups (`declared.json`, `reach`):
  - (vii) dynamic code, a name nothing declares, or a package outside the draw: 114;
  - (v) the file system, network, environment or process: 71;
  - (iv) a Node-only API: 52. These are Buffer atoms; the pack's code runs on Node, but an atom
    that reads `Buffer` does not run in a browser;
  - (vi) a module binding another statement reassigns: 28;
  - (iii) the clock or randomness: 20;
  - (i) a deterministic standard global outside the admitted list: 2.
- **Emit (38):** most are the sloppy-mode refusal: @magikmaker/email-validator's 17 and fnv-plus's
  10 (matched now by `exportedAs`), fast-diff's and fast-safe-stringify's. @visulima/string's 6
  are holes in the closure.
- **Exercise (81):** @magikmaker/email-validator 14, @orcish/dag 11 (from 23), @visulima/string
  8, @nodii/retry 6, @suchipi/femver 5. Some cannot be exercised as the stage counts it:
  - a function of no arguments (`createTree`, `getTLDs`) gives one value every call;
  - a constant one (@nodii/retry's `retryAll`, `retryNone`) does too;
  - a class constructor called without `new` throws on both sides.

  A boolean function of two strings (femver's `gt`, `lt`) gives its rarer answer on fewer than 50
  of 200 calls when only both strings matching reaches it.

Measured on `emit-check.json` and `admitted.json` as committed; the statements of the packages
with no pure root are split by the shave of the build it runs on.

```bash
node bench/starter-pack/declared.mjs --work bench/starter-pack/tmp
```

## Readability (`readable.mjs` → `readable.json`)

The steward's ruling of 16:36 UTC 12-22 on #2348 fixed bars for the emitted text. They come from
reading `bytes`'s `format` and `pretty-bytes`'s `prettyBytes` from a fresh `init` (exit criterion 6
of #1667). `readable.mjs` emits each admitted root as a user gets it (`yakcc emit <root> --target
ts --strict`) and measures the text with TypeScript's parser.

| Bar | What is counted |
|---|---|
| Surface | the exported function (a declaration, or a top-level `const` of an arrow or function expression) has the declared signature that admitted it (`admitted.json`'s `surface`): its names, its types, its return; no `any` or `unknown` on it |
| Names | `$`-prefixed parameters: none; `$`-prefixed locals: at most 10% of the file's locals |
| Structure | empty blocks (not function bodies), `(0 as any, …)`, parenthesised bare literals, `new RegExp` of literal strings, `else { if … }` where the chain is `else if`: none of each |
| Scaffolding | files with a module-replay wrapper (`module_<hash>`), issue numbers in comments outside the header, `require(` calls in a pure root's file (its header's `// pure:` line, the steward's 23:35 UTC 12-22): none |
| Size | emitted code lines over the source lines of the same closure: median at most 1.5; the ten worst listed |

**Each root is marked readable or machine-shaped** (criterion 6b, the steward's restatement of 14:26
UTC 12-31 on #1667, widened after the steward's third read at 17:29). A row's `readable` is false
where its file has more than three `$` locals, a module-replay wrapper, a top-level binding nothing
reads (`unreadBindings`), a statement that does nothing (`noopStatements`: `void 0;`, or a bare name
or number) or a module value written as `let X; X = void 0; { X = … }` (`voidThenSet`).
`generatedNames` is its count of `$` locals. `isReadable` in `readable.mjs` is the rule, read from
the row's own columns, and `text-shape.ts` in mcp-registry is the same rule for the line the lookup
card and the fetched file's header carry; the nightly's `mark-agrees.mjs` holds the two to the same
mark on every pinned root. The summary's `readable` is the count over the pinned roots, and at least
60% must be readable (6d, a floor). `readable-mark.test.mjs` holds the marks to the rule, every
pinned root to a row, and the floor.

**On the 252: 159 readable (63.1%), 93 machine-shaped.** The two new columns were measured by
`measure` on the text a fetch writes, the other columns unchanged (12-31). By cause, a root counted
under each it has: 56 by `$` locals, one module replayed whole (`toMilliseconds`), 38 by `void 0;`
(56 statements, 21 packages), 13 by unread bindings, 8 by the let-void form.

**The floor's history:** it was 75% on the morning of 12-31, against a mark that counted only generated names; the mark now also counts unread bindings, statements that do nothing and the let-void module form, and on that mark 159 of 252 read as written (63.1%); 60% is the floor from the steward's ruling of 17:42 UTC 12-31 on #1667, and 90% is the next release's goal (#2896).

The source side of size comes from the closure emit collects. For each module it keeps, it is the
source declarations of the names its kept parts declare: the shallowest declaration of each name
in the module's file, in the pinned tarball. Parts that declare nothing (module glue) are not
counted as source. Lines are code lines, neither blank nor only a comment. A minified source
counts few lines, so its ratio is high (`@sizucen/slugify`).

The ship gate's `starter-pack-readable` step runs the same measure on the packed CLI against the
pinned seed, over the pack it holds (`seeded.json`). It takes the source lines from
`readable.json`, since the gate has no tarballs. It is
`fail` until every bar holds.

**What a fetch writes is what these bars measure (the steward, #1667 12-25 19:45).** Until 12-25,
`yakcc_get_module` wrote the raw lowering (one temporary per call), not what `yakcc emit` writes.
Over the 200 at the pin, 1 root of 200 was the same in both. The fetches came to 59,062 code
lines with 39,660 `$v` temporaries; the emits came to 32,432 lines with 11,456. The median root
was 98 lines fetched against 44.5 emitted, and 199 roots were longer fetched. Both now call one
function (`readableTypeScript` in `@yakcc/duc`), and the gate's `fetch-is-emit` step compares
them byte for byte for `rfc6902`'s `escapeToken` and `bytes`' `format`. The nightly's `fetch-is-emit` job runs
`fetch-is-emit.mjs` over every root of `seeded.json`, so a difference anywhere in the pack is a red
nightly. A root `emit` refuses, a fetch refuses with the same reason. The seed carries each pinned root's readable text
(`readable-texts.mjs`, recorded by `build-seed.mjs` from the finished seed), so a first fetch of a
pinned root is a read; a fetch serves it only under the key it computes (DEC-BOOTSTRAP-SEED-ASSET-001).
The texts are made in up to four worker threads (`YAKCC_READABLE_WORKERS`) and written in the
roots' order. Over the 200 roots at the pin, the readable passes are 1,262 s of 1,279 s made one at a
time, and `@magikmaker/email-validator`'s 13 roots are 783 s of it. Four workers made the same 200
rows in 547 s against 1,380 s for one (lane:c, #1667 12-26).
The lock check's emits, every root before and after the prune, run four `yakcc emit` processes at a
time (`YAKCC_EMIT_WORKERS`): a full 200-root build took 15 minutes for its 400 emits against 37.5 one
at a time, and passed the check, so every emit matched its lock (lane:c, #1667 12-26).

**What the history below measured (the steward, #2348 12-25 23:40): *emit only*.** Every run from
here to the end of this section measured the text `yakcc emit` writes, not what a fetch wrote: until
cneckar/yakcc#2655 (12-25) a fetch wrote the raw lowering. From the stack's
run on, `readable.json` is measured on text that `fetch-is-emit.mjs` found the same, fetched and
emitted, for every root in the same build; its `text` field says so.

**The 105, first measured, *emit only* (main at fd1d0f4b, the seed pinned at 6b9eaa4b): every bar is missed.**

| Bar | Measured | Bar |
|---|---:|---:|
| Surface: the declared signature written | 0 of 105 (81 `any`/`unknown`, 24 not a function declaration) | 105 |
| `$`-prefixed parameters | 1,170 of 1,178 | 0 |
| `$`-prefixed locals | 11,916 of 12,971 (91.9%); 104 files over 10% | 10% per file |
| Empty blocks | 348 | 0 |
| `(0 as any, …)` | 149 | 0 |
| Parenthesised bare literals | 2,351 | 0 |
| `new RegExp` of literals | 182 | 0 |
| `else { if … }` | 28 | 0 |
| Files with a module-replay wrapper | 104 of 105 | 0 |
| Issue numbers in comments | 104 | 0 |
| Size: emitted / source lines, median | 2.92 (24,883 / 12,917 in all) | 1.5 |

**After modules are written flat (#2348, item 1 of the order): the wrapper is gone from 73 files.**
The same 105 and seed, measured again (`readable.json` holds this run):

| Bar | First | Flat | Bar |
|---|---:|---:|---:|
| Files with a module-replay wrapper | 104 | 31 | 0 |
| Issue numbers in comments | 104 | 31 | 0 |
| Locals (`$`-prefixed) | 12,971 (11,916) | 12,636 (11,916) | 10% per file |
| Size: emitted lines, median ratio | 24,883, 2.92 | 24,294, 2.70 | 1.5 |

The other bars are unchanged. The 31 still in blocks are TypeScript's CommonJS output, which
reads `exports` and `require` (16 and 12), two modules a function runs at its first read, and one
that reads `module`. They are next, with the glue rewritten where it lifts to the same graph.

**After bare literals, conditionals with calls in an arm, and no empty statement blocks (#2348,
item 2):** the same 105 and seed (`readable.json` holds this run).

| Bar | Flat | Now | Bar |
|---|---:|---:|---:|
| Parenthesised bare literals | 2,351 | 0 | 0 |
| Empty blocks | 348 | 185 | 0 |
| `(0 as any, …)` | 149 | 209 | 0 |
| Size: emitted lines, median ratio | 24,294, 2.70 | 23,410, 2.51 | 1.5 |

The `(0 as any, …)` count did not grow: the measure counts an `as` of a number, and it missed
`((0) as any, f)`, whose operand was a parenthesised number. The 185 empty blocks left are all
`if (c) {} else { … }`: an arm of several statements. Writing `if (!c)` there is another graph
(a `!`), so it waits on the lifter.

**After the contract's names on a bound root, `const` functions for statements that bind one,
regular expressions as literals, `else if`, and literal arms (#2348, item 3):** the same 105 and
seed (`readable.json` holds this run).

| Bar | Item 2 | Now | Bar |
|---|---:|---:|---:|
| Surface: not a function | 24 | 9 | 0 |
| Surface: `any`/`unknown` | 81 | 96 | 0 |
| `$`-prefixed parameters | 1,170 | 1,141 | 0 |
| `$`-prefixed locals | 11,712 of 12,432 | 11,399 of 12,119 | 10% per file |
| `new RegExp` of literals | 182 | 11 | 0 |
| `else { if … }` | 29 | 0 | 0 |
| `(0 as any, …)` | 209 | 108 | 0 |
| Size: emitted lines, median ratio | 23,410, 2.51 | 22,825, 2.45 | 1.5 |

Fifteen of the 24 exports that were key-named functions (`({ "sha1": (b) => … })["sha1"]`) are
`const sha1 = (bytes: unknown): unknown => …` now, and so are the module's other statements of that
shape. Each statement rewrite is kept only where its text lifts to the graph of the statement as
emitted: of 155 across the 105 emits, 73 lift to the stored graph itself, 80 to the graph of the
text they replace (where the shave typed the stored graph, so no untyped text lifts to it), and 2
were refused and are written as before. A function used once is written where it is used, and where nothing names it there (an argument,
a return, an array's element, a member's value) without the `(0, …)` that kept it nameless. Of
the 108 `(0 as any, …)` left, about 60 are a member called without its object (`(0, m.f)(x)`, as
TypeScript's CommonJS writes calls of imports); the rest are functions made in one region and used
in another, or used more than once. The 9 left are modules still written as blocks (their
exports are read from the module object) and one whose declared signature has no parameter where
the function has one. The `any`/`unknown` surface waits on lane:core's typed contracts.

**The re-pinned pack (12-23: the shave's typed contracts and this pull request's declared types,
104 roots):** the seed built from the new `admitted.json` (`readable.json` holds this run).

| Bar | Item 3 (105) | Re-pinned (104) | Bar |
|---|---:|---:|---:|
| Surface: the declared signature written | 0 | 37 | 104 |
| `$`-prefixed parameters | 1,141 of 1,178 | 1,038 of 1,150 | 0 |
| `$`-prefixed locals | 11,399 of 12,119 | 11,106 of 11,831 | 10% per file |
| Empty blocks | 185 | 181 | 0 |
| `(0 as any, …)` | 108 | 108 | 0 |
| `new RegExp` of literals | 11 | 9 | 0 |
| Files with a module-replay wrapper | 31 | 36 | 0 |
| Size: emitted lines, median ratio | 22,825, 2.45 | 22,338, 2.49 | 1.5 |

37 exports now carry their declared names and types: the shave writes the package's declarations
into the contract, and the emitter writes them as the contract's text. The other 67 still have an
`unknown` or `any` the declaration does not resolve, a name the file does not declare, or a
parameter the declaration does not have. **The wrappers are a miss: five more files have one.**
Of the 36, 15 keep a module whose statements read `exports` (TypeScript's
`Object.defineProperty(exports, "__esModule", …)`), 13 one whose `require` is loaded
lazily, 7 a module a function runs at its first read, and 1 one that reads `module`. The six new
ones are `pretty-bytes`'s `prettyBytes`, `@tinyhttp/cookie`'s `serialize`, `@nodii/retry`'s three,
and `diff`'s `tokenize`. All but `tokenize` are modules of constants a function reads, which the
closure now reaches and which run at the function's first read. Where the shave stores a root
as its function alone, with no module, `readable.mjs` counts the source as that function's
declaration in the root's file. Two roots, `@justwant/cookie`'s `setCookie` and `deleteCookie`,
reach functions of another file, so their source is not counted.

**Modules of constants run as the file loads (#2348).** A module that only a function reads, and
whose statements only make its own values, is written flat. Its values are literals, array and
object literals, a negated literal, its own names, functions, and `new RegExp` of literal strings
that compile. It runs where the file starts, not at the function's first read, and nothing can
tell the difference. Seven roots' bytes change: `pretty-bytes`'s `prettyBytes`,
`@tinyhttp/cookie`'s `parse` and `serialize`, `@nodii/retry`'s three, and
`@pnpm/deps.graph-sequencer`'s `computeStronglyConnectedComponents`. Their four packages were
admitted again (`emit-check.mjs --only`). The seven agree with the published function and their
locks are re-recorded, and no root was added. `readable.mjs` now also counts `require(` calls:
there are none in any of the 104 files.

| Bar | Re-pinned (104) | Constants at load | Bar |
|---|---:|---:|---:|
| Files with a module-replay wrapper | 36 | 29 | 0 |
| `require(` in a pure root's file | not counted | 0 | 0 |
| Size: emitted lines, median ratio | 22,338, 2.49 | 22,240, 2.45 | 1.5 |

The 29 left: 15 keep a module whose statements read `exports`, 13 one whose `require` is loaded
lazily, and 1 one that reads `module`.

**Structure (#2348).** Four changes to how the closure is written. Each lifts to the same graph
as the text it replaces:

- collectClosure keeps, of a module's own exports, only the writes of the keys its functions read;
- `(0, m.f)` bound to a const and called once through it is written `m.f`;
- `new RegExp` of literal strings is written as a literal where a loop or a callback reads `RegExp`;
- a function called where it is made is written as the callee, `(() => ..)()`.

26 roots' bytes change, in 11 packages: `react-native-uuid`, `@fast-csv/parse`, `cookie-es`,
`iso8601-duration`, `magic-bytes.js`, `@allex/crc32`, `diff`, `@rotorsoft/act-patch`,
`glob-to-regex.js`, `@humanwhocodes/gitignore-to-minimatch` and `path-to-regexp`. Those packages
were admitted again (`emit-check.mjs --only`), and all 34 of their unit roots were admitted. The 26
agree with the published function, and their locks are re-recorded. No root was added.

| Bar | Constants at load | Structure | Bar |
|---|---:|---:|---:|
| `(0 as any, …)` | 108 | 40 | 0 |
| `new RegExp` of literals | 9 | 0 | 0 |
| Empty blocks | 181 | 179 | 0 |
| `$` parameters | 1,038 | 988 | the source's own |
| Size: emitted lines, median ratio | 22,240, 2.45 | 21,290, 2.43 | 1.5 |

Of the 40 `(0 as any, …)` left, 5 are a function assigned to a name in each arm of an if, where the
comma keeps the name from naming it, and 35 are read more than once. All 179 empty blocks are
`if (c) {} else { … }`: `if (!c) { … }` lifts to another graph, so the emitter keeps the empty arm.

**Tables (#2348).** A const whose value is an object or array of literals (a lookup table, a list of
names) is written where it is used, when it is used once, outside any loop or function it is not
already in. It used to be written at the top of its function, ahead of the code between. It lifts to
the same graph. 52 roots' bytes change, in 24 packages. Those packages were admitted again, and
all 71 of their unit roots were admitted. The 52 agree with the published function, and their locks
are re-recorded. No root was added.

| Bar | Structure | Tables | Bar |
|---|---:|---:|---:|
| Size: emitted lines, median ratio | 21,290, 2.43 | 20,518, 2.40 | 1.5 |

`@sizucen/slugify`'s `slugify` goes from 178 lines to 90, its character table now written inside
the call that reads it.

The ten worst by size, first measured:

| Root | Emitted | Source | Ratio |
|---|---:|---:|---:|
| `@sizucen/slugify/dist/slugify.js#slugify` | 188 | 10 | 18.8 |
| `magic-bytes.js/dist/model/toHex.js#toHex` | 32 | 2 | 16 |
| `compare-versions/lib/umd/index.js#validate` | 31 | 2 | 15.5 |
| `compare-versions/lib/umd/index.js#validateStrict` | 22 | 2 | 11 |
| `react-native-uuid/dist/cjs/v1ToV6.js#v1ToV6Bytes` | 148 | 14 | 10.57 |
| `ip-address/dist/v6/regular-expressions.js#groupPossibilities` | 250 | 27 | 9.26 |
| `@suchipi/femver/index.js#parse` | 109 | 12 | 9.08 |
| `uuid/dist-node/v35.js#stringToBytes` | 80 | 9 | 8.89 |
| `rfc6902/diff.js#isDestructive` | 35 | 4 | 8.75 |
| `ip-address/dist/v6/regular-expressions.js#padGroup` | 255 | 30 | 8.5 |

**Names (#2348, ruling 3; #1309).** The emitter writes the names the contract records: a
parameter's from the declaration or the source, an inner function's, and a class member's. Four
changes, with lane:core's, each lifting to the same graph:

- the compile step carries each atom's and each statement's contract names to the emitter
  (lane:core);
- an overloaded declaration types its root as the implementation, and the contract records the
  overloads in order (lane:core);
- a captured value's name no longer refuses its variable's, and a parameter no signature names
  takes its value's name;
- a name used at two depths is written at both, unless the inner function reads the outer value;
  and a parameter's default of literals is written as the parameter's own, `options = {}`.

94 of the 104 roots' bytes change, in 40 of the 43 packages. All 43 were admitted again
(`emit-check.mjs --only`), 142 roots of 554, and every unit root was among them. The 94 agree with
the published function, and their locks are re-recorded. No root was added.

The readability table, restated at this re-pin as the steward asked (12-23 06:45):

| Bar | Tables | Names | Bar |
|---|---:|---:|---:|
| Surface: the declared signature written | 37 | 37 | 104 |
| `$` parameters | 988 of 1,100 | 6 of 1,100 | the source's own (5) |
| `$` locals | 9,911 of 10,584 | 8,530 of 10,607 | 10% per file |
| Files over 10% `$` locals | 104 | 103 | 0 |
| Empty blocks | 179 | 179 | 0 |
| `(0 as any, …)` | 40 | 40 | 0 |
| `new RegExp` of literals | 0 | 0 | 0 |
| Files with a module-replay wrapper | 29 | 29 | 0 |
| `require(` in a pure root's file | 0 | 0 | 0 |
| Size: emitted lines, median ratio | 20,518, 2.40 | 20,541, 2.43 | 1.5 |

**The `$` parameters bar is missed by one.** Five of the six are parameters the source destructures,
which have no name to write. The sixth is `path-to-regexp`'s `compile(path)`: it returns a function
written `const path = function …`, and the two names would clash. Writing that one as a named
function expression is the fix. **Size went back by 23 lines**: longer names wrap 42 files' lines
(the most is `iso8601-duration`'s `parse`, by 6).

Every change toward these bars must lift back to the same graph: the round trip is the proof that
nothing changed (the steward, 16:36).

**What is shown to lift back, on the files written (#2348, the steward 12-25 06:45 and 07:40).**
Each rewrite's own check compared its text with the text before it. On 12-25 the files `yakcc emit`
writes were lifted back, each function from its bytes with the names it was written with, and
compared with the graph the registry holds (`liftBack`, [EMISSION.md](../../docs/EMISSION.md)).
- **Six of the 93 pinned roots did not lift back:**
  - `uuid/dist-node/v35.js#stringToBytes`;
  - `@sizucen/slugify/dist/slugify.js#slugify`;
  - `path-to-regexp/dist/index.js#parse` and `#compile`;
  - `@magikmaker/email-validator/dist/canonical-CV9twNO3.cjs#toAsciiDomain`;
  - `@tinyhttp/cookie/dist/index.js#parse`.
- **The causes:** a `for` rewrite and a function moved to its use, neither checked against a lift,
  and the emitter's `try`, which never lifted back.
- **Fixed in this change.** Each of the two rewrites is kept only where its function lifts the
  same. The `try` is written with its returns. A function that still drifts is written as the
  emitter wrote it. All six now lift back.
- **Locks.** Their locks are re-recorded; no other root's bytes moved. All six pass admission
  again. `--strict` declares a name written through by index `any`, where it had cast it at the
  write.
- **What is shown now:** every function of the 93 lifts back, under `--strict` too.
- **The module's statements (then).** The file, with each stored function written with no parameters and an empty body, is lifted as
  one text and compared with the emitter's text read the same way (`statementsLiftBack`). Two of the
  93 drifted:
  - `glob-to-regex.js/lib/index.js#expandBraces`: a read moved past a call in `altsSource`, a
    function a statement binds;
  - `magic-bytes.js/dist/index.js#filetypename`: a read moved past a call in a function nested in
    a statement.

  Where the statements drift, they are written as the emitter wrote them, and each function the
  module binds is taken from the readable text where the check still passes (`keepStatements`).
  That cost readability: over the 93, `$` locals went from 1,650 to 3,005, empty blocks from 1 to 22
  and `(0 as any)` from 25 to 36, all from these two files.
- **The two did not drift; the check was too strict (12-25, the steward's 11:40 ruling 3).** Each
  function the one-atom reading flagged was lifted alone, N undone, as the shave lifts a statement:
  - `expandBraces`: `altsSource`, `toRegex` and `expandInto` each give the emitter's graph.
    `expandInto` differs alone only by the `if (!c)` that `negatedBranches` writes and N undoes.
  - `filetypename`: `filetypeinfo` gives the emitter's graph. Its `found.push(...walkTree(…))` reads
    `found.push` before the call, which the one-atom reading orders against a module binding read
    as a cell.

  Read as one atom, a module binding another statement writes is a cell, ordered against every
  call; the shave lifts each module statement alone, where it is a free name. So the check now
  reads the statements as the shave did wherever the one-atom reading differs, and accepts the text
  where either reading gives the emitter's graph (EMISSION.md). Both files are readable again:
  `expandBraces` 1,208 lines and `filetypename` 1,181, the bytes they had before the check, and none
  of the 93 falls back to the emitter's text. Over the 93, `$` locals are 1,650 of 2,723 locals
  again, empty blocks 1 and `(0 as any)` 25 (readable.json). Their locks are re-recorded, and both
  pass admission again (`filetypename` exercised 71, `expandBraces` 197). No other root's bytes moved.
- **The refusal (12-25, the steward's 07:40 order, step 3).** A mismatch is now a refused emit, so
  admission, `build-seed.mjs --check-locks` and the gate's `starter-pack-emit` all run it. Wired in
  first, it refused 0 of the 93 pinned roots but 21 of the gate's emits; each was the check reading
  the emitter's text otherwise than the shave stored the function, and each now lifts back:
  - a module's binding read through the module's object (`__yk_run_M().b["self"]`): read as the
    name, free, as the shave read the module's `var self`, not as the platform's `self`;
  - a `require` binding (`M.exports`) and an ES module's import: read as the name the stored graph
    or the closure's record links to that module;
  - a module `let` the function counts up, which the file also writes at load: read alone, through a
    `binding`, as the shave did, not as a cell of the file;
  - a specialized atom: an operation ordered after the literal its decided condition became, read as
    ordered after nothing;
  - a `try` completing through an `if`'s join, or in a method: written with its returns;
  - the dispatch flag written `1 === r[0]`.

  Now it refuses 0 of the 93 (with `--strict` and without) and 0 of the gate's emits. No pinned
  root's bytes moved.
- **What the statements check does not show:** the emitter's own writing of a module's statements
  from the stored ones (the CommonJS form, `exports` written as bindings) is checked part by part
  only where R is taken: 68 of the 93. 14 have no module (only stored functions, each lifted back);
  for the other 11 (R refused: a function reads a module's names from outside it, 6; an ES module,
  3; a key bound other than from a name, 2) it is not. The check compares the readable text with the
  emitter's.

**Early returns and a function that names itself (#2348, the steward's 06:45 rulings).** Two
changes to the emitter, each lifting to the same graph:

- a function that ends `let r = A; if (c) {} else { …; r = B; } return r;` (`A` a literal or a
  name nothing assigns) is written `if (c) { return A; } …; return B;`, and one that returns no
  value and ends `if (c) {} else { … }` is written `if (c) { return; } …`. The `if (!c)` the empty
  arm stands for would be another graph; the early return is the same one;
- a function (not an arrow) that does not read itself, whose name another value or a parameter
  holds, names itself, `function path(..)`. path-to-regexp's `compile(path)` keeps its parameter's
  name, which was the sixth `$` parameter above. The source-names walk leaves such a function's
  name to it, so `compile`'s contract names `path`. Two contracts change: `compile`'s, and
  `@sizucen/slugify`'s, whose inner `removeAccents` now has its capture of
  `getDiacriticsRemovalMap` named (a capture's name writes nothing, and slugify's bytes do not
  change).

All 43 packages were admitted again (`emit-check.mjs --only`): 142 roots of 554, as before, and
every unit root among them. 32 of the 104 roots' bytes change, and their locks are re-recorded.
No root was added or dropped.

Measured on one seed (built from the re-recorded `admitted.json`), the emitter on main against this
one. **Correction:** at the names re-pin above the table was measured on a seed built before its
locks were final. On a seed from the merged locks, main writes the same lines, but its surface
splits 19 any or unknown and 22 other types (not 27 and 14), and the closures hold 1,162
parameters (not 1,100), still 6 of them `$`.

| Bar | Main | Early returns | Bar |
|---|---:|---:|---:|
| Surface: the declared signature written | 37 | 37 | 104 |
| `$` parameters | 6 of 1,162 | 5 of 1,162 | the source's own (5) |
| `$` locals | 8,530 of 10,607 | 8,465 of 10,542 | 10% per file |
| Files over 10% `$` locals | 103 | 103 | 0 |
| Empty blocks | 179 | 109 | 0 |
| `(0 as any, …)` | 40 | 40 | 0 |
| Files with a module-replay wrapper | 29 | 29 | 0 |
| `require(` in a pure root's file | 0 | 0 | 0 |
| Size: emitted lines, median ratio | 20,541, 2.43 | 20,412, 2.42 | 1.5 |

**The `$` parameters bar is met**: the 5 left are the parameters the source destructures. **Empty
blocks miss the bar by 109.** Every one is an empty `then` with code in its `else`, out of the
early return's reach: 50 inside a loop, 41 with more code after them, 17 followed by a `return` of
a value the `else` does not assign, and 1 a function's last statement with an `else if` chain
after the empty arm. `?:` for an if that assigns is a different graph where its operands are
operations (the lift hoists them out of the branch), as reported on #2348.

**Values written where they are used (#2348).** Five changes to the inliner, each lifting to the
same graph:

- a value moves past a `let` of a literal (`null` and booleans included) or of an alias nothing
  assigns, and before a method's callee or a member write's target on a name (`o.m(x)`, `o.p = x`),
  which the lift reads as part of the call or the write; a condition is written bare
  (`if (x < 0)`);
- a member write through a copy of a name is written to the name (`o.p = v`), and in a loop that
  carries the name, `W[k] = v`;
- a value nothing reads goes where it is an alias or a literal and is written as a statement where
  it is a call or `new`; a name that only holds another nothing assigns is written as that name;
- a counted loop is written as a `for`, `for (let i = A; c; i++) { … }`, where nothing in it
  continues the loop;
- `super(..)`'s value stays a name, which TypeScript types `void`.

All 43 packages were admitted again (`emit-check.mjs --only`, on the inliner as frozen): 142 roots
of 554, as before, and every unit root among them. 87 of the 104 roots' bytes change, and their
locks are re-recorded; `build-seed.mjs --check-locks` on today's main with this change passes for
all 104. No root was added or dropped. Three roots' `any` count in the body falls: `pretty-ms`'s
`prettyMilliseconds` (26 to 25) and `path-to-regexp`'s `parse` (34 to 32) and `compile` (58 to
56).

| Bar | Early returns | Inliner | Bar |
|---|---:|---:|---:|
| Surface: the declared signature written | 37 | 37 | 104 |
| `$` parameters | 5 of 1,162 | 5 of 1,162 | the source's own (5) |
| `$` locals | 8,465 of 10,542 | 6,500 of 8,577 | 10% per file |
| Files over 10% `$` locals | 103 | 98 | 0 |
| Empty blocks | 109 | 109 | 0 |
| `(0 as any, …)` | 40 | 40 | 0 |
| Files with a module-replay wrapper | 29 | 29 | 0 |
| `require(` in a pure root's file | 0 | 0 | 0 |
| Size: emitted lines, median ratio | 20,412, 2.42 | 18,743, 2.17 | 1.5 |

1,965 fewer `$` locals, all of them values now written where they are read. **The `$`-locals and
size bars are still missed**: 98 files keep more than 10% of their locals as `$` names, and the
median file is 2.17 times its source. The 29 wrappers are the next change (CommonJS exports written
as bindings, DEC-EMIT-EXPORTS-AS-BINDINGS-001).

**CommonJS exports written as bindings (#2348, DEC-EMIT-EXPORTS-AS-BINDINGS-001).** A module
whose every use of `exports` (and of a requirer's binding to it) is a member read or write by a
constant key is written flat: each key becomes a binding declared where the module starts, and
TypeScript's `__esModule` header goes where nothing reads it. Anything else refuses with its
reason and the module stays a block: a miss. The rewrite works on the graph and is checked by
the round trip, part by part. Two smaller emitter changes go with it: a `for` steps by a compound
assignment (`off += 64`) and its step may stand anywhere in the loop, and loops nested in each
other are written as `for`s in turn.

The 12 packages whose roots' bytes change were admitted again (`emit-check.mjs --only`), with
every unit root among them; 24 of the 104 roots' bytes change, and their locks are re-recorded.
`build-seed.mjs --check-locks` passes for all 104 on this tree. No root was added or dropped.
Eight roots lose most of their `any`, among them `rfc6902`'s `escapeToken` and `unescapeToken`
(8 to 0) and `isDestructive` (9 to 1), and `ip-address`'s `numberToPaddedHex` (12 to 4).

| Bar | Inliner | Exports as bindings | Bar |
|---|---:|---:|---:|
| Files with a module-replay wrapper | 29 | 21 | 0 |
| `$` locals | 6,500 of 8,577 | 6,356 of 8,387 | 10% per file |
| Files over 10% `$` locals | 98 | 98 | 0 |
| Size: emitted lines, median ratio | 18,743, 2.17 | 18,373, 2.10 | 1.5 |

The other bars do not move. **The wrappers are still a miss: 21 left.** 18 of them are modules
that read TypeScript's interop helpers (`__importDefault`, `__importStar`), which the strict rule
refuses; the steward's 15:40 ruling admits them as named exceptions, and they are the next
change. The other 3 stay wrapped by the rule: `magic-bytes.js` twice (a function reads itself
through its key where it is made) and `@rotorsoft/act-patch` (reads `module`).

### TypeScript's module helpers (12-23)

The steward's 15:40 ruling, as decision 7 of DEC-EMIT-EXPORTS-AS-BINDINGS-001: `__importDefault`
and `__importStar` are named exceptions, recognised by graph identity. After #2538 the pack held
12 wrapped roots; 9 of them read the helpers: five of `react-native-uuid`'s (`__importDefault`),
three of `ip-address`'s (`__importStar`) and `diff`'s `tokenize` (a class default extended through
`__importDefault`). All 9 are now written flat. Their locks are re-recorded after admitting the
three packages again (`emit-check.mjs --only`); no other root's bytes change, and no root was added
or dropped.

| Bar | Exports as bindings | Helpers | Bar |
|---|---:|---:|---:|
| Files with a module-replay wrapper | 12 | 3 | 0 |
| `$` locals | 3,996 of 5,344 | 3,811 of 5,082 | 10% per file |
| Files over 10% `$` locals | 89 | 89 | 0 |
| `0 as any` | 30 | 24 | 0 |
| Empty blocks | 76 | 70 | 0 |
| Size: emitted lines, median ratio | 11,813, 2.2 | 11,168, 2.1 | 1.5 |

(The 95 roots of the unit as it stands after the overload gate, so the first column differs from
the table above.) The other bars do not move. **The wrappers are still a miss: 3 left**, the three
the rule keeps wrapped (`magic-bytes.js` twice and `@rotorsoft/act-patch`, above).

Four faults in R came out of making these closures flat, and are fixed with the helpers
(DEC-EMIT-EXPORTS-AS-BINDINGS-001): a class definition was read as running its methods, a heap
merge took a value where it takes a token, the round trip compared a rewritten closure out of
canonical form, and a part the shave stored typed is now rewritten from the graph its text lifts
to, written with the source's names so that its values keep them. The
strict pass also learned TS2774 (a function tested as a condition: `Object.create ? f : g`), which
`ip-address`'s helper needs.

**`module.exports = v` and the comments' issue numbers (12-24).** R now lets a module write
`module.exports = v` when no module of the closure requires it: the write goes and `v` is still
computed (DEC-EMIT-EXPORTS-AS-BINDINGS-001). `@rotorsoft/act-patch`'s esbuild bundle ends that way,
so its `patch` is flat. The emitter's two section comments no longer carry issue numbers. Three
locks move (act-patch's, and `magic-bytes.js`' two for the comment), re-recorded in the same change;
no root was added or dropped.

| Bar | Helpers | `module.exports` | Bar |
|---|---:|---:|---:|
| Files with a module-replay wrapper | 3 | 2 | 0 |
| Issue numbers in comments | 3 | 0 | 0 |
| `$` locals | 3,844 of 5,116 | 3,842 of 5,110 | 10% per file |
| Size: emitted lines, median ratio | 11,176, 2.19 | 11,166, 2.19 | 1.5 |

**The wrappers are still a miss: 2 left**, `magic-bytes.js`' `filetypename` and
`createComplexNode`. Its `merge` reads `exports.merge` inside the arrow it is; letting that read
through gives text that lifts to another graph, and the round trip refuses it. Every other bar is
where it was.

**Empty arms written as jumps (12-24).** Two more of the lifter's shapes are written as their
source wrote them (docs/EMISSION.md): an `if` whose arm throws and whose other arm leads to the
return (`if (n < 0) { throw … } …; return …;`), and a loop body ending in an `if` with an empty arm,
written `if (c) continue;` or, where the lifter carried a break as a flag, `if (c) break;` with the
header `for (;;)` or `while (x)`. A statement moved ahead of the jump is kept there only where the
function lifts again to the same graph. 18 locks move, re-recorded in the same change; each changed
function of those 18 files (25) was lifted before and after and gives the same graph. No root was
added or dropped.

| Bar | `module.exports` | Jumps | Bar |
|---|---:|---:|---:|
| Empty blocks | 71 | 60 | 0 |
| `$` locals | 3,842 of 5,110 | 3,799 of 5,065 | 10% per file |
| Files over 10% `$` locals | 88 | 87 | 0 |
| Size: emitted lines, median ratio | 11,166, 2.19 | 11,058, 2.19 | 1.5 |

**Empty blocks are still a miss: 60 left.** Of the 59 that are an if's empty arm, 37 are inside
another if's arm, 13 are directly in a function body with more after them than a return, and 9
are directly in a loop body these rules do not take (a flag set inside an arm, or a statement
after the if that does something on the skipped path). 23 are in two files: glob-to-regex.js'
`expandBraces` (13) and cookie-es' `parseSetCookie` (10), whose `switch` in a loop is lowered to
break flags over a chain of ifs.

**A join's copy written as the join (12-24).** The lifter's join is a `let` given its value in
each arm, `let j$ = a; if (c) { …; j$ = b; }`, and the emitter wrote a copy of it after the last
write, `const j = j$;`, for the code after to read. The copy is now written as the join where no
write follows it in the function, no function made there reads it, and the join is no `try`'s
value. 38 locks move, re-recorded in the same change; each changed function in those files (82)
gives the same graph lifted before and after. No root was added or dropped.

| Bar | Jumps | Copies | Bar |
|---|---:|---:|---:|
| `$` locals | 3,799 of 5,065 | 3,292 of 4,558 | 10% per file |
| Size: emitted lines, median ratio | 11,058, 2.19 | 10,551, 2.00 | 1.5 |

**A value read once, or by nothing in its block (12-24).** Two changes to where a value is
written (docs/EMISSION.md):

- A `const` nothing reads was written as a statement (a call) or dropped (an alias) only where its
  name was read nowhere else in the function, or the file for a module's statements. A module's
  statements are each a block, and many bind the same `$v8`, so magic-bytes' 66
  `const $v8 = exports.add(…);` kept their names. The count is now the block's.
- A value read once is written where it is read, past the statements between, where the
  function, lifted again, and the whole emitted file, lifted again, give the same graph; a set of
  moves that does not is tried in halves. Whether the lifter orders a value against what it moves
  past depends on what it knows of the values: react-native-uuid's `offset + 6`, on a parameter
  typed a primitive, moves past everything, while magic-bytes' `pending !== null` stays ahead of
  `signature.map(…)`, because `pending` is a module `let` assigned after `add` is made. The
  function's own lift sees that only with the binding given to it, and the file's lift catches what
  the function's does not (path-to-regexp's `tokenToFunction`, refused).

67 locks move, re-recorded in the same change. Every changed file (66) lifts whole to the same
graph before and after, as does each of its changed functions (174) and module blocks (34). No root
was added or dropped.

| Bar | Copies | This change | Bar |
|---|---:|---:|---:|
| `$` locals | 3,292 of 4,558 | 2,239 of 3,505 | 10% per file |
| Files over 10% `$` locals | 87 | 81 | 0 |
| Size: emitted lines, median ratio | 10,551, 2.00 | 9,711, 1.86 | 1.5 |

Of the 1,215 `$` consts left, 851 are read once: their move changed the graph, their read is in
an arm or a loop, or they hold a function.

**A reassigned variable names each value it takes (12-25).** The contract named only a name's first
value, so `options = { ...defaults, ...options }` and `unit = …` in an else-if were written under
the emitter's names (DEC-CONTRACT-SOURCE-NAMES-001, rule 2). The lift now names a value a variable
or parameter is reassigned, and every value the lift names keeps its name, so a name may repeat.
The emitter (cneckar/yakcc#2599) writes the values of one name as one variable where it can: a
parameter and its reassignments as the parameter, a join onto its start, a loop carry. Where it
cannot, a parameter (one with a default too) keeps the name, and otherwise the first value in
canonical order does, as before. 46 locks move, re-recorded: every one by its emitted bytes, 34 by
the contract's hash (the contract carries the names) and 13 by a link. No contract text and no
graph identity moved. No root was added or dropped. Measured over the 93 roots after the two that
read the machine left (cneckar/yakcc#2606):

| Bar | Before | Repeated names | Bar |
|---|---:|---:|---:|
| `$` parameters | 5 of 573 | 5 of 573 | 0 |
| `$` locals (of all locals) | 1,672 of 2,747 | 1,642 of 2,714 | 0 |
| Files over 10% `$` locals | 62 | 62 | 0 |
| Size: emitted lines, median ratio | 7,798, 1.50 | 7,751, 1.45 | 1.5 |

15 roots have fewer `$` locals and none has more `$` parameters. Three have more `$` locals, a
miss: react-native-uuid's `md5` (23 to 26), lru.min's `createLRU` (64 to 66) and glob-to-regex's
`expandBraces` (355 to 358).

**A module's binding written with its value (12-24).** The lifter writes a statement that binds
a module's name as `let X; { const $v1 = E; X = $v1; }`, five lines for `const X = E;`. It is
written as `const X = E;` (`let` where something else writes X) or, where the lift reads that
declaration apart from the cell the block set (a function in the file reads the value),
`let X; X = E;`, each only where the whole file, lifted again, gives the same graph. 24 blocks are
left of 143. 54 locks move, re-recorded; each of those files lifts whole to the same graph. No
root was added or dropped. **The size bar is met** (a median of 1.50).

| Bar | Destructuring | Module bindings | Bar |
|---|---:|---:|---:|
| `$` locals (of all locals) | 1,876 of 3,022 | 1,817 of 2,963 | 0 |
| Size: emitted lines, median ratio | 8,887, 1.57 | 8,385, 1.50 | 1.5 |

**An array destructuring, written as itself (12-24).** The lifter reads `const [a, b] = E;` as the
iteration protocol, about 25 lines for each element (@suchipi/femver's `parse` was 85 lines from
12). It is written back as `const [a, b] = E;` (with holes, `[, a, b]`, and a rest element where
the protocol's loop fills one) where the function and the whole file, lifted again, give the same
graph. Under `--strict`, a pattern a name of which the checker cannot type is written
`const [a, b]: any = …` (before, the whole file fell back to its text before inlining). 9
destructurings in 7 roots are written so (slugify's destructured parameters `([a], [b])` too); magic-bytes.js's `merge`, whose rest the lift reads
apart, and two with a default (pretty-ms) stay the protocol. 7 locks move, re-recorded; each of
those files lifts whole to the same graph. No root was added or dropped.

| Bar | Literals | Destructuring | Bar |
|---|---:|---:|---:|
| `$` locals (of all locals) | 2,027 of 3,293 | 1,876 of 3,022 | 0 |
| Size: emitted lines, median ratio | 9,440, 1.80 | 8,887, 1.57 | 1.5 |

**A literal read once, written where it is read (12-24).** The single-use moves (cneckar/yakcc#2574)
skipped a value of literals alone (`const $v35 = -1;`, a regular expression), a rule copied from
the rounds that write without lifting. The moves check each one by lift, which refuses a literal
the lifter folds (`false && x`). 37 locks move, re-recorded; each of those files lifts whole to the
same graph. No root was added or dropped.

| Bar | N | Literals | Bar |
|---|---:|---:|---:|
| `$` locals (of all locals) | 2,239 of 3,505 | 2,027 of 3,293 | 0 |
| Files with over 10% `$` locals | 81 | 68 | 0 |
| Size: emitted lines, median ratio | 9,652, 1.84 | 9,440, 1.80 | 1.5 |

**A branch whose then-arm is empty, written on `!c` (12-24).** Rewrite N
([DEC-EMIT-NEGATED-BRANCH-001](../../docs/decisions/DEC-EMIT-NEGATED-BRANCH-001.md), ruled at 12:45
UTC): `if (c) {} else { … }` is written `if (!c) { … }`, kept only where the function and the whole
emitted file, lifted again with N undone, give the graph with one negation undone per branch
written. 23 locks move, re-recorded; each of those files lifts whole to the same graph with N
undone. No root was added or dropped.

| Bar | Moves | N | Bar |
|---|---:|---:|---:|
| Empty blocks | 60 | 1 | 0 |
| Size: emitted lines, median ratio | 9,711, 1.86 | 9,652, 1.84 | 1.5 |

**Empty blocks still miss by one:** @pnpm/deps.graph-sequencer's `if (walk.removed[to]) {} else
if (…)`, an `else if`, which N does not take (it would nest one more level).

**The readability stack, over the 200, measured on fetched text (12-26).** The changes to how
the closure is written (seventeen commits): an invisible character written as its escape; a file binding given its
value once written `const`; no parentheses the grammar does not need and identifier keys bare; an
else-if chain's starts in their own arms; a contract's overloads as declarations; key-named
functions bound by their name; a loop's carry of a captured variable written as that variable; and
module writes to exports that nothing reads left out of the closure. Each lifts back to its stored
graph (the refusal), and 168 of the 200 locks move by their emitted bytes, re-recorded; no graph
and no contract moved. `fetch-is-emit.mjs` found every root the same fetched and emitted in the
same build, so this is the first run measured on what a fetch writes (`readable.json`'s `text`).
Four counts join the findings: unread top-level bindings, top-level names that are standard
globals, `let`s given their value once, and `!!x` (the steward's third read,
`if (!!Number.isFinite(value))`).

| Bar | Main (`readable.json` at 6090b20d, emit only) | The stack (fetched) | Bar |
|---|---:|---:|---:|
| Surface: the declared signature written | 65 of 200 | 65 of 200 | 200 |
| `$` parameters | 10 of 2,252 | 10 | 0 |
| `$` locals | 7,967 of 11,960 | 7,645 of 11,484 | 10% per file |
| Files over 10% `$` locals | 140 | 142 | 0 |
| Empty blocks | 38 | 38 | 0 |
| `(0 as any, …)` | 66 | 64 | 0 |
| Unread top-level bindings | not counted | 131 | 0 |
| Top-level names that are standard globals | not counted | 2 | 0 |
| `!!x` | not counted | 52 | 0 |
| Invisible characters, `let` once, `(call)`, quoted keys | not counted | 0 each | 0 |
| Files with a module-replay wrapper | 23 | 23 | 0 |
| Code lines (emitted / source) | 32,625 / 38,676 | 31,510 / 38,283 | median 1.5 |
| Size median | 1.5 | 1.5 | 1.5 |

The stack does not bring the names bar close: the `$` locals, classified by cause over the 200
(cneckar/yakcc#2348, 12-26 03:35), are joins (2,693), values read twice (1,679), single-use values
the inliner stops short of (2,061), the functions `undoDrift` puts back whole (564), and a source
`const`'s lost name (218). The emitter items follow in that order (the steward, 03:45).

**A copy leaves the value its own name (12-26).** The lift named a value by the last variable it
was copied into, so md5's round (`c = b`) wrote the carry the source calls `b` as `c`, and
`let a = a0` wrote the parameter `a0` as `a` (the steward, 12-25 03:45). A value whose origin
already names it (a parameter, a capture, a loop's carry or element, a join) now keeps that name.
No graph identity moved. 14 locks move, re-recorded: md5's, sha1's, defineCookie's and
editDistance's contracts (their names); toRegex's graph root, which moves with the contract of
`compile`, the function it calls (its graph identity is unchanged); and 9 roots by emitted bytes
(8 of email-validator's and diff's `applyPatches`).

| Bar | Main (fetched) | A copy keeps the name | Bar |
|---|---:|---:|---:|
| `$` locals | 7,645 of 11,484 | 7,625 of 11,473 | 10% per file |
| Code lines (emitted) | 31,510 | 31,497 | median 1.5 |

md5 goes from 26 `$` locals to 15. **One miss:** toRegex goes from 355 to 356. Its
`const atStart = start;` now leaves the value named `start`, which another binding holds where it
is written, so the emitter writes `$n4_v439` where it wrote `atStart`. The copy's own name, as a
fallback when the origin's is taken, is the emitter's to choose, and is left for the joins item.

**A read of an intrinsic's data property runs nothing at load (12-26).** The shave's
`intrinsic-read` ([DEC-SHAVE-INTRINSIC-READ-001](../../docs/decisions/DEC-SHAVE-INTRINSIC-READ-001.md),
the steward's 20:40 ruling of 12-25) takes `Object.prototype.hasOwnProperty`, `Object.keys` and the
other listed data properties as running nothing. It is decided by soundness rather than by the
held-out census, which found the read in 0 of 20 packages twice. rfc6902's `util.js` statement
`exports.hasOwnProperty = Object.prototype.hasOwnProperty` stopped being an effect, so `pointer.js`
no longer keeps `require("./util")`, and `escapeToken` emits as its function alone. 4 locks move,
all by their emitted bytes, re-recorded: rfc6902's `escapeToken`, `unescapeToken` and
`isDestructive`, and cookie-es's `splitSetCookieString` (its `let __toString =
Object.prototype.toString;`). Module records change; no graph, contract or link moved, and no root
was added or dropped.

| Bar | Main (fetched) | Intrinsic reads | Bar |
|---|---:|---:|---:|
| `$` locals | 7,625 of 11,473 | 7,622 of 11,469 | 10% per file |
| Files over 10% `$` locals | 142 | 140 | 0 |
| Unread top-level bindings | 131 | 130 | 0 |
| Code lines (emitted / source) | 31,497 / 38,283 | 31,487 / 38,279 | median 1.5 |

The rest of the unread bindings are built-ins constructed at load (`new Map(…)`, `new
Uint8Array(16)`), function or IIFE values, and statements that run nothing but are kept all the
same (computed constants, RegExp literals, TypeScript's `void 0` header, an export-default alias):
the last are the module slicer's next.
**Joins as returns and updates to a name (12-26, the steward's 03:45 order, item 1).** A `$` join
that a function returns is written as the returns it joins, with no `else` after an arm that
returns (outside a `try`, whose blocks' shape the try pass reads); a join that starts as a
parameter or `let` is written as updates to that name (each kept only where the text lifts to the
stored graph, docs/EMISSION.md). Stated before it was built: 496 of the table's `$` locals (7,638
to 7,142, counted by cause over the emits). Measured on the fetched text (`readable.json` holds
this run, on main with #2664 and #2666; fetch-is-emit 200 of 200 the same):

| Bar | Main (fetched) | Joins | Bar |
|---|---:|---:|---:|
| `$` locals | 7,622 of 11,469 | 7,140 of 10,987 | 10% per file |
| Files over the 10% share | 140 | 133 | 0 |
| `else { if … }` | 0 | 0 | 0 |
| `0 as any` | 64 | 60 | 0 |
| Code lines (emitted) | 31,487 | 30,409 | median 1.5 (1.44) |

482 fewer (the count by cause, on the emits before the copy fix, gave 496); the joins left are
those set on several paths and read before a return (998 by cause). 82 locks move by emitted
bytes, re-recorded (`build-seed.mjs --check-locks` on the branch); no graph or contract moves.
With `--strict`, @nodii/retry's `applyJitter` gives back a join's value, `number | undefined`, to
a parameter typed `number`, which the checker refuses; that text is written without the joins
rewritten, the rest readable.

**`get`, `set` and `of` are names a value keeps; a function an entry's key names is written there
(12-26).** The steward's 04:45 ruling of 12-26 reserves a name by where it stands, not by its word:
`sourceNamesOf` and the emitter no longer reserve `get`, `set` and `of` (`async` stays: bare as a
`for … of` target it does not parse), `NAMES_VERSION` 28. Measured alone, that made the 200 worse:
$ locals 7,622 → 7,618 but lines 31,487 → 31,659, since TypeScript's export getter (`{ enumerable:
true, get: function () {…} }`) then took `get` as its function's name, and the emitter wrote every
function an object entry's key names as `const get = function …; const $v2 = get;`. The emitter
now writes such a function in its entry, as the source did. 19 locks move, re-recorded: toRegex by
its contract (a local named `set`), 18 by their emitted bytes.

| Bar | Main (fetched) | Names + entry | Bar |
|---|---:|---:|---:|
| `$` locals | 7,622 of 11,469 | 7,445 of 11,291 | 10% per file |
| Code lines (emitted / source) | 31,487 / 38,279 | 31,307 / 38,279 | median 1.5 |

No root grew. email-validator's 9 `index.cjs` roots lose 18 `$` locals and 18 lines each, its 3
kickbox roots 3, act-patch's `patch` 2; the 3 ip-address roots, `defineCookie` and
`getSanitizedOptions` 1 to 3 lines.

**A value read twice named from what it is (12-26, the steward's 03:45 order, item 2; the rule as
approved at 07:40).** A `const $v` read twice or more in its block takes a name from its
initializer (`namedValues`, docs/EMISSION.md): the callee's word (`parse` gives `parsed`), the
member, `first`, `noW`/`hasW`, `notW`, `wType`, `wShifted`, `pattern`. Values with no word, copies
of a name, and cells keep their `$` names and are counted. Stated before it was built: at most
1,190 of the table's 1,685 read-twice locals left, expected 1,100 to 1,190. **Missed: 1,414 left.**
Measured on the fetched text (`readable.json`, on main with the joins; fetch-is-emit 200 of 200 the
same, 0 refused):

| Bar | Joins (fetched) | Values named | Bar |
|---|---:|---:|---:|
| `$` locals | 7,140 of 10,987 | 6,704 of 10,987 | 10% per file |
| Read twice or more (table by cause, per function) | 1,685 | 1,414 | at most 1,190 |
| Read twice or more (per block) | 1,175 | 739 | |
| Files over the 10% share | 133 | 133 | 0 |
| `else { if … }` | 0 | 0 | 0 |

**Why the bar was missed.** The table counts a local's reads per function. Each module statement
the emitter writes is a block with its own `$v0`, read once there, and the table counted the
siblings' `$v0`s as one value read many times. The prediction counted a word for each of them, so
it expected about 250 namings that are not values read twice: they are single reads the inliner
leaves (they move to the "one read" rows when counted per block). Counted per block, 436 of the
1,175 values read twice are named. Of the 739 left:
- 687 have no word: 284 comparisons or arithmetic over unnamed values, 161 object literals, 91
  negations, 57 conditionals, 47 calls of `super` or of an unnamed callee, and 47 others;
- 33 are `let`s with no initializer;
- 19 take their word from a value the same pass names (`undefined === separator`). The pass now
  runs again until it names nothing more.

After that measure, a copy of a name (`const $v = onAbort`, which could only be `onAbort2`, 3) and
the cells (3) keep their `$` names. Re-emitted, the 10 roots these move have 13 more values named and those 6 kept: 7
fewer `$` locals, so about 1,407 read twice by the table, against the bar of 1,190. 73 locks move by emitted
bytes, re-recorded (the 6 packages #2669 moved, shaved with this build; the 10 roots the last
three changes move, re-emitted).

**A constant of number literals, and a conditional of what is bound, run nothing at load
(12-26).** The shave's `literal-arithmetic` and `conditional`
([DEC-SHAVE-LITERAL-OPERATORS-001](../../docs/decisions/DEC-SHAVE-LITERAL-OPERATORS-001.md), the
steward's 13:40 ruling of 12-26) take `const PRIME32_1 = 0x9e3779b1 | 0` (number literals under
arithmetic and bitwise operators) and `const LOW_WORD = littleEndian ? 0 : 1` (a conditional whose
every name is bound by then, each operand already shown to run nothing) as running nothing. A
BigInt or a name among the operands, and a conditional that reads a name before its binding, calls
a function or reads a getter, still run something. 8 locks move, all pure-xxhash and all by their
emitted bytes, re-recorded: `uint64.ts`'s `carryOut`, `borrowOut`, `swap32`, `seedHigh` and
`seedLow`, `xxh64-stream.ts`'s `xxh64Update`, `xxh32-stream.ts`'s `xxh32Update` and `xxh32.ts`'s
`checkSeed32`. Module records change; no graph, contract or link moved, and no root was added or
dropped.

| Bar | Rules off | Literal operators | Bar |
|---|---:|---:|---:|
| `$` locals | 6,521 of 10,809 | 6,507 of 10,769 | 10% per file |
| Files over 10% `$` locals | 133 | 132 | 0 |
| Unread top-level bindings | 130 | 110 | 0 |
| Code lines (emitted / source) | 30,060 / 38,279 | 29,980 / 38,253 | median 1.5 |

"Rules off" is the same build with `YAKCC_PURITY_OFF=literal-arithmetic,conditional`, which writes
main's bytes; the two measures differ in exactly the 8 rows above. Main's committed `readable.json`
was measured before #2680 (the root written `export` where it is declared, one line less in most
roots), so the file this change commits also carries #2680's lines: 30,409 there, 30,060 here
without these rules.

`checkSeed32` falls from 14 locals to 5. `littleEndian` (`new Uint8Array(new Uint32Array([1]).buffer)[0]
=== 1`) is now unread in 6 roots, since the conditionals that read it go. A built-in constructed at
load is not yet a rule. The largest class left is ip-address's: `v6 = __importStar(require("./constants"))`
reads the module whole, so all 11 of its exports stay where one (`GROUPS`) is read.

**TypeScript's module helpers, known by their graph, run nothing at load (12-27).** The shave's
`typescript-helpers` ([DEC-SHAVE-TYPESCRIPT-HELPERS-001](../../docs/decisions/DEC-SHAVE-TYPESCRIPT-HELPERS-001.md))
takes a statement that binds `__createBinding`, `__setModuleDefault`, `__importStar` or
`__importDefault` as running nothing, where its graph is TypeScript's helper by identity
(`typeScriptHelperOf`), it is the only binding of the name, nothing assigns it, and `exports` can
have no accessor yet. A call of `__importDefault`, or of `__importStar` where all three of its
helpers are so shown, then reads as a reader of its argument. 5 locks move, by their emitted bytes,
re-recorded: ip-address's `groupPossibilities` and `padGroup`, and react-native-uuid's
`unsafeStringify`, `v1ToV6Bytes` and `unparse`. Module records change (statement effects); no graph,
contract or link moved.

| Bar | Literal operators | TypeScript's helpers | Bar |
|---|---:|---:|---:|
| `$` locals | 6,507 of 10,769 | 6,477 of 10,700 | 10% per file |
| Files over 10% `$` locals | 132 | 130 | 0 |
| `(0 as any)` | 60 | 50 | 0 |
| Empty blocks | 38 | 38 | 0 |
| Unread top-level bindings | 110 | 83 | 0 |
| Code lines (emitted / source) | 29,980 / 38,253 | 29,761 / 38,184 | median 1.5 |

`padGroup` falls from 114 lines to 6 and `groupPossibilities` from 111 to 3: neither reads the
constants module, and the statement that required it, through `__importStar`, and the three helpers
no longer run at load. The three react-native-uuid roots each lose their one unread binding. No root
gained a refusal. A companion rule, the slicer reading `__importStar(require(s))` by its keys, was
measured on top of this and set aside: it moved one root (`simpleRegularExpression`, 11 unread
bindings to 0, 7 lines fewer) at the cost of 2 empty blocks and a module wrapper, and empty blocks are
a defect bar (the steward, 12-27 01:40).

**The inliner's boundaries (12-27, the steward's 03:45 order of 12-26, item 3).** A value read once
is moved to its read past a statement only the file's start assigns (a module constant written
`let`, then assigned once), and the whole text is decided as written before the moves it refused are
tried with those constants free (`keptByLift`, docs/EMISSION.md). Dropping the whole-text check
instead made the text worse by 116 `$` locals (b2a 23 to 83, act-patch 50 to 125), so it stays.
Stated before it was built: at least 250 of the table's locals removed. **Met: 305** (6,467 to 6,162
in the table by cause; "next statement" 472 to 328, "pure between" 572 to 428). Measured on main
after the literal-operator rules (#2694), #2701 and TypeScript's module helpers (#2719), all 58
packages shaved again with that build (its emits give all 200 locks), on the fetched text (`readable.json`; fetch-is-emit 200 of 200 the same,
0 refused; no root has more locals):

| Bar | main | Boundaries | Bar |
|---|---:|---:|---:|
| `$` locals | 6,477 of 10,700 | 6,172 of 10,395 | 10% per file |
| Files over the 10% share | 130 | 128 | 0 |
| Lines | 29,761 | 29,447 | |
| Size median (lines per source line) | 1.33 | 1.27 | |

29 locks move by emitted bytes, re-recorded; no other bar moves.

**`undoDrift` per edit (12-26, the steward's 03:45 order, item 4).** A function whose readable
rewrites drifted from its stored graph was written whole as the emitter wrote it. Now the passes
run again for that text with each pass's rewrite of it kept only where it still lifts back after
that pass (`guarded`, docs/EMISSION.md), so one pass that drifts costs that rewrite, not all of
them. Stated before it was built: at least 400 `$` locals removed, expected 450 to 500
(the row "put back whole" held 561: email-validator's `kickbox`, 162 in each of 3 roots, and
`xxh32` of `@js-fns/xxhash`, 75). **Met: 437** (6,172 to 5,735), measured on main with the
inliner's boundaries (`readable.json`; fetch-is-emit 200 of 200 the same, 0 and 0):

| Bar | Boundaries | Per edit | Bar |
|---|---:|---:|---:|
| `$` locals | 6,172 of 10,395 | 5,735 of 9,961 | 10% per file |
| Files over the 10% share | 128 | 128 | 0 |
| Empty blocks | 38 | 29 | 0 |
| `0 as any` | 50 | 26 | 0 |
| Lines | 29,447 | 28,992 | |

Only the 4 texts move (each kickbox root 185 to 55 `$` locals, `xxh32` 82 to 35), and their 4
locks, re-recorded. The emit of a kickbox root takes about 18 s instead of 10, `xxh32`'s 6 s instead of
5; no other root runs the passes twice.

**The shave's statement marker leaves the text (12-27, the steward's 08:45 ruling).** The shave
stores a module's function-bound `const X = <arrow or function>` with a `void 0;` after it, so that
it lifts as a statement and not as a function atom (#2128), and the emitter wrote that marker as a
`void 0;` line before the binding: two in magic-bytes.js' `toHex`, two in ini-simple-parser's
`inferString` (the steward's read for exit criterion 6, 07:45). The marker stays in every stored
graph; the readable text omits a `void 0;` directly before a binding the emitter's text marks, and
the lift-back's undo puts one back before each such binding (`markersOmitted`, docs/EMISSION.md),
kept only where that gives back, byte for byte, the text the checks passed.

- **Locks:** all 200 admitted roots re-emitted on main at 9c41bcad (#2734, #2736, #2738, #2742 included) against fresh shaves of the 58
  packages (`build-seed.mjs --check-locks`, four slices). Main's text matches every lock; with the
  change, 37 roots move, each only by deleted `void 0;` lines (65 in all), and their locks are
  re-recorded. No graph, contract or root moves.
- **Not all of them:** of the 99 `void 0;` lines in the 200 roots' text, 65 leave; 34 stay, in 25
  roots, where the marker is not directly before the binding the emitter's text marks: after a
  root's own statement, two in a row, or before a `function` declaration, a `let` or a `const`
  bound to something other than a function. The rule keeps those; they are a follow-up.
- **`readable.json`:** only those 37 rows' `lines` move. Lines 28,514 to 28,449 (on main at
  9c41bcad), the size median 1.25 to 1.24; every other measure is unchanged. fetch-is-emit: 200 of
  200 the same, 0 and 0, every root with its floor.

**Load-time values that run nothing (12-27, the steward's 07:45 read, lane:core's item).** A
top-level value made at load from literals and data nothing writes, by `new Map`/`new Set`, array and
object literals, member reads and `.map`/`.flatMap`/`.filter` with a callback of one expression, is
computed at shave and is not an effect (static-data, DEC-SHAVE-STATIC-DATA-001), so a root that
does not read it does not keep it. Such a statement is marked `inert` in its module record, and the
emitter writes its module flat (`inertModule`), as it does arithmetic of numbers (ms's
`MIN = SEC * 60`). Stated before it was built: `toAsciiDomain` fetches as its own lines. **Met:**
`toAsciiDomain` 17,521 bytes to 810 (28 readable lines to 11), `canonicalEmailKey` 18,541 to 7,821
(60 lines to 50), `stripPlusTag` 21 lines to 4. Measured on main 92d7adee (after `undoDrift` per
edit, #2733), all 58 packages shaved again with that build, on the fetched text (`readable.json`;
0 refused):

| Bar | main | Load-time values | Bar |
|---|---:|---:|---:|
| `$` locals | 5,735 of 9,961 | 5,739 of 9,944 | 10% per file |
| Files over the 10% share | 128 | 129 | 0 |
| Unread bindings | 83 | 71 | |
| Lines | 28,992 | 28,949 | |
| Wrappers | 23 | 23 | |

The 4 `$` locals more are one cause in four roots (`ms` `format` and `parse`, `bytes` `format`,
`canonicalEmailKey`, the file over the share): a root its module now declares flat is written from
its module's function statement, whose stored graph numbers its values otherwise than the root's
own, and the emitter's order follows the numbering, leaving one value (`-num`) a local. Reported,
not fixed here. 25 locks move by emitted bytes, re-recorded; no other bar moves.
**The declared surface (12-27, the steward's 07:45 read, first item).** Bar: 200 of 200 roots
with a declared, non-`any` surface, or the root leaves the pack. The first three steps, which
need nothing beside the contract:
- **A root that is a statement of a split module** has only its module in its closure, so its
  contract's signature reached the header line, not the code. pure-xxhash (19), @orcish/dag (16),
  react-native-uuid (4) and 10 more were written with no types at all. `collectClosure` now passes
  the contract's signature under the name the statement binds.
- **`boolean`:** a contract's `false | true` is written `boolean`.
- **A root read off its module's object** (`export const filetypename = M.b.filetypename`) is
  annotated with its contract's function type. `readable.mjs` reads such an annotation as the
  surface; its parameters now count among the parameters (2,191 to 2,222).

| Surface (`readable.json`) | main | This change |
|---|---:|---:|
| Declared | 65 | 73 |
| Other types | 43 | 45 |
| `any` or `unknown` | 67 | 63 |
| Other names | 15 | 15 |
| Not a function | 7 | 1 |
| No declared signature | 3 | 3 |

Most of the 49 untyped roots are typed now but still count as "`any` or `unknown`". Their
contracts name a type the package declares (`DagRaw<N, K>`, `Seed64`), which the emitted file
does not declare, so it is written `unknown`. Those, the named types written as their structure
(most of "other types") and the 15 "other names" wait for the declarations record beside the
contract (the steward's 09:45 ruling (a), lane:core's to build). 66 locks move, re-recorded on a
fresh shave of the 58 packages with main at c2d113ab (#2734); fetch-is-emit 200 of 200 the same,
0 and 0. No other bar moves.

**The declarations record written (12-27, the steward's 18:45 and 20:45 rulings).** Bar, from the
steward's 18:45: at least 138 of 200 surfaces read `declared`, the surface test being the
emitted signature and the admitted surface each assignable to the other under `--strict`.
**Met: 168.** On a fresh shave of the 58 packages with main at 7dbc3957, against main measured on
the same shave:
- A root with a declarations record is written with its signature, overloads, names and the
  types it names (DEC-CONTRACT-DECLARATIONS-001 point 6). 75 of the 76 with a record read
  `declared`.
- A declaration that itself states `unknown` or `any` reads `declared` (20:45, cause 4), and a
  parameter the shave lifted from a pattern is written as the pattern (cause 6), typed `: any` in
  a function no record types.
- A contract's surface is typed in place as a record's is. The readable passes' checks erase
  types with each primitive the lifter reads from an annotation kept as its mark
  (`primitivesMarked`, calling `lift.ts`'s `declaredPrimitive`). So react-native-uuid's
  `unsafeStringify`, `version` and `unparse`, `createRegExp` and `btoau` are written typed.

| Readable (`readable.json`) | main | This change |
|---|---:|---:|
| Declared | 73 | 168 |
| `any` or `unknown` the declaration does not state | 63 | 16 |
| Other types | 45 | 0 |
| Other names | 15 | 15 |
| Not a function | 1 | 1 |
| No declared signature | 3 | 0 |
| `$` locals | 5,355 | 5,400 |
| Lines | 27,807 | 28,738 |

The 32 left: 15 whose `.d.ts` names a parameter otherwise than the source, and 16 from `.ts`
sources whose types no record carries yet (pure-xxhash ×11, exponential-backoff ×2, diff ×2,
deep-object-diff). Both are lane:core's record writer, next. The last is act-patch's `patch`,
whose binding the graph holds as a cell (#1667, 12-27 21:50). **`$` locals rise by 45.** Two
generic roots are written with the emitter's temporaries, because `--strict` cannot check the
inlined body against the generic return: @justwant/cookie's `defineCookie` (42, its
`CookieDefinition<T>`) and parse-ms's `parseMilliseconds` (5, its `TimeComponents<T>`). The added
lines are the records' declarations. 82 locks move, re-recorded: the 76 with a record and the 6
the typed contract surface unwraps. fetch-is-emit 200 of 200 the same, 0 and 0.

**`const` for a module binding given its value once at load (12-27, the steward's 07:45 read,
second item).** A top-level `let X;` that the file writes once, right after it (`X = E;`, or a
block ending `X = E;` or `{ const t = E; X = t; }`), is written `const X = E;` (`constAtLoad`). The
lift reads the two as different graphs, so the statements' lift-back check undoes it first: a
`const` the file declares with no other write is read back as `let X; X = E;` (`constsAsLets`), and
the rewrite is kept only where the module's statements still lift back and no more of them fail to.
**Bar, stated before the measure (#1667, 12-27 08:45): at least 200 of the 256 once-at-load `let`s
written `const`. Met: 225** (256 to 31), on a fresh shave of the 58 packages with main at c2d113ab.

The 31 left are of two kinds:
- **A `let` then `X = E;` that the lift-back refuses.** With the `const`, the module's statements lift
  to another graph: a function in the file reads the binding, and the lift reads a `const` apart
  from the cell it reads for the `let`. These are pure-xxhash's `resultWords`, `LOW_WORD`,
  `HIGH_WORD`, `lanes64` and `lanes32`, cidr-regex's `cache`, parse-ms's
  `MAX_NANOSECONDS_IN_MILLISECOND` and iso8601-duration's `objMap`.
- **Blocks of another shape**, with more than one temporary or a conditional value, which the
  rewrite does not take. These are bytes' `map`, b2a's `_btoa` and `_atob`, ip-address's
  `__createBinding` and `__setModuleDefault` (tslib's), act-patch's `delta` and `patch`, and
  glob-to-regex.js's `__yakccDeclared0`.

| Readable (`readable.json`) | Before | `constAtLoad` |
|---|---:|---:|
| Once-at-load `let`s | 256 | 31 |
| `$` locals | 5,739 | 5,669 |
| Lines | 28,949 | 28,514 |

60 locks move by emitted bytes, re-recorded; fetch-is-emit 200 of 200 the same, 0 and 0. No other
bar moves.

**A result carried with a flag, written as the returns it was lifted from (12-27, the steward's
07:45 read, third item).** The lifter writes a `return X;` that is not a function's last statement
as a value `V = done ? V : X` and a flag that is `true` after it, joins the flag after a branch as
`c ? true : done`, and puts the rest under `if (!done)`. `returnStates` writes each such point as
the `return` it stands for, then folds the state away: a `$` binding that only ever holds one
literal is that literal, a conditional on a literal is its arm, and a statement after a return goes.
It is kept, function by function, only where the function lifts to the graph it did with the
negations undone. Where the lifter wrote a function's first returns as one result per arm, the arms
are written as returns first, so that a run of checks in the last arm is a return state of its own.
**Bar, stated before the measure (#1667, 12-27 10:42): of the 44 `$` lets that hold only `true` or
`false`, at least 30 go; neither parse-ms nor fnv1a keeps one; fetch-is-emit 200 of 200, 0 and 0.
Met: 30 go (44 to 14)**, on a fresh shave of the 58 packages with main at c2d113ab:
- parse-ms reads `if (isFiniteResult) { return parseNumber(milliseconds); }` and fnv1a
  `if (utf8Buffer) { return fnv1aEncodeInto(value, size, utf8Buffer); }`, with no `$` binding left.
- email-validator's `checkTypedEmail` reads as its source: four `if (…) { return …; }`, then
  `return null;`. Its three runs of checks were 27 of the 44 (fetch-96 to 104).

The 14 left:
- **8 are returns the pass does not take**: a `return` alone in its arm, which the lifter writes as
  selects with no `if` (`F = c ? true : G;`, and `T = c ? X : undefined;` where it returns a value),
  while the pass takes a return point only as an `if`. They are pure-xxhash's
  `if (seed >= 0n && seed <= 0xffffffffffffffffn) return;` (2 roots), is-ip's `readSeparator`
  (4 roots) and diff's `if (!fuzzFactor) return false;`, twice in `applyPatches`.
- **6 are the iteration protocol's `done`** (`notDone ? false : true`), where a `for … of` is
  written as the protocol, with no return: pretty-ms, magic-bytes (3 roots), graph-sequencer and diff.

| Readable (`readable.json`) | After #2742 | This change |
|---|---:|---:|
| `$` lets holding only `true`/`false` | 44 | 14 |
| `$` locals | 5,669 | 5,355 |
| Lines | 28,514 | 27,918 |

12 locks move by emitted bytes, re-recorded: email-validator (9 roots), fnv1a, parse-ms and diff's
`applyPatches`. fetch-is-emit 200 of 200 the same, 0 and 0. No other bar moves.

**Typed arrays made at load (12-27, the steward's 12-26 13:40 queue, lane:core's item).** The
largest class of the 71 unread bindings is a typed array or DataView made at load (uuid's `rnds8`,
pure-xxhash's `NOTHING`, `resultWords`, `scratchView`, `littleEndian`): about 33. A typed array of a
literal length, of number literals or of such an array's buffer, a DataView of that buffer, and an
element read off one by a literal are not effects (typed-arrays, DEC-SHAVE-TYPED-ARRAYS-001).
Stated before it was measured: unread bindings at most 41, no other bar worse. **Met:** 71 to 38;
all 33 go. Measured on main 06ee4aa3 with the declarations record, all 58 packages shaved again with
each build, on the fetched text (`readable.json`; 0 refused):

| Bar | main | Typed arrays | Bar |
|---|---:|---:|---:|
| `$` locals | 5,739 of 9,944 | 5,739 of 9,898 | 10% per file |
| Files over the 10% share | 129 | 129 | 0 |
| Unread bindings | 71 | 38 | |
| Lines | 28,949 | 28,903 | |
| Wrappers | 23 | 23 | |

18 locks move by emitted bytes, re-recorded; no other bar moves. The 38 left are listed by class in
DEC-SHAVE-TYPED-ARRAYS-001.

**A return alone in its arm (12-27).** The lifter writes `if (c) return [X];` with nothing else in
its arm as selects with no `if`: `F = c ? true : G;` and, where it returns a value,
`T = c ? X : U;` beside it. `returnStates` takes that point as it takes an `if`: `if (c) { return X; }`,
then `F = G;` and `T = U;`, and the fold that follows. Where that leaves an `else` arm one `if`, it
is written `else if` (`elseIfChains` runs again after the joins; without it `checkSeed64` read
`} else { if (…) }`, the `elseIf` bar 0, caught by the first measure). **Bar, stated before the
measure (#1667, 12-27 14:40): at least 6 of the 8 select-form returns go; fetch-is-emit 200 of 200,
0 and 0; nothing the return states took comes back. Met: 6 go**, measured against main at 9e344e51
on the same fresh shave of the 58 packages: pure-xxhash's `checkSeed64` reads
`} else if (typeof seed === "bigint") { if ((seed >= 0n) && (seed <= 0xffffffffffffffffn)) { return; } }`
(2 roots, `$v18$` and `$v4$` go) and is-ip's `readSeparator`
`if (undefined === self.readGivenChar(sep)) { return; }` (4 roots, one `$` let each). diff's two in
`applyPatches` stay: that function is kept or refused whole, and something else in it lifts apart.
Only those 6 roots' text changes; 6 locks move, re-recorded; fetch-is-emit 200 of 200 the same, 0
and 0, on both sides.

| Readable (`readable.json`), same shave | main (9e344e51) | This change |
|---|---:|---:|
| `$` locals | 5,400 | 5,392 |
| Locals | 9,529 | 9,521 |
| Lines | 28,807 | 28,791 |
| `else { if … }` | 0 | 0 |

**A generic export the checker cannot prove (12-28).** Under `--strict` one function the checker
refuses sends the whole file back to the emitter's text. Two roots did so for a generic return:
parse-ms' `parseMilliseconds` (`TimeComponents<T>`: TS2322, an object of numbers is not a
`TimeComponents<T>`) and @justwant/cookie's `defineCookie` (a parser's result assigned to a `T` field).
`genericsImplemented`, the last candidate before that fallback, writes the declared signature as the
export's overload and its implementation over `unknown` (no `any`, no cast); callers see the
declaration unchanged. **Bar, stated before the measure (#1667, 12-28 17:50): `defineCookie` and
`parseMilliseconds` each keep at most 2 `$` locals; `elseIf` stays 0; fetch-is-emit 200 of 200, 0
and 0; no other root's row changes; each lock that moves is named.** Measured against main at
bed8d5fc on the same fresh shave of the 58 packages:

| Readable (`readable.json`), same shave | main (bed8d5fc) | This change |
|---|---:|---:|
| `defineCookie`: `$` locals, lines | 44, 128 | 2, 76 |
| `parseMilliseconds`: `$` locals, lines | 12, 54 | 7, 40 |
| `$` locals, all | 5,388 | 5,341 |
| Locals | 9,444 | 9,397 |
| Lines | 28,649 | 28,583 |
| `else { if … }` | 0 | 0 |

**Met for `defineCookie`, a miss for `parseMilliseconds`: 7 against 2.** Its export now has none
and reads `} else if (millisecondsType === "bigint") { return parseBigint(milliseconds); }`; the 7
left are its helper `parseNumber`'s, values computed before the object literal that reads them,
out of the keys' order, which this change does not touch. No other root's row changes;
fetch-is-emit 200 of 200 the same, 0 and 0. One lock moves, `parseMilliseconds`', by the `else if`
written after the final rounds (`elseIfChains` moved there from the joins), re-recorded. The other
14 rows of `readable.json` that differ from the file before are the shave's changes of #2786 and
#2790, measured the same on main.

**A name assigned its own value is not written (12-28).** Where the rounds have written a join's
value and the name's as one, the join leaves `x = x;`. It does nothing, but the checker reads it as
a new value of `x`'s declared type, so what an `if` had narrowed (`state.msecs` given a number when
it was `undefined`, uuid's `updateV7State`) is widened again and `tsc --strict` refuses the read
after it. `selfAssignments` removes the statement where the function lifts to the same graph. 5
locks move: uuid `updateV7State` and `updateV1State`, @tinyhttp/cookie `serialize`, diff `tokenize`
and `formatPatch`.

**A fallback is a strict refusal (12-28).** The steward's ruling (#1667, 12-28 19:45): one check,
read by `emit-check.mjs`, `readable.mjs` and `fetch-is-emit.mjs` alike, bar 0, recorded at whatever
it reads and flipped to 0 when it reads 0. Where `tsc --strict` refuses the readable text and its
generic exports written as overloads, `emit --strict` writes a fallback: the text without its joins
written as returns, `any` on the join `let`s the checker cannot type, or, where that is refused too,
the emitter's text. (The paragraph above says the file went back to the emitter's text; for the six
roots of the pin it was the first of these, #1667 12-28 20:20.) `emit --strict` now says so on a
line of its own, `strict fallback: <file> is written without the readable rewrites tsc --strict
refuses: <the checker's error>`, and the three scripts read that line (`strict-fallback.mjs`):
`emit-check.mjs` fails a root's strict stage on it, `readable.mjs` counts `strictFallbacks` against
a bar of 0 (`bars.typeChecks`), and `fetch-is-emit.mjs`, which the nightly runs over the pack, says
the count and fails where the roots that fall back are not the ones recorded in
`EXPECTED_STRICT_FALLBACKS`. **Recorded at 1:** with the generic-return overloads and the
self-assignment pass, 199 of the 200 roots emit their readable text under `--strict`, measured on
the fresh shave of the 58 packages; @nodii/retry's `applyJitter` falls back, TS2322 `number |
undefined` to `d: number`: its `switch` over `JitterStrategy` is exhaustive, and the lifted text
tests the last case with an `if`, after which the join keeps its `undefined`, which the checker
does not rule out by narrowing.

**An exhaustive switch is written as one; strict fallbacks recorded at 0 (12-29).** A `switch`
whose cases each return and that has no `default` is lifted as a run of tests on the name, ending
in a join of `undefined` for the value no case takes. `exhaustiveSwitches` writes it as the
`switch` again, where the function lifts to the same graph, so the checker sees that every case
returns. @nodii/retry's `applyJitter` then type-checks under `--strict`, and
`EXPECTED_STRICT_FALLBACKS` is empty: `fetch-is-emit.mjs` fails on any fallback from here on. 16
locks move, the 16 named on #2348 at 12-28 21:18: `applyJitter`; email-validator's 9 roots that
reach `switch (outcome.kind)` (`editDistance`, `likelyTypoMessage`, `findingReasonCode`,
`verdictOfFindings`, `validateEmailAddress`, `gatePolicy`, `reviewPolicy`, `toHex`,
`findingOfStatus`); @orcish/dag `topologicalSort`, `topologicalGenerations` and `redundantEdges`;
diff `tokenize` and `formatPatch`; @textlint/regexp-string-matcher `createRegExp`.

**A value only a short circuit's taken side reads is written there (12-29).** B29's `isDigit`
read `typeof code === "number" && code >= 48`, but the lifted text hoisted the operand above the
test (`const $v = code >= 48; return typeof code === "number" && $v;`), so the test's narrowing did
not reach the read. `liftedMoves` now also moves a value that calls nothing into the side of a
`&&`, `||`, `??` or `?:` that reads it, where the function lifts to the same graph. 45 locks move,
the count measured on #1667 at 12-28 21:43, each a `$` temporary written back into the test or arm
that reads it: email-validator 12, pure-xxhash 4, ini-simple-parser 4, diff 4, @chainsafe/is-ip 4,
magic-bytes.js 3, path-to-regexp 2, glob-to-regex.js 2, and one each in rfc6902, pretty-ms,
@tkh44/bytes, @tinyhttp/cookie, @theholocron/object-utils, @rotorsoft/act-patch,
@pnpm/deps.graph-sequencer, @lukeed/ms, @justwant/cookie and @fast-csv/format.

**A value is moved after the reader that reads it (12-29).** parse-ms's `parseNumber` kept five
`Math.trunc` temporaries above the object literal that reads them: each move was refused alone,
because the object's last call stayed before it, and that call could not move while its own value
was being moved. `liftedMoves` now moves the reader first and its values in a later round, and
tries again a move refused beside one its reader took. 23 locks move, the count stated on #2348
before the measure: email-validator 12, pure-xxhash 4 (`xxh32`, `xxh32Digest`, `xxh32Update`,
`xxh64Update`), diff 4 (`applyPatches`, `formatPatch`, `tokenize`, `unixToWin`), magic-bytes.js 2,
and parse-ms `parseMilliseconds`.

**rolldown's CommonJS exports are written as bindings (12-29).** rolldown and tsdown write a
module's exports as a `Symbol.toStringTag` header and one getter per name
(`Object.defineProperty(exports, "k", { enumerable: true, get: function () { return k; } })`). R
refused both, so 15 roots were written as module replays. R now drops the header, which nothing can
read, and binds a getter's key to the name it returns where nothing else writes the key and the name
is assigned only by the module's own statements before it. 15 locks move, the count stated on #2348
at 00:43: email-validator 12, `@aegenet/belt-crc32` `l` and `@js-fns/xxhash`'s two, none a replay
now. email-validator's `index.cjs` roots go from 1,103–1,150 lines to 700–747.

**A declaration's members are written two spaces a level (12-29).** A package's `.d.ts` often
declares its types inside a namespace, so the declarations a root's record gives keep that depth:
`bytes`' `BytesOptions` was written at column 0 with its members at 8 spaces, the first thing on the
fetched page (lane:c's edge 8). Each declaration is now indented from its closing line, two spaces a
level, as the code below it is; tabs and four spaces are written the same way. 45 locks move, the
declarations' whitespace alone; I stated 18, from a prediction that read a directory another run
was rewriting, and report that as a miss.

**A part only an unread key held is left out (12-29).** Once R binds the keys a use reads, a
module's part may make only names nothing reads: the function a getter or `exports.k = f` held for
a key no one reads, a table only that function read. The slicer kept such a part, because the
requirer's `exports.k = require_x.k` reads a key that might run a getter. R's closure now drops a
part whose names no other part, atom or export reads, where making them runs nothing, until none
drops (DEC-EMIT-EXPORTS-AS-BINDINGS-001 decision 8). 30 locks move: @orcish/dag's 16 and ip-address
`numberToPaddedHex`, the 17 stated on #2348, and 13 of the 15 above, whose modules had such parts
once they were bindings (stated 17: a miss). Lines over the 200 fall from 24,194 to 17,383, and
the unread bindings the bindings above showed from 85 to 15.

**A function that reads itself through its key is written flat (12-30).** magic-bytes.js's
`tree.js` is TypeScript output in which `createComplexNode` calls `exports.createComplexNode` and
`merge` calls `exports.merge`. R refused a key read in the statement that makes the name it binds,
so `filetypename`, `createComplexNode` and `merge` were written as module replays. R now reads such
a read, inside the function, as the function reading itself (`function-self`); one at the
statement's top level, as it runs, still refuses (DEC-EMIT-EXPORTS-AS-BINDINGS-001 decision 3).
- Two self-reading functions in one module declared the emitter's carrier `__yakccDeclared0`
  twice; carriers are now numbered apart.
- The emitter gives a self-reading function its contract's signature inside the carrier, and the
  readable pass `constAtLoad` writes the carrier as `const f = <function>`.

On the 205, 3 locks move, the 3 stated on #1667, and the other 202 match. Wrappers go from 8 to 5,
the declared surfaces stay at 203, and lines over the 205 fall from 16,370 to 16,086:
`filetypename` 1,125 to 976, `createComplexNode` 165 to 66, `merge` 172 to 136. No other row
changes, and there are still no strict fallbacks.

**An ES module that runs as it loads is written flat (12-30).** `@chainsafe/is-ip`'s `parse.js`
makes `const parser = new Parser()` as it loads, and its exported functions read `parser`. The flat
writer placed a module a function reads at load only when running it did nothing but make its own
values (`inert`), so the four `parse*` roots were written as module replays. An ES module (one with
requests, imports or exports) runs when it is imported, after the modules it requests, whatever
reads it, so the flat writer now runs it as the file loads, after what it requests. Only one such
module is placed this way. Two that nothing orders would run in the order functions read them,
not the order of their imports, so a second one still refuses. A test checks the order against
Node on the same modules.

On the 205, on top of the change above, 4 locks move (the four `parse*` roots) and the other 201
match. Wrappers go from 5 to 1, and lines over the 205 fall from 16,086 to 15,958 (each of the four
roots loses 32 lines: `parseIPv4` 316 to 284, `parseIPv4Mapped` 320 to 288, `parseIPv6` 319 to 287,
`parseIP` 326 to 294). No other row changes, and there are still no strict fallbacks.

**A module binding that a part reads as the ambient global is renamed (12-30).** deep-object-diff's
`utils.js` exports its own `hasOwnProperty`, and `added.js`, `deleted.js` and `updated.js` read the
real `Object.prototype.hasOwnProperty.call`. Flat, all of them share one scope, so R used to bind the
module's function where a part read the global, a wrong answer, not a refusal. R now renames such a
binding to `<name>_<k>`, a name free in the closure. Whether a name is read as the ambient global is
asked of the lifter itself. The declaration, the key and every read are renamed, and the round trip
still decides. Flat, the three modules' carriers are also kept apart across modules, not only within
one, so the file declares `__yakccDeclared0` once.

On the 205, on top of the two changes above, 2 locks move (`rfc6902/diff.js#subtract` and
`deep-object-diff/cjs/detailed.js#detailedDiff`) and the other 203 match. Wrappers go from 1 to 0,
and lines over the 205 fall from 15,958 to 15,658: `detailedDiff` goes from 541 lines to 241.
**A miss:** `detailedDiff`'s surface goes from declared to `not a function`, so declared surfaces
fall from 203 to 202. The file exports `({ detailedDiff: <function> })["detailedDiff"]`.
- **Cause:** `addedDiff`, `deletedDiff` and `updatedDiff` are bound inside module statements, so the
  readable passes check them only against the emitter's untyped statements.
- **Effect:** the readable `addedDiff`, its self-read moved into its `reduce` callback, lifts to
  another graph there. `keepStatements` then keeps the emitter's statements, `detailedDiff`'s with
  them.
- **Fix:** lane:core's change giving such functions their stored graphs (#1667, 12:06).

**Joins and copies the emitter wrote are written as the source writes them (12-29).** The third
read's instrument counts the files that still carry three or more of the emitter's own constructs.
This change takes the constructs that clear the most files first:
- a chain of joins on literals is written as `else if`;
- a loop-carried copy, a cell, a postfix update and a `do … while` are each written as one;
- arithmetic on literals is written in;
- a store through a copy nothing else reads is written to the name;
- a short circuit or nullish select the emitter wrote as a join is written as its operator;
- a value read again is assigned where it is first read.

Each rewrite is kept only where the function lifts to the same graph. 81 locks move. The bar, stated on
#2348 beforehand, was: all 200 strict-ok, and the instrument at 72 or under. Both are met: the
instrument goes from 80 files to 63, the 8 replays among them. Over the 200, the
readable count falls: `$` locals from 3,509 to 2,910, locals from 6,218 to 5,594, and lines from
17,383 to 16,430. No row's lines rise. One double negation is added, glob-to-regex's
`!!options?.extglob`, which the source writes that way.

The readable passes for one root then stop at a budget of 4,000,000 characters lifted to decide
their rewrites, and keep what they have (the steward's order, #1667 12-29 18:45). Without it this
change made validator's `csCzCheck` 1.6 times main's; with it, 1.16 times. Four pinned roots reach
the budget, and their locks move: pure-xxhash's `xxh64` (155 s to 49 s) and `xxh64Pair`, diff's
`applyPatches` and glob-to-regex's `toRegex`. Over the 205 roots after the refill (#2854), against
main: 83 locks move, `$` locals 3,527 to 3,113, locals 6,237 to 5,801, lines 17,524 to 16,898; the
instrument reads 59 of 205. react-native-uuid's 12 rows are measured, on both sides, on a fresh shave
of it, the shave its locks come from since `fresh-stores` (#2820). `readable.json` had recorded 8 of
them from a shave made before it. A miss against the bar of no row rising 5%: `xxh64` (631 to 679 lines)
and `xxh64Pair` (634 to 679), both stopped at the budget.

**Loops, copies and defaults are written as the source writes them (12-29, the second step of
the third read).** The second step takes the next constructs by the files they clear:
- a loop's chain of copies of a carried value is written as updates on its name (`h ^= …; h += …`);
- a loop's carry is written its next value where that value is made, and written back anywhere in
  the loop, through a named copy too;
- a loop that tests its condition first thing is a `while` on it;
- a for-of value the body only takes apart is taken apart in the loop's head;
- a parameter's default the function selects first is written as the parameter's own;
- copies of one object are written as the object;
- a named value written back to a `$` let gives the let its name;
- a function used in one arm of a choice is written in that arm;
- a name the source gives the values of two loops or arms that do not see each other is written
  for each;
- a `let` nothing reads is left out;
- a postfix update written back to its name first is written as one (crc32's `k--`).

Each rewrite is kept only where the function lifts to the same graph. The bar, stated on #2348
beforehand, was the instrument at 51 or under. Measured on the 205 roots after the refill (#2854),
with react-native-uuid from a fresh shave as admitted.json records it: 74 locks move, all 205 still
strict-ok, and the instrument goes from 59 files to 47, the 8 replays among them. Against the loops'
and joins' change before it:
- `$` locals fall from 3,113 to 2,696, locals from 5,801 to 5,412, lines from 16,898 to 16,423, and
  `0 as any` from 14 to 6.
- No row's lines rise by 5%. Six rise:
  - cidr-regex's three roots, @justrelate/slugify and @justwant/cookie's `defineCookie` by a line or
    two. In each, a value takes the source's own name through a join (`body`, `low`), where the
    emitter had reassigned another name.
  - diff's `applyPatches` (1,559 to 1,609 lines), which stops at the readable budget at a
    different point.
- Its passes stop at the readable budget too; validator's `csCzCheck` is 1.14 times main's.

**Values a contract leaves unordered are written in together (12-29, parseMs).** A stored
function's single-use values that the raw lift orders against each other, as it orders arithmetic
on a value of unknown type against a call (format-duration's `parseMs`, five `Math.trunc` values
above the object that reads them), are written in all at once where the function lifts back under
its stored contract. That is the check liftBack makes, not the raw graph identity. A value is
not moved into a loop, a function, an arm, the right of a short circuit or a try, where it would be
made another number of times. The check is one liftBack a function. The bar, stated on #2348 at
09:47, was:
1. format-duration moves and leaves the instrument;
2. all 200 strict-ok;
3. the instrument falls by at least 1;
4. no row's lines rise;
5. the other moved roots are listed.

All five are met:
1. `parseMs` reads `return { days: Math.trunc(ms / 86400000), … }`, and format-duration's emitter
   names go from 7 to 0.
2. All 205 are strict-ok (measured after the refill, #2854).
3. The instrument goes from 47 to 46, with react-native-uuid from a fresh shave.
4. No row rises.
5. The 20 roots that move:
   - email-validator's `editDistance` and `validateEmailAddress`;
   - @pnpm/deps.graph-sequencer ×2, `formatModulesMap`;
   - diff's `formatPatch`, `formatDuration`, `parseMilliseconds`, path-to-regexp's `compile`;
   - `xxh32Update`, `xxh64Update`, and `xxh64` and `xxh64Pair`, which stop at the readable budget;
   - rfc6902's `subtract`;
   - uuid's `unsafeStringify`, `v1ToV6` and `v6ToV1`;
   - route-pattern's `decodePercentChunk`, `canonicalizeSimpleSegmentText` and `split`, from the refill.

Over the 205, `$` locals fall from 2,696 to 2,643 and lines from 16,423 to 16,370. A first version tried every set of the values
but one where all at once was refused, and the lock check took 52 minutes. With one check a
function it takes 20m05s, against 18m28s without the pass.

**Postfix updates whose copies carry on (12-30, #1309).** The emitter writes a postfix update whose
value is read, `scratch[offset++] = c`, as `const i = -(-offset); let t$ = i; t$++;` with `t$` read
after it, and a run of them as a chain, each step's value read from the last copy. The pass writes
`const i = offset++;`, and a chain as `scratch[offset++] = …` once a step. Where the lift keeps the
chain's graph only for its first steps, those are written so. The update written back after the
value's reads, `const v = -(-i); …; i = v; i++;`, is `const v = i++;` (fnv1a's
`str.charCodeAt(i++)`, dag's `queue[head++]`). Each is kept only where the function lifts to the
same graph. The pass has its own allowance, 400,000 characters lifted a root, apart from the
readable budget. The most one root used was 250,603, so the margin is 1.6 times. It runs on
`xxh64` and `xxh64Pair` too, which stop at the budget before it.

The bar, stated on #1309 at 00:45 beforehand, had five parts:
1. the 40 `$` consts of `-(-x)` read twice with no word go to 0;
2. the 178 values read twice with no word fall by at least 40;
3. all the pack's roots stay strict-ok (195 then, 205 now);
4. no row's lines rise more than 5%;
5. `csCzCheck` stays within 1.25 times main's.

**Parts 1 and 2 are misses.** Measured again on the 205 after the refill (#2854), on main with the
values written in (#2860) and lane:c's B and A (#2862, #2863), react-native-uuid from its fresh shave:
1. The no-word `-(-x)` consts read twice go from 45 to 15 (40 to 15 on the 195), and all `-(-x)`
   consts from 63 to 26. Of the 26:
   - 12 are pure-xxhash's third and later steps, which the lift refuses in any form (rewriting the
     first two steps keeps the graph; the third gives another one);
   - 6 are path-to-regexp's `index++` on a cell, which the lift reads as a cell update and not as
     the member update `X.value++`;
   - 4 are is-ip's `this.index++`, read through `self` and written through `this`;
   - 4 are in `applyPatches` and b2a's `btoau`.
2. The values read twice with no word fall from 180 to 155, which is 25 (178 to 153 on the 195).
3. All 205 are strict-ok. 13 locks move, the same as on the 195: crc32's `crc32` and `hex`
   (`!(i--)`), fnv1a-64 ×4, pure-xxhash's `encodeToScratch`, `xxh32`, `xxh64` and `xxh64Pair`, and
   dag ×3.
4. No row's lines rise.
5. `csCzCheck` takes 53.7 and 53.8 s against main's 54.1 and 55.2 s, 0.98 times.

Over the 205, `$` locals fall from 2,608 to 2,566, locals from 5,246 to 5,204 and lines from 15,958
to 15,870. Only the 13 moved roots' rows change.

**A module's utilities that call themselves from a callback, taken back readable (12-30).** After
lane:c's C (#2864) wrote deep-object-diff's `detailedDiff` flat, its file still came back as the
emitter wrote it, with its export as `({ detailedDiff: … })["detailedDiff"]`, which the measure
reads as `not a function`. Its utilities `addedDiff`, `deletedDiff` and `updatedDiff` are each bound
in the block their module runs as, and each calls itself from the callback it passes to `reduce`.
The emitter writes a function's capture of its own binding as a read when its body starts; the
readable text, as the source, reads it in the callback, and there the lift reads the binding the
closure captures, not its value. So the statements check saw another graph and kept the emitter's
whole text. For a `const` bound to a function the two are the same program, and the statements
check now reads the readable text's self-reads as the emitter's capture (`selfReadsAtEntry`,
docs/EMISSION.md). The emitter's output and the lift are unchanged; a function bound in a module's
block is also taken back on its own where the rest of the statements still drift.

The bar, the steward's of 12-30 13:26: `detailedDiff`'s surface declared again and its three
utilities written readably, with no other root worse. Met. On the 205, on main with postfix values
(#2865):
- 1 lock moves, `detailedDiff`'s; the other 204 match;
- `detailedDiff` goes from 241 lines to 117 and from 113 `$` locals to 12, and its surface is
  `declared` again (declared surfaces 202 to 203 of 205); the utilities read
  `return Object.keys(rhs).reduce((acc, key) => { … }, makeObjectWithoutPrototype());`, and the
  carrier blocks' own scaffolding stays;
- no other row changes, and there are still no strict fallbacks and no wrappers;
- over the 205, `$` locals fall from 2,420 to 2,319, locals from 5,034 to 4,933 and lines from
  15,570 to 15,446;
- `csCzCheck` takes 57.0 and 58.5 s against main's 61.0 and 61.8 s, 0.94 times.

**A name the source assigns in turn (12-30, #1309).** pure-xxhash's `stripes64` assigns each lane
to the same few `let`s in turn (`inputLow = view.getInt32(…)`, `lowLimb = inputLow & 65535`). The
lift records those names, but the emitter writes the values of one name as one variable only for
a join or a loop carry. Otherwise the first value keeps the name and the rest are `$vN`, which no
pass could name. The pass (`namesReassigned`) reads the stored function's `names` and writes such
a name as the source does: one `let` assigned in turn. A value that only copies another of the
same name is left out, not written as the name assigned to itself (email-validator's
`editDistance`). It runs after the other passes, so what they write in place is in place first:
run inside the joins it reassigned uuid's `parse` `v` and kept its values from being written into
the `return`. Each change is kept only where the function lifts to the same graph, so a value read
after its name is assigned again keeps the emitter's names. The pass has its own allowance, 400,000
characters lifted a root. The most one root used was 341,724 (diff's `applyPatches`), so the margin
is only 1.17 times; next were `xxh64` (98,152) and `validateEmailAddress` (61,748).

The bar, stated on #1309 at 19:15 beforehand:
1. over the 205, `$` locals fall by at least 100, and lines do not rise;
2. no root's lines rise more than 5%, all 205 stay strict-ok, with no new fallback;
3. every row that changes is pure-xxhash's or reads better (fewer `$` locals), and no other row is
   worse;
4. `csCzCheck` stays within 1.25 times main's;
5. the pass's allowance is stated against the most one root uses (above).

Met. On the 205, on main with the 205 pinned (#2869), react-native-uuid from its fresh shave:
1. `$` locals fall from 2,319 to 2,092, locals from 4,933 to 4,622 and lines from 15,446 to
   15,434;
2. no row's lines rise, all 205 are strict-ok and there are no strict fallbacks;
3. 29 locks move and the same 29 rows change, none worse: pure-xxhash ×7 (`xxh64` from 249 `$`
   locals to 184, `xxh64Update` from 96 to 56), fnv1a-64 ×4, fnv1a, dag ×4, cidr-regex ×3, diff ×2,
   route-pattern ×2, slugify, cookie's `serialize`, cookie-es, pretty-ms, `@js-fns/xxhash` and
   semver-diff. 26 have fewer `$` locals. cidr-regex's three and diff's `formatPatch` keep theirs
   and have fewer locals: cidr-regex writes `re = new RegExp(…)` where it wrote a `regExp` and a
   `regExp2`, as its source does;
4. `csCzCheck` takes 58.9, 59.0 and 59.3 s against main's 57.6, 60.4 and 58.5 s, 1.00 times. Both
   refuse it at the same point (validator's `elCyCheck2` statements), as main did before.

The values read twice with no word in them fall from 115 to 55: pure-xxhash 73 to 18, dag 8 to 4,
diff 17 to 16.

**A test that negates a negation (12-31, #2348).** The readable table's double negations were 19
over the 205, against a bar of 0. Where they come from:
- 5 are a test the lift made of a source's `if (!c) continue;`: the rest of the loop under
  `if (!!c)` (dag's `cycleWithin` ×3, diff's `applyPatches` ×2);
- 10 are a loop's exit test on the flag the emitter keeps for a `return` in the loop,
  `if (!(!$v66)) break;` (dag ×6, email-validator's `validateEmailAddress` ×4);
- 4 are the sources' own, read as values (node-match-path's `!!match` ×2, diff's
  `!!options.ignoreCase` ×2).

A test reads its value as a boolean, so `if (!!c)` and `if (c)` do the same. The lift gives them
two graphs, but with N undone (DEC-EMIT-NEGATED-BRANCH-001) a branch on `!!c` is the branch on `c`,
with two negations undone. The pass (`doubleNegatedTests`) writes such a test as `if (c)` where the
function lifts to the same graph with N undone and exactly two negations fewer undone for each test
so written. It runs last, with its own allowance of 200,000 characters lifted a root; the most one
root used was 156,796 (`applyPatches`), a margin of 1.28 times.

No bar was stated beforehand: the pass was measured first. Against the table's own bar of 0 it is a
miss. On the 205, on main at 72f1ea13:
- double negations fall from 19 to 14; 4 locks move (dag's `topologicalSort`,
  `topologicalGenerations` and `redundantEdges`, and `applyPatches`) and only those rows change;
- the loop exits stay, because the lift reads `if (!(!$v66)) break;` as the loop's test, not as a
  branch the undo can read; they go when a `return` in a loop is written back, which is a change of
  its own; the sources' own `!!` read as values stay;
- `$` locals, locals and lines do not change (2,092, 4,622 and 15,434); all 205 are strict-ok;
- `csCzCheck` takes 46.9 and 47.9 s against main's 44.3 and 42.0 s, 1.10 times. Both refuse it at
  the same point.

**A return inside a loop (12-31, #2348).** The lift reads a `return` inside a loop as a flag that
ends the loop (`if (!(!$v66)) break;`, or `(!$v40) && …` in a `while`'s test), a select of the value
returned, and a select of both after the loop. `writtenBack` wrote such returns back only outside
loops. It now writes a flag's select inside a loop as `if (c) { return X; }`, drops the lifter's
`if (c) continue;` right after it, and lets the flag, false wherever it is still read, fold away
with its tests. Each function is kept so only where it lifts to the same graph.

The bar, stated beforehand on #2348, over the 205: the roots with a loop's return flag fall from 21
by at least 8; the loop-exit double negations by at least 6; no row's `$` locals or lines rise, all
stay strict-ok; `csCzCheck` within 1.25 times main's. Measured:
- roots with a loop's return flag: 21 to 15, **a miss** (6, against 8). Gone from: email-validator's
  `validateEmailAddress`, slugify, route-pattern's `split`, and dag's `topologicalSort`,
  `topologicalGenerations` and `redundantEdges` (their `cycleWithin`).
  Left, by what each is (checked after the run, one by one):
  - 7 are a return in one arm of an `if`/`else` whose flag reaches the loop through a cell joined
    across the arms (`$v22$ = c ? true : F; … F = $v22$;`), a shape the write-back does not read:
    path-to-regexp ×2, route-pattern's `canonicalizeSimpleSegmentText`, diff's `applyPatches`
    (its `parsePatch`), glob-to-regex's `expandBraces` and `toRegex` (seen in `expandBraces`),
    magic-bytes;
  - 6 are in a method of a class (is-ip's `readNumber` in all four of its roots, diff's
    `diffWithOptionsObj` in `tokenize` and `formatPatch`); why they are not written back is not yet
    found;
  - 1 is a `switch`'s `break` the lift made a flag, not a return (gitignore-to-minimatch);
  - 1 is a return in an `else` arm (`F = c ? F : true`), semver-diff's, a shape no other root has.
  Neither the readable budget nor a step the write-back cannot take stops them: with the budget
  lifted (`tokenize`, path-to-regexp's `parse`), or with the write-back passing over such a step
  (those two, is-ip's `parseIPv4` and magic-bytes), they keep their flags;
- double negations: 14 to 4 (the 10 loop exits all go); the 4 left are the sources' own `!!x`;
- `$` locals 2,092 to 2,048, locals 4,622 to 4,578, lines 15,434 to 15,365; 11 rows change, none
  worse; all 205 strict-ok, no fallback; 11 locks move, none refused;
- `csCzCheck` takes 39.3 and 48.2 s against main's 40.7 and 40.9 s, 1.07 times. Both refuse it at
  the same point. The write-back has no allowance of its own: it lifts within `returnStates`' share
  of the readable budget, as before.

**An if with an empty then-arm (12-31, #2348).** The table's empty blocks were 16 over the 205,
against a bar of 0. Rewrite N (`negatedBranches`) writes `if (c) {} else { B }` as `if (!c) { B }`,
but early: the passes after it empty arms of their own, and on a large closure its budget is spent
first. `emptyThenArms` writes what is left the same way, last, with its own allowance of 200,000
characters lifted a root: `if (!c) { B }`, or `if (x) { B }` where the test was `!x`, kept where the
function lifts to the same graph with N undone and exactly one negation more, or one fewer, undone
for each `if` so written. An `else` that is itself an `if` stays.

The bar, stated beforehand on #2348: empty blocks fall from 16 by at least 8; no row's `$` locals or
lines rise, all strict-ok, no lock refused; `csCzCheck` within 1.25 times main's. Measured:
- empty blocks: 16 to 10, **a miss** (6, against 8). Gone: magic-bytes's `filetypename` 4 of 5, one
  each in pure-xxhash's `xxh64` and `xxh64Pair`. Left: 6 in pure-xxhash, each
  `if (c) {} else if (D) { throw … }`, the lift of two early returns of the same value before a
  `throw` (`checkBytes`: `if (a) return input; if (b) return input; throw …`), which needs those
  returns written back, not a negation (written `if (!c && D)`, it lifts to another graph); two in
  pnpm's graph-sequencer and one in diff's `applyPatches`, each in front of an `else if`; and one in
  magic-bytes, in front of a block `else`, where the rewrite lifts to another graph and is refused;
- lines 15,365 to 15,359; 3 rows change, none worse; `$` locals and locals unchanged; all 205
  strict-ok, no fallback; 3 locks move, none refused;
- `csCzCheck` takes 42.5 and 44.1 s against main's 40.4 and 40.2 s, 1.07 times. Both refuse it at
  the same point.

**A definition its module binds, checked as a function (12-31, #2348).** A function a module
statement defines (`const md5 = (bytes) => {…}`, react-native-uuid's `md5`) is a stored function
too. Where its statement writes it as a function, it is checked typed against its stored graph, and
its contract's types let more of its values be written where they are used. The typed text is taken
only where the text written without that check already lifts back to the function's stored graph,
and only where it writes no more code lines and no more of the emitter's names; otherwise the text
is written as before. So it refuses
nothing that passes today. The values a contract leaves unordered (`valuesWrittenIn`) are written
in all at once where the function then lifts back. Otherwise they go in all but one (the first one
whose leaving out lets it lift back), and then one at a time, at most 8 tries each way: every try
lifts the whole function, and 96 tries took pure-xxhash's `xxh64` from 50 s to 267 s.

The bar, stated beforehand on #2348: `md5` down by at least 5 lines from main's; no row's lines
rise; all strict-ok, none refused; the lock check's longest shard within 1.25 times main's. The first
run missed two of these (`md5` unchanged, `editDistance` 38 to 40) and the second missed cost (1.39
times); both are said on #2348. The third, measured:
- `md5` 95 to 79, `sha1` 90 to 78 (code lines, neither blank nor only a comment);
- 14 rows change, none longer: pure-xxhash's seven 4 to 14 lines each (`xxh64` 629 to 615),
  `@js-fns/xxhash`'s two, `prettyMilliseconds` 301 to 300, `inferNumber` 17 to 16, and
  `editDistance` the same 38 with one `let` placed later;
- all 205 strict-ok, none refused; the 14 locks re-recorded, by emitted bytes only;
- the longest shard 1,519 s against main's 1,285 s, 1.18 times.

On the 252, after the refill: @qixian.cs/path-to-regexp's `parse` took the typed text with the
same 359 lines, but a `const key` written inside its loop took the source's name from the `let key`
around it, and its `$` locals rose from 75 to 81. So the typed text must also write no more of the
emitter's names. In the same row, **edits in a constructor are lift-checked**: a constructor lifts
in a class of its own with the same base, and `const $v = super(..)` is written `super(..);` with
`this` where `$v` was read. Before, no edit inside a constructor was ever made, and route-pattern's
`MatcherResourceError` kept three values read once before `super`. Measured over the 252 (the lock
check, then `readable.mjs` on the roots that moved):
- 25 roots move, and none writes more lines or more `$` locals;
- **`decodePercentChunk` goes from machine-shaped to readable** (5 `$` locals to 1), and none goes
  the other way: 160 of 252 readable under the mark as #2907 widened it, from 159;
- `md5` 20 `$` locals to 4, `sha1` 19 to 7, pure-xxhash's `xxh64` 165 to 151, `@orcish/dag`'s four
  2 fewer each (`addNode` 2 to 0);
- the 25 locks and their rows in `readable.json` re-recorded.

**A parameter written as its pattern (12-31, #2348).** The table's `$` parameters were 4 over the
205, against a bar of 0. Each one was a pattern in the source. In @justrelate/slugify there were
3: `transforms.forEach(([charCode, targets]) => …)` and `mapping.sort(([a], [b]) => …)`. In
@orcish/dag's `redundantEdges` there was 1: `.filter(({ from, to }) => …)`. The lift reads such a
pattern as a parameter, plus statements at the top of the body that take it apart:
`const [a, b] = $p;`, or `const from = $p.from;` for each key.

`parameterPatterns` writes the pattern back into the parameter and drops those statements. It does
so only in an arrow function or a function expression, only where nothing else reads the
parameter, and only where the function lifts to the same graph. A declared function's parameters
belong to its signature, so they stay as they are. A destructuring the source wrote as a statement,
`function f(xs) { const [a, ...r] = xs; … }`, also stays.

With `--strict`, a parameter's array pattern whose names the checker cannot type is now written
`([a, b]: any) =>`, as a declaration's already was. Slugify's `targets.match(…)` needs that.

The bar, stated beforehand on #2348:
- `$` parameters fall from 4 by at least 3;
- no row's `$` locals or lines rise, all strict-ok, no lock refused;
- `csCzCheck` within 1.25 times main's.

Measured:
- `$` parameters: 4 to 0, **met**;
- measured again on version 8 (#2877) against main's own build over the same shave: locals 4,320
  to 4,318, lines 14,992 to 14,987; 2 rows change, none worse; `$` locals unchanged; all 205
  strict-ok, no fallback; 2 locks move, none refused (on version 7: locals 4,578 to 4,576);
- `csCzCheck` takes 54.21, 56.49 and 47.56 s against main's 56.32, 56.23 and 49.28 s, 0.98 times.
  Both emit it on version 8.

**A value nothing reads, made by running nothing (12-31, #2348).** The table's unread bindings were
15 over the 205, against a bar of 0. Each is a top-level value its root never reads.
`withoutUnread` (DEC-EMIT-EXPORTS-AS-BINDINGS-001 item 8) leaves out such a value only where making
it runs nothing, and only on R's closure. It kept:
- pure-xxhash's `const encoder = new TextEncoder();` in 4 roots, because its modules are ES modules
  (R refuses them) and because a `new` other than `new RegExp` counted as running code;
- b2a's `_atob = typeof atob !== "undefined" ? f : g`, because `typeof`, a comparison and a select
  counted as running code.

Now, where R refuses, it runs too, with every name a module's import or export record names
counted read. A closure with an `export *` or a namespace read is left alone. `makesOnly` also
takes `typeof`, strict comparisons, a select, and `new` of a constructor that runs nothing of the
program on what it is given: `TextEncoder`, `Map`, `Set`, `WeakMap` or `WeakSet` with no argument,
or a typed array or `ArrayBuffer` with none or a small integer (DEC item 9).

The bar, stated beforehand on #2348, after trying the change on 5 roots:
- unread bindings fall from 15 by at least 4;
- no row's `$` locals or lines rise, all strict-ok, no lock refused;
- `csCzCheck` within 1.25 times main's.

Measured:
- unread bindings: 15 to 11, **met** (the 4 pure-xxhash roots);
- b2a's `btoau` still counts 1. `_atob` goes (88 to 55 lines), and that leaves
  `E$1 = error(…)` unread, a call into the module;
- measured again on version 8 (#2877), over the same shave as main's build: `$` locals 1,798 to
  1,792, locals 4,318 to 4,301, lines 14,987 to 14,950; 5 rows change, none worse; all 205
  strict-ok, no fallback; 5 locks move, none refused (on version 7: `$` locals 2,048 to 2,042);
- `csCzCheck` takes 53.63, 60.76 and 63.96 s against main's 51.62, 60.37 and 65.42 s, 1.01 times.
  Both emit it on version 8.

What is left:
- email-validator's `COMMON_EMAIL_DOMAINS` ×8, a spread of a `.filter` with a callback;
- crc32's `crc32b`, an IIFE with a loop;
- b2a's `E$1`, a call into a module function.

Each needs a call shown to run nothing. ip-address's `__importStar` is kept on purpose (item 7).

**A name's values as one `let`, and a `let` that only starts others (12-31, #1667).** Criterion 6
counts a root as machine-shaped when its text has more than three `$` locals (the steward, #1667
12-31 14:26). Some of those locals are one source variable written as several values. The lift
gives each value its own name, and the passes left them apart whenever they sat in different blocks
or in a function inside another. Two changes to `emit-ts-inline.ts`, each kept only where the
function and the whole text lift to the same graph:
- `namesReassigned` now groups a name's values in every function, inner ones included. It writes
  them as one `let` where they sit in different blocks, declared before the statement that holds
  the first of them.
- `undefinedStarts` writes `let u; let x = u;` as `let x;`, where `u` has no value and only starts
  other `let`s.

The bar, stated beforehand on #1667 (14:28 UTC), over the 252 once main with cneckar/yakcc#2890
was merged in:
- at least 1 root moves from machine-shaped to readable;
- `$` locals fall by at least 100;
- no root moves the other way, and no column is worse on any root;
- all 252 strict-ok, every moved package passes the admission check;
- `csCzCheck` within 1.25 times main's.

Measured on the 47 roots whose text moves; the other 205 emit the same bytes:
- 3 roots move to readable: magic-bytes' `merge`, @qixian.cs/path-to-regexp's `tokensToRegexp`
  and slugify-pl's `slugify`, **met**; none moves the other way. On the mark of 14:26 the pack reads
  198 of 252 readable (78.6%), from 195; on the widened mark of 17:40 (#2907), with cneckar/yakcc#2912
  merged in, 163 (64.7%), from 160;
- `$` locals 2,085 to 1,895 (−190), **met**; locals 5,180 to 4,965, lines 18,168 to 17,978 (with
  cneckar/yakcc#2912: 1,982 to 1,792, the same 47 roots moving);
- no column is worse on any root, surface unchanged, strict fallbacks 0;
- 47 locks move and none is refused (no graph or contract moves);
- the admission check passes on the 20 packages of the 47 roots: 120 of 120 pinned roots admitted
  again;
- `csCzCheck` takes 60.32, 55.20 and 52.93 s against main's 55.38, 62.22 and 60.30 s, 0.95 times.

What is left: a loop's done flag (99 of the instrument's `$` locals) lifts to another graph
written as `break`, `for (; t;)` or `while (t)`. Only a canonical loop exit in the lift removes it,
which is a format change, after the tag (cneckar/yakcc#2896).

**The shave's markers out of the text (12-31, #1667).** The widened mark (17:40) counts a statement
that does nothing; the pack had 56, in 38 roots, every one `void 0;`. Each is the marker the shave
stores with a module's statement (#2128), which `markersOmitted` took out only directly before a
function-bound const. The 56 stood after a root written where its statement was (cidr-regex's
`v4`), two in a row, or before a binding the lifter writes `let X; { … }` and the text `const X = …`
(react-native-uuid's `REGEX`). Now a run of markers is keyed by the binding it stands next to, and
each run the emitter's text writes the same way is omitted, kept only where the undo gives the text
back byte for byte. No graph changes.

The bar, stated beforehand on #1667 (19:00 UTC), over the 252 on top of the one-variable row:
- `noopStatements` from 56 to 0;
- the 19 roots whose only mark it is move to readable;
- no root moves the other way, and no column is worse on any root;
- all strict-ok, every moved package passes the admission check;
- `csCzCheck` within 1.25 times main's.

Measured on the 38 roots whose text moves, with cneckar/yakcc#2912 on main:
- `noopStatements` 56 to 0, **met**;
- the 19 move to readable, **met**: 163 to 182 of 252 (72.2%);
- no column is worse on any root; lines 17,885 to 17,829; strict fallbacks 0;
- 38 locks move and none is refused;
- the admission check passes on the 21 packages of the 38 roots: 86 of 86 pinned roots admitted
  again;
- `csCzCheck` takes 48.49, 50.72 and 50.17 s against main's 51.12, 50.90 and 46.07 s, 1.00 times
  (measured on the stack of four rows; this change touches only the module's markers).

**An update through a copy, written on what it updates (12-31, #1667).** The lift writes
`i++` in a loop as a copy, an update of the copy, and the copy written back:
`let $v66$ = i; $v66$++; same.push(…); i = $v66$;` (semver-diff). `copiedUpdates` drops the copy
and writes the updates where it was written back: `same.push(…); i++;`. A member or element
written back (`walk.nextDiscovery`, `frame[1]`) must follow the updates directly. Each rewrite is
kept only where the function and the whole text lift to the same graph.

The bar, stated beforehand on #1667 (14:32 UTC 12-31):
- at least 1 root moves from machine-shaped to readable;
- `$` locals fall by at least 15;
- no root moves the other way, and no column is worse on any root;
- all strict-ok, every moved package passes the admission check;
- `csCzCheck` within 1.25 times main's.

Measured again on main of 01-01 (the markers row in, 182 of 252 readable), on the 23 roots whose
text moves:
- 1 root moves to readable, cookie-es's `splitSetCookieString`: 182 to 183 of 252 (72.6%), **met**;
- `$` locals 1,792 to 1,719 (−73), **met**; lines 17,829 to 17,688;
- no column is worse on any root, surface unchanged, strict fallbacks 0;
- 23 locks move and none is refused;
- the admission check passes on the 12 packages of the 23 roots: 67 of 67 pinned roots admitted
  again;
- `csCzCheck` took 52.90, 59.50 and 51.91 s against main's 50.20, 49.91 and 48.82 s, 1.10 times
  (12-31; the change is the same).

**A value read once that the passes leave, named (12-31, #1667).** `namedValues` named only a
`const $vN = E` read twice or more, and left a value read once to the inliner. Where the inliner
cannot move it (an order the contract keeps, a value read in a loop), it kept its `$` name. Now,
after every pass that writes values in (the inliner's and `valuesWrittenIn`), the values read once
that are left are named by the same rules. Two rules are new:
- an element read by a key that is not a literal takes its collection's word: a plural's singular
  (`version1Tuples[i]` gives `version1Tuple`), a member's property (`walk.lowLink[node]` gives
  `lowLink`), or a name's entry (`status[k]` gives `statusEntry`);
- `void 0` reads as `undefined`, so `wIdx === void 0` gives `noWIdx`.

A name feeds no graph.

The bar, stated beforehand on #1667 (14:55 UTC 12-31), on top of the copied-updates row:
- at least 1 root moves from machine-shaped to readable;
- `$` locals fall by at least 30;
- no root moves the other way, and no column is worse on any root;
- all strict-ok, every moved package passes the admission check;
- `csCzCheck` within 1.25 times main's.

Measured again on main of 01-01 with the copied-updates row (183 of 252 readable), on the 48 roots
whose text moves:
- 2 roots move to readable, @pnpm/deps.graph-sequencer's `computeStronglyConnectedComponents` and
  lil-uuid's `isUUID`: 183 to 185 of 252 (73.4%), **met**. The third named on 12-31,
  route-pattern's `decodePercentChunk`, was already readable on main;
- `$` locals 1,719 to 1,496 (−223), **met**; locals and lines unchanged;
- no column is worse on any root, surface unchanged, strict fallbacks 0;
- 48 locks move and none is refused;
- the admission check passes on the 21 packages of the 48 roots: 126 of 126 pinned roots admitted
  again;
- `csCzCheck` took 65.47, 56.06 and 58.81 s against main's 53.80, 55.24 and 58.49 s, 1.08 times
  (12-31; the change is the same).

**A module value nothing reads, left out where making it runs only the language (01-01, #1667).**
An emit leaves out a module part whose names nothing reads only where making it runs nothing
(`makesOnly`, emit-closure). A spread, a member read and a call were all refused, since each could
run code, so email-validator's `COMMON_EMAIL_DOMAINS = [...FREQUENT_EMAIL_DOMAINS,
...PROVIDER_DOMAINS.filter((domain) => !FREQUENT_EMAIL_DOMAINS.includes(domain))]` stayed in
every root of its module, read by nothing. Now a spread, and a method from a short list (`filter`,
`map`, `flatMap`, `some`, `every`, `find`, `findIndex`, `includes`, `indexOf`, `slice` of literals,
`concat` of arrays, and `keys`, `values`, `entries`, `has`, `get`), are taken on a value its module
binds once (`const X = [...]`, `new Map(…)`, `new Set(…)`, written by no other part) as an array, a
Map or a Set, or an iterator of one: the language alone defines what they do there. A callback is
taken only where its own body passes the same check, so one that writes anything stays. A property
of `Number` or `Math` is read as data (semver-ts's `MAX_SAFE_INTEGER`). No graph changes.

The bar, stated beforehand on #1667 (16:47 UTC 01-01), on top of the read-once row (185 of 252):
- email-validator's 8 roots whose only mark is an unread binding, and semver-ts's
  `compareIdentifiers`, move to readable: 9 roots, 185 to 194 of 252 (77.0%);
- `unreadBindings` 14 to at most 5;
- no root moves the other way, and no column is worse on any root;
- all strict-ok, the moved locks re-recorded with none refused, every moved package passes the
  admission check, and the packages/cli emit tests pass;
- `csCzCheck` within 1.25 times main's.

Measured over the 252:
- exactly those 9 roots move to readable, 185 to 194 of 252 (77.0%), **met**;
- `unreadBindings` 14 to 5, **met**; locals 4,788 to 4,747; lines 17,688 to 17,599;
- no column is worse on any root, surface unchanged, strict fallbacks 0;
- 9 locks move, exactly those 9, and none is refused;
- the admission check passes on the 2 packages of the 9 roots: 21 of 21 pinned roots admitted again;
- the packages/cli emit tests pass, 73 of 73;
- `csCzCheck` takes 80.47, 84.40 and 85.40 s against the read-once row's 84.80, 81.45 and 83.32 s,
  1.00 times.

**A fresh `[]` or `{}` written back into a short circuit (01-01, #1667).** @orcish/dag writes
`state.out.get(k) ?? []`; the emit wrote `const $v209 = []; for (const w of (state.out.get(k) ??
$v209))`, since a value read once moves into the side of a short circuit that may not be taken only
where making it can do nothing but give it (`effectFree`), and a literal was not such a value. A
fresh empty array or object read once now moves there too: made at most once where it was made once,
it is new each time it is made, and its one reader is the only one to see it. Each move is kept only
where the function lifts to the same graph.

The bar, stated beforehand on #1667 (17:37 UTC 01-01), on top of the unread-bindings row (194 of 252):
- dag's `topologicalSort`, `topologicalGenerations` and `redundantEdges` move to readable (`$` locals
  5, 5 and 6 to 3 each): 194 to 197 of 252 (78.2%);
- no root moves the other way, and no column is worse on any root;
- all strict-ok, the moved locks re-recorded with none refused, every moved package passes the
  admission check, and `csCzCheck` within 1.25 times main's.

Measured over the 252:
- exactly those 3 roots move to readable, 194 to 197 of 252 (78.2%), **met**;
- `$` locals 1,496 to 1,479; locals 4,747 to 4,730; lines 17,599 to 17,582; no column is worse on
  any root, surface unchanged, strict fallbacks 0;
- 10 locks move (the 3, and 7 roots whose text loses such a value but stays as marked) and none is
  refused;
- the admission check passes on the 5 packages of the 10 roots: 32 of 32 pinned roots admitted again;
- `csCzCheck` takes 99.79, 92.38 and 99.52 s against the read-once row's 105.63, 111.08 and 87.68 s,
  0.96 times.

**A loop's return in an else arm, written back as a return (01-01, #1667).** pnpm's `semverDiff`
returns from inside its `for` where two tuples differ. The emit carried that return as a flag, a
result slot and the saved test: `if ($v54) { … } else { …; $v213 = {…}; }` with
`$v4 = $v54 ? $v4 : true;` in the loop, then `if (!$v4) { $v213 = {…}; } return $v213;`.
`returnStates` wrote a return back only from a then arm, whose flag is `c ? true : G`; its rule 1c
takes the mirror form, an else arm with `c ? G : true`. A later read of the slot stays where a later
statement also sets it: on the path past the arm the slot still holds what it held, and the run of
`T = Y; return T;` is then a return. Each function is kept only where it lifts to the same graph.

The bar, stated beforehand on #1667 (18:27 UTC 01-01), on top of the fresh-empty row (197 of 252):
- `semverDiff` moves to readable (`$` locals 4 to at most 3): at least 197 to 198 of 252;
- no root moves the other way, and no column is worse on any root;
- all strict-ok, the moved locks re-recorded with none refused, every moved package passes the
  admission check, and `csCzCheck` within 1.25 times main's.

Measured over the 252:
- `semverDiff` moves to readable (`$` locals 4 to 1), 197 to 198 of 252 (78.6%), **met**; it now
  reads as its source, with `return` in the loop and after it;
- the rule reaches no other root of the pack;
- `$` locals 1,479 to 1,476; lines 17,582 to 17,575; no column is worse on any root;
- 1 lock moves, that root's, and it is not refused; the admission check passes on its package, 1 of
  1;
- `csCzCheck` takes 82.21, 79.97 and 100.10 s against the read-once row's 86.56, 81.10 and 89.76 s,
  1.02 times by mean.

**The readable stages run again on their own text, within the same budget (01-01, #1667).** Run a
second time over an emitted text, `inlineSingleUse` rewrote more: 14 of the 54 machine-shaped roots
lost `$` names. Part of that is order: a pass's pattern may appear only once a later stage has run
(cronlint's `let $v49$ = i; $v49$++; i = $v49$;`, `copiedUpdates`' case, left by the joins after it,
and lifting to the same graph as `i++`). Part is budget, since a second call resets each pass's
allowance. This row takes only the order part: the stages run again on their own text while it
changes, at most twice more, and no allowance is reset, so `LIFT_BUDGET` and each pass's allowance
stay as stated. They run again only where the first run did not reach the budget; where it did, the
text is the first run's.

The bar, stated beforehand on #1667 (19:06 UTC 01-01), on top of the else-returns row (198 of 252):
- remix's `canonicalizeSimpleSegmentText` moves to readable: at least 198 to 199 of 252;
- no root moves the other way, and no column is worse on any root;
- all strict-ok, the moved locks re-recorded with none refused, every moved package passes the
  admission check, and `csCzCheck` within 1.25 times main's (the risk: that closure spends its
  budget, so the second run should refuse quickly; a miss would be reported as one).

The first attempt ran the stages again on every root and **missed** the `csCzCheck` bar: 1.43 times
main's (138.2, 143.6 and 138.8 seconds against 103.4, 96.1 and 95.0), with its text byte for byte
the same, since that closure spends the budget in the first run. As agreed on #1667 (the steward,
20:28 UTC 01-01), the revised attempt kept the same bars and skips the second run where the budget
was reached. It opened after graph format 9 (cneckar/yakcc#2932) and was measured there, on the
format-9 seed's main (198 of 252):
- `canonicalizeSimpleSegmentText` moves to readable (`$` locals 7 to 2), 198 to 199 of 252 (79.0%),
  **met**; no other root crosses the mark;
- 20 roots' texts change: `$` locals 1,484 to 1,440, locals 4,612 to 4,563, lines 16,967 to 16,891;
  no column is worse on any root. The roots that reach the budget in the first run keep their text;
- 20 locks move and none is refused;
- the admission check on the 14 packages of the 20 roots: 78 of 78 admitted again;
- `csCzCheck`: 82.4, 83.6 and 84.0 seconds against 86.1, 81.9 and 83.5 on main, 0.99 times by
  mean, **met**; its text is the same.

## Recall by a description (#1309)

Whether a session that needs what a root does finds it by a description in its own words. The
nearest thing to those words a package gives is its README. `recall.mjs` holds the rule, fixed
before any result was seen:
- the description is the first prose line of the package's README that names the root, else the
  README's first prose line;
- the query is `yakcc_find_modules { need, k: 5 }`;
- a hit is the root among the five.

The bar is all 104 (recall@5 = 1); recall@1 is reported beside it. `recall.json` holds the last run.

The rendered name now reads the package's declaration where the source says less: the `.d.ts`
JSDoc summary where the source has none, the declared parameter names where they correspond one to
one, and the declared types where the source has none (`withDeclaration`, NAMES_VERSION 23). No
contract or graph changes, and all 104 locks still match.

| On the re-pinned pack | Names (main) | Declarations | Bar |
|---|---:|---:|---:|
| recall@5 | 71 | 75 | 104 |
| recall@1 | 32 | 29 | |

**Both are misses, and recall@1 went back by 3.**
- **Found (10):** `@sindresorhus/fnv1a` (first), `base64-url`'s `escape` and `unescape`,
  `@tkh44/bytes`' `parse`, `ip-address`'s `spanLeadingZeroes`, `@suchipi/femver`'s `isValid`,
  `@orcish/dag`'s `reverse`, `react-native-uuid`'s `v6ToV1`, and `diff`'s `diffLines` and `diffChars`.
- **Lost (6):** `pretty-bytes`' `prettyBytes`, whose README line is "The number to format.";
  `ip-address`'s `numberToPaddedHex`, `cron-schedule`'s `getWeekday`, `@nodii/retry`'s
  `remainingAttempts`, and `diff`'s `tokenize` and `diffArrays`. All were at ranks 3 to 5 before.
- **No longer first (6):** a sibling now ranks above them, such as `compare-versions`' `validate`
  under `validateStrict`, and `path-to-regexp`'s `parse`. The same declaration text makes siblings
  read alike.

Most of the 29 misses left are roots whose README never names them, or whose line describes
something else. A rendered name cannot fix that.

## Running it

```bash
node bench/starter-pack/draw.mjs
```

```bash
pnpm --filter @yakcc/shave... build && node bench/starter-pack/yield.mjs
```

```bash
pnpm --filter @yakcc/cli... build && node bench/starter-pack/emit-check.mjs
```

```bash
node bench/starter-pack/build-seed.mjs seed.sqlite --work /tmp/seed && node bench/starter-pack/readable.mjs --project /tmp/seed/project --pkgs /tmp/seed/pkgs
```

`draw.mjs` needs the npm registry's search. `yield.mjs` needs the registry for the tarballs, and
keeps them in `bench/starter-pack/tmp/` (or `--work`).

## From the pack to the seed

The seed `yakcc init` installs in this release is the starter pack (the steward's decision on
cneckar/yakcc#1667, 2026-12-21). The `starter-seed` workflow, run by hand, builds it and
publishes it:

1. `build-seed.mjs <out.sqlite>`, the recipe, builds the registry from `admitted.json`:
   - For each package, in order, it fetches the tarball at its pinned version and refuses it
     unless its sha512 is the recorded integrity.
   - Where the package's roots were typed from DefinitelyTyped (`surface.types`: name, version,
     integrity), it fetches that `@types` tarball too, refuses it on the same check, and puts it
     in `node_modules/@types/<name>` beside the package, where the shave reads a declaration as
     it would in a project that installs it (cneckar/yakcc#1667 cause B1, #2348).
   - It shaves the package with `YAKCC_SPLIT_MODULES=1` into one local registry, and nothing is
     sent anywhere.
   - It then prunes the root catalog to the admitted roots, and drops everything outside their
     closures: blocks, graphs, contracts and embeddings nothing admitted reads or links to. What a
     kept graph links to is kept, to the end, since a receiver closes a graph by its links, not by
     what an emit reads (cneckar/yakcc#2306). Each root is
     emitted before and after, and the prune must change no byte (on the 20 of 12-22: 33.1 MB and
     2,796 atoms became 9.2 MB and 123; on the 105 of the declared draw, the seed is 17.8 MB and
     523 atoms).
   - It writes no seed if an admitted root is missing, comes out on another graph than its
     `lock` entry records, or emits other bytes than its lock's sha256, or if any graph left links
     to a contract the seed does not implement (an operation's link names an atom of the library
     every yakcc carries, not a contract). The bar is none. On 12-23 lane:c counted 52 such graphs in
     the pack's commons registry; after the fixes to the shave and the prune there are none, with no lock moved and the seed 0.5 MB larger (18.2 MB).
     The ship gate's `seed-links-close` checks the same on the installed seed. So `admitted.json` and the
     seed are built on the same lifter and emitter.
2. `check-seed.mjs <registry.sqlite> [--max-mb <n>]` must pass before anything is published.
   It checks three things:
   - the root catalog is not empty;
   - every catalogued root's package is one `list.json` took, at the version it pinned;
   - the file is at most 64 MB, since `init` downloads it.
3. The registry is published Brotli-compressed under an immutable release,
   `starter-pack-<date>-<commit>`, with both sha256s. `packages/cli/src/seed-asset.ts` then pins
   that tag. The pin changes only in a reviewed pull request, after `init`'s 90 s bar and the
   first-lookup bar have been measured on the pack. That pull request also copies `admitted.json`
   at the release's commit to `seeded.json` and records its sha256 beside the pin
   (`seededSha256`).

**The seed lags the pack until the pin moves** (the steward, cneckar/yakcc#1667 12-25 17:40). A
pack is published only from main, so after a change to `admitted.json` merges, the seed `init`
installs still holds the pack before it. The gate's `seed-has-catalog` holds the installed seed to
`seeded.json`, the pack it was built from, whose sha256 must be the one recorded beside the pin;
`starter-pack-emit`, `starter-pack-readable` and `seed-module-licence` read the same list.
The nightly's `seeded-check.mjs --equal` fails while `seeded.json` is not `admitted.json`, so the
lag cannot outlive a night: the pin's pull request is opened the moment `starter-seed` publishes.

```bash
node bench/starter-pack/seeded-check.mjs --equal
```

The `starter-seed` workflow runs on each push to `main` that changes `admitted.json`,
`build-seed.mjs` or the workflow, and on demand. So every admission rerun publishes its pack and
no re-pin waits on a person (the steward, cneckar/yakcc#1667 12-22 14:35). It never moves the pin
itself.

```bash
pnpm -r build && node bench/starter-pack/build-seed.mjs seed.sqlite && node bench/starter-pack/check-seed.mjs seed.sqlite
```

**A change that moves a root re-records the locks in the same pull request** (the steward,
cneckar/yakcc#1667 12-22 21:35). `build-seed.mjs --check-locks` runs the recipe as far as the
locks and writes nothing. It lists every admitted root that is missing, or whose graph, contract
or emitted bytes moved, and exits 1. Pull-request CI's `starter-pack-locks` job runs it when a
pull request changes the lifter (`packages/duc/src/lift*`), the TypeScript emitter (`emit-ts*`,
`emit-closure*`, `packages/compile/src/emit-root*`), the shave's root catalog
(`packages/shave/src/names/`, the CLI's `package-catalog`, `emit-provenance`, `emit` and `shave`
commands) or `bench/starter-pack/`. Before it existed, #2443 moved 73 roots' bytes and only
`starter-seed`, after the merge, refused them. Since the pack reached 200 roots from 58 packages
it runs in four shards side by side (`--check-locks --shard k/4`, every fourth package of
`admitted.json` and its roots), joined under the job's name; `@visulima/string` alone shaves in
about 17 minutes.

**Every root keeps its floor on a pull request too** (the steward, cneckar/yakcc#1667 01-01 03:58).
The floor is the fetch's last rung: the emitter's own text, checked to lift back to its stored
graph. cneckar/yakcc#2912 took 17 roots' floor, and only the nightly's `fetch-is-emit` saw it.
`fetch-is-emit.mjs --floor-only` checks every pinned root's floor and stops (about 45 s on the
252, on a project `yakcc init --local` seeded). Pull-request CI's `starter-pack-floor` job runs it
when a pull request changes the emitter, the lift or the readable passes (`packages/duc/src/`
`emit-ts*`, `emit-closure*`, `lift*`, `readable*`, `exports-bindings*`, `typescript-helpers*`) or
the closure they read (`packages/compile/src/emit-root*`, `member-slice*`). A change to the script
or the workflow is checked by the nightly.

```bash
pnpm -r build && node bench/starter-pack/build-seed.mjs --check-locks
```

## The pack in the commons

The nightly (`bootstrap-accumulate`) feeds the commons the starter pack before anything else
(the steward's ruling B, cneckar/yakcc#2306, 2026-12-22). It runs the same recipe with `--commons`:

- `build-seed.mjs <out.sqlite> --commons` fetches, checks and shaves exactly as above, and checks
  every root against its lock. The difference is the mode: the shave runs in **global** mode, with
  the graphs held back (`YAKCC_COMMONS_PUSH_MINUTES=0`).
- The blocks go to the commons as they are stored, as for every admitted package the nightly
  shaves.
- In this mode the prune keeps the catalog row of every name whose graph it keeps (a callee an
  admitted root links to), not only the admitted roots': the flush names each root's and callee's
  module from its catalog file, and without it the commons checks the graph's `exports` as a hole
  (cneckar/yakcc#2306). The seed's own catalog is unchanged.
- After the prune, the queue holds exactly the admitted roots' closures. `yakcc commons flush
  --registry <out.sqlite>` sends them within the first 20 minutes of the nightly's flush hour. The
  commons' own packages get the other 40.
- The commons gets the seed's graphs: they come from the same tarballs, through the same lock
  check. An `npm ci` install would link each package's requires to its dependencies, and the
  graphs would differ.
- What a project stores in local mode is never sent later (DEC-COMMONS-SUBMIT-LOCAL-QUEUE-001),
  and this does not change that: these are shaved in global mode from the start.
- There is no second list of the pack's packages to keep in step with `admitted.json`: the recipe
  reads it.
