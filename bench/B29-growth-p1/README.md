# B29: what the growth loop does today (#2793 P1, measurement first)

The steward's 16:45 UTC 12-28 on #1667: before anything is built for #2793's growth loop, take the finished code of 30 real agent sessions, shave it session by session into one fresh local registry, and report:
- roots per project;
- how many pass admission, and why the others do not;
- how many the duplicate check links to an existing root or to another session's;
- whether a later session's lookup finds an earlier session's function.

**This is a measurement. It has no bar** and passes or fails nothing.

## Which sessions (fixed before the run)

Every row of B18 and held-out sets 1–3 (B25, B26, B27) carries the session's final `solution.ts` as `code`. Set 4 (B28) was committed later. It joins in the second run (`--with-set-4`), by the same rule, taking 4 tasks as B18, B25 and B26 do. Without the option the selection is the first run's 30.

A session counts when **the agent wrote the code**: it passed its hidden cases, fetched nothing, and its file is not a served bundle (`agentWrote` in `measure.mjs`).

The sessions are chosen like this:
- **Tasks.** From each set, the tasks with such sessions are ordered by `sha256("p1:<set>/<task>")`, and the first 4, 4, 4 and 3 are taken: 15 tasks.
- **Two sessions per task.** The first such row in file order, then the first row from the other arm. If no row from the other arm qualifies, the next seed is taken; failing that, the next row.
- **Order.** The 15 first sessions in rank order, then the 15 second sessions in the same order. As in #2793's waves, a task's two sessions are 15 apart.

`node bench/B29-growth-p1/measure.mjs --select-only` prints the list.

## What is done, per session, in order

The registry is what a user starts with: `yakcc init --local` in a fresh git repository, which gives the starter pack and sends nothing. Every process runs with `YAKCC_AIRGAP=1`. Each session's code goes in `sessions/<sNN-set-task>/solution.ts` inside that project.

1. **The lookup comes first**, against the registry as the earlier sessions left it. It is `yakcc_find_modules`' lookup, as the held-out harnesses call it:
   - the need is the spec's first sentence;
   - the examples are the first four cases.

   We record the decision, the session roots the result names, and whether one of them is an earlier session's code for the same task.
2. **`yakcc shave <dir>`.** The roots come from the shave's own catalog (`yakcc roots <pkg> --json --all`): exported functions and the helpers beside them.
3. **Admission** applies `bench/starter-pack/emit-check.mjs`'s stages to each root. The session's own module is the published function: `solution.ts` is compiled to `pub/solution.js` with its declaration beside it. The stages are:
   - emit, twice, with the same bytes, and no import;
   - `tsc --strict`;
   - a typed surface the body checks against;
   - the differential against the session's own function, with its exercise floor;
   - the machine stage (other time zones and locales).

   The licence, integrity and catalog stages are a package's, so a session has none.

   **The experiment's admission** (the steward's agreement of 19:45 UTC 12-28 on #1667) differs from the pack's in one named constant, `BUDGET` in `measure.mjs`:
   - The session's own examples come first: the four the lookup is given are the published module's test file, which the differential seeds from.
   - Up to 2,000 generated calls are checked against the session's module (`YAKCC_DIFFERENTIAL_RUNS`), where the pack draws 200. The floor of 50 exercising calls is unchanged.
   - An admitted root keeps a sample of its agreed calls as its tests (`tests.json` beside its emit in the work directory), each call once, at most 200, taken in turn from each distinct answer, so the most common answer cannot fill the set. The row records `tests` and `answers`.

   `--pack-budget` admits as the pack does, as the 12-28 results below were measured.

5. **With `--promote`, only what passes enters** (P1, #2793). A root stays in the registry's catalog, with its behavior fingerprint, only if it is admitted, its duplicate check ran, and no `equivalent` other than itself is already stored. Otherwise the row says why (`notPromoted`):
   - `refused at <stage>`;
   - `equivalent to <root>`: the duplicate check has recorded the link to the stored root, and no twin is added. Since 12-29 an equivalent counts only if it also agrees with the root on every one of the root's own stored tests that can be run (`agree.mjs`, the steward's condition of 22:45 12-28). The duplicate check probes with its own inputs. The stored tests are balanced across the root's distinct answers, so they hold the answers that tell two functions apart. Each row lists what it found in `equivalents` (`used`, `agreed`, and the first disagreement). A test whose arguments carry a mark (`[undefined]`, a BigInt, a date) does not decode exactly and is not run;
   - `the duplicate check did not run`.

   The catalog and the fingerprints are what a later lookup and duplicate check read (`listRootNames`, `listBehavior`), so a root left out cannot be found, reused or matched. Its graph stays stored, content-addressed, because a promoted root's closure may call it.
