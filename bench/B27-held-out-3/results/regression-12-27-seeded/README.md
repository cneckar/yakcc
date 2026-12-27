# Set 3's direct-call check again, with the seed's readable texts (12-27)

**What changed from 12-26:** the same check as [`regression-12-26`](../regression-12-26/): the same
tasks, builds, pairing and bar. That run's registries lacked `readable-seed.json`, which `init` writes
beside the registry from the seed. B25's `make-registry` and B18's `setupProject` now carry it
(cneckar/yakcc#2714). So this run is on the release's own path: a fresh install reads each first fetch's
text, where 12-26 computed it. The steward ruled on the re-run at 03:45 UTC 12-27 (#1667).

- **old:** eec7a653, the build before the fetch change, over its own pinned pack (no readable texts).
- **new:** 1f89a6c9, the pin `starter-pack-2026-12-26-ae3161b2f038`, over its pinned pack with
  `readable-seed.json` and the search index. It ran main's B18 harness (with #2707 and #2714).
- **The run:** Haiku, `--arms yakcc --seeds 10`, one session at a time, the build order alternating
  per task.
- **The bar:** job rate not lower.

| build | pretty-duration | split-set-cookie | cookie-parse | semver-strict | job rate | pass | refused / timed out |
|---|---:|---:|---:|---:|---:|---:|---:|
| old | 4/10 | 10/10 | 10/10 | 10/10 | **0.85** (34/40) | 40/40 | 0 / 0 |
| new | 5/10 | 10/10 | 10/10 | 10/10 | **0.875** (35/40) | 40/40 | 0 / 0 |

**Met.** On 12-26 the same check gave 38 against 36, on the harder path.

**What the new build's fetches answered** (`yakcc-calls.new.jsonl`):
- **36 of 41 were `readable`, read from the seed's texts.** The other 5 were fetches without `into`,
  whose answer carries the source.
- **The old build's 41 fetches all carried the source in the answer.** It predates the readable texts.

**Interruptions.** The session's worker restarted five times during the run (03:31, 04:41, 04:52,
05:04, 05:14 UTC). Each restart killed the runner, and it was resumed from its rows:
- **What a restart costs:** `run.mjs` skips each task, seed and build already recorded, so a restart
  loses only the session in flight.
- **Set aside:** after the second and third restarts I set aside the new build's partial
  semver-strict rows (2, then 6 sessions, all passing) before I saw that the runner resumes by itself.
  That task was then run whole.
- **Every row here is from one uninterrupted session.**

**Files:**
- `rows.{old,new}.jsonl` are the runner's rows.
- `yakcc-calls.{old,new}.jsonl` hold every yakcc tool call with its answer, from the session
  transcripts, via `extract.cjs`. The transcripts are not committed.
- `run.sh` is 12-26's with a `SKIP` for resumed arms.
- **To score:**
  `YAKCC_REGISTRY_PATH=<build's registry> node ../regression-12-26/score.mjs <checkout> rows.<build>.jsonl`
  (it reads the transcripts).
