# Set 1 on tonight's pin (12-27)

The steward's rulings (cneckar/yakcc#1667, 13:15 and 13:45 UTC 12-27): set 1's four direct tasks on the
pin, 30 seeds each, on the install path with the seed's texts. The bar was 0.85 on `fnv64-hex`,
`set-cookie-parse` and `uuid-v6-to-v1` together, scored by `harness/job.mjs`, with `duration-parts`
reported beside it and the `ambiguous` endings counted. After this run the steward took
`set-cookie-parse` out of the bar (00:05 UTC 12-28, cneckar/yakcc#2347): its module left the pack on
12-24, so it is a nothing-to-reuse task. `score.mjs` scores the bar as ruled. Set 1 has been read before, and nothing is tuned on it.

- **Build:** main at 302a4206 (cneckar/yakcc#2749). Its `packages/` match dc5673cc, where the build was made.
- **Pack:** `starter-pack-2026-12-27-2fb50d96a6f4`. The registry is a fresh install of that seed (B25's
  `make-registry.mjs`).
- **Sessions:** Haiku, harness 2, no hooks, one at a time.
- **Memory limit:** `NODE_OPTIONS` carried no `--max-old-space-size`, so the server's caps apply as they do
  for a user.
- **To reproduce:** `SET1_OUT=<dir> SEEDS=30 bash run.sh <checkout at the pin> [model cache]`.

## Result: 35 of 60, 0.58. The bar is not met.

On the three tasks first named, 35 of 90 (0.39).

| task | sessions | fetched a module doing the job | passed |
|---|---:|---:|---:|
| `fnv64-hex` | 30 | 30 | 30 |
| `set-cookie-parse` | 30 | 0 | 30 |
| `uuid-v6-to-v1` | 30 | 5 | 30 |
| **the bar: `fnv64-hex` and `uuid-v6-to-v1`** | 60 | **35 (0.58)** | 60 |
| `duration-parts` (beside) | 30 | 23 | 30 |

Every session passed, with or without a module. No session fetched a module that does not do the job.
12-22's rows read 94 of 120 on the same four tasks (`direct.json`), on the stack of that day.

## Why each miss happened (`causes.txt`, from `causes.mjs`)

**`set-cookie-parse`, 0 of 30: the task's module is not in the pack.**
- `cookie-es`'s `parseSetCookie` left the pack on 12-24, by the steward's ruling on roots that read
  the machine. It reads local time: `new Date` of a value that may be a string (`bench/starter-pack/README.md`,
  "What the stage reads of the machine"). Neither this pin nor the one before it holds it.
- 29 sessions got `none`, which is the right answer for this pack, and wrote it themselves. One did not read
  the lookup's answer.
- The steward took it out of the bar on that reading (00:05 UTC 12-28). The other two read 35 of 60 (0.58).

**`uuid-v6-to-v1`, 5 of 30.**
- **20 ended at `none` because the session's own example was wrong.**
  - In 18 of them, the expected output is not the conversion of the example's input.
  - In 2, it is the conversion in uppercase, where the spec asks for lowercase.
  - In each, `causes.mjs` computes the true conversion (RFC 9562) and compares it with the expected output.
  - The lookup listed both packages' `v6ToV1` and said `none`. That answer is right for the examples it
    was given.
- **5 got `ambiguous` with right examples and fetched nothing.** Both `uuid@14.0.3`'s and
  `react-native-uuid@3.0.0`'s `v6ToV1` reproduce every example. The answer asks for an example that tells
  them apart, and the session wrote the function itself.
- **5 fetched `uuid@14.0.3`'s `v6ToV1`.** Four did it after one `ambiguous`. One did it after correcting
  its examples once.
- `ambiguous` was the last decision in 9 sessions.

**`duration-parts`, 23 of 30 (beside the bar).**
- 23 fetched `iso8601-duration`'s `parse`.
- **6 of the 7 `none` endings are the mis-classification written up in `../README.md`.** The spec allows
  a fraction only in seconds; the module accepts `PT1.5M` and `PT1.5H`, and the session's example said that
  should throw.
- **In the seventh, the session's own postcondition failed.** It wrote
  `out.years === 1 && … && out.seconds === 6`, which cannot hold on its `PT0.5S` example. The answer
  reported this as that example's output not matching, and printed two equal values. The message is
  wrong there and is being fixed in the lookup (cneckar/yakcc#2347).

## Files

| file | what it holds |
|---|---|
| `rows.jsonl` | the harness's rows |
| `job.json` | `job.mjs`'s counts |
| `score.json` | `score.mjs`'s bar as ruled, `duration-parts` and `set-cookie-parse` beside, and each session's last lookup decision |
| `yakcc-calls.jsonl` | every yakcc tool call and answer, from the transcripts (`ladder-12-27/extract.cjs`) |
| `causes.txt` | `causes.mjs`'s tally of how each session ended |
