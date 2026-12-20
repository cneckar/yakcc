# Held-out helper list: selection rule and counts (cneckar/yakcc#2232, step 3)

## The selection rule (verbatim, as given before any PR was read)

1. For each repo, on its default branch's first-parent history, take commits OLDER than the oldest of that repo's 25 PRs already used (by merge commit date from step2 data), newest first.
2. A commit is a PR if its subject ends with "(#N)" (squash merge) or is "Merge pull request #N ..." (then the diff is merge-commit vs first parent). Skip commits whose author is a bot (name/email contains "[bot]" or "bot@").
3. Keep it only if it changes application source as pick-tasks.mjs defines SOURCE (read bench/B3v2/harness/pick-tasks.mjs; outside tests, docs, config, generated, vendored) with at most 400 changed source lines. (The description check and the install/test check of pick-tasks are dropped: supply does not depend on them.)
4. Run the classifier's helper detection on that PR's diff (files at the merge commit, added lines from the diff). Record every helper function found (a PR may give several).
5. Interleave the repos round-robin in the fixed order excalidraw, airi, cal.diy, reactive-resume, next-ai, one candidate PR per repo per round, and stop at the end of the round in which the total number of helper functions reaches >= 20. Record how many PRs were examined per repo and how many passed each check.
6. Exclude any PR already in step2's 25-per-repo lists.

The description check (pick-tasks check 4) and the install/test check (check 5) are dropped: whether a helper exists to be found does not depend on them.

No yakcc registry, corpus, module index, seed, npm package or CLI was looked at, queried or run. Only the five repositories' own git history was read, by anonymous git over https.

## How each step was applied

- **Step 1, the boundary.** For each repo the boundary is the step-2 task with the earliest `mergedAt` among its 25 `passed` rows. Commits are taken after that task's merge commit in `git log --first-parent <default branch>` order, so they are older. Clones were bare, `--filter=blob:none --single-branch --shallow-since=2025-06-01`. No repo reached the shallow boundary within the PRs that were used.

| repo (default branch) | boundary: oldest step-2 task | its merge commit | mergedAt |
|---|---|---|---|
| excalidraw/excalidraw (master) | #12692 | 2c3dcc06ec807e81ab9437eceb1a8f7a3c590743 | 2026-11-19T19:01:22Z |
| moeru-ai/airi (main) | #3716 | d9cc0b6c741df9dfea0030738fd5d722ae4f2fcb | 2026-12-06T11:58:59Z |
| calcom/cal.diy (main) | #29865 | ab0b9e1fb547e21489093785612749b94c6ce97d | 2026-07-31T20:46:34Z |
| reactive-resume/reactive-resume (main) | #3932 | daf502d826f44dfebdf977079897d5375810bd08 | 2026-11-03T21:12:04Z |
| DayuanJiang/next-ai-draw-io (main) | #1031 | 05adbe5eabfded4f6fd9838236c437b5bd63c718 | 2026-10-26T02:28:19Z |

- **Step 2.** A PR is matched with the same regexes as pick-tasks' `history()`: `/\(#(\d+)\)\s*$/` or `/^Merge pull request #(\d+)/`. A number already named by a newer first-parent commit is skipped, as pick-tasks keeps the newest commit for each number. No such duplicate occurred. "Bot" means the lower-cased commit author name plus email contains `[bot]` or `bot@`. One match comes from the email rather than a bot account name: `Mendral AI <sam+githubbot@mendral.com>` (2 cal.diy commits), skipped as the rule says.
- **Step 3.** pick-tasks' `isSource` and `MAX_SOURCE_LINES` (400) are imported unchanged. Changed lines count added plus deleted lines (numstat, `--no-renames`) over source files only, as in pick-tasks' `changed()`. Deviation in mechanics only: the file list comes from `git diff --raw`, and numstat runs only on the source paths. This stops the blobless clone from downloading large non-source blobs (the first reactive-resume clone grew to 941 MB and was deleted). I checked it on 40 excalidraw PRs: the source lists and line counts are identical to a full numstat.
- **Step 4.** This is the helper half of `classifyTask(task, dir)` in harness/classify.mjs, with the rule unchanged:
  - Exported functions used as they are: `addedLines`, `addedHelpers` (which calls `notSelfContained` and uses `MIN_HELPER_LINES` = 15) and `packageOf`.
  - Functions copied verbatim because they are not exported: `BUILTIN`, `kindOf`, `newProject`, `readTree`, `ownNames`, and `isThirdParty` built from `ownNames(parent)` plus the names of `ownNames(merge)`.
  - The files are the PR's source files at the merge commit, and the added lines come from `git diff -U0 --no-renames parent merge -- <file>`.
  - The package half (class `package`) was not run, because the rule asks only for helper detection.
  - Validation: the reproduction gives the same helpers and the same rejected count as bench/B3v2/step3/classes.jsonl on five step-2 tasks: excalidraw #12883, and next-ai-draw-io #1081, #1060, #1053 and #1077.
- **Step 5.** A **candidate PR** is one that passes steps 2, 3 and 6, i.e. one the classifier is run on. Each round takes the next candidate of each repo. A PR that fails step 2 or 3 does not use up a repo's turn in a round, but it is counted as examined. The total reached 19 after round 126 and 22 at the end of round 127, so selection stopped after round 127.
- **Step 6.** No PR older than the boundary appears in any step-2 list (0 hits in every repo).

