# B23: do the UI components a session writes already exist? (cneckar/yakcc#2284)

This is the part of the #2284 experiment that has to be fixed **before any session runs**: the tasks, their
rendered checks, the empty project the sessions start in, and the pinned set of open component sources the later
lookup searches. No Claude session has been run and no lookup has been done.

The question: when a coding session writes UI components in a **new** React project, do equivalents already
exist in open component libraries? (#2232 found 0 of 34 functions already existed, but in established
repositories, where a session imports the project's own `Button`. The opportunity #2284 asks about is
**across** projects.)

## The bar, from #2284, word for word

> - **Lookup, list committed first:** for each component a session writes of more than `ROUTE_LINES` lines, is there a component in a fixed set of open component sources (chosen and pinned before the run) that passes the same rendered check with at most a thin wrapper?
> - **Bar:** at least 1 in 3 components have such an equivalent. Below that, component reuse waits behind everything else and this issue says so. At or above it, the next step is item 2 and item 3 on the smallest slice (compiled output of one component library, the rendered oracle), with its own bars.
> - Also reported: what the sessions' own components fail of the rendered check (keyboard and accessibility misses are the argument for reusing a tested one).

For this run the two open numbers are fixed as: **at least 1 in 3 components the sessions write, of more than
15 code lines, have an equivalent in the sources that passes the same check with at most a thin wrapper of ≤ 15
lines.** (`ROUTE_LINES` = 15, and a thin wrapper is at most 15 lines. These values come from the B23 brief; the
issue text leaves them as a name and as "thin". The steward approved them on #1667, 12-21 07:05 UTC.)

**Recorded per component, beside its column (steward, 12-21 07:05 UTC):** whether the session installed or
imported a component or headless library on its own. Nothing in a prompt forbids that, so the list marks such a
session's components. A session that reaches for a library by itself is the plain arm already reusing, and that
changes what the 1-in-3 means. Both counts are reported: over all components, and over components the session
wrote without such a library.

**Caveat, which bears on how the results are read:** the prompts state roles, ARIA states and keyboard behaviour, so
that the checks can be fair to any implementation. That makes the sessions more likely to write accessible
components than an unprompted user would get. So "what the sessions' own components fail of the rendered check"
is a **floor**, not a typical case.

## Committed before any session

`tasks.json`, `checks/`, `template/` and `sources.json` are committed before any session runs, and none of
them may change after the first session starts. The commit that adds this directory is that fixed point.

| path | what |
|---|---|
| `tasks.json` | 20 greenfield UI tasks, `{ id, file, export, prompt }`. Prompts are plain requests: what the component does, its file path and export name, its props with types, and the keyboard and accessibility behaviour a careful developer would expect. They never name a library and say nothing about dependencies. |
| `template/` | The empty React 19 + TypeScript project a session starts in: `package.json` with exact versions, `vitest.config.ts` (jsdom, jest-dom setup), `tsconfig.json`, `index.html`, `src/main.tsx`. No UI library, headless library or CSS framework. No `node_modules` or lockfile. |
| `checks/<id>.test.tsx` | One vitest + Testing Library check per task. Each imports the task's export from `../src/<file>`, so it runs when copied into a session's project as `checks/`. It checks only what the prompt states: roles and accessible names, ARIA states, keyboard behaviour, and callback arguments, using `getByRole` and `user-event`. No class names, no DOM structure beyond roles, no text the prompt did not give. 8 to 12 assertions each. |
| `checks/reference/`, `checks/alternates/` | Two independent implementations per task that pass the checks (see below). |
| `checks/validation.md` | Validation results: reference, alternate, null stub, mutants, typecheck. |
| `checks/validate.mjs`, `checks/mutants.mjs` | Scripts that produce those results. |
| `sources.json` | The fixed set of 7 open component sources, with exact npm versions, licenses, and the shadcn/ui registry commit. |

The tasks: confirm dialog, sortable table, combobox with filtering, toast notifications (provider + hook), file
drop zone, tabs, accordion, dropdown menu button, tooltip, pagination, star rating, tag input, slider, switch,
multi-step form, tree view, drawer, number input with increment/decrement, date picker (calendar grid),
multi-select listbox.

## Sources (pinned 2026-12-21)

| source | package / repo | version | license |
|---|---|---|---|
| Radix Primitives | `radix-ui` | 1.9.1 | MIT |
| React Aria Components | `react-aria-components` | 1.23.0 | Apache-2.0 |
| Headless UI | `@headlessui/react` | 2.2.10 | MIT |
| Ariakit | `@ariakit/react` | 0.4.44 | MIT |
| Base UI (successor of MUI Base) | `@base-ui/react` | 1.10.0 | MIT |
| React DayPicker | `react-day-picker` | 10.0.3 | MIT |
| shadcn/ui registry | github.com/shadcn-ui/ui | commit `b37b8de86abf8da35698ac8a0249118959330ed6` | MIT |

## How a check is run

Copy the task's check into the session's finished project as `checks/<id>.test.tsx`, run `npm install`, then
`npx vitest run checks/<id>.test.tsx --no-file-parallelism`. The later lookup runs **the same file** against a
candidate from `sources.json` wrapped in at most 15 lines, at `src/<file>` with the task's export name.

## Validation

Every check passes on a plain reference implementation **and** on an alternate that makes different reasonable
choices, and fails on a stub that renders `null` (except the two "renders nothing when closed" tests, which a
null render satisfies by design). Breaking one behaviour of a reference at a time (21 mutants: no focus trap,
no `aria-activedescendant`, focus not returned, no clamping, and so on) fails the matching check every time.
Details: `checks/validation.md`.

## Known limits of rendered checks in jsdom

- **jsdom gaps are filled, not worked around in checks.** `template/vitest.jsdom-gaps.ts` (loaded by the
  setup file) adds what jsdom lacks and browsers have: `HTMLDialogElement.show/showModal/close` with modal
  behaviour (initial focus, Escape → `cancel` → close, Tab kept inside, as the rest of the page is inert in a
  browser), `HTMLInputElement.showPicker`, `scrollIntoView` and `matchMedia`. Without it a component built on
  `<dialog>.showModal()` or `input.showPicker()` would fail for reasons that have nothing to do with the prompt.
- **jsdom applies no stylesheet CSS.** A panel hidden only by a class in a `.css` file still counts as shown.
  Hiding by unmounting, the `hidden` attribute or inline `display: none` works. This matters for accordion, tabs
  and tree view.
- **jsdom does not simulate native stepping.** Arrow keys on `<input type="range">` or `<input type="number">`
  do nothing in jsdom. The slider prompt asks for a thumb with `role="slider"` and the number-input prompt for a
  text field with `role="spinbutton"`, so a plain implementation of either handles the keys itself.
- **Timing.** The tooltip check allows a show delay of up to about 1 s (`findByRole`); the prompt says up to
  300 ms is fine. The toast check waits up to 2 s for a 150 ms toast to go away.
