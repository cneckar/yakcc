# The guide's three requests, ten runs each, on 12-26's last pin

`run.sh` as run at 00:12 UTC 12-27 on 1f89a6c9 (`starter-pack-2026-12-26-ae3161b2f038`):
- Haiku, a scratch HOME, `init --local`, and the CLI packed from that checkout and served from a
  local registry (`registry.cjs`).
- Each of the guide's three requests run in a fresh copy of one initialized project.

`rows.jsonl` is `score.cjs`'s row per session. `calls.jsonl` holds every yakcc tool call with its
answer, and every Edit or Write the session then made to the file a fetch wrote into, from the
session transcripts. The transcripts themselves are not committed.

| request | fetched | kept (the name defined at the end) | lookup |
|---|---|---|---|
| 1, bytes as `1.31KB` | 6/10 | 6 | `none` in 4 |
| 2, `1h 2m 3s` | 0/10 | 0 | `none` in 9, `unread` in 1 |
| 3, JSON Pointer token | 8/10 | 7 | `none` in 1 |

**Kept unchanged, read from `calls.jsonl`** (criterion 6, steward 01:40 UTC 12-27): 14 sessions
fetched into a file.
- **12 left the module exactly as written:** all 6 `bytes` (4 `format`, 67–69 lines; 2 the whole
  `bytes`, 103), and 6 of 8 `escapeToken`.
- **q3 run 9 added a doc comment above `escapeToken`** and changed nothing else.
- **q3 run 2 renamed it** `escapeJsonPointerToken`, with a doc comment and the same body.
- **Outside the 14:** in q3 run 6 the agent fetched without `into` (the answer carried the source)
  and wrote its own copy under another name.

There is no automatic diff: the count is a reading of each post-fetch Edit and Write, the same
reading as 12-26's 9 of 14 on the first pin.
