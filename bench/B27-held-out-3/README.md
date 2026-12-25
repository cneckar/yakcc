# B27: held-out set 3 (#2347; steward's ruling of 12-25 05:45)

Set 2 (B26) showed that sessions reuse a module nearly every time when it can be called the way the task asks, and almost never when it needs glue. The steward ruled in a change behind an arm: `yakcc_lookup` takes the session's glue and verifies a module through it. Set 3 judges that arm. It is **written and frozen before the arm is built**, and it runs **once**, on harness 2.

## Result (run once, read once, 12-25): the glue arm misses its main bar and is removed

**The rows:** 1,260 sessions (3 arms × 14 tasks × 30 seeds), on main 6c893f77, which is #2623's emit cache plus #2624's glue arm. Everything is in `results/`: rows, summaries, `score.json` and `per-task.txt`. The default arm's 211 rows from the build before #2623 are kept as `held-out-3.default.superseded-build.jsonl` and are not scored (steward, 07:10 12-25).

**The glue arm's bars**, written before it was built:

| bar | glue | met |
|---|---|---|
| job rate on glue-shaped fit tasks ≥ 0.50 (set 2: 0.12) | **0.025** (default 0.042); the glue-minus-default difference is −0.017 [−0.075, 0.025] | **no** |
| job rate on direct fit tasks not below default's | 0.875 against 0.858; the difference is +0.017 [−0.025, 0.075] | yes |
| false reuse 0 | 0 none-task sessions fetched; 0 fetches failed the job | yes |
| none-task spend not above default's | 1.023× [0.985, 1.063] | yes |
| pass ≥ plain − 0.01 | 0.998 against 1.000 | yes |

**Why it misses.** Of the 120 glue-arm sessions on glue-shaped tasks:
- 117 made exactly one lookup (2 made none, 1 made two).
- The lookup's answer named the module and said it needs glue ("Needs glue: …") in 111 of its 117 answers.
- Only one session sent glue (route-params, seed 19). Its glue called `lib.parse(…)`, reading the first argument as the module. The arm passes the candidate function there, as its fetch line shows, but the tool's text calls it `lib`. So that answer was none too.

