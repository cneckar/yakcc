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

**First readings, 12-27** (one fetch each, 4 cores):

| build | registry | root | first answer | lines | peak at the fetch | peak after 20 s |
|---|---|---|---|---:|---:|---:|
| main abf79614 | B18 fixture (unseeded) | `validator@13.15.35/lib/isTaxID.js#csCzCheck` | 59.7 s, `emitter` | 4,206 | 1.9 GB | 2.2 GB |
| pin 1f89a6c9 | pinned pack, with its texts | `diff@9.0.0/libcjs/patch/apply.js#applyPatches` | 8.3 s, `readable` | 1,585 | 0.67 GB | 1.0 GB |
| pin 1f89a6c9 | pinned pack, with its texts | `@magikmaker/email-validator@0.1.0/dist/index.cjs#findingReasonCode` | 8.7 s, `readable` | 1,184 | 0.63 GB | 1.0 GB |
| pin 1f89a6c9 | pinned pack, without its texts | `diff@9.0.0/…#applyPatches` | 23.9 s, `emitter` | 2,759 | 1.3 GB | 1.5 GB |

- **The two pinned roots are the pack's largest readable texts** (`bench/starter-pack/readable.json`).
- **The first answer's time includes the server's start.**
- **A server idles at about 1.0 GB** 20 s after any answer, a `not_found` included.
