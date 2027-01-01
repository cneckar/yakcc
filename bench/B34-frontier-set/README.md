# B34: item 1's own set (cneckar/yakcc#2876): tasks the small model fails alone

This set carries the site's first claim, "a cheap model with yakcc does what an expensive model does without it" (B32's protocol). Set 7 could not: plain Haiku passed every one of its fit tasks, so it had no task the small model fails alone. The steward ruled that item 1 gets its own set, drawn for what the small model cannot do alone (#2876, 00:26 UTC 01-01), and accepted this drawing rule at 01:26.

**Status: candidates chosen, no task written, nothing run. Nothing runs until after the tag.**

## The draw

- **Why these tasks.** B16 found that tasks are hard for the small model when the hard part is knowledge or precision (a standard, a check digit, a grammar) and the spec is brief, naming the standard and stating only the module's own choices. Specs that restate the algorithm make tasks easy (B16's PROTOCOL.md).
- **The shortlist** (`candidates.mjs`, `shortlist`): the pack's roots on this commit (`bench/starter-pack/readable.json`) that no task in sets 1 to 7 uses, and whose job follows a named standard, grammar or published format. It has 40 roots. lane:reuse read them from the roots' names, before any screening. That reading is the one judgement in the draw.
- **The 24 candidates** (`candidates.mjs`, `candidates`): one root per package, the package's largest by emitted lines (ties by root). They come in the order of each root's sha256, so the "first eight hard" below is not an order anyone chose. Each carries `readable` as the pack records it.
- **The writers.** One fresh subagent per candidate writes its task, as set 7's were written. Each is given the root's published package and `harness/drawing-rule.md`, which is set 7's rule page, fit tasks only, plus rule 7: brief specs.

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
node --test bench/B34-frontier-set/screen.test.mjs
node bench/B34-frontier-set/screen.mjs results/screen.plain.jsonl
```

The task-writing step, the run script and the scorer's call go up with the written tasks.
