# Wave 1, first pass: superseded, used for nothing

These are wave 1's first 59 sessions (cneckar/yakcc#2793, 12:17–12:51 UTC 01-02). They are kept as
the record of what was run, and are **not** used by any table, by admission, or by wave 2's registry.
The wave was rerun (`../wave-1.jsonl`) on the steward's ruling (#2793, 13:05 UTC 01-02).

Why they are superseded:

- **The reuse gate was blind.** The harness ran `claude -p --no-session-persistence`. With it, the
  hooks are handed a transcript path that is never written, and the gate and the session-end counts
  read the transcript. So no write was held, and `session.end` counted 0 writes and 0 turns. The
  yakcc arm here measures the lookup tool without the gate, not the product (fixed in #2973).
- **Isolation could not be shown.** Projects were inside the checkout, with the briefs' references and
  hidden tests a few directories up, and no transcript or stream was kept. One session wrote a file at
  the repository's root (fixed in #2972).

`wave-1.jsonl` carries two Go rows rescored by `harness/rescore.mjs` (each with `rescored.was`).
`admit-1.jsonl` is the admission input as far as it had been read when it was stopped. Machine paths
are replaced by `<repo>`, `<setup>` and `<scratch>`.
