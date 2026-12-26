# The first ten minutes, as recorded

Sessions from following [docs/FIRST-TEN-MINUTES.md](../../docs/FIRST-TEN-MINUTES.md) on a scratch machine (#2634). They are records, not a suite: nothing here is scored or gated.

- `crc32-session.jsonl`: the guide's old request 3 on main d2fa34d7, 12-25, with Haiku, as `claude -p --output-format stream-json` wrote it. Token-stream events and machine paths were removed. The lookup decided reuse of `@allex/crc32` on three ASCII examples; the agent read the module, found it hashes UTF-16 code units, removed it and wrote its own. [docs/BENCHMARKS.md](../../docs/BENCHMARKS.md) tells it ("Seen: examples that cannot tell the difference …").
