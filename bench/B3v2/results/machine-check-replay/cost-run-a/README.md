# Cost run A's lookups, machine check off and on (#2346, item 2 of the steward's 21:40 UTC 12-24 ruling)

Every yakcc lookup from cost run A's sessions in four repositories was replayed against that repository's registry, shaved at cost run A's build (2c253abe). Each lookup ran twice, with `YAKCC_MACHINE_CHECK=off` and with the check on, in alternating order after a warm-up. The build of main is 331d38bf: the check as #2597 merged it, before #2601 made the mark follow reach. The replay ran one repository per process, because the module index is cached per process.

| repository | lookups | same decision | reuses off → on | answers with a caveat | median ms off → on | p95 ms off → on |
|---|---:|---:|---|---:|---|---|
| excalidraw/excalidraw | 23 | 23 | 1 → 1 | 0 | 3578 → 3581 | 3817 → 3788 |
| DayuanJiang/next-ai-draw-io | 20 | 20 | 1 → 1 | 0 | 2686 → 2582 | 3458 → 3144 |
| reactive-resume/reactive-resume | 21 | 21 | 2 → 2 | 1 | 3645 → 3643 | 3760 → 3782 |
| calcom/cal.diy | 23 | 22 | 0 → 0 | 0 | 3668 → 3609 | 3822 → 3806 |
| **all** | **87** | **86** | **4 → 4** | **1** | | 3817 → 3788 |

- **No reuse is lost to the check.** The one changed decision (`calcom/cal.diy#29984`: none → unread) is timing. With the check on, 5 candidates did not run within the 3.5 s budget. No candidate was marked as reading the machine, and the answer says so ("5 were not run within the time budget").
- **One caveat:** the reuse of reactive-resume's `apps/mobile/src/features/applications-board/calendar.ts#dayKeyOf` says "its code reads the locale". The decision is unchanged.
- **Time:** the per-repository medians move by at most 104 ms, in both directions. The medians over all 87 lookups (3458 → 3144 ms) fall in a gap between the repositories' latency clusters, so the per-repository rows are the comparison to read.

Files:
- `mcareplay.mjs`: the replay (env `C2`, `DIST`, `WORK`, `OUT`);
- `replay.jsonl`: one row per lookup and arm;
- `score.mjs`: the scorer, which writes `score.txt`.
