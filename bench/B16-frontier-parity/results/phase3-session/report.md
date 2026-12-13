# B16 phase 3: `G-haiku`, the product path as shipped (#2001)

**Arm.** Claude Code itself, headless, with Haiku 5.5, in a fresh project after `yakcc init --airgapped --no-seed --ide claude-code`.
- **Product:** the MCP server, the discovery prompt (revision 8), the prompt hook's module cards, and the edit hook's reuse gate with need-spec search.
- **Registry:** B18's bench registry, with its module index rebuilt by the current CLI.
- **Instructions:** nothing in the request tells the session to search.
- **Scoring:** `scoreSolution`, in the bare context, as scratch code is scored.
- **Size:** 42 tasks × 5 seeds = 210 sessions, $2.08 in all.

The bars were preregistered on #2001 before the run, as H1–H5 with `G-haiku` as the primary arm. The baselines are phase 2's rows.

Command:

```sh
B16_PRIMARY=G-haiku node harness/analyze.mjs --run phase1-scratch --run phase2 --run phase3-session
```

## Result against the bars

| Bar | Measured | |
|---|---|---|
| H1 parity, hard tasks: mean (G − best scratch) ≥ −0.05, lower end > −0.10 | −0.127 [−0.255, −0.018] | **missed** |
| H2 cost: geometric mean (G ÷ one-shot model, $ per correct) ≤ 0.2, upper end ≤ 0.33 | 0.137 [0.073, 0.288] | holds |
| H3 no harm, easy tasks: pass difference vs S-haiku ≥ −0.05 and cost ratio ≤ 1.5 | −0.04; **7.6×** | **missed** on cost |
| H5 lift ≥ 0.30, lower end > 0.15 | 0.78 [0.58, 0.95] | holds |

Over the suite, 163 of 210 sessions fetched a module, and 125 ran a search.

## Arms

| Arm | Tasks | Mean pass@1 | Dollars | Dollars per correct |
|---|---|---|---|---|
| S-haiku | 42 | 0.74 | $0.882 | $0.00566 |
| S-haiku-max | 42 | 0.40 | $2.673 | $0.03300 |
| R-haiku | 42 | 0.92 | $0.311 | $0.00161 |
| A-haiku | 42 | 0.93 | $0.368 | $0.00188 |
| F-haiku | 42 | 0.98 | $0.663 | $0.00323 |
| T-haiku | 42 | 0.97 | $0.340 | $0.00167 |
| P-haiku | 42 | 0.97 | $0.605 | $0.00297 |
| O-haiku | 42 | 0.99 | $0.252 | $0.00121 |
| S-sonnet | 12 | 0.82 | $4.761 | $0.09716 |
| S-opus | 12 | 0.93 | $13.778 | $0.24604 |
| S-fable | 12 | 0.85 | $40.165 | $0.78754 |
| G-haiku | 42 | 0.93 | $2.080 | $0.01067 |

## Why H1 misses

Four of the 11 hard tasks lose to the best scratch model:

| Task | G-haiku | Best scratch | What the sessions did |
|---|---|---|---|
| czech-birth-number-valid-brief | 0.00 | 0.60 (Fable) | All 5 searched. 4 wrote the check themselves. 1 fetched validator's `isTaxID`, which accepts a number the task rejects. |
| bulgarian-egn-valid | 0.60 | 1.00 | The 2 failures searched, fetched nothing, and wrote a check that accepts a wrong checksum. |
| coerce-version | 0.80 | 1.00 | 1 session fetched semver's `coerce`, which returns null for a component past `MAX_SAFE_INTEGER`. |
| above-range | 0.80 | 1.00 (Opus) | 1 session fetched `validRange` instead of a module that does the comparison. |

On 6 of the 8 hard semver tasks, every session fetched a module and all 5 passed, at 5–17% of the one-shot frontier model's cost per correct solution. On the other 2, 4 of 5 passed. The miss is on the national-ID checks, as it was for phase 2's routed arm. The session searches, but no module there does the brief's whole check, and the model then writes it wrongly.

## H3's cost side

A Claude Code session carries its own system prompt, tool definitions and turns. S-haiku is a single API call. G-haiku costs about $0.007–0.017 per easy task against $0.0005–0.004. This was noted as a harder bar for any session arm when it was preregistered, and it is reported as missed.

## Scoring context

Four easy-task failures are a `TextEncoder` or `URL` that the bare context lacks:
- `sha1-hex` ×3: uuid's `sha1`, fetched;
- `keep-valid-urls` ×1: validator's `isURL`.

B16 scores every arm in the bare context, as preregistered, so these stand. B18's scorer, which binds the standard globals, would pass them. That would change no bar's outcome: H3's pass side already holds, and the 4 failures are on easy tasks, which H1 does not count.

## Build window

See `NOTE-dist-window.md`. Three sessions may have started on a build that held a later change. All three passed, 5 of 5.
