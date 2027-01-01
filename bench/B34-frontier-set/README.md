# B34: item 1's own set (cneckar/yakcc#2876): tasks the small model fails alone

This set carries the site's first claim, "a cheap model with yakcc does what an expensive model does without it" (B32's protocol). Set 7 could not: plain Haiku passed every one of its fit tasks, so it had no task the small model fails alone. The steward ruled that item 1 gets its own set, drawn for what the small model cannot do alone (#2876, 00:26 UTC 01-01), and accepted this drawing rule at 01:26.

**Status: written and frozen (20 tasks, `tasks.mjs` sha256 `7915d5c966caf4205af0d575f6abc3713d709492cae28eda8e2af8640853ac27`, at main 0467a59a on pin starter-pack-2026-12-31-c78ddb0ab248). The screen ran on 01-01 (main f1f00af6): plain Haiku passed all 20 tasks on all 15 seeds, 300 of 300, so the hard set is empty and item 1 reads "too few to read" (rule 3, below). No other arm runs. The rows are in `results/`.**

## The draw

- **Why these tasks.** B16 found that tasks are hard for the small model when the hard part is knowledge or precision (a standard, a check digit, a grammar) and the spec is brief, naming the standard and stating only the module's own choices. Specs that restate the algorithm make tasks easy (B16's PROTOCOL.md).
- **The shortlist** (`candidates.mjs`, `shortlist`): the pack's roots on this commit (`bench/starter-pack/readable.json`) that no task in sets 1 to 7 uses, and whose job follows a named standard, grammar or published format. It has 40 roots. lane:reuse read them from the roots' names, before any screening. That reading is the one judgement in the draw.
- **The 24 candidates** (`candidates.mjs`, `candidates`): one root per package, the package's largest by emitted lines (ties by root). They come in the order of each root's sha256, so the "first eight hard" below is not an order anyone chose. Each carries `readable` as the pack records it.
- **The writers.** One fresh subagent per candidate writes its task, as set 7's were written. Each is given the root's published package and `harness/drawing-rule.md`, which is set 7's rule page, fit tasks only, plus rule 7: brief specs.

## The tasks

One fresh subagent per candidate wrote its task, given only its root's published package and
`harness/drawing-rule.md`; each brief and each answer is in `harness/written/` (the work folder written as
`<work>`). `harness/make-tasks.mjs` builds `tasks.mjs` from them, and `harness/check-tasks.mjs` runs every case
against the module as the product serves it, on a registry built from the pin's seed
(`node bench/B25-held-out-lift/harness/make-registry.mjs --seed-file <seed> --out bench/B34-frontier-set/.cache`):
20 tasks, every one passes, as served and called as `solve` itself.

Four of the 24 candidates give no task, each fixed before any session runs and none replaced:

| candidate | root | why |
|---|---|---|
| 1 | @js-fns/xxhash `xxh64` | an `equivalent` of a set 5 task (B30); the draw excludes any root an earlier set uses, and the shortlist had checked only the tasks' own modules |
| 2 | cidr-regex `cidrRegex` | it returns a RegExp, which a case cannot state (its writer) |
| 21 | cron-expression-parser `expand` | its file is byte-identical to candidate 8's, so the same job; the first in candidate order is kept |
| 22 | @allex/crc32 `crc32` | an `equivalent` of a set 4 task (B28), as candidate 1 |

The 20: 15 small and 5 medium by their writers; 7 machine-shaped and 13 readable by the pack's flag. Each
task carries `candidate` (its place in candidate order, which the screen's "first eight hard" follows) and
`readable`.

## The screen, then the arms

Arms and bars are B32's (`bench/B32-frontier-cost`), with the steward's three fixes of 01:26:

1. **The screen names the hard set on its own seeds.**
   - Plain Haiku runs every candidate on seeds 0 to 14.
   - A task is hard when it passes fewer than 13 of 15, B32's threshold.
   - `screen.mjs` writes `results/hard.json` once, and the hard set and its screening rows are frozen before any other arm runs.
   - The scoring arms run seeds 15 and up, never the same sessions.
2. **Scoring:**
   - H+y (Haiku, default arm) and H (Haiku, plain) run on the hard tasks, seeds 15 to 29.
   - F (Fable 5.2, plain) runs on at most eight hard tasks, the first eight in candidate order, seeds 15 to 24, capped at **$100**.
3. **Bars:** B32's 1a, 1c and 1d, read on the hard set (1b is dropped, as in option C). With fewer than 3 hard tasks they read "too few to read", and that is reported, not drawn again.
4. **Reported beside the bars, not a bar:** H+y on the hard tasks whose module is machine-shaped against those whose module is readable, to see whether the notice costs reuse on hard tasks.

## Running it (after the tag)

```
node bench/B25-held-out-lift/harness/make-registry.mjs --seed-file <the pin's seed> --out bench/B34-frontier-set/.cache
bash bench/B34-frontier-set/run.sh screen        # plain Haiku, seeds 0-14; writes results/hard.json once
bash bench/B34-frontier-set/run.sh hy main-<sha> # H+y on the hard tasks, seeds 15-29
bash bench/B34-frontier-set/run.sh h             # H on the hard tasks, seeds 15-29
bash bench/B34-frontier-set/run.sh f             # F on the frontier tasks, seeds 15-24, $100 cap
```

Each step runs once and refuses a tasks.mjs that is not the frozen one. The scoring steps refuse to run before
`results/hard.json` exists. The score is B32's bars and intervals, unchanged, through `score.mjs`:

```
node --test bench/B34-frontier-set/score.test.mjs
node bench/B34-frontier-set/score.mjs hy.main-<sha>.jsonl --json bench/B34-frontier-set/results/score.json
```

The screen's rows are H's seeds 0 to 14, so B32's rule names the hard set, and it must equal
`results/hard.json`. 1d is read on every hard task; 1a and 1c only on the frontier tasks, the only ones F ran.
H+y's pass rate on machine-shaped against readable hard tasks is reported beside them.
