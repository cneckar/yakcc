# #2232 order 3: can the gate tell from the prompt hook's own search that the library has nothing?

## What the hook computes (read from the code)

- `hook-prompt.ts` → `contextForPrompt` (hooks-base/src/prompt-context.ts): `need` is the **whole user prompt, trimmed** (no rewriting). Prompts under `PROMPT_MIN_WORDS` = 6 words are not searched. k = `PROMPT_CANDIDATES` = **3**.
- `searchForPrompt` → `yakcc_find_modules` handler with `{need, k: 3}`, no examples, so **no candidate is ever run**: "whether any candidate ran and passed" does not exist at the hook. The handler calls `searchModules(index, embed(need), need, {k: 3})` (dense cosine over bge-small-en-v1.5 + BM25, reciprocal-rank fusion with constant 60, inner roots excluded), then reorders the 3 by trust and `entryPointsFirst`.
- The only number the search produces is the fused RRF score (`ModuleHit.score`, documented "for ordering only, not a confidence"; maximum 2/61 = 0.03279 when one root is rank 1 in both channels). The script also recomputes the channel values with the same functions: the dense cosine (`denseRank`'s dot product) and the raw BM25 (`bm25Rank`'s formula before its 20% floor).
- Check: for all 129 prompts × 3 libraries, the real tool handler's 3 cards are the same set as the scripts' `searchModules` top 3 (`toolSameSet` true in every row). The order differs where `entryPointsFirst` moves a caller ahead. `top1_*` = the best hit by search score; `card1_*` = the card the hook shows first.

## Data

- **B16:** `results/phase6-default/rows.jsonl`, 165 G-haiku sessions (11 tasks × 15), 154 fetched and 11 did not. The prompt is `taskPrompt(task)` (B18 session.mjs, B16 tasks.mjs). The index is B18's `.cache/module-index.cache.json`, read in place. Its key matches the current `registry.sqlite` catalog: 3,143 roots. Both files have today's mtime (registry 18:01, index 18:06). The sessions ran on or before 12-19 05:02, so the index the sessions saw may not be byte-identical to this one. The score is per task, so all 15 seeds of a task share it.
- **B3 v2:** 118 none-class tasks, 65 of them with a run 2 yakcc session. The prompt is `requestText(request)`. The library is **seed roots only**: 2,669 roots from 27 `@yakcc/*` packages, out of the asset `~/.cache/yakcc/seed/3de5af…sqlite`. That is the same asset hash run 2's `init` imported (its log: "2669 root catalog entries"). The repository shaves are deleted, so **this side is partial**. Of all these scores, only `max_cos` is a guaranteed lower bound for the full seed+shave library, because adding roots can only raise a maximum cosine. `top1_*`, BM25 and RRF are not monotone in the library.
- Every registry was opened read-only (better-sqlite3 `readonly`). The seed index was built into the scratch dir.

## Verdict

**No. The hook's scores cannot tell the gate that the library has nothing.** Exact numbers are in the generated tables below.

