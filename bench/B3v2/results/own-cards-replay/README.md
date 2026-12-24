# B (`own-cards-free`) on cost run A, by replaying the prompt hook (#2346, steward 12-24 14:45)

Cost run A's transcripts were not kept, so the part of the hook inputs that decides B was recomputed:
each B3 v2 session gets one prompt, so the prompt hook ran once, on the request text, against the
repository's shave.

- `cards.mjs`: shaves each repository at cost run A's build (2c253abe, a checkout at `/tmp/yk-c2`)
  with the B3 v2 harness, builds the prompt index, and runs `yakcc hook-prompt` on each of the 94
  requests in `cost/sample.json`. Output: `cards.jsonl` (task, shave parent, shown ids, the context).
- `pkgnames.json`: every `package.json` name at each task's parent commit (`taskparent.json`).
- `score.mjs`: judges each shown id own or not with the gate's `isOwnPackage` rule against the files
  each session changed, and splits cost run A's `gate.held` events by it. Output: `score.json`,
  `score.txt`.

Paths in the scripts are the machine's where it ran; the outputs are what the decision record quotes
(DEC-V3-DISCOVERY-D4-001, "The gate and the project's own code").
