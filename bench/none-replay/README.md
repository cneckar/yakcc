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
YAKCC_REGISTRY_PATH=<pin registry.sqlite> node bench/none-replay/replay.mjs [out.json]
```

The registry comes from `bench/B25-held-out-lift/harness/make-registry.mjs --seed-file <pack .br> --out <dir>`. The packages must be built.

**Exit code:** 1 when a decided module fails its task's cases and isn't in `KNOWN`. Each `KNOWN` entry names the ruling that accepted it. Known cases are still listed on every run, marked `[known]`.

**On the pin of 12-27** (`starter-pack-2026-12-27-2fb50d96a6f4`), main with same-result examples:
- 44 lookups, 2 `reuse`.
- Both are `edit-distance` on its first four cases (sets 1 and 3), the known OSA distance. With all of its cases, the answer is `none`.
- `iban-valid` on its first four cases answers `same-result-examples`.