1. **The headline AUROC is real but confounded by prompt style.** Dense cosine separates B16's fetched sessions from B3 v2's none tasks at AUROC 0.972 (top1_cos, seed-only none side) and 0.981 when both sides use the same corpus library. But B16 prompts are short function specs: 65–134 words, median 105. B3 v2 requests are PR texts: 33–1,288 words, median 287. The control shows the style effect. On the seed library, which holds nothing for either side (semver and validator are absent; it has only `@yakcc/*` code), B16 prompts still beat B3 v2 none prompts at AUROC 0.820 (top1_cos) and 0.820 (max_cos). Most of the separation is the style of the prompt, not whether the library holds the module.
2. **Same prompts, library with vs without the module: weak.** For the 11 B16 prompts, top1_cos against the corpus that holds their package vs against the seed that does not has AUROC 0.736. For max_cos it is 0.727, top1_rrf 0.645, top1_bm25 0.570 (section F). Wrong matches score as high as right ones. On the seed, `coerce-version`'s best card is `parseLeanVersion` at cosine 0.7372, and `lowest-allowed-version`'s is `parseSemver` at 0.7307. On the corpus that holds the right answer, B16 tasks span 0.6425–0.7895. This matches B12's AUROC of 0.64 for the production score, right vs wrong match (DEC-V3-DISCOVERY-D4-001), and B11's finding in DEC-DISCOVERY-MODULES-001.
3. **Any threshold low enough to keep B16's tasks would pass many none tasks.** The lowest B16 task cosine is 0.6425 (`bulgarian-egn-valid`; its module was fetched in 13 of 15 sessions via a spec search). On the seed library alone, 22 of 65 run 2 none tasks already have max_cos ≥ 0.6425. Since max_cos is a lower bound, at least 22 of 65 would pass on the real seed+shave library. The low-scoring B16 tasks (bulgarian 0.02455 RRF, czech 0.02452, coerce 0.02963) are exactly the ones whose fetched module was never among the hook's 3 cards (0 sessions each). The library held the module and the spec search found it. A gate that read "low hook score ⇒ nothing" would have declared none on 3 of 11 tasks the library had (35 sessions that fetched).
4. **RRF and BM25 are worse.** On the same corpus library, top1_rrf has AUROC 0.874 and 29 of 65 none tasks score at or above B16's lowest task. max_bm25 has 0.617. The RRF gap (best minus second) runs backwards at 0.326. Within B16, fetched vs not fetched gives top1_rrf 0.836 and top1_cos 0.836. But the 11 non-fetching sessions come from only 4 distinct tasks (coerce 6, bulgarian 2, czech 2, lowest-allowed 1), so that is 4 data points, not 11.

**Still missing:**
- (a) The full B3 v2 side: scores over each repository's seed+shave registry. The shaves are deleted, and the commands to rebuild them are below.
- (b) A same-style control: B16-style short spec prompts whose package is absent from the library. The seed-library run above is the only proxy for it.
- (c) The exact index B16's sessions saw: today's B18 index is newer than the sessions.
- Run 2 rows record no spec-search decisions for none tasks (`searches` is a count: 53 of 65 sessions searched, 54 searches total; `noneReasons` "unknown" × 42). So "a candidate ran and passed" cannot be read for B3 v2 either. For B16: 66 sessions fetched after a spec search decided reuse, 74 fetched with no spec decision, and 13 fetched after a spec search decided none.

## Rebuilding run 2's shaves for the full computation (NOT run)

Use a fresh `--work` directory, never /tmp/b3v2-run. `--shave-cache` clones each repo into `<work>/<owner>__<name>.store`, checks out the parent of its earliest-merged task, installs, runs `yakcc init --ide claude-code` (the seed is included), then `yakcc shave . --offline`. It keeps `<work>/<owner>__<name>.shaved-<parent12>/{registry.sqlite,shave.json}`.

```bash
cd /home/user/yakcc/bench/B3v2
W=/path/with/space/b3v2-shaves      # NOT /tmp/b3v2-run
node harness/run.mjs --shave-cache --repo excalidraw/excalidraw            --work $W
node harness/run.mjs --shave-cache --repo calcom/cal.diy                   --work $W
node harness/run.mjs --shave-cache --repo reactive-resume/reactive-resume  --work $W
node harness/run.mjs --shave-cache --repo DayuanJiang/next-ai-draw-io      --work $W
# then, per repo (the script reads the registry read-only; it builds the index if none is cached beside it):
S=hook-scores
node $S/b3v2-seed.mjs --registry $W/excalidraw__excalidraw.shaved-091bc0e9d86f/registry.sqlite --repo excalidraw/excalidraw --out b3v2-full-excalidraw.jsonl
node $S/b3v2-seed.mjs --registry $W/calcom__cal.diy.shaved-3894f37e14ea/registry.sqlite --repo calcom/cal.diy --out b3v2-full-cal.diy.jsonl
node $S/b3v2-seed.mjs --registry $W/reactive-resume__reactive-resume.shaved-e3f34335f007/registry.sqlite --repo reactive-resume/reactive-resume --out b3v2-full-reactive-resume.jsonl
node $S/b3v2-seed.mjs --registry $W/DayuanJiang__next-ai-draw-io.shaved-2788253c65a2/registry.sqlite --repo DayuanJiang/next-ai-draw-io --out b3v2-full-next-ai-draw-io.jsonl
```