## Counts (up to the stop, end of round 127)

"PR commits read" counts every first-parent commit matched as a PR, from the boundary down to that repo's 127th candidate.

| repo | PR commits read | non-PR first-parent commits passed over | bot author | in step 2 | no application source | > 400 source lines | candidates (classified) | PRs with ≥1 helper | helper functions | functions ≥15 lines rejected as not self-contained | oldest candidate used |
|---|---|---|---|---|---|---|---|---|---|---|---|
| excalidraw | 196 | 0 | 5 | 0 | 16 | 48 | 127 | 3 | 3 | 60 | 2026-03-21 |
| airi | 243 | 7 | 0 | 0 | 83 | 33 | 127 | 8 | 9 | 96 | 2026-11-03 |
| cal.diy | 209 | 1 | 6 | 0 | 59 | 17 | 127 | 0 | 0 | 35 | 2026-02-26 |
| reactive-resume | 241 | 99 | 21 | 0 | 15 | 78 | 127 | 4 | 4 | 76 | 2026-10-18 |
| next-ai-draw-io | 250 | 1 | 21 | 0 | 75 | 27 | 127 | 4 | 6 | 38 | 2026-01-05 |
| **total** | **1139** | 108 | 53 | 0 | 248 | 203 | **635** | **19** | **22** | 305 | |

The total is 22 helper functions from 19 PRs. Two of the 22 are nested inside a third: next-ai-draw-io #512 gives `replaceHistoricalToolInputs` plus, inside it, an arrow named `(anonymous)` and the arrow `replacedContent`. The classifier lists nested functions on their own, and so does this list. Each nested row has `nestedIn` set. Counting only outermost functions gives 20, and the stop round is still 127 (19 after round 126).

## What helpers.jsonl holds

Each row has these fields:
- `round`, `repo`, `pr`, `subject`
- `mergeSha`, `parentSha`, `mergedAt` (the commit date)
- `file`, `name`, `startLine`, `endLine`, `nonBlankLines`
- `source`: the function node's full text as ts-morph gives it. A function declaration includes its `export` modifier.
- `tests`: every test file that the PR's diff changes and does not delete (pick-tasks' `isTest`) whose text at the merge commit contains the name as a whole identifier. Each entry has `path` and the full `text`. It is empty if there is none, and always empty for `(anonymous)`.
- `callSites`: up to 5 entries of `{at: "path:line", text}`. Rule:
  - Files: application files at the merge commit, meaning `isSource`, plus `.vue`, `.svelte` and `.astro` files that pass the same test/docs/config/generated/vendored filters.
  - Lines: any line outside the helper's own line range that calls the name (`name(`, `name<…>(`, `name?.(`, `.name(`) or uses it as a JSX element (`<name`). Comment lines are skipped.
  - Order: path order (git ls-tree), then line order.
  - Matching is by name, not resolved references.
- `nestedIn`

prs.jsonl is the audit trail: one row for every PR commit read up to the stop, with its outcome, its source line count, the helpers found and every rejected function with the classifier's reason.

## Things to know about individual rows (no row was dropped; the rule is applied as stated)

- **Names come from the classifier's naming rule.** An unnamed arrow takes the name of the nearest enclosing variable declaration:
  - airi #3701 `texts` (×2, lines 38 and 83): two arrows `text => \`…\`` that each return one long prompt template literal (English and Chinese). They are 21 non-blank lines each, but are really string templates, and no call sites match.
  - next-ai #512 `replacedContent`: a `.map` callback inside `const replacedContent = …`. No call sites match.
  - next-ai #512 `(anonymous)`: an arrow nested in `replaceHistoricalToolInputs`.
- **No call sites found:** `texts` (×2), `(anonymous)` and `replacedContent`. All the others have 1 to 4.
- **Tests found for 5 helpers:**
  - `snapScrollToDevicePixels` (excalidraw #12063)
  - `parseComponentProps` (airi #3511)
  - `reportedLocation` (airi #3493)
  - `NavigationFocus` (reactive-resume #3784)
  - `replaceHistoricalToolInputs` (next-ai #512)
- **Components and hooks count.** Some helpers are React/Vue components or hooks: `FileDropOverlay`, `NavigationFocus`, `useDrawerPush` and `useFloatingToolbarSpace`. airi #3373 `installBillingFixtures` sits in a `scenarios-…` package that `isSource` counts as application source.

## Deviations, in one place

1. **Candidate PR, for the round-robin,** means a PR that passed steps 2, 3 and 6 (one the classifier ran on).
2. **The boundary is read as position in first-parent history.** "Older than the oldest" is taken as after the oldest step-2 task's merge commit in that history, not as a comparison of dates.
3. **The bot test uses commit author name and email,** as the rule says, not the GitHub login that pick-tasks checked. That login cannot be read without the REST API, which is refused.
4. **File lists come from `--raw`.** Numstat runs on source files only. The results are identical, as shown above.
5. **The scans went past the stop.** Every repo was scanned well past round 127 (4 repos to 250 candidates, cal.diy to 175), because a first pass to 100 candidates was not enough. The rule is deterministic, so the extra scanning changed nothing. Rows past the stop are not used.
6. **Call sites changed once.** A first pass used a looser whole-word match, which caught comments, import lists and unrelated identifiers. It was replaced by the call/JSX rule above before the output was finalized. The 22 helpers themselves did not change.
