# B39: held-out set 8 (#2347; 0.9.0's gate 2)

Set 8 is the reading for 0.9.0's gate 2: unprompted reuse at or above 0.85 on a fresh set, with bars 2 to 4 as on set 7. lane:reuse stated the bar on cneckar/yakcc#2347 (01-02 03:46, kept at 03:55) before the draw. The set was drawn on the refilled pack of 329 roots (cneckar/yakcc#2974) by set 7's written order and rule page, by lane:c. Each task's text was written by a fresh subagent that saw only its root's published package and the rule page.

**No session has run on it, and none runs until the steward says so.** lane:reuse did not draw, write or read set 8's tasks before the freeze.

**Frozen:** `tasks.mjs` sha256 `c14f923b3df286a1b2b760173375ae44cc50cb17a0fee68607563ef47116ca69`. It was written and checked on main `82ecc80e` (`frozen.commit`), on the registry a fresh install makes from `starter-pack-2027-01-02-6f71eb6ec924` (`frozen.pin`, the 329's seed, published by `starter-seed` from the refill's merge commit 6f71eb6e), its asset checked against the release's `SHA256SUMS`. That pin goes to main in its own pull request; `init` checks the asset's sha256s against `packages/cli/src/seed-asset.ts`, so the registry was made with that pin in place. `run.sh` refuses to run when `tasks.mjs` has another hash.
- **Where it runs:** on main, at a commit named before the run, with the registry made from the pin's `starter-seed` release, its asset checked against the release's `SHA256SUMS`.
- **Before any session runs,** `harness/check-tasks.mjs` must pass on that registry. `run.sh` runs it.
- If a case differs on that registry, the set is not changed to suit it. The difference is reported to the steward.

**Who drew it, and what they had read:** lane:c drew it, ran the checks, and wrote this README. lane:reuse checks the README.
- **Had read before the draw:**
  - set 7's README, rows and lane:reuse's reading of its 38 misses (#2347 01-02 03:46 and 03:55);
  - sets 1 to 7's task lists and modules, needed for the skips;
  - the drawn candidates' emitted closures, read during the refill to admit them, and again to judge each candidate's size.
- **The writers:** 16 fresh subagents, one per task. Each was given its drawn root's package (the tarball the refill fetched by its pinned integrity, unpacked into a folder of its own), the rule page (`harness/drawing-rule.md`, set 7's, with its heading saying set 8) and a scratch folder. They were told to read nothing else. That is by instruction, not by a sandbox: they ran on lane:c's machine.
- **The text** is the writers'. lane:c changes it only where a check fails, and names each change below.
- **The record:** each writer's brief (`harness/written/prompt-<n>.txt`) and the file it wrote (`harness/written/task-<n>.txt`, renamed from `.js` so the linter leaves it as written) are kept as they were. `harness/make-tasks.mjs` builds `tasks.mjs` from them, and Biome formats it.

## How the set was drawn

