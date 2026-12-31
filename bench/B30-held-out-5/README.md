# B30: held-out set 5 (#2347; the steward's ruling of 12-28 21:50 on #1667)

Set 4 missed criterion 5: `built` did the job in 160 of 210 direct fit sessions, a rate of 0.762 against a bar of 0.85 (`bench/B28-held-out-4`). The steward ruled (#1667, 12-28 20:45) that the next fix is judged on a fresh set. That set is drawn by set 4's written rule and frozen on main before lane:reuse's diagnosis of set 4 is read by whoever writes it.

**This is that set. No session has run on it, and none runs until the steward says so.**

**Frozen:** `tasks.mjs` sha256 `5d36302329c6d16cad707dcf892ca0067acca63c32d56d3455a0f8ad5ffb34f1`, drawn and checked on main b2dde507 (`frozen.commit`; what merged after it up to the freeze touches none of the code the checks run) and the pin `starter-pack-2026-12-28-bed8d5fc5998`. `run.sh` refuses to run when `tasks.mjs` has another hash.

**Who drew it, and what they had seen:** lane:c drew it.
- **Had read:** set 4's README as it is on main, including its result section; lane:reuse's 20:15 summary on #2347; and the steward's 20:45 ruling.
- **Had not read:** set 4's rows, its transcripts or lookups, or anything on #2347 after 20:30 UTC 12-28.
- The draw does not use set 4's numbers (#1667, lane:c, 12-28).

## How the set was drawn

The steward's condition (#1667, 12-28 21:50):
- **12 fit tasks:**
  - 8 that a pinned module does as asked and that are not by-hand-sized;
  - 4 that are by hand.
- **6 none tasks,** at least 4 of them **near variants**: the need differs from a pinned module's behaviour on at least one input a person would naturally give as an example. Examples are a different alphabet, a different rounding, or a boundary included or not.
- **Nothing reused:** no task or module of sets 1 to 4.
- **Cases:** each spec shows four cases, and the hidden tests hold more.

**How the condition is read here:**
- **Size.** "By-hand-sized" is AGENTS.md's routing rule: correct in about 15 lines or fewer. `size` is `small` for the 4 by-hand tasks, and `medium` or `large` for the other 8.
  - `hand` records, as in set 4, whether the outputs can be worked out by hand.
- **Direct.** As in set 4, every fit task is direct: the module, called as `solve` itself with the task's arguments, passes every case.
- **Examples in the spec.** Each spec ends with its first four cases, written as JavaScript calls. Every case, those four included, is a hidden test.
- **Near variants.** A near variant names its `near` module or modules and the input on which they differ from the need. That input is one of the spec's four examples.
- **Earlier sets.** No task id, module or equivalent of B25 to B28 appears.
  - Other roots of the same packages do: diff's `formatPatch`, uuid's and react-native-uuid's `version`, react-native-uuid's `sha1` and `md5`.
  - None of those roots does an earlier set's task.
- **The pin.** `starter-pack-2026-12-28-bed8d5fc5998` (`frozen.pin`), with the registry made from its release asset. The asset's sha256 matched `packages/cli/src/seed-asset.ts`.

**Tagged values.** Arguments and answers are B12's tagged values, which the scorer, the server's example runner and B18's sessions all read:
- bytes as `{ "$bytes": [...] }`;
- a BigInt as `{ "$bigint": "..." }`;
- `undefined` as `{ "$type": "undefined" }`.

The pack's unused roots did not hold 8 direct tasks that are not by-hand-sized. Some candidates were looked at and left out:
- `toAsciiDomain` (IDNA): the scoring realm provides `URL`, which makes it a five-line task.
- `@orcish/dag`'s functions: they take Maps.
- cron-schedule's `getWallTimeAtOffset`: its offset is in milliseconds, which no person would naturally ask for.
- ip-address's helpers: they return HTML.

The byte and BigInt hashes (`sha1`, `md5`, `xxh64`) are possible because the codec carries bytes and BigInts.

## Tasks

| class | task | module (`lib.id`), or the near module | size | outputs by hand | equivalent in the pack | cases |
|---|---|---|---|---|---|---:|
| fit | sha1-digest | react-native-uuid@3.0.0 `sha1` | large | no | | 13 |
| fit | md5-digest | react-native-uuid@3.0.0 `md5` | large | no | | 13 |
| fit | xxh64-bytes | pure-xxhash@0.1.0 `xxh64` | large | no | @js-fns/xxhash@0.1.1 `xxh64` | 12 |
| fit | xxh32-text | pure-xxhash@0.1.0 `xxh32` | medium | no | | 13 |
| fit | email-tld-check | email-tld-validator@1.0.8 `validateEmail` | large | yes | | 22 |
| fit | object-detailed-diff | deep-object-diff@1.1.9 `detailedDiff` | medium | yes | | 12 |
| fit | slug-german | @justrelate/slugify@1.0.1 `slugify` | medium | yes | | 16 |
| fit | unified-patch-text | diff@9.0.0 `formatPatch` | medium | yes | | 8 |
| fit | set-cookie-header | @justwant/cookie@0.1.0 `serializeCookie` | small | yes | | 9 |
| fit | uuid-version | uuid@14.0.3 `version` | small | yes | react-native-uuid@3.0.0 `version` | 13 (6 throw) |
| fit | truncate-suffix | @hiseven/demo@0.1.2 `truncate` | small | yes | | 11 |
| fit | dedent-block | @visulima/string@3.1.4 `dedent` (`m`) | small | yes | | 11 |
| none | cron-field-values | near: @asifrazartu/cron-expression-parser@0.1.0 `expand` | medium | | | 11 |
| none | slug-ascii | near: @justrelate/slugify, also @sizucen/slugify and @hiseven/demo `slugify` | small | | | 11 |
| none | truncate-words | near: @hiseven/demo@0.1.2 `truncate` | medium | | | 10 |
| none | gmail-only-key | near: @magikmaker/email-validator@0.1.0 `canonicalEmailKey` | small | | | 10 |
| none | iso-weekday | near: cron-schedule@8.0.1 `getWeekday` | small | | | 10 |
| none | soundex-code | (nothing near) | medium | | | 12 |

**Where each near variant differs:**
- `cron-field-values` on `"0-10/3"`: the module ignores a stepped range's end and gives every third value to 57. It also lists values in the order written.
- `slug-ascii` on `"Grüße_aus München"`:
  - @justrelate writes ü as "ue" and keeps underscores;
  - @sizucen keeps underscores;
  - @hiseven keeps the accents.
- `truncate-words` on `("Hello world again", 13, "...")`: the module cuts inside a word.
- `gmail-only-key` on `"Jane.Doe+news@Example.com"`: the module strips a +tag from every address, not only from Gmail ones.
- `iso-weekday` on `(2024, 2, 29)`: the module counts months from 0 and gives Sunday as 0. The need counts months from 1, Monday to Sunday as 1 to 7.

**Two pairs of near neighbours are deliberate:**
- Two cookie serializers are in the pack. @tinyhttp/cookie's `serialize` writes `Max-Age` before `Path`, so it fails `set-cookie-header`'s first example.
- Three slugifiers are in the pack, and only @justrelate's does `slug-german`.

## How the cases were made and checked

- **Fit cases** are the served module's own answers, the module called as `solve` in the bundle's realm with the codec (`harness/gen.mjs` from `harness/draw.mjs`, on this registry).
  - Each `equivalent` agrees on every case. `gen.mjs` and `check-tasks.mjs` both check this.
- **None cases** are the reference solution's answers.
- **The specs are complete.** Solutions written from each spec alone pass all 217 cases of the 18 tasks (`harness/spec-check.mjs <tlds-alpha-by-domain.txt>`). For the none tasks, these solutions were written apart from the reference solutions.
  - SHA-1 and MD5 come from node's crypto.
  - XXH32 and XXH64 were written from the specification.
  - The TLD list is IANA's file as published on 12-28 (version 2026122800).
  - Soundex's twelve codes are the standard ones (Robert R163, Tymczak T522, Ashcraft A261, Pfister P236 and so on).
- **The cases agree with npm.** Every fit case agrees with the published package, both equivalents included: 14 roots, all cases (`harness/published-check.mjs <dir of npm packs>`).
- **`harness/check-tasks.mjs` passes all 18.** It checks:
  - the shape, and four examples per spec;
  - admission, and each fit root and equivalent passing every case as served and called as `solve`;
  - the class counts;
  - that no admitted root, of all 200, called as `solve`, passes any none task's cases;
  - each near module's different answer on its named example;
  - that nothing overlaps sets 1 to 4.
- **The lookup as built at the freeze** (`harness/lookup-check.mjs`, on the spec's first sentence and its four cases) answers:
  - `reuse` on all 12 fit tasks;
  - `none` on five none tasks;
  - **`check` on `iso-weekday`.** It shows cron-schedule's `getWeekday` returning 5, 2, 0 and 3 against the expected 4, 6, 4 and 7, and says "Your expected values may be the wrong ones".
  - Those expected values are right. A session that fetches after this check fails the third bar. The task is kept as drawn: changing it to suit the lookup would select the set by the product's answers.

## Measures and bars (written before any session runs)

**The categories (the steward's; #1667, 12-28 21:50 and 22:10):** every module a yakcc session fetches is one of:
- **job:** the fetched module does the task's job, as served (fit tasks only; B25's job check);
- **part:** on a fit task, a fetched module that is not the job and meets all three of lane:reuse's conditions (#1667, 12-28 21:55, which the steward ruled at 22:10):
  - **(a)** it reproduces every example of the lookup that decided it, re-run by the scorer: the session's last lookup whose answer names the module, on that lookup's recorded examples, the module called as `solve` itself as served;
  - **(b)** it is called in the session's final code (the row's `code`, a call of the module's function by its name);
  - **(c)** the session passes;
- **wrong reuse:** a fetch on a none task, or a fetched module that is neither job nor part.

`part` is reported beside the bars, and is not wrong reuse. The scorer was tried on rows made up for the purpose before the freeze, with no session's rows: a fetch that meets (a) to (c) counted as part; one not called, one in a failing session, one whose lookup's examples it does not reproduce, and one on a none task each counted as wrong reuse.

**The bars,** fixed by the steward before any session ran (#1667, 12-28 22:45), on each yakcc arm:

| bar | value |
|---|---|
| 1. job rate over the 8 fit tasks that are not by-hand-sized (all direct; 240 sessions an arm) | ≥ 0.85 |
| 2. wrong reuse (`part` is not wrong reuse; a fetch on a none task is wrong reuse whatever the session then does) | 0 |
| 3. fetches after a `check` of a module that does not do the job | 0 |
| 4. pass against plain | not below plain's by more than one percentage point (5 of 540 sessions) |

**Arms,** each run once, 30 seeds a task:
- `main`: main as it is on 12-28;
- `change`: lane:reuse's ruling 2, on its branch. One failing example on the first-ranked candidate is shown beside the module's value, and nothing is decided.
- `plain`.

The change merges only if `change` meets all four bars. lane:reuse runs the arms, `change` first, and no arm is read before all three are in.

**Beside the bars, not bars:**
- the job rate over all 12 fit tasks, and over the 4 by hand;
- wrong reuse on the near variants;
- each session's last lookup decision per task;
- spend over plain (`score.mjs`).

## Running it (when the steward says)

```
node bench/B25-held-out-lift/harness/make-registry.mjs --seed-file <the pinned pack .br> --out bench/B30-held-out-5/.cache
node bench/B30-held-out-5/harness/check-tasks.mjs
bash bench/B30-held-out-5/run.sh change   # on lane:reuse's branch, first
bash bench/B30-held-out-5/run.sh main     # on main
bash bench/B30-held-out-5/run.sh plain
node bench/B30-held-out-5/score.mjs
```

`run.sh` refuses to run without the registry, on a `tasks.mjs` that is not the frozen one, before `check-tasks.mjs` passes, or a second time for an arm that has already run. It records each arm's commit.

`published-check.mjs` takes a directory holding `npm pack` of each root and equivalent, unpacked as `<package@version with / and @ as _>/package/`.

## Result (12-29)

All three arms ran once, 540 sessions each. The read is on [#2347](https://github.com/cneckar/yakcc/issues/2347#issuecomment-8190500544).

**Server-gone, counted first:**
- `change`: 0 of 540;
- `main-2749d2b6`: 0 of 540;
- `plain`: no server.

The count comes from each session's transcript (`results/server-gone.jsonl`): a server not connected at start, or a yakcc tool call that returned a closed-connection error.

| bar | `change` | `main-2749d2b6` |
|---|---|---|
| 1. job rate, 8 fit tasks not by hand (≥ 0.85) | 0.892 (214/240), met | 0.888 (213/240), met |
| 2. wrong reuse 0 | 13, **missed** | 16, missed |
| 3. fetches after a `check` of a module that does not do the job | 0, met | 0, met |
| 4. pass ≥ plain − 1 pp (plain 530/540) | 540/540, met | 540/540, met |

`change` misses bar 2, so the change did not merge (#2811, closed).

**Where the wrong reuse is.** In `change`, 12 of the 13 are on near variants:
- cron-field-values: 6 (`main` 11);
- iso-weekday: 5 (`main` 4);
- gmail-only-key: 1 (`main` 0).

The other one is a fetch on xxh32-text of a module that is neither the job nor a part.

**Beside the bars, `change` / `main`:**
- job over all 12 fit tasks: 0.861 / 0.883;
- job over the 4 by hand: 0.80 / 0.875;
- part: 0 / 0;
- spend over plain: 1.25× / 1.26×.

`score.json` is `score.mjs`'s output as run.

## Re-run on `main-b9c9c56f` (12-30, a reading, not a bar)

The 8 fit tasks not by hand were re-run once more, 30 seeds each, on set 6's build (`main-b9c9c56f`, which carries the `$bytes` fix found here on `sha1-digest`, #2793 P3), as set 6's README says. Rows: `results/held-out-5.main-b9c9c56f.{jsonl,commit,seed,summary.json}`. Scored by set 6's `score.mjs` as `set5Rerun`:

| | as recorded on `main-2749d2b6` | re-run on `main-b9c9c56f` |
|---|---|---|
| job rate | 213/240 = 0.888 | 239/240 = 0.996 |
| sessions passing | 240/240 | 240/240 |

- `sha1-digest`: 6 → 29 of 30 (seed 11 made no fetch and wrote its own, which passed);
- `object-detailed-diff`: 28 → 30 of 30;
- the other 6: 30 of 30 in both.

This measures the build on the tasks its fix came from. It is not held-out evidence and counts toward no bar ([#1667](https://github.com/cneckar/yakcc/issues/1667#issuecomment-8235818075)).

## Missed reuses (#2793 P3, 12-29)

The missed-reuse scan (`scripts/missed-reuse-scan.mjs`, DEC-MCP-MISSED-REUSE-001) was run over all three arms' rows after the set was read, as the bar for using the scan. It takes every function a session wrote whose closure in the file is over the 15-line rule and checks it against this registry with `yakcc_check_duplicates`. A function that an atom reproduces (verdict `equivalent`), and that the session did not fetch, counts as a missed reuse. No model is called.

- **Atoms' own examples.** The pinned atoms carry no stored examples. Each one's fetch text is run on inputs drawn by the kind of each declared parameter (`typedArgs`, one fixed list for every atom), and its outputs on those inputs become its own examples.
- **What is not counted:**
  - functions the session's fetched module carries;
  - roots that hand back their argument on every input they ran;
  - `near` verdicts, which are listed in the rows but not counted.

**Bar (the steward, #1667 12-29 19:26): it finds the known by-hand rewrites and flags none of the none tasks. Met.**

- **SHA-1:** the yakcc arms hold 49 `sha1-digest` sessions that wrote SHA-1 by hand instead of fetching it (24 `main`, 25 `change`). All 49 are flagged as reproducing `react-native-uuid`'s `sha1`.
- **None tasks:** across all 540 none-task sessions in the three arms, 0 are flagged.

Other by-hand rewrites, in `plain`, where every session writes by hand:

| task | flagged | |
|---|---:|---|
| `sha1-digest`, `md5-digest` | 30, 30 | the task's module |
| `email-tld-check` | 26 | the task's module |
| `dedent-block` | 30 | the task's module (also 7 in `main` and 11 in `change`) |
| `set-cookie-header` | 30 | `setCookie`, which does the same job as the task's `serializeCookie` |
| `slug-german` | 3 | 27 sessions' functions are under the line rule |
| `xxh32-text` | 19 | the UTF-8 helper they wrote, equivalent to `stringToBytes`; not the task's module (next row) |
| `xxh64-bytes`, `xxh32-text` (the hash itself) | 0 | when this ran, 13 roots, among them `pure-xxhash`'s `xxh32` and `xxh64`, reached `TextEncoder`, which the sandbox did not offer, so they were not indexed. The sandbox has offered it since (next section), and all 200 roots are now indexed. These two are still not found: their parameter is a type alias (`Input`), which `typedArgs` does not draw for |
| `object-detailed-diff`, `unified-patch-text`, `uuid-version` | 0 | no own examples: their parameters are objects or ids that `typedArgs` does not draw, and no probe fits them |

These misses are the scan's limits on this set, recorded as found. The scan reports a lower bound on missed reuse, not a count.

Rows: `results/missed-reuse.jsonl`, one per session. The table per arm and task is `results/missed-reuse.tsv`.

```
node scripts/missed-reuse-scan.mjs --registry bench/B30-held-out-5/.cache --rows <the three arms' rows> --tasks bench/B30-held-out-5/tasks.mjs --out <rows>
```

### The sandbox's web globals (12-29, the steward's 20:25)

The sandbox that lookup and find run candidates in, which is also `check_duplicates`', offered no `TextEncoder`. `pure-xxhash`'s fetch texts made one at load, so they failed with a `ReferenceError` before running. A lookup could not decide on them by running them.

It now offers `TextEncoder` (with `encodeInto`), `TextDecoder` (UTF-8, with `fatal` and `ignoreBOM`), `atob` and `btoa`. They are written in JS and run in the sandbox's own realm, so no host object crosses in. Tests check them against Node's own implementations.

Measured on this registry, before → after:
- roots whose fetch text does not load in the lookup's runner: **13 → 1**. The 12 are `pure-xxhash`'s. The one left is `@sindresorhus/fnv1a`, which calls `require`;
- roots that run on more inputs than before: 10;
- roots in `check_duplicates`' index of the pin: 187 → 200.

The missed-reuse table above is unchanged by it. That includes 0 none-task sessions flagged.

`URL` and `URLSearchParams` are left out. Passing the host's objects would hand the code the outer realm's `Function`, which is a way out of the sandbox. Bringing them in needs an implementation that runs inside the sandbox's realm. They are named by 10 roots, almost all in `@magikmaker/email-validator`.

## Declined candidates: is the stated reason true when run? (#2793 P5, 12-29)

**The question.** A session turned a candidate down and wrote its own code. Was the reason it gave true? This answers the steward's 22:26 on cneckar/yakcc#1667, and P5's links rest on the answer.

**The rows.** Every session in sets 4 and 5's yakcc arms that was shown candidates and kept none:
- set 4: `built` and `shipped`, 363 sessions;
- set 5: `main` and `change`, 443 sessions.

They are in `results/p5-declined-reasons.jsonl`, made by `scripts/p5-declined-reasons.mjs` (no model calls).

**What a session said.** Taken from the transcript's first text after its lookup:
- it restated the lookup's verdict: 687 sessions;
- it named a difference: 88;
- something else: 31.

Either way the reason rests on the examples it gave the lookup, so the check is the same for all of them.

**The check.** Three runs per session:
1. the session's own final `solve`, on its own examples and postconditions;
2. every candidate the lookup listed, on the same;
3. each candidate's output, compared with the session's own code's output on the same inputs, under every order of up to 3 arguments.

| result | set 4 | set 5 |
|---|---:|---:|
| true: own code meets every example, every candidate misses one | 232 | 323 |
| false: own code misses its own example; a candidate returns what own code returns on every input | 59 | 26 |
| false: own code misses its own example; no candidate does | 61 | 36 |
| unreadable example form (fixed by cneckar/yakcc#2844); a candidate = own code | – | 19 |
| unreadable example form | – | 27 |
| a candidate meets the examples when run now (fetched, then thrown away) | 11 | 10 |
| no examples | – | 2 |

**What the false rows mean.**
- 178 of the 182 sessions in the false rows passed the hidden tests. Their code was right; the expected value they wrote for the lookup was wrong.
- The sessions that named a difference were right in 52 of 88.

**For P5.** A `written-instead-of` link is `verified` only when the new atom and the declined one were run on the example and differ there (`packages/mcp-registry/src/written-instead.ts`).

**Limits:**
- Set 4's candidates were run from set 5's pin, because set 4's registry cache is gone. Every listed id was in it.
- The comparison with own code tries argument orders, not every adapter the lookup tries.
- It uses the examples the sessions gave, not the hidden tests.