4. **`yakcc_check_duplicates`** runs on each root, with the session's code, the root's name, the need as its description, and the stored root. Equivalent and near neighbors are recorded as links, as the tool records them for a user. We note whether each neighbor is a starter-pack root or an earlier session's.

## Results

A run writes `results/run.json`, one row per session. The runs below are kept under their own names.

### 12-28, on main 506a0ccd (`results/today.json`) and with cneckar/yakcc#2795 (`results/seed-fingerprints.json`)

The full report is on #2793. In short:
- **Roots:** 56 from 30 sessions; 23 sessions gave 1.
- **Admission:** 37 of 56 admitted (`solve`: 21 of 30). The refusals:
  - 15 at the exercise floor (four examples reach 33–46 of 200 calls, and helpers get none);
  - 2 at strict;
  - 1 for a body that does not check against its declared type;
  - 1 at emit (s12: the lift gives another graph than the stored one).
- **Duplicate check, links to a starter-pack root:** 0 today. The seed's behavior fingerprints are not copied into a seeded project; #2795 copies them. With it there are 30, of which 4 are wrong: `isLeapYear` ≡ `isZero` on 8 number probes.
- **Duplicate check, links to an earlier session:** 26 today (19 of them the same task).
- **Lookup:** each second session's names the first session's function, 15 of 15, and decides `reuse` on it in 14. Two first sessions reused another task's session code.

**Since then:**
- #2797 merged, as a verdict needing agreement outside the most common answer. Rerun over the same 56 roots, it turned the 4 wrong links to `different` (counterexamples 4, 16 and 400) and kept all 24 correct starter-pack links and all 25 session links. #2795 merged after it.
- **Both are being reverted by #2805:** B15's replay lost detections (137 targets found equivalent or near, against 118). The rule that removed `isLeapYear`≡`isZero` also removed true matches between predicates that answer one value on almost every input (lane:reuse, #1667 20:55). With the revert, a seeded project again has no fingerprints for the pack, as in `results/today.json`.
- s12's emit refusal is fixed by #2799.
- The exercise refusals: 14 of the 15 pass the same floor at 2,000 calls (#2793). That is the experiment's admission above.

`results/today-no-examples.json` is the first pass, without the sessions' examples as tests: almost every `solve` reached 0 of 200 calls.

### 12-28 evening, the experiment's admission (`results/experiment-admission.json`)

**What ran:**
- `measure.mjs` and `differential.mjs` as on main at b2dde507 (#2806 and #2807).
- The packages built at 9cf0a336: #2799's emitter change on 523510cf.
  - That build still has #2795 and #2797, which #2805 reverted afterwards.
  - Its duplicate check found no starter-pack function, as `results/today.json` did. Its rows are the same as today's: 26 session links.
- The same 30 sessions and 56 roots.

**Admission: 53 of 56** (`solve`: 29 of 30), against 37 on main this morning.
- **16 newly admitted:**
  - the 15 that stopped at the exercise floor;
  - s12, whose emit #2799 fixed.
- **Exercised calls, for the admitted roots:** 116 to 1,971 of 2,000, with a median of 1,017.
- **Each admitted root keeps 200 tests.** Its distinct answers:
  - 2 for 11 roots, the validators. Their tests are split evenly between the two.
  - 3 to 122 for 12 roots.
  - 200 for 30 roots.
- **The 3 refusals:**
  - s01 `tokenize`: the agent's own body does not check against its declared type.
  - s01 `isDigit`, strict: a comparison the emit writes before the test that narrows it. lane:native's narrowing change fixes this.
  - s10 `solve`, strict: its module is written as a replay, so `parseOne` is read untyped.
- **s19 `solve`:** a first run of this admission refused it, because two errors the engine raises for the same input are worded differently. #2807 compares such errors by their kind only.

**Lookup:** the same decisions as this morning in all 30 sessions (11 `none`, 18 `reuse`, 1 `same`). Admission decides what is stored and tested, not what the module library finds.

**Duplicate check:** 49 roots also list themselves, the root it is stored under, as `equivalent`.
- The measure checks after storing, and the tool recognises the root as the caller's own, so it records no link (`unrecorded`: "it is your own root").
- Those 49 rows, the same count as in this morning's runs, are not counted in the figures here.

### 12-28 night, P1's contribution path (`results/promote.json`)

The same run as above (the same code, the same 30 sessions), with `--promote`.

P1's bar in #2793: "on a 10-project dry run, every stored atom passes admission or is listed with why not, and no duplicate pair is stored." **Met:**
- **33 of 56 roots enter the registry.** Each is admitted, with no equivalent stored before it.
- **The 23 left out are each listed with the reason:**
  - 3 refused, at the stages above;
  - 20 equivalent to a root already stored: 15 to the earlier session's function for the same task, and 5 to another task's (a `levenshtein`, a luhn check, a `utf8Bytes`).
- **Duplicate pairs among the 33: 0.** In the run above, without `--promote`, 21 admitted roots were stored beside an equivalent.

**What it does to the lookup:** one decision changes. s25's lookup decided `reuse` on s10's `solve`, which admission refuses at strict. With `--promote`, s10's `solve` is not in the catalog, and s25's lookup decides `none`.
- The other changed rows name the root kept in place of its twin. For example, s27 reuses s06's `levenshtein` where it also named s12's `solve`, and s29 reuses s07's luhn check where it also named s14's and s22's.
- So sessions whose lookup names an earlier session's code for the same task fall from 15 to 12: s25, and s27 and s29, which still reuse the equivalent root kept.

**Under the steward's condition (checked on 12-29 with `agree.mjs` on this run's stored tests):** 19 of the 20 equivalents agree with the root on every stored test. The 20th is s16's calc-expression `solve` against s01's. They agree on 16 of s16's 200 tests and differ on the other 184, all of them errors: s16's message names the position ("unexpected character 'D' at position 1") and s01's does not. Under the condition s16's `solve` enters, so 34 of 56 enter, with no pair that agrees on its stored tests.

**What it does not do:**
- A left-out root's graph is still stored, for the closures that call it. Search by a function's own code (`yakcc_resolve`) was not measured here.
- `yakcc shave` itself still stores everything. This is the run's admission path, not the CLI's.

### 12-29, the second run: set 4 joins (`results/set-4.json`, `results/set-4-promote.json`)

**What ran:**
- `--with-set-4`, without and with `--promote`, one after the other.
- 38 sessions, 64 roots. Set 4 adds 8 sessions: `next-permutation`, `ms-to-parts`, `zigzag-rows` and `clock-duration`, two each.
- Built at e7e15739, which is main 2749d2b6 with the emitter's one-line contract header. That change opens as its own pull request. Without it, s30's emit is refused at strict: the agent's return type, written a member a line, ended the header's comment.
- Its seeded project holds no behavior fingerprint for the starter pack, as on main since #2805. The duplicate check found no starter-pack function in either run.

**Admission: 61 of 64** (`solve`: 37 of 38). All 8 of set 4's roots are admitted.
- The 3 refusals are the first run's: s01 `tokenize` and `isDigit`, and s12 `solve` (the first run's s10).
- Exercised calls: 116 to 1,971 of 2,000, median 1,293.
- Each admitted root keeps 200 tests. Distinct answers: 2 for 11, 3 to 122 for 12, 200 for 38.

