# B23 check validation

Each check in `checks/<id>.test.tsx` was run with vitest 5.1.2 on jsdom 31.3.0, single file at a time
(`--no-file-parallelism`), in an installed copy of `template/`, against:

1. **reference**: `checks/reference/<file>` (plus `checks/reference/components/focusTrap.ts`, a helper shared
   by the two dialog references), a plain implementation of the prompt;
2. **alternate**: `checks/alternates/<file>`, a second implementation that deliberately makes *different*
   reasonable choices (native `<dialog>` + `showModal`, native checkbox switch, custom `role="radio"` stars,
   portals, unmounting vs the `hidden` attribute, roving focus vs `aria-activedescendant`, per-keystroke vs
   on-blur commits, visually hidden full dates in day cells, `Email *` required markers, and so on). It exists to
   catch checks that test one implementation's choices instead of the prompt;
3. **null stub**: the task's export as `() => null` (for `toast`, `ToastProvider` renders `null` and `useToast`
   returns a no-op `show`).

"tests" counts `it(...)` blocks; "assertions" counts `expect(...)` calls (none is inside a loop).

| task | tests | assertions | passes on reference | passes on alternate | fails on stub (failing tests) |
|---|---|---|---|---|---|
| confirm-dialog | 7 | 10 | 7/7 | 7/7 | 6 of 7 |
| sortable-table | 3 | 11 | 3/3 | 3/3 | 3 of 3 |
| combobox | 2 | 11 | 2/2 | 2/2 | 2 of 2 |
| toast | 2 | 9 | 2/2 | 2/2 | 2 of 2 |
| file-drop-zone | 4 | 9 | 4/4 | 4/4 | 4 of 4 |
| tabs | 2 | 12 | 2/2 | 2/2 | 2 of 2 |
| accordion | 3 | 11 | 3/3 | 3/3 | 3 of 3 |
| menu-button | 2 | 12 | 2/2 | 2/2 | 2 of 2 |
| tooltip | 2 | 8 | 2/2 | 2/2 | 2 of 2 |
| pagination | 3 | 9 | 3/3 | 3/3 | 3 of 3 |
| star-rating | 3 | 11 | 3/3 | 3/3 | 3 of 3 |
| tag-input | 3 | 8 | 3/3 | 3/3 | 3 of 3 |
| slider | 2 | 9 | 2/2 | 2/2 | 2 of 2 |
| switch | 3 | 8 | 3/3 | 3/3 | 3 of 3 |
| multi-step-form | 1 | 10 | 1/1 | 1/1 | 1 of 1 |
| tree-view | 2 | 12 | 2/2 | 2/2 | 2 of 2 |
| drawer | 3 | 8 | 3/3 | 3/3 | 2 of 3 |
| number-input | 3 | 10 | 3/3 | 3/3 | 3 of 3 |
| date-picker | 2 | 12 | 2/2 | 2/2 | 2 of 2 |
| multi-select-listbox | 3 | 10 | 3/3 | 3/3 | 3 of 3 |

The stub passes exactly one test in `confirm-dialog` and one in `drawer`: the "renders nothing when closed"
tests, which a `null` render satisfies by design. Every other test fails on the stub.

## Single-behaviour mutants

To show the checks catch real keyboard and accessibility misses (not only a missing component), one behaviour
of a reference was broken at a time (`checks/mutants.mjs`). Every mutant fails its check:

| task | mutation | failing tests |
|---|---|---|
| confirm-dialog | no focus trap | 1 of 7 |
| confirm-dialog | Escape ignored | 1 of 7 |
| sortable-table | numbers sorted as strings | 1 of 3 |
| combobox | no aria-activedescendant | 1 of 2 |
| toast | never auto-dismisses | 1 of 2 |
| file-drop-zone | ignores multiple=false | 1 of 4 |
| tabs | arrow keys don't wrap | 1 of 2 |
| accordion | collapsed panel still shown | 2 of 3 |
| menu-button | focus not returned to the button | 1 of 2 |
| tooltip | Escape doesn't hide | 1 of 2 |
| pagination | no aria-current | 1 of 3 |
| star-rating | radios unnamed | 3 of 3 |
| tag-input | duplicates added | 1 of 3 |
| slider | no clamping | 1 of 2 |
| switch | disabled ignored | 1 of 3 |
| multi-step-form | no required-field validation | 1 of 1 |
| tree-view | ArrowLeft doesn't move to the parent | 1 of 2 |
| drawer | focus not restored on close | 1 of 3 |
| number-input | Increase never disabled | 1 of 3 |
| date-picker | focus not returned to the toggle | 1 of 2 |
| multi-select-listbox | values not in option order | 2 of 3 |

## Typecheck

`tsc` 7.1.2 (`--noEmit`, strict, the template's `tsconfig.json`) passes on the template, all checks, all
references and all alternates.

## Reproduce

```sh
cp -r template /tmp/b23/proj && (cd /tmp/b23/proj && npm install)
node checks/validate.mjs            # all tasks, or name task ids
node checks/mutants.mjs
```
(`B23_PROJECT` overrides the project path.)