What run 2's rows (`row.shave`) recorded for each shave:

| repo | from (earliest task) | parent | TS files | stored | present | refused | shave seconds |
|---|---|---|---|---|---|---|---|
| excalidraw/excalidraw | #12692 | 091bc0e9d86f | 566 | 12,331 | 1,797 | 290 | 1,372 (22.9 min) |
| calcom/cal.diy | #29865 | 3894f37e14ea | 4,964 | 25,819 | 3,263 | 1,763 | 1,909 (31.8 min) |
| reactive-resume/reactive-resume | #3932 | e3f34335f007 | 1,472 | 18,935 | 3,272 | 608 | 1,375 (22.9 min) |
| DayuanJiang/next-ai-draw-io | #1031 | 2788253c65a2 | 260 | 3,964 | 904 | 135 | 249 (4.2 min) |

- **Time:** 4,905 s of shave in all (81.8 min). Clone and install time were not recorded.
- **Disk was not recorded** in shave.json. Known reference points:
  - The README says reactive-resume task trees peaked at about 3.6 GB each.
  - The excalidraw store at /tmp/b3v2-run is 4.5 GB now.
  - The seed asset the init imports is 533 MB.
  - This machine has about 4.7 GB free, so it cannot hold even one rebuild. airi has no run 2 yakcc session; the README puts its shave at 54 min.
- **Caveats on a rebuild:**
  - It would use today's CLI. Run 2's hooks reported 0.6.0-alpha.0 and its MCP server 0.7.0-alpha.3.
  - Run 2's global-mode init also ran a 60 s federation mirror. It added 2,133 blocks, probably not root-catalog rows; not checked.
  - So a rebuilt catalog may not equal run 2's.

## Files

All in `bench/B3v2/hook-scores/` (`seed-index.json`, 25 MB, is rebuilt by `b3v2-seed.mjs` and not committed):
- `lib.mjs`: the hook path, scores, AUROC and quantiles.
- `b16.mjs`: writes `b16.jsonl` (165 session rows) and `b16-tasks.json`.
- `b3v2-seed.mjs`: writes `b3v2-seed.jsonl` (118 rows). With `--registry`, it does the full run.
- `cross.mjs`: writes `cross.jsonl` (129 prompts × seed, corpus and seed+corpus).
- `table.mjs`: generates the part below.
- `seed-index.json`: 25 MB.

<!-- generated by table.mjs -->
## A. Score distributions: B16 sessions (B18 corpus index, as the sessions searched) and B3 v2 none tasks (seed roots only — PARTIAL)

### top1_rrf: fused RRF score of the best hit (max 2/61=0.03279)

| group | n | min | p10 | p25 | p50 | p75 | p90 | max |
|---|---|---|---|---|---|---|---|---|
| B16 G-haiku sessions that fetched | 154 | 0.0245 | 0.0246 | 0.0313 | 0.0320 | 0.0325 | 0.0325 | 0.0328 |
| B16 G-haiku sessions that did not fetch | 11 | 0.0245 | 0.0245 | 0.0246 | 0.0296 | 0.0296 | 0.0296 | 0.0313 |
| B3 v2 none, run 2 yakcc tasks, seed only | 65 | 0.0193 | 0.0225 | 0.0248 | 0.0280 | 0.0306 | 0.0319 | 0.0328 |
| B3 v2 none, all 118, seed only | 118 | 0.0190 | 0.0222 | 0.0247 | 0.0270 | 0.0301 | 0.0318 | 0.0328 |

### top1_cos: dense cosine of the best hit