The mechanism works when glue is sent (checked before the run, disclosed on #2347). Sessions don't take the second step. Wording the parameter better would not change the bar's verdict: the lookup that would carry glue is almost never made.

**Exit criterion 5 (#2345) on this set, with the default arm as shipped:**

| bar | value | met |
|---|---|---|
| job rate ≥ 0.85 over fit tasks | **0.45** [0.16, 0.77] (glue-shaped 0.04, direct 0.86) | **no** |
| parity: pass not below plain | 1.00 against 1.00 | yes |
| nothing-to-reuse cost ≤ 1.05× plain | **1.21×** (all tasks 1.30× [1.18, 1.45]) | **no** |
| `yakcc: NONE` markers left in code | 0 | yes |

**Other findings:**
- On none tasks, 7–22 of 30 lookups per task answer "unread" (some candidates were not run within the budget), not none. Default and glue ran at the same time, three sessions each.
- **Steward's 07:40 ruling 3:** no session in either arm fetched `path-to-regexp`'s `parse` or `compile` (two of the six roots not yet shown to lift back). No route-params session fetched anything.

**The arm is removed** (a revert of #2624), as the plan said it would be if a bar was not met. `run.sh glue` now refuses, because `glue` is no longer a key of `ARMS`.

## Diagnostic after the read: concurrency (steward 09:45 12-25, ruling 3)

This is not part of set 3's score; it measures the harness and tunes nothing. `diagnostic/none-serial.default.jsonl` holds set 3's six none tasks on the default arm, `--concurrency 1`, 10 seeds, on main 434c5ab6.

| | cost over plain (seeds 0–9) | lookup answers |
|---|---|---|
| one session at a time | 1.27× [1.14, 1.42] | none 60, unread 0 |
| set 3 as run (eight at once) | 1.26× [1.12, 1.45] | none 28, unread 32 |

- Running eight at once made lookups run out of their budget ("unread"), but it did not change the cost.
- **The extra cost is per-request context:** about 4,400 more cache-read tokens a request, at the same number of turns, and about 9 s more wall time a session.
- The B18 runner now defaults to `--concurrency 1` and records the concurrency in each row.

## Tasks

The steward's condition: at least 4 fit tasks whose module needs glue, 4 whose module is called directly, and 6 with nothing to reuse.

| class | shape | task | module (`lib.id`) | size | cases |
|---|---|---|---|---|---:|
| fit | glue | route-params | path-to-regexp@9.0.1 `parse`: walk its tokens | large | 24 (8 throw) |
| fit | glue | merge-patches | @rotorsoft/act-patch@1.2.15 `patch`: fold over the patches | medium | 14 |
| fit | glue | file-type | magic-bytes.js@1.14.2 `filetypename`: hex to bytes, first name or null | medium | 26 |
| fit | glue | byte-size | bytes@3.1.2 `format`: arguments to an options object | medium | 15 |
| fit | direct | pretty-duration | pretty-ms@10.0.0 `prettyMilliseconds` | large | 27 |
| fit | direct | split-set-cookie | cookie-es@3.1.1 `splitSetCookieString` | medium | 12 |
| fit | direct | cookie-parse | @tinyhttp/cookie@2.1.2 `parse` | medium | 12 |
| fit | direct | semver-strict | compare-versions@6.1.1 `validateStrict` | small | 18 |
| none | | roman-to-int, luhn-check | | small | 14, 13 |
| none | | anagram-groups, merge-intervals, edit-distance | | medium | 8, 9, 11 |
| none | | justify-text | | large | 10 |

**How the cases were made and checked:**
- **Fit cases** are the module's own answers: the bundle the product serves, then the reference glue, run in the bundle's own realm (`harness/gen-fit.mjs`). Arguments are parsed inside that realm, so a plain-object check sees the module's own objects.
- **The specs are complete:** solutions written from each spec alone, without the module, pass every case (`harness/spec-check.mjs`). So a session that writes the code itself can pass too.
- **The cases agree with npm:** every fit case gives the same answer through the published package from npm, with the same glue (`harness/published-check.mjs`; 148 of 148).
- **Shape holds:** called as `solve` itself, with no glue, each direct task's module passes every case, and each glue task's module fails at least one (0–8 of each task's cases pass).
- **None tasks:** cases are the reference solution's answers (`harness/gen-none.mjs`). On the pinned pack, a lookup with each none task's need and four examples answers `Decision — none`.
- **Reproducible:** the two generators reproduce `tasks.mjs` exactly. `harness/check-tasks.mjs` checks shape, class, references, the class counts and each fit task's shape on this set's registry, and passes all 14.

**Left out:**
- Every root and task idea of sets 1 and 2 (fnv1a64Hex, the ISO 8601 parse, parseSetCookie, path-to-regexp's `compile`, diffLines, v6ToV1, createLRU, expandBraces, computeStronglyConnectedComponents, node-match-path's `match`, gitignoreToMinimatch, diff's `tokenize`).
- @tinyhttp/cookie's `serialize`: the served module answers `"undefined; SameSite=None"` where the published package answers `"a=b; SameSite=None"` (a lift bug, reported to lane:native on #2348).
- Inputs whose answer a spec could not state, or JSON cannot carry: fractional milliseconds in pretty-ms, `NaN` and `Infinity` in bytes, and formats that magic-bytes names by a later entry.

## Arms

`plain`, `default` (the shipped lookup, with the server's warm-up from #2618), and `glue` (the proposal as ruled in). 30 seeds each, harness 2, Haiku, the same registry for every session.

## Measures and bars (`score.mjs`; written with the tasks, before the arm is built)

Fit tasks are split by `shape`. A session does the job if it fetched a module that, as served, passes the task's cases with the reference glue (B25's `harness/job.mjs`, on this set's registry). Intervals are 95% bootstraps over tasks (seed 2347). Paired differences use the per-task mean over seeds.

The glue arm becomes default only if every bar holds; otherwise the arm is deleted and criterion 5 is reported:

| bar | measure |
|---|---|
| job rate on glue-shaped fit tasks ≥ 0.50 | set 2's glue-needing tasks: 0.12 |
| job rate on direct fit tasks not lower than default's | the paired difference's interval reaches 0 or above |
| false reuse 0 | no none-task session fetches, and every module fetched on a fit task does its job |
| none-task spend not above default's | glue over default, ratio of totals; its interval reaches 1 or below |
| pass ≥ plain − 0.01 | all tasks |

Also reported, per yakcc arm:
- job rate over all fit tasks against 0.85;
- spend over plain, per arm and class;
- the fetched / not-fetched split;
- `yakcc: NONE` markers left (bar 0).

**Scorer dry run (12-25, on made-up rows):** the class counts come out as 4/4/6; each bar is computed from its own measure; a glue arm made 20% dearer on none tasks fails the spend bar.

## Running it (once, after the glue arm is built)

```
node bench/B25-held-out-lift/harness/make-registry.mjs --seed-file <pinned pack .br> --out bench/B27-held-out-3/.cache
node bench/B27-held-out-3/harness/check-tasks.mjs
bash bench/B27-held-out-3/run.sh plain
bash bench/B27-held-out-3/run.sh default
bash bench/B27-held-out-3/run.sh glue
node bench/B27-held-out-3/score.mjs
```

The task checks that need no sessions:

```
node bench/B27-held-out-3/harness/spec-check.mjs
node bench/B27-held-out-3/harness/published-check.mjs <dir of unpacked npm packs>
```
