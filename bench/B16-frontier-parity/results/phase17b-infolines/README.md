# Phase 17b: the info-lines arm against control, 12-26/27

The phase 17 protocol: 10 tasks × 15 seeds per arm, concurrency 3, the arms alternating per task.
Build 529ecae0 (the lookup's postcondition line and the `info-lines` arm, #2634), run with the
process-group runner of #2689 and the fetch counting of #2687/#2692. `../phase17b-ctl/` is the
control on the same build. The partial run before the runner fix (OOM at 50 of 150) is not used.

| | control | info-lines |
|---|---|---|
| pass | 121/150 | 117/150 |
| sessions with a fetch that wrote | 21 | 23 |
| spend | $5.58 | $5.53 |

**Flat: the arm stays off, recorded as tried** (steward, 18:45 UTC 12-26, #1667; B18's was 63
against 64 written, 115 against 117 pass).
- **Where the fetches were:** all of them on the two validator tasks, except one info-lines fetch on
  `normalize-range`.
- **Pass:** info-lines had 7 fewer on the eight semver tasks (94 against 101 of 120) and 3 more on
  the validator tasks.

**OOM:** on `bulgarian-egn-valid` and `czech-birth-number-valid-brief`, each session's `yakcc mcp`
grew to about 3.7 GB while fetching from `validator`'s `isTaxID.js`. The kernel killed 9 servers:
control 3, info-lines 6. On those two tasks info-lines passed as much or more (czech 12 against 9,
bulgarian 11 against 11). The fetch's memory and time on that root are reported on #1667
(12-27 02:05).
