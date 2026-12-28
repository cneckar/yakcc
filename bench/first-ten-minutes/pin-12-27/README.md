# The guide's three requests, ten runs each, on the pin of 12-27

`run.sh` was run at 23:15 UTC 12-27 on main b0423755 (`starter-pack-2026-12-27-2fb50d96a6f4`, cneckar/yakcc#2749). The setup is the same as `../pin-12-26-last`:
- Haiku and a scratch HOME.
- `init --local`.
- The CLI packed from that checkout and served from a local registry (`registry.cjs`).
- Each request run in a fresh copy of one initialized project.

`rows.jsonl` holds `score.cjs`'s row per session. `calls.jsonl` holds, from the session transcripts (`calls.cjs`):
- every yakcc tool call, with its answer;
- every Edit or Write the session made after its first fetch.

Project paths in it read `<project>/`. The transcripts themselves are not committed.

| request | fetched | kept (the name defined at the end) | lookup | 12-26's last pin |
|---|---|---|---|---|
| 1, bytes as `1.31KB` | 6/10 | 6 | `reuse` in 6, `none` in 4 | 6/10 fetched, `none` in 4 |
| 2, `1h 2m 3s` | 0/10 | 0 | `none` in 10 | 0/10, `none` in 9 |
| 3, JSON Pointer token | 9/10 | 9 | no lookup; the fetch came from the prompt hook's card | 8/10 |

**Request 1's four `none` endings:** the agent's examples asked for fixed decimals (`1.00KB`, `1.00MB`). `bytes`'s `format` called with one argument writes `1KB`, so `none` is right for those examples. The request itself doesn't fix that format.

**Kept unchanged, read from `calls.jsonl`** (criterion 6, steward 01:40 UTC 12-27). 15 sessions fetched into a file:
- **10 left the module exactly as written:** all 6 `bytes` (5 `format`, 1 the whole `bytes`), and 4 of the 9 `escapeToken`.
- **5 added a doc comment above `escapeToken`** (q3 runs 1, 2, 5, 6, 9), each with the same signature and nothing else changed.
- **None renamed it.** On 12-26's last pin, 1 of 14 did.
- **Outside the 15:** in q3 run 4 the agent fetched without `into` (the answer carried the source) and wrote its own copy, named `escapeJsonPointerToken`.

There is no automatic diff: the count is a reading of each post-fetch Edit and Write, the same reading as `../pin-12-26-last`.
