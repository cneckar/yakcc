# pack-first on cost run A's lookups (#2346, steward 12-24 07:10 and 16:40)

`pfreplay.mjs <repository>` shaves the repository at cost run A's build (2c253abe, a checkout at
`/tmp/yk-c2`) with the B3 v2 harness, then runs each `yakcc_lookup` cost run A's sessions made there
(the rows' `yakccTrace`) under `default` (the old order then) and `pack-first`, on one build. One
repository per process: the module index is cached per process. `score.mjs` counts how each ended;
"unread for lack of time" is an unread whose answer names the time budget. Rows: `replay.jsonl`
(with the candidate ids each answer showed); totals: `score.txt`. Timing is not compared: the first
lookup in each process loads the model.
