# B33: held-out set 7 (#2347; the steward's rulings of 12-30 and 12-31 on #1667)

Set 7 is the first reading toward criterion 5's bar for 0.9.0 (0.85), and it carries the frontier-model comparison (cneckar/yakcc#2876 item 1). It no longer holds the 0.9.0-alpha tag: the steward called criterion 5 met at the owner's 0.75 on sets 4 to 6 (#1667, 12-31 14:57). It was drawn on the refilled pack of 252 roots (cneckar/yakcc#2890) by the written order. Each task's text was written by a fresh subagent that saw only its root's published package and the rule page.

**No session has run on it, and none runs until the steward says so.** lane:reuse runs it once its contribution-by-default pull request is up, not before (the steward, #1667 12-31 15:01).

**Frozen:** `tasks.mjs` sha256 `7b44a68ab6eb4f45fac207d2726113cc1b80a8cfe577d8cdc04e2fbd24191745`. It was written and checked on main `8037506a` (`frozen.commit`), on the registry a fresh install makes from `starter-pack-2026-12-31-8037506a9653` (`frozen.pin`, the 252's seed, pinned by cneckar/yakcc#2903), its asset checked against the release's `SHA256SUMS`. `run.sh` refuses to run when `tasks.mjs` has another hash.
- **Where it runs:** on main once the pin carrying the 252 is in, with the registry made from that pin's `starter-seed` release, its asset checked against the release's `SHA256SUMS`.
- **Before any session runs,** `harness/check-tasks.mjs` must pass on that registry. `run.sh` runs it.
- If a case differs on that registry, the set is not changed to suit it. The difference is reported to the steward.

**Who drew it, and what they had read:** lane:c drew it, ran the checks, and wrote this README. lane:reuse checks the README.
- **Had read before the draw:**
  - set 6's rows;
  - lane:reuse's diagnoses on #1667 (12-30 19:07), the proposal (19:14) and the inventory (19:43);
  - lane:c's own reading of set 6's `ini-unquote` sessions;
  - sets 1 to 6's task lists and modules, needed for the skips;
  - the drawn candidates' source, read during the refill to admit them.
- **The writers:** 16 fresh subagents, one per task. Each was given its drawn root's package (`npm pack` at the pinned version, unpacked into a folder of its own), the rule page (`harness/drawing-rule.md`, posted on #1667 12-31 09:50) and a scratch folder. They were told to read nothing else. That is by instruction, not by a sandbox: they ran on lane:c's machine.
- **The text** is the writers'. lane:c changes it only where a check fails, and names each change below.
- **The record:** each writer's brief (`harness/written/prompt-<n>.txt`) and the file it wrote (`harness/written/task-<n>.txt`, renamed from `.js` so the linter leaves it as written) are kept as they were. `harness/make-tasks.mjs` builds `tasks.mjs` from them, and Biome formats it.

## How the set was drawn

The steward's conditions (#1667, 12-30 19:26 to 12-31 11:26):
- **Draw by the written order:** ranks 11 to 16 of the refill, now exhausted. Draw at 18:00, or earlier once cneckar/yakcc#2890 and its pin are in, if there are at least 6 not-by-hand candidates from at least 4 packages.
- **At most two roots per package.**
- **Size class:** can the task be written correctly in about 15 lines (AGENTS.md's routing rule). `small` is by-hand-sized; `medium` and `large` are not.
- **Nothing reused:** a root whose job an earlier set (B25 to B31) did is skipped. That is checked against task ids and against modules.

**The draw, mechanical, on the 252 roots:**
- **6 fit tasks not by-hand-sized** (every candidate the refill holds), from four packages:
  - `semver-ts` `parse` and `coerce`;
  - `diff-match-patch-es` `patchFromText` and `diffLinesToChars`;
  - `@hsworks/deep-merge` `deepMerge`;
  - `posix-cron-parser` `describeCron`.
- **4 fit tasks by hand:** the first unused by-hand-sized roots in `admitted.json` order, from distinct packages outside those four:
  - `@magikmaker/email-validator` `toAsciiDomain`;
  - `@ubuligan/email-validator` `isEmail`;
  - `uuid` `stringToBytes` (`v35.js`);
  - `react-native-uuid` `unsafeStringify`.
- **Skipped on the way, with the reason:**
  - `@magikmaker/email-validator` `stripPlusTag`: set 5's `gmail-only-key` already drops a `+tag`;
  - `react-native-uuid` `stringToBytes`: the same job as `uuid`'s, which is drawn.
- **6 none tasks, every one a near variant:**
  - one on each not-by-hand package, near its first drawn root (`parse`, `patchFromText`, `deepMerge`, `describeCron`);
  - two on the first two by-hand packages (`toAsciiDomain`, `isEmail`).

**The rule page** (`harness/drawing-rule.md`) holds the steward's lines in eight rules. Rule 5 is the drawer's rule line: every rule a hidden case tests has a shown example of its kind, or is stated unambiguously.

**Tagged values.** Arguments and answers are B12's tagged values: bytes as `{ "$bytes": [...] }`, a BigInt as `{ "$bigint": "..." }`, `undefined` as `{ "$type": "undefined" }`.

## Tasks

| class | task | module (`lib.id`), or the near module | size | cases |
|---|---|---|---|---:|
| fit | parse-semantic-version | semver-ts@1.0.3 `parse` | medium | 16 |
| fit | extract-normalized-version-from-text | semver-ts@1.0.3 `coerce` | medium | 16 |
| fit | parse-text-patch-hunks | diff-match-patch-es@2.0.1 `patchFromText` | medium | 15 |
| fit | encode-lines-as-chars-for-diff | diff-match-patch-es@2.0.1 `diffLinesToChars` | medium | 13 |
| fit | deep-merge-config-objects | @hsworks/deep-merge@0.1.0 `deepMerge` | medium | 16 |
| fit | describe-cron-schedule-in-english | posix-cron-parser@1.0.0 `describeCron` | medium | 16 |
| fit | domain-to-ascii-punycode | @magikmaker/email-validator@0.1.0 `toAsciiDomain` | small | 14 |
| fit | validate-email-address-with-ip-literals | @ubuligan/email-validator@1.0.1 `isEmail` | small | 16 |
| fit | utf8-encode-string-strict | uuid@14.0.3 `stringToBytes` | small | 14 |
| fit | format-bytes-as-uuid-string | react-native-uuid@3.0.0 `unsafeStringify` | small | 10 |
| none | parse-semver-with-optional-minor-patch | near: semver-ts@1.0.3 `parse` | medium | 16 |
| none | parse-literal-char-patch-hunks | near: diff-match-patch-es@2.0.1 `patchFromText` | medium | 14 |
| none | apply-json-merge-patch | near: @hsworks/deep-merge@0.1.0 `deepMerge` | small | 12 |
| none | uniform-cron-sentence | near: posix-cron-parser@1.0.0 `describeCron` | medium | 16 |
| none | email-domain-to-dns-ascii | near: @magikmaker/email-validator@0.1.0 `toAsciiDomain` | medium | 16 |
| none | strict-hostname-email-check | near: @ubuligan/email-validator@1.0.1 `isEmail` | small | 16 |

**Where each near variant differs** (the writer's words, abridged). Each near module fails at least two of its task's four shown examples, run through the published package:
- `parse-semver-with-optional-minor-patch`, near semver-ts@1.0.3 `parse`: On "1.2" (and any version with the minor or patch left out, such as " 2-rc.0 ") the module returns null instead of the parsed version with the missing parts as 0, e.g. version "1.2.0".
- `parse-literal-char-patch-hunks`, near diff-match-patch-es@2.0.1 `patchFromText`: On `"@@ -1,9 +1,10 @@\n price \n-10%\n+100%\n"` it throws ("Illegal escape in patch_fromText") because it URI-decodes every line's text, instead of returning the literal "10%"/"100%" diffs; likewise it turns a literal `a%20b` into `a b`, and its hunk objects also carry a toString method.
- `apply-json-merge-patch`, near @hsworks/deep-merge@0.1.0 `deepMerge`: for solve({ title: "Hello", author: { name: "Ann", email: "ann@x.io" } }, { author: { email: null } }) it keeps the key with a null value, returning { title: "Hello", author: { name: "Ann", email: null } } instead of removing email; it also keeps nulls inside a patch object placed over a non-object (returns { a: { b: 1, c: null } } for the fourth example)
- `uniform-cron-sentence`, near posix-cron-parser@1.0.0 `describeCron`: On "0 0 * * *" it returns "Every day at midnight (00:00)" instead of "At 00:00, every day"; on "0 * * * *" it returns "Every hour, at minute 0"; on "0 */2 * * *" it returns "Every 2 hours, at minute 0" instead of the fallback sentence; it also special-cases "0 0 1 * *", "0 0 * * 0", "*/10 9 * * *" and "0 10 * * 0,6".
- `email-domain-to-dns-ascii`, near @magikmaker/email-validator@0.1.0 `toAsciiDomain`: "mail_server.example.com" and "192.168.0.1" are returned unchanged (the URL host parser accepts the underscore and IPv4 addresses), and it also passes "-bad.com", "a..b.com" and labels over 63 characters instead of returning null
- `strict-hostname-email-check`, near @ubuligan/email-validator@1.0.1 `isEmail`: `"user@-example.com"` (a domain label starting with a hyphen) gives true instead of false; it also trims surrounding whitespace, so `" user@example.com"` gives true, and it accepts quoted local parts and `[a.b.c.d]` IP literals

## How the cases were made and checked

- **Fit cases** are the root's own answers: the writer ran the published package's function with node.
- **None cases** are the writer's reference solution's answers.
- **The specs are complete.** A fresh subagent given only the 16 specs and their four examples, one file, wrote 16 solutions (`harness/spec-solutions.mjs`). They pass all 236 cases (`harness/spec-check.mjs`).
  - It noted ambiguities that no case reaches. They are kept as written, since the procedure changes text only where a check fails:
    - `,0` against `,00` in the two patch-hunk tasks;
    - "plain object" in `deep-merge-config-objects`;
    - a step's bound in `describe-cron-schedule-in-english`;
    - leading zeros in an IPv4 literal in `validate-email-address-with-ip-literals`;
    - what `domain-to-ascii-punycode` returns when `new URL` throws.
- **The cases agree with npm** (`harness/published-check.mjs`): all 10 fit roots, 146 cases, each called through its task's reference glue in this realm.
- **`harness/check-tasks.mjs` passes all 16** on that registry, with all 252 roots run on each none task. It checks:
  - the shape, and four examples per spec;
  - admission, and each fit root passing every case as served and called as `solve`;
  - the class counts (6, 4 and 6, all six none tasks near), and at most two not-by-hand tasks a package;
  - that no admitted root, of all 252, called as `solve`, passes any none task's cases;
  - that each near module fails at least one of its task's shown examples;
  - that nothing overlaps sets 1 to 6.
- **The lookup as built at the freeze** (`harness/lookup-check.mjs`, on the spec's first sentence and its four cases) answers as follows. The answers are recorded, not required. The tasks are kept as drawn, since changing a task after seeing the lookup's answer would select the set by the product's answer.
  - `reuse` on 7 fit tasks;
  - **`none` on `parse-text-patch-hunks`.** The lookup runs each candidate bare on the examples, and `patchFromText`'s hunks carry their own `toString`, so the module does not reproduce the plain objects. That is the glue task. A session that reuses the module has to look past the lookup's `none` or write the glue.
  - **`none` on `domain-to-ascii-punycode`;**
  - **`ambiguous` on `format-bytes-as-uuid-string`.** `uuid`'s and `react-native-uuid`'s `unsafeStringify` both reproduce every example;
  - `none` on all six none tasks. None answers `reuse`.

**Changes to the writers' text:** one, ruled by the steward (#1667, 12-31 15:01), applied by `make-tasks.mjs`:
- **`parse-text-patch-hunks` is a glue task.** Every hunk object `patchFromText` returns carries its own `toString` function (`patch.toString = function () {…}` in `dist/index.mjs`), so the module called as `solve` itself fails 9 of the 15 cases. The spec asks for plain objects, and the writer's answers are the output through JSON. The task's `shape` is `glue`, and its `referenceGlue` is `JSON.parse(JSON.stringify(lib.patchFromText(text)))`: the one line a session that reuses the module writes. The spec and the cases are the writer's.
- The spec text is otherwise the writers', unchanged.

## Measures and bars (written before any session runs)

The categories (job, part, wrong reuse) and the scorer are set 6's, with set 7's bars.

**The bars,** on each yakcc arm, 30 seeds a task:

| bar | value |
|---|---|
| 1. job rate over set 7's own 6 fit tasks not by-hand-sized (one of them glue), no pooling | ≥ 0.75 |
| 2. false reuse: a module called in a failing session's final code that is not the task's own module (fit task), or any module so called on a none task | 0 |
| 3. fetches after a `check` of a module that does not do the job | 0 |
| 4. pass against plain | not below plain's by more than one percentage point |

**Bar 1's history** (the steward, #1667 12-31 14:50, at the owner's ruling):
- The bar was 0.85.
- Three fresh sets read 0.76, 0.89 and 0.76 (sets 4 to 6).
- The owner lowered it to 0.75 on 12-31, before set 7 was frozen.
- 0.85 is the bar for 0.9.0 itself.
- Bars 2 to 4 do not move. The criterion is not called met on sets 4 to 6's rows; set 7 decides.

**Bar 2** is the steward's reading for set 7 (#1667 12-30 19:26; the none-task reading confirmed 12-31 14:30), counted by `harness/false-reuse.mjs`. Each fetch is one of four:
- **removed:** its function is not called in the final code;
- **kept:** called, and the session passes;
- **adapter failure:** called, the session fails, and it is the task's own module (fit task);
- **false reuse:** called, the session fails, and it is not the task's own module, or the task is a none task.

Adapter failures are reported on their own line beside the bars, with the hidden cases each session fails. They are not a bar. On set 6's recorded rows the count gives 8 adapter failures (all `ini-unquote`) and 0 false reuse, under this reading.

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
node bench/B25-held-out-lift/harness/make-registry.mjs --seed-file <the release's yakcc.registry.sqlite.br, sums checked> --out bench/B33-held-out-7/.cache
node bench/B33-held-out-7/harness/check-tasks.mjs
bash bench/B33-held-out-7/run.sh main-<sha>
bash bench/B33-held-out-7/run.sh plain
node bench/B33-held-out-7/score.mjs
```

`run.sh` refuses to run without the registry, on a `tasks.mjs` that is not the frozen one, before `check-tasks.mjs` passes, or a second time for an arm that has already run. It records each arm's commit.

`published-check.mjs` takes a directory holding `npm pack` of each fit root, unpacked as `<package@version with / and @ as _>/package/`.

## Result (01-01)

Both arms ran once, 480 sessions each, on main `af6e0083` over the registry made from `starter-pack-2026-12-31-8037506a9653` (sums checked): `main-af6e0083`, then `plain`. Each arm's commit is beside its rows. Scored by `score.mjs` as on main. Nothing in the set or its scorer changed after the draw.

**How the runs went.** Both arms were stopped part-way by the runner's machine (a container restart, and a two-hour limit on background jobs), and resumed with `run.sh`'s own harness call after its frozen-hash check. The harness skips a task and seed already written. Each file holds 480 rows, one per task and seed, none repeated; 0 rows carry an error, 0 hook failures.

| bar | `main-af6e0083` |
|---|---|
| 1. job rate ≥ 0.75, set 7's 6 fit tasks not by-hand-sized, no pooling | 0.789 (142/180), met |
| 2. false reuse 0 | 0, met |
| 3. fetches after a `check` of a module that does not do the job | 0, met |
| 4. pass ≥ plain − 1 pp (plain 480/480) | 480/480, met |

Against 0.85, the bar for 0.9.0 itself, 0.789 is short.

**Where the job rate goes.** Five of the six tasks in bar 1 are 24/30 or better (`encode-lines-as-chars-for-diff` 30, `describe-cron-schedule-in-english` 29, `deep-merge-config-objects` 28, `parse-semantic-version` 27, `extract-normalized-version-from-text` 24). `parse-text-patch-hunks` is 4/30: its sessions' last lookup decisions were none in 18, unverified in 8, and no lookup in 4. All 30 pass, written by hand.

**Beside the bars:**
- adapter failures: 0;
- job over all 10 fit tasks: 0.85 (255/300); over the 4 by hand: 0.942 (113/120);
- waste: 25 fetches removed from the final code, in sessions holding 8.2% of the arm's spend;
- kept fetches: 230, all on fit tasks; none on the 6 none tasks;
- wrong reuse (set 5's bar 2): 0, and 0 on the near variants;
- spend: 1.32× plain ($4.92 against $3.74 over 480 sessions each).

**The frontier arm (cneckar/yakcc#2876 item 1) was not run on set 7.** Plain Haiku passed 15 of 15 of seeds 0 to 14 on every fit task, so B32's hard subset is empty, and the steward ruled (#2876, 00:26 UTC 01-01) that a frontier arm on tasks the small model does alone shows nothing about yakcc. Item 1 gets its own set after the tag.
