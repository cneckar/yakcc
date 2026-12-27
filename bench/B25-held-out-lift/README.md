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

## `duration-parts` is mis-classed (steward, 13:45 UTC 12-27, #1667)

The task was classed `fit` from the module's own answers. But its spec asks for more than the module does.
- **The spec's words:** "Only seconds may be fractional (`PT0.5S`). Throw an Error when `text` is not such a duration, including `P` or `PT` alone, a missing `P`, or a fraction in any part but seconds."
- **The module, `iso8601-duration@2.2.0`'s `parse`,** run on four inputs the spec rules out:

| input | the spec | the module |
|---|---|---|
| `PT1.5H` | throws (a fraction in hours) | `hours: 1.5` |
| `P1Y0.5M` | throws (a fraction in months) | `years: 1`, the month dropped |
| `P1D2H` | throws (hours before `T`) | `days: 1`, the hours dropped |
| `P1DT` | throws (`T` with nothing after it) | `days: 1` |

- The task's own cases throw only where the module throws: `P`, `PT`, `1D`, `P1.5Y`, `P0.5D`.

**What this did on 12-22:**
- 12 of the 30 yakcc sessions missed. In every one, the deciding lookup ran all five candidates on the agent's examples, none passed, and it answered `none`.
- All 12 sessions' own code throws on all four inputs above, as the spec asks.
- A session whose examples test the spec's rule is refused that module, and should be. Reusing it for this spec would be a false reuse.

**So:**
- `results/direct.mjs` still counts `duration-parts` among set 1's four direct tasks: 0.78, as measured.
- The re-run on the pin of 12-28 has its bar on the other three, `fnv64-hex`, `set-cookie-parse` and `uuid-v6-to-v1`: together 0.85 or more. That bar was stated before any of its sessions ran.
- `duration-parts` runs as well and is reported beside the three.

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
