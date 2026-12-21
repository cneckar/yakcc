# Order 2 (#2232): functions the session wrote

Made with `node harness/session-functions.mjs <run2-plain rows> functions.jsonl`. It was committed
before any lookup was run against it.

- `functions.jsonl`: one row per function, method or arrow that a plain session's kept patch adds
  whole, with more than 15 code lines, in application source and not in tests. `nested` marks one
  that sits inside another listed function. `selfContained` is step 3's classifier, reported and not
  used as a filter. `rewroteParent` marks a function that replaces one of the same name at the
  parent commit.
- `tasks.jsonl`: one row per plain session, with its pass result and how many functions it added.
- `run.log`: the classifier's summary line.

Rows cover excalidraw, next-ai-draw-io, cal.diy and reactive-resume, which is 68 sessions. They
list 43 functions (34 outermost) over 18 tasks:

| repository | sessions | tasks with ≥1 function | functions |
|---|---:|---:|---:|
| excalidraw/excalidraw | 21 | 7 | 18 |
| DayuanJiang/next-ai-draw-io | 11 | 3 | 8 |
| calcom/cal.diy | 13 | 1 | 4 |
| reactive-resume/reactive-resume | 23 | 7 | 13 |

Of the 43 functions, 3 are self-contained and 7 rewrite a function of the same name at the
parent. airi's plain run is still in progress. Its rows go in as a separate commit, also before
the lookup.
