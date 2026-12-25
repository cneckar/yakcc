# B26: held-out set 2 (#2347; steward's rulings of 12-22 19:20 and 12-24 23:40)

Held-out set 1 (B25) was read once and is spent. Set 2 judges how a session behaves on the shipped stack, on tasks nothing was tuned on. It runs **once**, on harness 2.

## Status: written, not yet run

lane:core posted **"frozen at 5e616a0d, pin `starter-pack-2026-12-25-8025552b3630`, 93 roots"** on #2346 at 02:27 UTC 12-25. `tasks.mjs` was written after that post and committed before any session ran:

| class | tasks | sizes |
|---|---|---|
| `fit`: an admitted root of the pin does the core (`lib.id` names it) | lru-ops (`createLRU`), brace-expand (`expandBraces`), scc-groups (`computeStronglyConnectedComponents`), route-match (node-match-path's `match`), gitignore-glob (`gitignoreToMinimatch`), line-tokens (diff's `tokenize`) | 3 large, 3 medium |
| `none`: no admitted root does the core | rle-encode, balanced-brackets, caesar-shift, base32-encode, spiral-order, calc-expression | 3 small, 2 medium, 1 large |

- **Fit cases:** the named module's own answers, from the bundle the product serves, with the reference glue. Each fit spec was also checked with an independent from-scratch solution that passes every case, so a session that writes the code itself can pass too.
- **Inputs left out:** inputs where a module does something a spec could not state, such as `lru.min`'s `keys()` order (the original package does the same), node-match-path on `/:a-:b`, and an anchored `/*` gitignore pattern.
- **None tasks:** each has a reference solution that passes all its cases. Base32's cases are RFC 4648's test vectors, plus two UTF-8 cases checked by hand.
- **Roots and ideas left out:** set 1's tasks and roots; the README's examples; every root or task idea an earlier benchmark used (B14, B16, B18–B22: canonical emails, retry delays, toposort, the semver family); and `toAsciiDomain`, which is a wrapper over the platform's `URL`, so the module does not do the core itself.
- `harness/check-tasks.mjs` passes all 12 on this set's registry.

The freeze was named only after three things were on main (steward, 23:40 UTC 12-24 on #2346):
1. lane:core's PR taking `parseSetCookie` and `prettyBytes` out of the pack;
2. the repeated-names pair (cneckar/yakcc#2599 with lane:core's shave half);
3. cneckar/yakcc#2604 (the machine reruns in admission).

Then lane:core posts "frozen at <commit>, pin <tag>, N roots" on #2346. Only after that are the tasks written, against that pin's roots and before any session runs. `run.sh` and `score.mjs` refuse to start while `tasks.mjs` names no freeze.

## Design (fixed before any task exists)

- **Arms:** `plain`, `default` (the shipped yakcc defaults), `near-module` and `show-outputs`. The last two are `YAKCC_ARM`, off by default.
- **Seeds:** 30 per task and arm. The model is Haiku. Harness 2 (`B18_HARNESS=2`): a session may run its own code in its working directory.
- **Tasks:** B25's shape. Each task's class is set from the pin's `bench/starter-pack/admitted.json` when the task is written, and never changed:
  - `fit`: an admitted root does the core, named by `lib`, with `referenceGlue`;
  - `none`: no admitted root does.
- **Registry:** a fresh `yakcc init` from the pinned pack, then `hook-prompt --build`. The same two files serve every session.

## Measures (`score.mjs`, as the steward listed them)

- **Job rate over fit tasks, per yakcc arm, against 0.85.** A session does the job if it fetched a module that, as served, passes the task's cases with the reference glue. This is B25's `harness/job.mjs`, run on this set's registry. Each rate comes with its 95% interval over tasks.
- **Each arm against default, by the paired rule over tasks:** per task, the mean over seeds of the arm minus default; then the mean and a 95% bootstrap interval over tasks (seed 2347). Reported for the job rate on fit tasks and for pass on all tasks.
- **Total spend over plain,** as a ratio of totals, with its 95% interval from resampling tasks. Also given split by class.
- **The fetched / not-fetched split** per arm: sessions, pass rate and mean dollars.
- **`yakcc: NONE` markers left in the final code.** The bar is 0.

Nothing is tuned on the set after it is read. The fill's re-pin lands afterwards as a pack change, and the release notes say set 2 ran on the N-root pack.

## Running it (once, after the tasks are written)

```
node bench/B25-held-out-lift/harness/make-registry.mjs --seed-file <pinned pack .br> --out bench/B26-held-out-2/.cache
node bench/B26-held-out-2/harness/check-tasks.mjs   # every task's shape, class and reference, before any session
bash bench/B26-held-out-2/run.sh plain
bash bench/B26-held-out-2/run.sh default
bash bench/B26-held-out-2/run.sh near-module
bash bench/B26-held-out-2/run.sh show-outputs
node bench/B26-held-out-2/score.mjs
```

**Scorer dry run (12-24, before any task exists):** on B25's own rows, standing in for the arms, `score.mjs` gives B25's published job rate (0.567). An arm made worse on purpose comes out below default, with its interval below 0. An identical arm gives a difference of 0.

**Task checker dry run (12-25):** `harness/check-tasks.mjs` ran on B25's tasks against the B25 registry, plus three tasks broken on purpose. It refuses all three:
- glue that computes otherwise;
- a none reference that fails its cases;
- a lib that is not admitted.

It passes B25's tasks, apart from one correct finding: `line-diff-counts`' `diffLines` is not in today's `admitted.json`, because B25 was written against an older pack.
