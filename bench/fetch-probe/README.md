# fetch-probe: one fetch's time, size and memory

`probe.mjs` fetches one root through a build's own MCP server, alone, and samples the server's
memory every 200 ms (Linux `/proc`). It is the check for the steward's 12-27 02:45 questions on
#1667: why a fetch on an unseeded registry took 59.7 s, wrote 4,206 lines for a 20-line function
and held 2.2 GB.

```bash
node bench/B25-held-out-lift/harness/make-registry.mjs --seed-file <starter pack .br> --out <dir>
node bench/fetch-probe/probe.mjs --registry <dir> --root 'diff@9.0.0/libcjs/patch/apply.js#applyPatches'
```

`--registry` is a directory with `registry.sqlite`, plus `readable-seed.json` when the pack has
readable texts. B25's `make-registry` writes both. A B18 fixture shave (`.cache/` after
`run.mjs --build-registry`) has no texts, which is the unseeded path.

**Readings, 12-27** (one fetch each, 4 cores). "Index" is `module-index.cache.json` beside the
registry, which `init` and a shave leave. Without it, the server's first call embeds every root.
That was 40 s of the first reading (lane:c, #1667 03:05), which is the first call after shaving a
large package.

| build | registry | index | root | first answer | lines | peak at the fetch | peak after 20 s |
|---|---|---|---|---|---:|---:|---:|
| main abf79614 | B18 fixture (unseeded) | no | `validator@13.15.35/lib/isTaxID.js#csCzCheck` | 59.7 s, `emitter` | 4,206 | 1.9 GB | 2.2 GB |
| main abf79614 | B18 fixture (unseeded) | yes | the same | 22.3 s, `emitter` | 4,206 | 1.9 GB | 2.4 GB |
| main 2e13736f | semver + validator, shaved whole (unseeded) | yes | the same | 15.4 s and 15.0 s, `emitter` | 4,206 | 1.25 and 1.28 GB | 1.59 and 1.58 GB |
| pin 1f89a6c9 | pinned pack, with its texts | yes | `diff@9.0.0/libcjs/patch/apply.js#applyPatches` | 1.4 s, `readable` | 1,585 | 0.35 GB | 1.1 GB |
| pin 1f89a6c9 | pinned pack, with its texts | yes | `@magikmaker/email-validator@0.1.0/dist/index.cjs#findingReasonCode` | 0.6 s, `readable` | 1,184 | 0.32 GB | 1.2 GB |
| pin 1f89a6c9 | pinned pack, with its texts | no | `diff@9.0.0/…#applyPatches` | 8.3 s, `readable` | 1,585 | 0.67 GB | 1.0 GB |
| pin 1f89a6c9 | pinned pack, without its texts | no | `diff@9.0.0/…#applyPatches` | 23.9 s, `emitter` | 2,759 | 1.3 GB | 1.5 GB |

- **The two pinned roots are the pack's largest readable texts** (`bench/starter-pack/readable.json`).
- **The first answer's time includes the server's start.**
- **The memory:** the "after 20 s" column is the server's start-up warm-up, not its idle size.
  Sampled every 5 s on the pin with no fetch at all, a server rises to 0.9–1.15 GB within its first
  20–25 s and then holds 523–528 MB, with or without a call. A fast answer's 20 s window falls inside
  the warm-up. On the unseeded root the fetch itself holds about 1.9 GB.
- **On a registry of two shaved packages** (semver and validator, main 2e13736f, `idle.mjs`, no call),
  the warm-up runs about 60 s, not 20–25: 540 → 674 MB by 20 s, held to 60 s, then 504 MB; and
  618 → 902 MB by 20 s, held to 55 s, then 595 MB. A fetch inside that minute stacks on it: about
  1.6 GB (the table's 1.59 and 1.58 GB), over the ship gate's 1.5 GB, where the fetch alone peaks at
  1.25–1.28 GB (#1667, 12-27).
