# B24 — agent overhead and lookup latency (#2347, track B of #2345)

What yakcc costs an agent on every request, and how fast its lookup answers, on a fresh install
(`yakcc init --ide claude-code` in an empty git repository; the seed is the registry; the commons
pointed at a dead port). Bars (fixed on #2347 and #2345 before any change):

| measure | bar |
|---|---|
| per-request overhead (first request's context, yakcc minus plain) | ≤ 2,500 tokens |
| `yakcc_lookup` fast path, warm, ≥ 200 lookups | p95 ≤ 300 ms |
| a lookup that decides by running candidates | p95 ≤ 5 s (reported beside) |

## Scripts
Run with the workspace CLI as `yakcc` on PATH (default: `bench/B3v2/.cache/bin`, or `YAKCC_BIN_DIR`).

- `overhead.mjs` — first-request context of a plain and a yakcc-installed project, for "hi" and a
  code request, with the bench's flags (`--setting-sources project --strict-mcp-config`).
- `find-modules-latency.mjs <project>` — `yakcc_find_modules` through `yakcc mcp` over stdio: `need`
  only (200 calls) and with two examples (24 calls).
- `lookup-latency.mjs <project> run|fast [reps]` — `yakcc_lookup` through `yakcc mcp --tools compact`,
  8 needs × reps; `fast` is the static-fit arm (`YAKCC_LOOKUP_MODE=fast`).

## Results

### Step 0 (12-21, before any change)
| | measured |
|---|---|
| overhead, "hi" and a code request | **+4,107 tokens** each (rules 2,530 + MCP server 1,576; tools 38 → 54) |
| prompt hook on a fresh install | prints nothing for generic needs (no match); 1.8–3.0 s of wall time per prompt |
| `find_modules`, need only (n 200) | p50 327 ms, p95 344 ms; ~880 tokens of answer |
| `find_modules`, need + 2 examples (n 24) | p50 26.6 s, p95 34.0 s |

### Change 1 (`yakcc_lookup`, `--tools compact`, the running budget, the funnel off the call's clock)
| | measured |
|---|---|
| tools listed, compact | 2 (lookup, get_module): 2,335 characters against 17,026 for the 16 |
| overhead, "hi", `yakcc mcp --tools compact` (workspace CLI) | **+3,340 tokens** (MCP server 809, from 1,576; the rules' 2,530 unchanged until the second change) |
| `yakcc_lookup` fast (n 200) | **p50 82 ms, p95 105 ms**; answer p50 1,344 characters |
| `yakcc_lookup` run, budget 4 s (n 24) | **p50 4.46 s, p95 4.81 s**, max 5.11 s |

Most of `find_modules`' 344 ms was not the search: the server waited up to 250 ms per call for the
feedback event to be sent. It no longer waits (the event is flushed when the client closes).

Note: `init` writes `.mcp.json` as `npx -y @yakcc/cli mcp`, the published CLI, so step 0's overhead
probe measured the published server (the same 16 tools). The compact probe uses the workspace CLI
(`{"command":"yakcc","args":["mcp","--tools","compact"]}`), as the B3 v2 and B18 harnesses do.

### Change 2 (revision 9 of the rules, the compact default, the skip, the card cap)
Measured with `B24_WORKSPACE_MCP=1` (the MCP server from the workspace CLI; `init`'s `.mcp.json`
runs the published one) in a project under `/tmp`. Claude Code loads no `CLAUDE.md` for a project
under its own data directory, so a probe run there reads +809 and misses the rules.

| | measured |
|---|---|
| overhead, "hi" and a code request | **+1,366 tokens** each (bar ≤ 2,500): the rules about 557, the MCP server 809; tools 38 → 40 |
| the rules a model reads | 962 characters, from 6,723 |
| prompt hook's context | capped at 1,500 characters (about 400 tokens), whatever the registry holds |

