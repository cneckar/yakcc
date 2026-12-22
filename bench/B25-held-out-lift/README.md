# B25: autonomous lift on held-out tasks (#2345 exit criterion 5, #2347 item 4)

The release's last reuse bar, on the shipped stack: a fresh `yakcc init` with the starter pack, the
real MCP server and hooks, a small model, no forced prompting, on tasks written **after the stack is
frozen** (B21's rule: a set read once is no longer held out).

Bars (#2345):
- job rate ≥ 0.85 over the tasks with something to reuse (class `fit`);
- B16's parity holds (run beside this, as B16 runs);
- where there is nothing to reuse (class `none`), the yakcc session costs ≤ 1.05× a plain one,
  paired by task and seed.

## The task set

`tasks.mjs` is empty until the stack is frozen. Each task, written then, has B14's shape
(`id`, `size`, `spec`, `cases`, as B18's runner scores them) and one more field:

- `class`: `fit` when an admitted module of the pack does the task's core, `none` when nothing in
  the pack does. The class is set when the task is written, from the pack's admitted list, before
  any session runs; it is not changed after.

## What each session records

B18's row, and per task (`harness/hook-cosine.mjs`, offline, with the product's own built search
over the registry the install wrote):
- the best card's cosine as the prompt hook would show it (`top1_cos`, `shown_max_cos`), and the
  shown ids;
- the task's `class`.

That is the held-out check the steward asked for on 12-22 09:30, before any hook-card floor is
reconsidered: the fit/none separation measured on tasks the floor was not tuned on.
