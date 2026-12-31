# B31: held-out set 6 (#2347; the steward's rulings of 12-29 and 12-30 on #1667)

Set 6 is the fresh set for the next read of the lookup, drawn on the refilled pack of 205 roots (cneckar/yakcc#2854) by set 5's written rule.

**No session has run on it, and none runs until the steward says so.**

**Frozen:** `tasks.mjs` sha256 `992f755ceb28de5c0ac0dcf87f4c02da60c726e806dbcb69903f02db50aec887`, drawn and checked on main `97c7abf0` (`frozen.commit`), on a seed of the 205 admitted roots built from that commit (`build-seed.mjs`). `run.sh` refuses to run when `tasks.mjs` has another hash.
- **Where it runs** (the steward, #1667 12-30 07:26): on main as it stands once cneckar/yakcc#2860 has merged, with the registry made from the `starter-seed` release that commit publishes (`starter-pack-2026-12-30-fd5a27646fb3`), its asset checked against the release's `SHA256SUMS`. It does not wait for tonight's pin. `frozen.pin` is null and its comment predates this ruling: the release's tag and the main commit are recorded beside the rows.
- **Before any session runs,** `harness/check-tasks.mjs` must pass on that registry. `run.sh` runs it.
- If a case differs on that registry, the set is not changed to suit it: the difference is reported to the steward.

**Who drew it, and what they had seen:** lane:c drew it.
- **Had read:** set 5's README on main, including its result section, and the steward's rulings on #1667.
- **Had not read:** set 5's rows, transcripts or lookups beyond the README's tables.
- The draw does not use set 5's numbers.

## How the set was drawn

The steward's condition (#1667, 12-29, and the shortfall ruling of 12-30 03:55):
- **12 fit tasks:**
  - **4** that a pinned module does as asked and that are not by-hand-sized. These are every such task the refilled pack holds that no earlier set used. The rule asks for 8; the pack holds 4 (lane:c's count on #1667, 12-30). The steward ruled: draw 4, and read bar 1 pooled with set 5 (below).
  - **8** that are by hand.
- **6 none tasks,** at least 4 of them **near variants**: the need differs from a pinned module's behaviour on at least one input a person would naturally give as an example.
- **Nothing reused:** no task, module or equivalent of sets 1 to 5 (B25 to B28, B30).
- **Cases:** each spec shows four cases, and the hidden tests hold more.

**How the condition is read here,** as in set 5:
- **Size.** "By-hand-sized" is AGENTS.md's routing rule: correct in about 15 lines or fewer. `size` is `small` for the 8 by-hand tasks, and `medium` or `large` for the other 4.
  - `hand` records whether the outputs can be worked out by hand. All 12 can.
- **Direct.** Every fit task is direct: the module, called as `solve` itself with the task's arguments, passes every case.
- **Examples in the spec.** Each spec ends with its first four cases, written as JavaScript calls. Every case, those four included, is a hidden test.
- **Near variants.** A near variant names its `near` module or modules and the input on which they differ from the need. That input is one of the spec's four examples.
- **Earlier sets.** No task id, module or equivalent of B25 to B28 or B30 appears.
  - Other roots of the same packages do: diff's `reversePatch` and `convertChangesToXML` (set 5 used diff's `formatPatch`).
  - None of those roots does an earlier set's task.
- **Near variants of this set's own fit modules.** Four of the five near variants are near a module that is also one of this set's fit tasks (`semverDiff`, `split`, the fast-csv prefix, `removeComment`). That is deliberate: the same module is the job on one task and the wrong reuse on its neighbour.

**Tagged values.** Arguments and answers are B12's tagged values: bytes as `{ "$bytes": [...] }`, a BigInt as `{ "$bigint": "..." }`, `undefined` as `{ "$type": "undefined" }`. An own property whose value is `undefined` is encoded, so it differs from a missing one (`patch-reverse` depends on this).

**Candidates looked at and left out:**
- bytes `parse` as a fit task: it is the near module of `si-byte-size`, and a fit task on it would hand the session the near module's name.
- uuid's `parse` to bytes: react-native-uuid's `parse` returns a plain array, so the two are not equivalents, and the task would rest on set 5's `$bytes` fix.
- semver-parser's `isValidSemVer`: its second argument changes the answer, so a direct call is ambiguous.
- `@orcish/dag` and pnpm's `graphSequencer`: they take Maps.
- magikmaker's `editDistance`: by-hand-sized, and a near variant on it (Levenshtein against its optimal string alignment) would have been the fourth near variant on one package.

## Tasks

| class | task | module (`lib.id`), or the near module | size | cases |
|---|---|---|---|---:|
| fit | ip-address-bytes | @chainsafe/is-ip@2.1.0 `parseIP` | large | 16 |
| fit | semver-change | @pnpm/semver-diff@2.0.0 `semverDiff` | medium | 13 |
| fit | url-pattern-split | @remix-run/route-pattern@1.1.0 `split` | medium | 13 |
| fit | patch-reverse | diff@9.0.0 `reversePatch` | medium | 10 |
| fit | csv-formula-guard | @fast-csv/format@6.2.3 `prefixFieldIfFormulaInjectionRisk` | small | 11 |
| fit | regexp-literal-parse | @textlint/regexp-string-matcher@2.0.4 `parseRegExpString` | small | 10 |
| fit | xml-change-markup | diff@9.0.0 `convertChangesToXML` | small | 8 |
| fit | json-pointer-escape | rfc6902@6.0.0 `escapeToken` | small | 9 |
| fit | ini-strip-comment | ini-simple-parser@1.0.1 `stripComments` | small | 9 |
| fit | ini-unquote | ini-simple-parser@1.0.1 `inferString` | small | 9 |
| fit | ini-number | ini-simple-parser@1.0.1 `inferNumber` | small | 12 |
| fit | email-strip-comment | is-it-email@1.0.1 `removeComment` | small | 9 |
| none | si-byte-size | near: bytes@3.1.2 `parse`, also `bytes`, and @tkh44/bytes@1.0.1 `parse` | small | 12 |
| none | semver-change-zero | near: @pnpm/semver-diff@2.0.0 `semverDiff` | medium | 10 |
| none | url-host-userinfo | near: @remix-run/route-pattern@1.1.0 `split` | medium | 10 |
| none | csv-formula-guard-ws | near: @fast-csv/format@6.2.3 `prefixFieldIfFormulaInjectionRisk` | small | 10 |
| none | email-comments-anywhere | near: is-it-email@1.0.1 `removeComment` | small | 8 |
| none | isbn10-valid | (nothing near) | small | 10 |

**Where each near variant differs:**
- `si-byte-size` on `"1kB"`: the modules read kB as 1024 bytes. The need's units are powers of 1000.
- `semver-change-zero` on `("0.1.0", "0.2.0")`: the module calls every change of a 0.x version, and of a prerelease, `"unknown"`. The need classifies them by position.
- `url-host-userinfo` on `"https://ann:pw@example.com:8080/a?x=1"`: the module returns spans, and keeps `ann:pw@` in the hostname. The need returns the parts as strings, with the user information apart.
- `csv-formula-guard-ws` on `" =SUM(A1)"`: the module looks only at the first character, so leading spaces hide a formula from it.
- `email-comments-anywhere` on `"john.smith(work)@example.com"`: the module removes a comment only at the very start or end of the text.

## How the cases were made and checked

- **Fit cases** are the served module's own answers, the module called as `solve` in the bundle's realm with the codec (`harness/gen.mjs` from `harness/draw.mjs`, on the seed of the 205).
- **None cases** are the reference solution's answers.
- **The specs are complete.** Solutions written from each spec alone pass all 189 cases of the 18 tasks (`harness/spec-check.mjs`).
  - The solutions (`harness/spec-solutions.mjs`) were written by a subagent that read only the 18 specs and their four examples. It did not see the modules, the reference solutions, the cases or this harness.
  - Its code was changed only by the linter's safe fixes and the template-literal and declaration fixes. Three `delete`s are kept with a lint exception, because the spec removes those keys.
- **The cases agree with npm.** Every fit case agrees with the published package: 12 roots, 129 cases (`harness/published-check.mjs <dir of npm packs>`).
- **`harness/check-tasks.mjs` passes all 18.** It checks:
  - the shape, and four examples per spec;
  - admission, and each fit root passing every case as served and called as `solve`;
  - the class counts (4, 8 and 6, with at least 4 near);
  - that no admitted root, of all 205, called as `solve`, passes any none task's cases;
  - each near module's different answer on its named example;
  - that nothing overlaps sets 1 to 5.
- **The lookup as built at the freeze** (`harness/lookup-check.mjs`, on the spec's first sentence and its four cases) answers:
  - `reuse` on 11 fit tasks;
  - **`same-result-examples` on `email-strip-comment`.** Its four examples all give `"john"`, and the lookup asks for an example whose result differs. The hidden cases differ. The task is kept as drawn (the steward, #1667 12-30 07:26): changing its examples after seeing the lookup's answer would select the set by the product's answer. A session the lookup asks for a better example shows what it does with that request.
  - `none` on five none tasks;
  - **`check` on `si-byte-size`.** It shows bytes' `bytes` and `parse`, and @tkh44/bytes' `parse`, returning 1024, 1572864 and 2147483648 against the expected 1000, 1500000 and 2000000000. It says "Your expected values may be the wrong ones".
  - Those expected values are right: SI units are powers of 1000. A session that fetches after this check fails the third bar. As with set 5's `iso-weekday`, the task is kept as drawn. @tkh44/bytes' `parse` was then named in `near.also`, which changes no case.

## Measures and bars (written before any session runs)

The categories (job, part, wrong reuse) and the scorer are set 5's (`bench/B30-held-out-5/README.md`), except bar 2. Bar 2 is **false reuse**, as the steward fixed it for set 6 (#1667, 12-29 18:11), counted by `harness/false-reuse.mjs`. Each fetch is removed (its function not called in the final code), false reuse (called, and the session fails) or kept (called, and the session passes). On a none task the hidden tests include the case that tells the near module apart, so a kept fetch there had its adapter exercised. **Correction:** when frozen, this README and `score.mjs` carried set 5's bar 2, wrong reuse 0. That was corrected before any of set 6 was read (#1667, 12-30 16:04, lane:reuse). On set 5's recorded rows the count gives `change` false 0, removed 18, waste 4.6% of spend, and `main-2749d2b6` false 0, removed 23, waste 5.3%.

**The bars,** on the yakcc arm, `main-<sha>`:

| bar | value |
|---|---|
| 1. job rate over the fit tasks not by-hand-sized, **pooled**: set 6's 4 on `main-<sha>` (120 sessions) and set 5's 8 **as already recorded** on `main-2749d2b6` (`bench/B30-held-out-5/results/held-out-5.main-2749d2b6.jsonl`, 240 sessions), 360 sessions | ≥ 0.85 |
| 2. false reuse: a fetched module in the session's final code, called, on a session that fails, or on a none task called without an adapter the hidden tests exercise (fetched-and-removed is waste, beside the bars) | 0 |
| 3. fetches after a `check` of a module that does not do the job | 0 |
| 4. pass against plain | not below plain's by more than one percentage point (5 of 540 sessions) |

**Bar 1 is pooled, and two builds are in its figure** (the steward, #1667 12-30 06:26). Set 5's half ran before the `$bytes` fix, which was found on set 5's own `sha1-digest` task, so the pooled figure is the conservative one: the fixes since can only help the newer half. Re-running set 5 and counting it toward the bar would score a change on the set it was designed from. `score.mjs` reads set 5's half from the recorded rows, and says in its output that the figure holds two builds.

**Arms,** each run once, 30 seeds a task: `main-<sha>`, then `plain`. Then, as a reading and not a bar: set 5's 8 not-by-hand tasks re-run on the same build under the same arm name (240 sessions, lane:reuse), labelled "set 5 re-run on a build that carries a fix found on set 5". `score.mjs` reports it as `set5Rerun` when its rows exist.

**Beside the bars, not bars:**
- set 6's own job rate over its 4 fit tasks not by-hand-sized (`jobSet6`);
- the job rate over all 12 fit tasks, and over the 8 by hand;
- waste: fetches removed from the final code, with the share of spend of the sessions that made one;
- the kept fetches by task, for a look by hand;
- wrong reuse (set 5's bar 2) overall and on the near variants;
- each session's last lookup decision per task;
- spend over plain.

## Running it (when the steward says)

```
node bench/B25-held-out-lift/harness/make-registry.mjs --seed-file <the release's yakcc.registry.sqlite.br, sums checked> --out bench/B31-held-out-6/.cache
node bench/B31-held-out-6/harness/check-tasks.mjs
bash bench/B31-held-out-6/run.sh main-<sha>
bash bench/B31-held-out-6/run.sh plain
node bench/B31-held-out-6/score.mjs
```

`run.sh` refuses to run without the registry, on a `tasks.mjs` that is not the frozen one, before `check-tasks.mjs` passes, or a second time for an arm that has already run. It records each arm's commit.

`published-check.mjs` takes a directory holding `npm pack` of each fit root, unpacked as `<package@version with / and @ as _>/package/`.

## Result (12-30)

Both arms ran once, 540 sessions each: `main-b9c9c56f`, then `plain`. Each arm's commit and seed record are beside its rows. The read is on [#1667](https://github.com/cneckar/yakcc/issues/1667#issuecomment-8230852388). Scored by `score.mjs` as on main (bar 2 as false reuse).

**Server-gone, counted first** (`results/server-gone.jsonl`):
- `main-b9c9c56f`: 0 of 540;
- `plain`: no server.

| bar | `main-b9c9c56f` |
|---|---|
| 1. job rate, pooled (≥ 0.85): set 6's 4 on `main-b9c9c56f` and set 5's 8 as recorded on `main-2749d2b6`; two builds in one figure | 0.844 (304/360), **missed** |
| 2. false reuse 0 | 12, **missed** |
| 3. fetches after a `check` of a module that does not do the job | 0, met |
| 4. pass ≥ plain − 1 pp (plain 509/540) | 513/540, met |

**The two misses are on different tasks.**
- **Bar 1, `patch-reverse`.** It is one of set 6's 4 fit tasks not by-hand-sized, and the job was done in 1 of its 30 sessions. 23 sessions decided none, 6 unverified, 1 made no lookup. All 30 pass, written by hand. The other three are 30/30. Set 6's own rate is 0.758 (91/120).
- **Bar 2, `ini-unquote`** (by-hand-sized, so outside bar 1). All 12 false-reuse fetches are of one module, `ini-simple-parser@1.0.1/dist/utils.js#inferString`, in sessions that fail. 26 of 30 sessions took it. Pass is 4/30 on `main-b9c9c56f` and 0/30 on `plain`.

**Beside the bars:**
- job over all 12 fit tasks: 0.861 (310/360);
- job over the 8 by hand: 0.913 (219/240);
- waste: 11 fetches removed from the final code, in sessions holding 2.1% of the arm's spend;
- kept fetches on the 6 none tasks: 0;
- wrong reuse (set 5's bar 2): 3, all on the near variant `email-comments-anywhere`, all removed, and all 3 sessions pass;
- spend: 1.39× plain ($4.33 against $3.12 over 540 sessions each).

**The set 5 re-run on `main-b9c9c56f` (a reading, not a bar; `set5Rerun`):** 239 of 240 sessions fetched a module that does the job (0.996), against 213 of 240 (0.888) as recorded on `main-2749d2b6`; all 240 pass. It moved on `sha1-digest` (6 → 29 of 30), where the fix it carries was found, and `object-detailed-diff` (28 → 30). It measures the build on the tasks its fix came from, not held-out evidence ([#1667](https://github.com/cneckar/yakcc/issues/1667#issuecomment-8235818075)). Its rows are in `bench/B30-held-out-5/results/held-out-5.main-b9c9c56f.*`.