| group | n | min | p10 | p25 | p50 | p75 | p90 | max |
|---|---|---|---|---|---|---|---|---|
| B16 G-haiku sessions that fetched | 154 | 0.6425 | 0.6615 | 0.6901 | 0.7254 | 0.7319 | 0.7729 | 0.7895 |
| B16 G-haiku sessions that did not fetch | 11 | 0.6425 | 0.6425 | 0.6615 | 0.6615 | 0.6633 | 0.6652 | 0.7288 |
| B3 v2 none, run 2 yakcc tasks, seed only | 65 | 0.5227 | 0.5704 | 0.5868 | 0.6080 | 0.6321 | 0.6591 | 0.7003 |
| B3 v2 none, all 118, seed only | 118 | 0.5227 | 0.5575 | 0.5840 | 0.5991 | 0.6274 | 0.6545 | 0.7141 |

### max_cos: best dense cosine over all exported roots

| group | n | min | p10 | p25 | p50 | p75 | p90 | max |
|---|---|---|---|---|---|---|---|---|
| B16 G-haiku sessions that fetched | 154 | 0.6425 | 0.6782 | 0.6943 | 0.7278 | 0.7729 | 0.7748 | 0.7895 |
| B16 G-haiku sessions that did not fetch | 11 | 0.6425 | 0.6425 | 0.6782 | 0.6848 | 0.6848 | 0.6848 | 0.7721 |
| B3 v2 none, run 2 yakcc tasks, seed only | 65 | 0.5755 | 0.5986 | 0.6126 | 0.6279 | 0.6562 | 0.6820 | 0.7125 |
| B3 v2 none, all 118, seed only | 118 | 0.5631 | 0.5953 | 0.6103 | 0.6278 | 0.6504 | 0.6787 | 0.7141 |

### top1_bm25: raw BM25 of the best hit

| group | n | min | p10 | p25 | p50 | p75 | p90 | max |
|---|---|---|---|---|---|---|---|---|
| B16 G-haiku sessions that fetched | 154 | 19.1762 | 26.8237 | 32.9297 | 41.0118 | 47.0867 | 47.2250 | 58.4060 |
| B16 G-haiku sessions that did not fetch | 11 | 19.1762 | 19.1762 | 26.8237 | 34.1117 | 34.1117 | 34.1117 | 47.2250 |
| B3 v2 none, run 2 yakcc tasks, seed only | 65 | 19.3526 | 26.0877 | 30.5196 | 37.9992 | 48.8566 | 59.6056 | 80.7912 |
| B3 v2 none, all 118, seed only | 118 | 14.5966 | 26.5734 | 30.4405 | 39.2820 | 48.8456 | 59.8427 | 80.7912 |

### max_bm25: best raw BM25 over exported roots

| group | n | min | p10 | p25 | p50 | p75 | p90 | max |
|---|---|---|---|---|---|---|---|---|
| B16 G-haiku sessions that fetched | 154 | 32.5926 | 35.3174 | 37.7358 | 45.2643 | 47.0867 | 47.2250 | 58.4060 |
| B16 G-haiku sessions that did not fetch | 11 | 32.5926 | 32.5926 | 37.7358 | 45.3072 | 45.3072 | 45.3072 | 47.2250 |
| B3 v2 none, run 2 yakcc tasks, seed only | 65 | 27.5652 | 31.5570 | 37.5661 | 48.3608 | 56.9367 | 66.9476 | 80.7912 |
| B3 v2 none, all 118, seed only | 118 | 22.6336 | 32.8725 | 39.6500 | 48.3792 | 56.6856 | 69.5092 | 80.7912 |

### gap_rrf_1_2: RRF gap, best minus second

| group | n | min | p10 | p25 | p50 | p75 | p90 | max |
|---|---|---|---|---|---|---|---|---|
| B16 G-haiku sessions that fetched | 154 | 0.0000 | 0.0004 | 0.0006 | 0.0008 | 0.0013 | 0.0013 | 0.0045 |
| B16 G-haiku sessions that did not fetch | 11 | 0.0004 | 0.0004 | 0.0004 | 0.0004 | 0.0013 | 0.0013 | 0.0013 |
| B3 v2 none, run 2 yakcc tasks, seed only | 65 | 0 | 0.0003 | 0.0007 | 0.0016 | 0.0034 | 0.0056 | 0.0087 |
| B3 v2 none, all 118, seed only | 118 | 0 | 0.0002 | 0.0008 | 0.0018 | 0.0037 | 0.0064 | 0.0108 |

