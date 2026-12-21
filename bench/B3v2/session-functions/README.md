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
parent.

## airi

airi's plain run finished at 08:14 UTC on 21 December. Its list was made the same way, over the 25
airi rows of `results/run2-plain`, and committed before any lookup against it:

- `functions-airi.jsonl`, `tasks-airi.jsonl`, `run-airi.log`: same columns as above.

| repository | sessions | tasks with ≥1 function | functions |
|---|---:|---:|---:|
| moeru-ai/airi | 25 | 8 | 20 (14 outermost) |

None of the 20 is self-contained, and one rewrites a function of the same name at the parent.

airi's pass column is not reliable. In 9 of its 25 rows the tests passed and the typecheck was
killed with exit 129, because the container ran out of memory during `vue-tsc`. Those 9 rows count
as failures. The patches, and so the list of functions, are not affected.

With airi, the five repositories give 93 sessions and 57 functions (48 outermost) over 26 tasks.
