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

`tasks.mjs`, written 12-22 after the stack was frozen at **2c253abe** (posted on #2347), before any
session ran on it. 12 tasks in B14's shape (`id`, `size`, `spec`, `cases`), plus `class`:

| class | tasks | sizes |
|---|---|---|
| `fit`: an admitted root of the pack does the core (`lib.id` names it) | fnv64-hex, duration-parts, set-cookie-parse, fill-route, line-diff-counts, uuid-v6-to-v1 | 2 medium, 4 large |
| `none`: no admitted root does the core | luhn-valid, roman-to-int, hex-color-rgb, word-wrap, edit-distance, iban-valid | 3 small, 2 medium, 1 large |

- **Fit tasks:** the cases are the named module's own answers, from the bundle the product serves. Each fit task's reference glue passes all its cases on that bundle.
- **None tasks:** each has a reference solution that passes all its cases.
- **Left out:** the README's three examples (prettyBytes, prettyMilliseconds, crc32) and B18's tasks.
- **Class:** set from `bench/starter-pack/admitted.json` when the task was written, and never changed after.

## Running it (once)

    node bench/B25-held-out-lift/harness/make-registry.mjs --seed-file <starter pack .br>
    bash bench/B25-held-out-lift/run.sh held-out 30

The registry is `yakcc init` from the pinned pack in an empty git project, then
`yakcc hook-prompt --build`: 523 atoms and the module index of 105 modules. The same two files serve
every session.

## Scoring

- **Job rate:** `harness/job.mjs` answers whether a yakcc session fetched a module that does the job. It takes the bundle the product serves for each fetched module, appends the task's reference glue calling it by name, and scores the result on the task's cases, as B18 scores a solution.
  - B18's own `job.mjs` loads modules from B14's package fixtures, which hold none of the pack's packages, so B25 can't use it.
  - **What `doesJob` requires:** the module id must be in the row's `fetched`, which since cneckar/yakcc#2687 holds only fetches whose answer handed a module over. A fetch that was refused (`{"error": …}`), timed out at the client's 60 s, or got no answer is in `fetchAttempts` only and never counts as a job. `doesJob` loads the module from the registry, not from the session's file, so before #2687 a refused fetch of a module that does the job would have counted as one. Through 12-25 no fetch was ever refused, so the published rates stand.
- **Cost:** per session, from B18's rows (Claude Code's own `total_cost_usd`).
- **The none-class cost bar:** judged paired by task and seed.

## What each session records

B18's row, and per task (`harness/hook-cosine.mjs`, offline, with the product's own built search
over the registry the install wrote):
- the best card's cosine as the prompt hook would show it (`top1_cos`, `shown_max_cos`), and the
  shown ids;
- the task's `class`.

That is the held-out check the steward asked for on 12-22 09:30, before any hook-card floor is
reconsidered: the fit/none separation measured on tasks the floor was not tuned on.