### namedInShown: shown cards whose name the prompt says (namedBy)

| group | n | min | p10 | p25 | p50 | p75 | p90 | max |
|---|---|---|---|---|---|---|---|---|
| B16 G-haiku sessions that fetched | 154 | 0 | 0 | 0 | 1 | 2 | 2 | 2 |
| B16 G-haiku sessions that did not fetch | 11 | 0 | 0 | 0 | 0 | 0 | 0 | 1 |
| B3 v2 none, run 2 yakcc tasks, seed only | 65 | 0 | 0 | 0 | 0 | 0 | 0 | 1 |
| B3 v2 none, all 118, seed only | 118 | 0 | 0 | 0 | 0 | 0 | 1 | 1 |

## B. AUROC (P[score of positive > score of negative], ties ½)

| score | B16 fetched (154) vs B3v2 none run-2 (65), seed-only | B16 fetched vs B3v2 none all (118), seed-only | B16 fetched (154) vs B16 not fetched (11) |
|---|---|---|---|
| top1_rrf | 0.783 | 0.805 | 0.836 |
| top1_cos | 0.972 | 0.977 | 0.836 |
| max_cos | 0.950 | 0.956 | 0.801 |
| top1_bm25 | 0.524 | 0.518 | 0.730 |
| max_bm25 | 0.384 | 0.365 | 0.553 |
| gap_rrf_1_2 | 0.328 | 0.299 | 0.606 |
| namedInShown | 0.756 | 0.750 | 0.757 |

## C. Same library on both sides (cross.jsonl): B16's 11 task prompts vs B3 v2's none requests

Task-level (one score per prompt). `B16 sessions-weighted` repeats each B16 task once per session that fetched (154).

### library: corpus (3143 entries)

| score | B16 tasks p50 [min–max] | B3v2 none run-2 p50 [p10–p90] (max) | AUROC B16 tasks (11) vs none run-2 (65) | AUROC B16 fetched sessions (154) vs none run-2 (65) | AUROC B16 tasks vs none all (118) |
|---|---|---|---|---|---|
| top1_rrf | 0.0320 [0.0245–0.0328] | 0.0236 [0.0171–0.0304] (0.0328) | 0.874 | 0.881 | 0.896 |
| top1_cos | 0.7254 [0.6425–0.7895] | 0.5903 [0.5413–0.6445] (0.7065) | 0.978 | 0.981 | 0.986 |
| max_cos | 0.7278 [0.6425–0.7895] | 0.6168 [0.5703–0.6613] (0.7065) | 0.966 | 0.970 | 0.975 |
| top1_bm25 | 41.0118 [19.1762–58.4060] | 24.8094 [14.5128–40.7267] (56.4432) | 0.806 | 0.815 | 0.817 |
| max_bm25 | 45.2643 [32.5926–58.4060] | 37.7790 [28.3207–55.3079] (60.5210) | 0.617 | 0.620 | 0.622 |
| gap_rrf_1_2 | 0.0008 [0.0000–0.0045] | 0.0024 [0.0002–0.0082] (0.0145) | 0.326 | 0.329 | 0.322 |
| namedInShown | 1 [0–2] | 0 [0–1] (2) | 0.696 | 0.714 | 0.706 |

top1_rrf: lowest B16 task = 0.0245; B3v2 none run-2 at or above it: 29 of 65

top1_cos: lowest B16 task = 0.6425; B3v2 none run-2 at or above it: 7 of 65

max_cos: lowest B16 task = 0.6425; B3v2 none run-2 at or above it: 14 of 65

### library: seed (2669 entries)

