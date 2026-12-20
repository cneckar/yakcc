# B3 v2 supply: 20 held-out helper functions (#2232, step 3)

This list was fixed and committed before anyone looked at the corpus, the registry or npm for equivalents. The steward set that order on #2232.

**What it is.** The PRs after B3 v2's 25-per-repository tasks, in the same five repositories, walked back through each default branch's history. Every function that `harness/classify.mjs` would class as a helper is listed. A helper is a self-contained function of 15 or more non-blank lines, all of them added by the PR. `rule.md` gives the selection rule word for word, how each step was applied, and the counts per check. `prs.jsonl` holds every one of the 1139 PR commits read, with its outcome. `helpers.jsonl` holds the 22 rows: the source, the test files that name the function, and up to 5 call sites at the merge commit.

**The unit scored is the outermost function: 20.** next-ai-draw-io #512's `replaceHistoricalToolInputs` contains two arrows the classifier also lists on their own (`nestedIn`). They count as one function with it. The other 19 rows are one function each. So the steward's bar of 5 is out of 20. This was fixed here, before any lookup.

**Things the list shows, noted before scoring:**
- cal.diy gave none from 127 classified PRs. Its long functions name its own `@calcom/*` modules or `this`.
- airi #3701's two `texts` rows are arrows that return one long prompt string each. They meet the rule and are scored as listed. Their equivalent can only be project-specific.
- Each row is scored in three columns: in the corpus now, in an npm package the corpus lacks, or project-specific. A match must be shown by running it on inputs from the reference's own tests or call sites, with the count given. A wrapper counts only if it is 15 lines or fewer, and that is stated.

The scripts are in `harness/`. They read clones under `$SUPPLY_WORK` (default `/tmp/b3v2-supply`). `scan.mjs` walks the history and classifies, and `callsites.mjs` adds the call sites. `assemble.mjs` rewrites `helpers.jsonl` without them, so run `callsites.mjs` again after it.
