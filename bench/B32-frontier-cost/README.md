# B32: a cheap model with yakcc against a frontier model without it (#2876 item 1)

This scores the site's first claim: "A cheap model with yakcc does what an expensive model does without it." It uses set 7's rows plus one extra arm. Its protocol was accepted before any session ran: lane:reuse proposed it on #2876 at 04:55 UTC on 12-31, and the steward accepted it at 05:23 with a $40 cap on the frontier arm.

**Status: nothing has run.** The scorer is committed before the data, so its rules can't be fitted to the result.

## Arms

All three arms run on the frozen held-out set's fit tasks, with B18's sessions (harness 2), 30 seeds per task.

| arm | model | yakcc | rows |
|---|---|---|---|
| H+y | Haiku 5.5 | default arm, release build | the set's own `main-<sha>` run |
| H | Haiku 5.5 | plain | the set's own `plain` run |
| F | Fable 5.2 | plain | `plain-fable`: the one new run, on the two subsets only, seeds 15 to 24, capped at $60 |

**The cost of F, and option C** (the steward, #1667 07:26 UTC 12-31):
- **The measured cost:** one plain Fable session through B18 cost $1.20, on a dev task and not held-out. The protocol as first accepted would have needed about $430, against a $40 cap.
- **What option C does:** F runs only on the tasks in the two subsets, 10 seeds a task: seeds 15 to 24, `run.mjs --first-seed 15 --seeds 10`. The cap is $60.
- **Bar 1b,** the whole set, is dropped for F, and the scorer says so.
- **Bars 1a, 1c and 1d stand,** with intervals as wide as 10 seeds make them.
- **Each arm is scored** on the seeds it has in the subset's range.

## The hard subset

The hard subset is "tasks the small model fails alone". To keep it from being picked on the sessions that score it:
- **The split:** seeds 0 to 14 name the subset (the post's "1 to 15"), and seeds 15 to 29 score it.
- **A task is hard** when H passes fewer than 13 of seeds 0 to 14.
- **The whole set,** all seeds, is reported beside the subset.

## The size subset

The steward added this subset on #1667 at 06:26 UTC on 12-31, before set 7 was drawn. It's named before any session runs.
- **A task is in it** when it's a fit task whose module is **at least 40 emitted code lines**. The count is `lines` in the pack's `bench/starter-pack/readable.json` for the task's root.
- **It's scored on all 30 seeds.** Unlike the hard subset, it isn't picked from H's results, so it doesn't need the split.
- **Set 7's draw stays mechanical.** It isn't bent toward hard tasks.

## Bars

Intervals are a paired bootstrap over tasks: 4,000 resamples, seeded.

| # | measure | bar |
|---|---|---|
| 1a | pass rate, H+y − F, hard subset | lower bound ≥ −0.05 |
| 1b | the same, whole set | lower bound ≥ −0.05 |
| 1c | cost per correct answer, F ÷ H+y, hard subset | ≥ 5×, with lower bound ≥ 3× |
| 1d | H+y − H, hard subset | > 0 |

1a, 1c and 1d are read on each subset, the hard one and the size one, that has at least 3 tasks. Both are reported. A subset with fewer than 3 tasks reads "too few to read", not "met". If neither subset has 3 tasks, item 1 gets its own task set after the tag, drawn by size (the steward, 06:26).

## Running it

```
node bench/B32-frontier-cost/score.mjs <H+y.jsonl> <H.jsonl> <F.jsonl> \
  --tasks bench/<set>/tasks.mjs --readable bench/starter-pack/readable.json [--json out.json]
node --test bench/B32-frontier-cost/score.test.mjs
```

**A plumbing check on set 6's recorded rows.** Set 6's plain arm stood in for F, so this checks the code and is no reading. The whole-set rates come out as 0.950 and 0.943, as set 6's README has them. Only one task (`ini-unquote`) is hard by the rule. On a set like set 6, the hard-subset bars would read "too few to read": that's a property of the set, and it's said here before set 7 is drawn. The size subset on set 6 has 4 tasks (`ip-address-bytes`, `patch-reverse`, `semver-change`, `url-pattern-split`), so its bars would read.
