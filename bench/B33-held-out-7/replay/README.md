# Set 7's lookups replayed on main d6ee8a95 (gate 2, #2347)

Development evidence for gate 2 (unprompted reuse ≥ 0.85 on a fresh set), kept at the steward's word (#1667, 04:00 UTC 01-02). It is **not a reading of any bar**: set 8, drawn by lane:c and frozen before its run, decides the gate.

**What ran.** No session ran. For each of set 7's 180 sessions on bar 1's six tasks (`results/held-out-7.main-af6e0083.jsonl`), the session's last `yakcc_lookup` input (its need and its own examples) was sent to `makeLookupTool()`, built from main `d6ee8a95`. The registry was made by `bench/B25-held-out-lift/harness/make-registry.mjs` from the pin `starter-pack-2027-01-02-332d76738507`, its asset sha256 `49865c5c…` as pinned, with `YAKCC_AIRGAP=1`.

```
YAKCC_REGISTRY_PATH=<registry.sqlite> node bench/B33-held-out-7/replay/replay.mjs . bench/B33-held-out-7/results/held-out-7.main-af6e0083.jsonl all
```

Each row in `replay.main-d6ee8a95.jsonl` holds the task and seed, whether the session was a miss (fetched nothing), the decision it got (`before`) and main's (`after`, with the id), whether that is `reuse` of the task's own module (`ownReuse`), the top candidate's example count, and the answer's first line. Rows whose session made no lookup say so.

**Read (#2347):**

| | sessions | main answers `reuse` with the task's own module |
|---|---:|---:|
| set 7's misses | 38 | 35 |
| set 7's hits that made a lookup | 120 | 120 |
| set 7's hits with no lookup | 22 | not replayed |

- **26 of the 35 are `parse-text-patch-hunks`.** That's #2935's rule: a function-valued key the example leaves out is set aside. 8 of the 35 are `reuse` answers the sessions had already been given and declined.
- **The 3 still `none`** are on examples the sessions wrote wrong:
  - `deep-merge-config-objects` seed 24;
  - `describe-cron-schedule-in-english` seed 27;
  - `deep-merge-config-objects` seed 0, whose postcondition holds only on its third example.
- **The time budget varies:** a row whose candidates did not all run within it can read `unread` on one run and `none` on another.
