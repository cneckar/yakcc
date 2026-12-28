# fetch-probe: one fetch's time, size and memory

`probe.mjs` fetches one root through a build's own MCP server, alone, and samples the server's
memory every 200 ms (Linux `/proc`). It is the check for the steward's 12-27 02:45 questions on
#1667: why a fetch on an unseeded registry took 59.7 s, wrote 4,206 lines for a 20-line function
and held 2.2 GB.

```bash
node bench/B25-held-out-lift/harness/make-registry.mjs --seed-file <starter pack .br> --out <dir>
node bench/fetch-probe/probe.mjs --registry <dir> --root 'diff@9.0.0/libcjs/patch/apply.js#applyPatches'
```

The memory is the server's and its descendants' resident size together: `yakcc mcp` relaunches itself with a heap limit, so the server is a child of the process started. `--again` fetches once more after the `--idle` wait: `readable` there says the readable text was made in the background, `emitter` that it was not.

`--registry` is a directory with `registry.sqlite`, plus `readable-seed.json` when the pack has
readable texts. B25's `make-registry` writes both. A B18 fixture shave (`.cache/` after
`run.mjs --build-registry`) has no texts, which is the unseeded path.

**Readings, 12-27** (one fetch each, 4 cores). **The table's rows ran with `NODE_OPTIONS=--max-old-space-size=8192`,
which this container sets.** Node applies that limit to every worker, so the readable worker's 512 MB cap
(`resourceLimits`) was not honoured in any of them (lane:c, #1667 18:38). The rows read again with the cap
honoured (`NODE_OPTIONS` without `--max-old-space-size`) are in the second table below. "Index" is `module-index.cache.json` beside the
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
  the warm-up runs about 60 s, not 20–25. Uncapped: 540 → 674 MB by 20 s, held to 60 s, then 504 MB; and
  618 → 902 MB by 20 s, held to 55 s, then 595 MB. A fetch inside that minute stacks on it: uncapped,
  about 1.6 GB (the table's 1.59 and 1.58 GB), where the fetch alone peaks at 1.25–1.28 GB (#1667, 12-27).

**Read again with the cap honoured, 12-27 18:50** (same builds, registries and roots; `NODE_OPTIONS=--use-openssl-ca`):

| build | registry | index | root | first answer | lines | peak at the fetch | peak overall | uncapped (table above) |
|---|---|---|---|---|---:|---:|---:|---|
| main 2e13736f | semver + validator, shaved whole (unseeded) | yes | `validator@13.15.35/lib/isTaxID.js#csCzCheck` | 15.0 s and 15.0 s, `emitter` | 4,206 | 911 and 910 MB | 1,189 and 1,170 MB | 1.25 and 1.28 GB; 1.59 and 1.58 GB |
| pin 1f89a6c9 | pinned pack, with its texts | yes | `diff@9.0.0/…#applyPatches` | 1.6 s, `readable` | 1,585 | 345 MB | 1,071 MB | 0.35 GB; 1.1 GB |
| pin 1f89a6c9 | pinned pack, with its texts | yes | `@magikmaker/email-validator@0.1.0/…#findingReasonCode` | 0.7 s, `readable` | 1,184 | 324 MB | 1,085 MB | 0.32 GB; 1.2 GB |
| pin 1f89a6c9 | pinned pack, without its texts | no | `diff@9.0.0/…#applyPatches` | 22.0, 21.9 and 22.9 s, `emitter` | 2,759 | 1,568, 1,363 and 1,595 MB | 1,764, 1,363 and 1,623 MB | 1.3 GB; 1.5 GB (and 1,561 MB once more at 18:50) |

- **With the cap honoured, the two-package fetch is under the ship gate's 1.5 GB:** about 1.2 GB with the warm-up,
  0.91 GB at the fetch.
- **Idle, no call, capped:** on semver + validator, 522 → 807 MB by 20 s, held to 55 s, then 570 MB; and
  518 → 789 MB, held to 55 s, then 535 MB. On the pinned pack, 745 → 905 MB by 15 s, then 528 MB from 30 s.
- **The pin without its texts or its index varies, cap or not (1.36–1.76 GB):** without an index the server's first
  call embeds every root in the main process, which no worker cap touches. `init` and `shave` write the index, so
  this is not the path a user takes.