| score | B16 tasks p50 [min–max] | B3v2 none run-2 p50 [p10–p90] (max) | AUROC B16 tasks (11) vs none run-2 (65) | AUROC B16 fetched sessions (154) vs none run-2 (65) | AUROC B16 tasks vs none all (118) |
|---|---|---|---|---|---|
| top1_rrf | 0.0286 [0.0200–0.0328] | 0.0280 [0.0225–0.0319] (0.0328) | 0.613 | 0.609 | 0.645 |
| top1_cos | 0.6700 [0.5777–0.7372] | 0.6080 [0.5704–0.6591] (0.7003) | 0.820 | 0.823 | 0.841 |
| max_cos | 0.6914 [0.6092–0.7372] | 0.6279 [0.5986–0.6820] (0.7125) | 0.820 | 0.826 | 0.834 |
| top1_bm25 | 31.7970 [20.5833–62.2196] | 37.9992 [26.0877–59.6056] (80.7912) | 0.428 | 0.427 | 0.421 |
| max_bm25 | 51.3462 [45.5614–63.5959] | 48.3608 [31.5570–66.9476] (80.7912) | 0.627 | 0.621 | 0.612 |
| gap_rrf_1_2 | 0.0010 [0.0004–0.0064] | 0.0016 [0.0003–0.0056] (0.0087) | 0.508 | 0.520 | 0.474 |
| namedInShown | 0 [0–0] | 0 [0–0] (1) | 0.454 | 0.454 | 0.445 |

top1_rrf: lowest B16 task = 0.0200; B3v2 none run-2 at or above it: 63 of 65

top1_cos: lowest B16 task = 0.5777; B3v2 none run-2 at or above it: 54 of 65

max_cos: lowest B16 task = 0.6092; B3v2 none run-2 at or above it: 51 of 65

### library: seed+corpus (5812 entries)

| score | B16 tasks p50 [min–max] | B3v2 none run-2 p50 [p10–p90] (max) | AUROC B16 tasks (11) vs none run-2 (65) | AUROC B16 fetched sessions (154) vs none run-2 (65) | AUROC B16 tasks vs none all (118) |
|---|---|---|---|---|---|
| top1_rrf | 0.0315 [0.0195–0.0328] | 0.0273 [0.0199–0.0320] (0.0328) | 0.743 | 0.757 | 0.762 |
| top1_cos | 0.7254 [0.5777–0.7895] | 0.6137 [0.5668–0.6671] (0.7065) | 0.903 | 0.911 | 0.910 |
| max_cos | 0.7372 [0.6425–0.7895] | 0.6382 [0.6010–0.6885] (0.7125) | 0.944 | 0.948 | 0.950 |
| top1_bm25 | 52.9914 [27.8721–71.1963] | 39.4471 [26.4766–57.5918] (81.0301) | 0.670 | 0.675 | 0.659 |
| max_bm25 | 57.4490 [48.9410–71.1963] | 52.4843 [34.4829–69.7347] (83.0962) | 0.664 | 0.664 | 0.652 |
| gap_rrf_1_2 | 0.0011 [0.0000–0.0045] | 0.0023 [0.0005–0.0050] (0.0102) | 0.378 | 0.359 | 0.367 |
| namedInShown | 1 [0–2] | 0 [0–0] (1) | 0.745 | 0.762 | 0.720 |

top1_rrf: lowest B16 task = 0.0195; B3v2 none run-2 at or above it: 59 of 65

top1_cos: lowest B16 task = 0.5777; B3v2 none run-2 at or above it: 55 of 65

max_cos: lowest B16 task = 0.6425; B3v2 none run-2 at or above it: 28 of 65

## D. B16 per task (B18 corpus index)