The rule (lane:reuse, #2347 01-02 03:46, as set 7's written order):
- **Candidates:** the roots of the pack at the draw, 329 on `6f71eb6e`, not used by sets 1 to 7.
- **At most two roots per package.**
- **Size class:** can the task be written correctly in about 15 lines (AGENTS.md's routing rule). `small` is by-hand-sized; `medium` and `large` are not. lane:c judged each candidate by reading its root's emitted closure.
- **A glue task if the pack offers one**, none chosen for the glue rule's sake. None did: every fit root, called as `solve` itself, returns each case's answer.
- **Nothing reused:** a root whose job an earlier set (B25 to B33) did is skipped. That is checked against task ids and against modules.

**The draw, on the 329 roots:** the 77 roots the refill added (#253 to #329) hold every unused not-by-hand root; of the 252 before them, every not-by-hand root is a job of sets 1 to 7 or shares a package with one.
- **6 fit tasks not by-hand-sized,** from five packages, in the refill's order:
  - `iban-ts` `toBBAN`;
  - `@accountable/jsvat` `checkVAT`;
  - `@handijitcom/tr` `formatMoney` and `formatPhoneInput`;
  - `phone` `phone`;
  - `@reallyuseful/phonenumber` `valid`.
- **4 fit tasks by hand:** the first unused by-hand-sized roots in `admitted.json` order, from distinct packages outside those five:
  - `ip-address` `escapeHtml`;
  - `cron-schedule` `getUtcTime`;
  - `@hiseven/demo` `wordCount`;
  - `js-ini-parser` `addSection`.
- **Skipped on the way, with the reason:**
  - `@magikmaker/email-validator` `stripPlusTag`: set 5's `gmail-only-key` already drops a `+tag`;
  - `react-native-uuid` `stringToBytes`, `v1ToV6Bytes`, `v1ToV6`, `unparse`: jobs of sets 4 and 7 (`uuid-v1-to-v6`, `utf8-encode-string-strict`, `format-bytes-as-uuid-string`);
  - `compare-versions` `validate`, `@suchipi/femver` `isValid` and `parse`: set 3's `semver-strict` and set 7's `parse-semantic-version`;
  - `ip-address` `spanAllZeroes` and the other `v6/helpers.js` roots after `escapeHtml`: one root a by-hand package.
  - Among the refill's roots: `iban-ts` `electronicFormat` and `printFormat`, `@kinu01/validate-iban` `normalize` and `format`, and `@handijitcom/tr` `addVat`, `compareTr`, `foldTurkish`, `formatIban`, `formatLira`, `normalizePhone`, `formatPhone`, `isLicensePlate`, `isTckn`, `isVkn` are by-hand-sized (their own functions are within about 15 lines); `isIban` is set 1's `iban-valid`.
- **6 none tasks, every one a near variant:** one on each not-by-hand package, near its first drawn root (`toBBAN`, `checkVAT`, `formatMoney`, `phone`, `valid`), and one on the first by-hand package (`escapeHtml`).

**The rule page** (`harness/drawing-rule.md`) is set 7's, unchanged but for its heading.

**Tagged values.** Arguments and answers are B12's tagged values: bytes as `{ "$bytes": [...] }`, a BigInt as `{ "$bigint": "..." }`, `undefined` as `{ "$type": "undefined" }`.

## Tasks

| class | task | module (`lib.id`), or the near module | size | cases |
|---|---|---|---|---:|
| fit | split-iban-into-national-account-blocks | iban-ts@1.0.1 `toBBAN` | medium | 16 |
| fit | eu-vat-number-check | @accountable/jsvat@1.3.4 `checkVAT` | medium | 16 |
| fit | format-money-turkish-notation | @handijitcom/tr@1.3.0 `formatMoney` | medium | 16 |
| fit | mask-turkish-phone-while-typing | @handijitcom/tr@1.3.0 `formatPhoneInput` | medium | 16 |
| fit | normalize-mobile-number-e164 | phone@3.1.75 `phone` | medium | 16 |
| fit | nanp-phone-number-validity | @reallyuseful/phonenumber@2.0.0 `valid` | medium | 16 |
| fit | escape-text-for-html | ip-address@10.7.7 `escapeHtml` | small | 13 |
| fit | utc-date-fields-to-epoch-ms | cron-schedule@8.0.1 `getUtcTime` | small | 15 |
| fit | count-words-latin-and-cjk | @hiseven/demo@0.1.2 `wordCount` | small | 14 |
| fit | append-empty-ini-section | js-ini-parser@1.6.1 `addSection` | small | 12 |
| none | verified-iban-to-national-account-blocks | near: iban-ts@1.0.1 `toBBAN` | medium | 16 |
| none | normalize-belgian-vat-number | near: @accountable/jsvat@1.3.4 `checkVAT` | small | 15 |
| none | format-kurus-as-tl-suffix | near: @handijitcom/tr@1.3.0 `formatMoney` | small | 14 |
| none | us-phone-e164-with-extension | near: phone@3.1.75 `phone` | medium | 16 |
| none | strict-nanp-phone-field-check | near: @reallyuseful/phonenumber@2.0.0 `valid` | medium | 16 |
| none | html-escape-keep-existing-entities | near: ip-address@10.7.7 `escapeHtml` | small | 16 |

**Where each near variant differs** (the writer's words):
- `verified-iban-to-national-account-blocks`, near `toBBAN`: For "DE89370400440532013001" (correct structure, wrong check digits) it returns "37040044 0532013001" instead of null; it also returns a block string for other countries such as "FR1420041010050500013M02606" ("20041 01005 0500013M026 06") instead of null, returns undefined rather than null for a bad structure, and throws on "".
- `normalize-belgian-vat-number`, near `checkVAT`: solve("0411.905.847"), a Belgian number written without the BE prefix: the module does not return "BE0411905847" but a result object { value: "0411905847", isValid: false, isValidFormat: false, isSupportedCountry: true, country: Brazil }, since it needs the country prefix and reads a bare number as Brazilian; it also never returns a string or null, only that object.
- `format-kurus-as-tl-suffix`, near `formatMoney`: for 125050 it returns "₺1.250,50" (the ₺ sign in front, no " TL" after), and for -125000 it returns "−₺1.250,00" with the typographic minus U+2212 instead of "-1.250,00 TL".
- `us-phone-e164-with-extension`, near `phone`: for "817-569-8900 ext. 12" it strips every non-digit, gets 13 digits and returns an invalid result (isValid false, phoneNumber null) instead of "+18175698900;ext=12"; it also returns a result object rather than a string, accepts non-North-American numbers such as "+44 7911 123456", and rejects unlisted area codes such as (555).
- `strict-nanp-phone-field-check`, near `valid`: On "tel:206-867-1234" (and "206_867_1234", "206+867+1234") it strips every non-digit and returns true; the job rejects any character other than digits, spaces, hyphens, dots, parentheses and a single leading "+", so the answer is false.
- `html-escape-keep-existing-entities`, near `escapeHtml`: On "Tom &amp; Jerry <b>" it returns "Tom &amp;amp; Jerry &lt;b&gt;" (it escapes the & of every existing entity, e.g. "&#169;" becomes "&amp;#169;") instead of keeping "&amp;" unchanged.

## How the cases were made and checked

- **Fit cases** are the root's own answers: the writer ran the published package's function with node.
- **None cases** are the writer's reference solution's answers.
- **The specs are complete.** A fresh subagent given only the 16 specs and their four examples, one file, wrote 16 solutions (`harness/spec-solutions.mjs`). They pass all 243 cases (`harness/spec-check.mjs`).
- **The cases agree with npm** (`harness/published-check.mjs`): all 10 fit roots, 150 cases, each called through its task's reference glue in this realm.
- **`harness/check-tasks.mjs` passes** on that registry: "16 tasks (10 fit: 6 not by-hand-sized, 4 by hand; 6 none, 6 near; 329 roots run on each none task)". Every fit case is its root's answer on the registry, and no admitted root does a none task.
- **The lookup as built at the freeze** (`harness/lookup-check.mjs`, main 82ecc80e, on the spec's first sentence and its four cases) answers `reuse` of the drawn root on 9 fit tasks and `ambiguous` on `escape-text-for-html`, and `none` on all 6 none tasks. The answers are recorded, not required, except that a none task must not answer `reuse`. The tasks are kept as drawn. With the search model not cached, every lookup answers `embedder_unavailable` and searches nothing; the check fails on such an answer, rather than recording it as a decision.

**Changes to the writers' text:** none.

## Measures and bars (written before any session runs)

The categories (job, part, wrong reuse) and the scorer are set 7's, with set 8's bar 1.

**The bars,** on each yakcc arm, 30 seeds a task:

| bar | value |
|---|---|
| 1. job rate over set 8's own 6 fit tasks not by-hand-sized, no pooling, on main at a commit named before the run | ≥ 0.85 |
| 2. false reuse: a module called in a failing session's final code that is not the task's own module (fit task), or any module so called on a none task | 0 |
| 3. fetches after a `check` of a module that does not do the job | 0 |
| 4. pass against plain | not below plain's by more than one percentage point |

**One run per arm** (main, then plain). If it misses, it is reported as a miss, and the next reading needs a set 9 frozen the same way (#2347 01-02 03:46).

**Bar 2** is counted by `harness/false-reuse.mjs`, as on set 7. Each fetch is one of four:
- **removed:** its function is not called in the final code;
- **kept:** called, and the session passes;
- **adapter failure:** called, the session fails, and it is the task's own module (fit task);
- **false reuse:** called, the session fails, and it is not the task's own module, or the task is a none task.

Adapter failures are reported on their own line beside the bars, with the hidden cases each session fails. They are not a bar.

**Beside the bars, not bars:**
- adapter failures;
- the job rate over all 10 fit tasks, and over the 4 by hand;
- waste: fetches removed from the final code, with the share of spend of the sessions that made one;
- the kept fetches by task;
- wrong reuse (set 5's bar 2) overall and on the near variants;
- each session's last lookup decision per task;
- spend over plain.

## Running it (when the steward says)

```
node bench/B25-held-out-lift/harness/make-registry.mjs --seed-file <the release's yakcc.registry.sqlite.br, sums checked> --out bench/B39-held-out-8/.cache
node bench/B39-held-out-8/harness/check-tasks.mjs
bash bench/B39-held-out-8/run.sh main-<sha>
bash bench/B39-held-out-8/run.sh plain
node bench/B39-held-out-8/score.mjs
```

`run.sh` refuses to run without the registry, on a `tasks.mjs` that is not the frozen one, before `check-tasks.mjs` passes, or a second time for an arm that has already run. It records each arm's commit.

`published-check.mjs` takes a directory holding `npm pack` of each fit root, unpacked as `<package@version with / and @ as _>/package/`.
