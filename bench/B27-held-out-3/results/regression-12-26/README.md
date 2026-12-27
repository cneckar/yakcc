# Set 3's direct-call tasks: a regression check, 12-26

**A regression check on tasks already read, not a measurement of reuse.** Set 3 was run and read on
12-25 (`../score.json`); nothing was tuned on it. The steward asked for this run at 17:45 UTC 12-26
(#1667) after the fetch began writing `yakcc emit`'s text: does the fetch change lower the job rate
on the path the release ships (the pinned pack)?

- **Builds:** old = eec7a653 (pin `starter-pack-2026-12-25-8a1e2f642e24`; a fetch wrote the raw
  lowering); new = the pin of 12-26, 1fe4870b (`starter-pack-2026-12-26-7c72b5844e68`), run on its
  pull request's head ac55f11a, whose tree outside `bench/` is identical.
- **Sessions:** set 3's four direct-call fit tasks (`pretty-duration`, `split-set-cookie`,
  `cookie-parse`, `semver-strict`), 10 seeds, the yakcc arm, harness 2, Haiku. Each build over a
  fresh install of its own pinned pack (B25's `make-registry`), one session at a time, the build
  order alternating per task (`run.sh`). `tasks.mjs` and B25's `job.mjs` are byte-identical on both.
- **Scoring** (`score.mjs`): a session does the job if a fetch whose answer wrote a module (not an
  error, a timeout, `{"error": …}` or `"ready": false`; #2687, #2692) fetched a module that does the
  task's job as served (`doesJob`). Bar: job rate not lower.

| task | old: job | new: job | pass (both) |
|---|---|---|---|
| `pretty-duration` | 6/10 | 8/10 | 10/10 |
| `split-set-cookie` | 10/10 | 10/10 | 10/10 |
| `cookie-parse` | 10/10 | 10/10 | 10/10 |
| `semver-strict` | 10/10 | 10/10 | 10/10 |
| **all** | **36/40 (0.90)** | **38/40 (0.95)** | 40/40 |

**Met.** Every fetch on both builds wrote a module (none refused, none timed out). Spend $0.419
against $0.428. The six sessions without a job (4 old, 2 new, all `pretty-duration`) never fetched.

**Files:** `rows.{old,new}.jsonl` are the runner's rows. `yakcc-calls.{old,new}.jsonl` hold every
yakcc tool call of each session with its input and answer, taken from the session transcripts. The
transcripts themselves are not committed: they carry the operator's session context.

The preflight refused the first new-build invocations (it probed a glue-shaped task; fixed by
#2695), so the new build ran after a restart; the old build's sessions from before it stand.