| task | sessions | fetched | top1_rrf | top1_cos | max_cos | top1_bm25 | both channels | hook card 1 | fetched id among the 3 cards (sessions) |
|---|---|---|---|---|---|---|---|---|---|
| range-within-range | 15 | 15 | 0.03202 | 0.6901 | 0.6943 | 37.75 | true | semver@7.8.0/ranges/subset.js#subset | 15 |
| lowest-allowed-version | 15 | 14 | 0.03132 | 0.7288 | 0.7721 | 47.23 | true | semver@7.8.0/ranges/simplify.js#simplify | 0 |
| ranges-overlap | 15 | 15 | 0.03252 | 0.7278 | 0.7278 | 43.37 | true | semver@7.8.0/ranges/simplify.js#simplify | 13 |
| above-range | 15 | 15 | 0.03202 | 0.7254 | 0.7536 | 41.01 | true | semver@7.8.0/ranges/simplify.js#simplify | 3 |
| coerce-version | 15 | 9 | 0.02963 | 0.6615 | 0.6848 | 34.11 | true | semver@7.8.0/functions/rsort.js#rsort | 0 |
| below-range | 15 | 15 | 0.03154 | 0.7319 | 0.7748 | 47.09 | true | semver@7.8.0/ranges/simplify.js#simplify | 1 |
| normalize-range | 15 | 15 | 0.03227 | 0.7729 | 0.7729 | 44.83 | true | semver@7.8.0/ranges/simplify.js#simplify | 15 |
| lowest-satisfying | 15 | 15 | 0.03279 | 0.7895 | 0.7895 | 58.41 | true | semver@7.8.0/ranges/min-satisfying.js#minSatisfying | 15 |
| bulgarian-egn-valid | 15 | 13 | 0.02455 | 0.6425 | 0.6425 | 19.18 | true | validator@13.15.35/lib/isEAN.js#isEAN | 0 |
| czech-birth-number-valid-brief | 15 | 13 | 0.02452 | 0.6652 | 0.6782 | 26.82 | true | validator@13.15.35/lib/util/algorithms.js#iso7064Check | 0 |
| german-tax-id-valid-brief | 15 | 15 | 0.03252 | 0.7152 | 0.7152 | 32.93 | true | validator@13.15.35/lib/isTaxID.js#isTaxID | 14 |

## E. B3 v2 none, run 2 yakcc tasks, seed only: per repository

| repo | n | top1_rrf p50 | top1_cos p50 | max_cos p50 [max] | run 2 sessions with prompt.cards shown>0 | run 2 sessions that fetched |
|---|---|---|---|---|---|---|
| excalidraw/excalidraw | 20 | 0.02633 | 0.5866 | 0.6170 [0.6938] | 20 | 0 |
| calcom/cal.diy | 13 | 0.02859 | 0.6133 | 0.6419 [0.7125] | 13 | 0 |
| reactive-resume/reactive-resume | 22 | 0.02690 | 0.6189 | 0.6399 [0.7003] | 22 | 0 |
| DayuanJiang/next-ai-draw-io | 10 | 0.03093 | 0.6265 | 0.6409 [0.7007] | 10 | 0 |

## F. Control: the same 11 B16 prompts over the library that holds their package (corpus) vs one that does not (seed)

| score | B16 on corpus p50 [min–max] | B16 on seed p50 [min–max] | AUROC corpus vs seed |
|---|---|---|---|
| top1_rrf | 0.0320 [0.0245–0.0328] | 0.0286 [0.0200–0.0328] | 0.645 |
| top1_cos | 0.7254 [0.6425–0.7895] | 0.6700 [0.5777–0.7372] | 0.736 |
| max_cos | 0.7278 [0.6425–0.7895] | 0.6914 [0.6092–0.7372] | 0.727 |
| top1_bm25 | 41.0118 [19.1762–58.4060] | 31.7970 [20.5833–62.2196] | 0.570 |
| max_bm25 | 45.2643 [32.5926–58.4060] | 51.3462 [45.5614–63.5959] | 0.182 |
| gap_rrf_1_2 | 0.0008 [0.0000–0.0045] | 0.0010 [0.0004–0.0064] | 0.388 |
| namedInShown | 1 [0–2] | 0 [0–0] | 0.773 |

Prompt words: B16 65–134 (median 105); B3v2 none 33–1288 (median 287).
<!-- end generated -->