**Lookup, without `--promote`:** in all 19 second sessions, the lookup names the first session's function for the same task, and it decides `reuse` (or `same`) in each. That includes set 4's 4.

**With `--promote`:**
This run has the steward's condition (`results/set-4-promote.json`, from the committed code). The run before it, without the condition, kept 22 out as equivalent and let 39 in.
- **40 of 64 roots enter.**
- **24 are left out:** 3 refused, and 21 equivalent to a root already stored that also agrees on every one of the root's stored tests. Of the 21, 16 are equivalent to the same task's earlier session and 5 to another task's.
  - In 4 of the 21, part of the tests carry a mark and are not run: s24's `lru-ops` runs 91 of 200; s31's `daysFromCivil`, s35's and s36's run 199.
- **The one the condition lets in:** s20's calc-expression `solve`. The duplicate check calls it equivalent to s01's. On s20's 200 stored tests they differ on 184, all of them errors whose message names the position in s20's and not in s01's.
- **Duplicate pairs among the 40: 0 that agree on their stored tests.** The duplicate check alone calls one pair equivalent, s20 and s01, and the stored tests tell them apart. P1's bar holds on 38 sessions.
- **Lookup:**
  - s31 no longer reuses s12's `solve`, which admission refuses.
  - s02 and s04 now decide `unread` ("no candidate could be run on the examples") where they decided `none`. With s01's refused `isDigit` and `tokenize` out of the catalog, the session candidates left cannot be run on their examples. Either way the lookup finds nothing.
  - s34 and s37 reuse the root kept in place of the twin they also named.

**Duplicate check:** 57 rows where a root lists itself, which the tool does not record and these figures leave out.

**A caution for whoever reruns this:**
- Run one mode at a time. Two at once on 4 cores ran past the lookup's and the duplicate check's time budgets, and changed their answers.
- Use a build without #2795. Tonight's pin (`starter-pack-2026-12-28-bed8d5fc5998`) carries the pack's fingerprints, and #2795's seeding copied them into the project. The duplicate check then linked session functions to the pack, `isLeapYear` ≡ `@nodii/retry`'s `unbounded` among them.
