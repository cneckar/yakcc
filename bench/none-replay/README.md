# The none-task replay

A standing check, from the steward's ruling at 01:45 UTC 12-28 (cneckar/yakcc#2347). Run it against each new pin's fresh-install registry.

**Why it exists:** a none task is one whose job no module in the pack did when the task was written. A larger pack can add a module that does the job, or one that only looks as if it does. On 12-28, replaying old none tasks on the pin of 12-27 found two wrong `reuse` decisions in one night:
- `edit-distance`: the textbook examples were reproduced by an optimal string alignment distance, which differs from Levenshtein.
- `iban-valid`: four all-`true` examples were reproduced by `isString`.

**What it does:**
- Takes every none task of held-out sets 1–4 (`B25`–`B28`).
- Looks each one up twice: with its first four cases as examples, and with all of them.
- Uses a two-minute budget, so the decision doesn't depend on which candidates the budget let run.
- Lists every `reuse`, and judges it by calling the decided module directly on all of the task's cases.

```bash
YAKCC_REGISTRY_PATH=<project>/.yakcc/registry.sqlite node bench/none-replay/replay.mjs [--out rows.json] [--summary file]
```

The registry is a project's after `yakcc init --local`, which seeds the pinned pack. The packages must be built. The nightly runs it this way (job `none-replay`) and passes `$GITHUB_STEP_SUMMARY` to `--summary`.

**Exit code:** 1 when a decided module fails its task's cases and isn't in `KNOWN`. Known cases are still listed on every run, marked `[known]`.

**The known list** (the steward, 03:40 UTC 12-28):
- Each entry names the ruling that accepted it, and what would remove it.
- The list's length is printed in the nightly's summary, so it can only be seen to grow.
- Two entries on 12-28: `edit-distance` in sets 1 and 3, on its first four cases. They come off when an example or an evidence line separates Levenshtein from the optimal string alignment distance on those four cases, or when a session's examples are required to include one.

**On the pin of 12-27** (`starter-pack-2026-12-27-2fb50d96a6f4`), main with same-result examples, on the bench registry and again on a project after `init --local`, alike:
- 44 lookups, 2 `reuse`.
- Both are `edit-distance` on its first four cases (sets 1 and 3), the known OSA distance. With all of its cases, the answer is `none`.
- `iban-valid` on its first four cases answers `same-result-examples`.
