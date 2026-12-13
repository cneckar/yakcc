# Reuse classes for B3 tasks (run2)

Blind classification of the code each commit added (non-blank, non-comment lines in non-test .ts source files), checked against the parent tree. One class per task: whichever covers the most added lines, with the unreusable remainder counted as (d). reusable_lines are estimates.

## Counts per class

| class | tasks | added lines | reusable lines |
|---|---|---|---|
| (a) existing-function | 3 | 3714 | 3711 |
| (b) library-api | 0 | 0 | 0 |
| (c) copied-pattern | 7 | 250 | 164 |
| (d) nothing | 26 | 1132 | 98 |
| total | 36 | 5096 | 3973 |

Without the two generated-atom tasks (i1792, i1799): 34 tasks, 1402 added lines, 279 reusable (20%).

## Class x category (tasks / added lines)

| class | boilerplate | glue | novel-logic | total |
|---|---|---|---|---|
| (a) existing-function | 2 / 3694 | 1 / 20 | 0 / 0 | 3 / 3714 |
| (b) library-api | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| (c) copied-pattern | 0 / 0 | 6 / 153 | 1 / 97 | 7 / 250 |
| (d) nothing | 0 / 0 | 15 / 530 | 11 / 602 | 26 / 1132 |
| total | 2 / 3694 | 22 / 703 | 12 / 699 | 36 / 5096 |

## Reusable lines by category

| category | added | reusable |
|---|---|---|
| boilerplate | 3694 | 3694 |
| glue | 703 | 174 |
| novel-logic | 699 | 105 |

## Notes

- (a) here is only the regenerated atom files (output of packages/duc/scripts/shave-v8-heap-setup.ts) and i1772 (TRAIT_WORDS).
- (b) is the plurality class for no task. The only library candidate found is node:module isBuiltin for 4 lines in i1810.
- Several (d) tasks still have a minority of copied-pattern or existing-function lines; reusable_lines and reuse_target record these (i1764, i1783, i1785, i1795, i1800, i1770).
- i1657 and i1794 already call existing functions (collectClosure, persistRaisedUnit). That reuse was taken, so it does not count as missed.
- Refactors that re-indent the parent's own code count as (c) only when the moved block is most of the added lines (i1776). Otherwise they are (d) (i1765, i1791, i1803).
