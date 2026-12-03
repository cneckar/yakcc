# B14 — Reuse economics at module scale (#1258, re-scoped)

#1258 asked whether registry reuse lowers the cost of composition tasks, and at what point
it breaks even. B12 and B13 answered part of that. Looking up function-sized helpers costs
more than writing them (B12). Finding large modules is usually cheaper than writing them,
a median of 6.4× with measured tokens (B13). B14 asks the question end to end: **does a
model that finds and reuses a module solve the task correctly, for less than a model that
writes it?** Both arms are scored by held-out tests.

## Arms (same model, same tasks, seeds)

| Arm | What happens | Calls |
|---|---|---|
| `scratch` | The model writes the whole solution. | 1 |
| `reuse` | The model names the capability it needs, in one or two sentences (or NONE). The library shows the top 5 modules, from `@yakcc/discovery-search` `searchModules` over the module index. The model picks one or none. With a pick, it sees the module's root definition and writes glue that calls `lib.<name>`, which the scorer binds to the picked module. With none, it writes everything itself. | 2–3 |

**Scoring.** The candidate runs in a vm sandbox with no host APIs, and with the reused
module loaded in the same realm. The held-out cases and checks are never shown to any
client, and a test enforces it.

**The library** is the module index built with `--all-builds`: 312 roots with descriptive
names, one-line descriptions and closure sources. B14 offers only modules that load in its
runtime, so Node-only builds such as uuid's `crypto`-backed `v5` are filtered out. It shows
one candidate per package and name.

## Tasks (13)

| Task | Size | Module that does the heavy lifting (hidden from the model) |
|---|---|---|
| `best-compatible-version` | large | semver `maxSatisfying` |
| `range-within-range` | large | semver `subset` |
| `sort-iso-timestamps` | large | date-fns `parseISO` |
| `deep-copy` | large | lodash `cloneDeep` |
| `apply-path-updates` | large | lodash `set` |
| `keep-valid-urls` | large | validator `isURL` |
| `name-based-uuid` | large | uuid `v5` (browser build; SHA-1 inside) |
| `md5-hex` | large | uuid `md5` (browser build) |
| `canonical-emails` | medium | validator `normalizeEmail` |
| `spell-suggest` | medium | fastest-levenshtein `closest` |
| `build-order` | small | toposort |
| `base64-decode` | small | base64-js `toByteArray` |
| `iso-utc-string` | small | date-fns `formatISO` |

The expected values follow the published semantics: npm semver, ISO 8601, RFC 4122
(including the RFC's DNS example) and RFC 1321. They were cross-checked against the corpus
modules. The small tasks are controls, where writing should win.

## Results: live run on Haiku 5.5 (3 seeds, `results/live-claude-haiku-5-5.json`)

152 calls, about $0.095 (87k input and 173k output tokens). Output tokens include the
model's thinking (effort low).

| | Pass rate | Mean output tokens | Mean input tokens | Dollars per passing task |
|---|---|---|---|---|
| All 13 tasks, scratch | 1.00 | 2,705 | 165 | $0.00137 |
| All 13 tasks, reuse | 1.00 | 1,741 | 2,077 | **$0.00108 (−21%)** |
| Large (8), scratch | 1.00 | 3,937 | 174 | $0.00199 |
| Large (8), reuse | 1.00 | 2,241 | 2,500 | **$0.00137 (−31%)** |
| Medium (2), scratch | 1.00 | 523 | 170 | $0.00028 |
| Medium (2), reuse | 1.00 | 855 | 1,090 | $0.00054 (+93%) |
| Small (3), scratch | 1.00 | 872 | 137 | $0.00045 |
| Small (3), reuse | 1.00 | 998 | 1,607 | $0.00066 (+47%) |

Mean output tokens per task (scratch → reuse) and the reuse arm's picks (T = the target
module, x = another module, - = none):

| Task | Scratch | Reuse | Picks |
|---|---|---|---|
| best-compatible-version | 7,831 | **2,242** | TTT |
| range-within-range | 9,770 | **1,793** | xTT |
| sort-iso-timestamps | 3,811 | 3,028 | TTT |
| deep-copy | 1,877 | 911 | TxT |
| name-based-uuid | 3,377 | 2,831 | xxx |
| apply-path-updates | 1,086 | 1,423 | TTT |
| keep-valid-urls | 854 | 1,753 | TTT |
| md5-hex | 2,891 | 3,951 | TTT |
| canonical-emails | 647 | 921 | --- |
| spell-suggest | 399 | 788 | xxT |
| build-order | 822 | 1,015 | --- |
| base64-decode | 734 | 930 | --T |
| iso-utc-string | 1,060 | 1,049 | --- |

### What it shows

- **Correctness does not separate the arms on these tasks.** Both pass every test in
  every seed. Haiku writes even npm range matching, range containment and SHA-1 from
  scratch correctly, so these held-out tests are at the ceiling. Showing a correctness
  benefit from reuse needs harder tasks or a weaker model.
- **Reuse pays where the module is big and its use is simple.** The two semver range
  tasks drop from about 7,800 and 9,800 output tokens to about 2,200 and 1,800, a 3.5–5.4×
  saving. Over the large tasks, reuse is 31% cheaper per passing task.
- **Reuse costs more where the glue is not trivial, or the task is small.**
  - `md5-hex`: the glue still has to UTF-8 encode and hex-format the digest.
  - `keep-valid-urls`: the model wrote a short regex from scratch.
  - The small and medium tasks: the extra turns cost more than the code saved. The model
    mostly said NONE on the small controls, as it should, but the need turn still costs
    a call.
- **Break-even, roughly:** reuse wins when writing the code from scratch would take more
  than about 2,000 output tokens. Below that, write it. A caller can route on that,
  sending only needs it expects to be large to the library.
- **Picking a module other than the target still passed** in several runs. For
  `name-based-uuid`, the model picked uuid's `sha1` every time, reused the hash, and wrote
  the UUID layout (version and variant bits, formatting) itself. The library offers more
  than one valid level of reuse.

## Routed arm: write small tasks at once, search for the rest

The first run put break-even near 2,000 output tokens of from-scratch code. The `routed` arm
acts on that in its first call. The prompt says: if you can write this correctly in about 60
lines or fewer, write it now; otherwise, name the module to search for. The threshold was 60
lines in this run, and is 15 by default after tuning (below). A reply with code is
the solution (one call, no search). A reply without code is the need, and the reuse path
continues from it.

### Results: three arms on Haiku 5.5 (3 seeds, `results/live-routed-claude-haiku-5-5.json`)

199 calls, about $0.14 (102k input and 251k output tokens). All three arms passed every test
in every seed.

| | Scratch | Reuse | Routed |
|---|---|---|---|
| **All 13 tasks, dollars per passing task** | $0.00145 | $0.00105 (−28%) | **$0.00097 (−33%)** |
| Large (8) | $0.00215 | $0.00129 | $0.00129 |
| Medium (2) | $0.00022 | $0.00061 | $0.00042 |
| Small (3) | $0.00041 | $0.00070 | $0.00050 |
| Mean input tokens | 165 | 1,953 | 501 |
| Mean output tokens | 2,875 | 1,707 | 1,842 |
| Wrote at once (no search) | | | 87% |

Mean output tokens per task (scratch → reuse → routed) and the routed arm's route (W = wrote
at once, T = searched and reused the target):

| Task | Scratch | Reuse | Routed | Route |
|---|---|---|---|---|
| best-compatible-version | 8,387 | 1,686 | 3,247 | WTT |
| range-within-range | 11,298 | 972 | 1,064 | TTT |
| sort-iso-timestamps | 3,733 | 3,495 | 4,078 | WWW |
| deep-copy | 1,795 | 819 | 2,244 | WWW |
| apply-path-updates | 1,395 | 1,082 | 1,363 | WWW |
| keep-valid-urls | 789 | 2,422 | 803 | WWW |
| name-based-uuid | 3,322 | 2,783 | 3,376 | WWW |
| md5-hex | 3,481 | 3,571 | 3,325 | WWW |
| canonical-emails | 427 | 1,208 | 947 | WWW |
| spell-suggest | 392 | 810 | 622 | WWW |
| build-order | 1,031 | 1,345 | 1,196 | WWW |
| base64-decode | 732 | 981 | 1,223 | WWW |
| iso-utc-string | 593 | 1,019 | 462 | WWW |

### What it shows

- **The router is the cheapest arm overall:** 33% cheaper than scratch and 8% cheaper than
  always searching, at equal correctness. It searched only where the saving was largest:
  the two semver range tasks, where scratch costs 8,000–11,000 output tokens. Everywhere
  else it wrote at once, and the search turns cost nothing.
- **On large tasks it ties always-search.** It loses the smaller savings it did not route
  (deep-copy: 819 tokens with reuse against 2,244 written). It also avoids the cases where
  reuse cost more (keep-valid-urls: 2,422 against 803).
- **On small and medium tasks it beats always-search but not scratch.** Writing under the
  routing prompt produced more output than the plain scratch prompt (the decision itself
  costs some thinking). A caller that already knows a task is small should skip the router.
- **The model routes conservatively.** It searched for the two tasks it judged too large to
  write in 60 lines. A lower line threshold would route more of the large tasks to search,
  with the risk of searching for things it could write. The next section tunes it.

### Tuning the threshold (Haiku 5.5, 3 seeds each, `results/route-sweep/`)

These runs used the routed arm only, at 15, 30 and 45 lines, with the 60-line run above for
comparison. The sweep cost about $0.10.

| Threshold | Dollars per passing task | Large | Medium | Small | Searched | Passed |
|---|---|---|---|---|---|---|
| **15 lines** | **$0.00082** | **$0.00106** | $0.00044 | $0.00043 | 38% | 39/39 |
| 30 lines | $0.00090 | $0.00120 | $0.00044 | $0.00046 | 28% | 38/39 |
| 45 lines | $0.00089 | $0.00115 | $0.00044 | $0.00049 | 15% | 39/39 |
| 60 lines | $0.00097 | $0.00129 | $0.00042 | $0.00050 | 13% | 39/39 |

- **15 lines is the default now.** It is the cheapest, 15% below 60 lines, 43% below scratch
  ($0.00145) and 22% below always searching ($0.00105), and it passed every test.
- **The saving comes from the large tasks.** At 15 lines the model also searched for
  `sort-iso-timestamps`, `name-based-uuid` and `md5-hex`, and reused the target in most of
  those runs. Small and medium tasks were still written at once, at every threshold, so a
  lower threshold did not make them search.
- **The one failure** was at 30 lines: `md5-hex` written from scratch gave a wrong digest for
  `"abc"`. Writing a hash by hand is where reuse also protects correctness.
- **Caveat:** these are 3 seeds on 13 tasks. The gaps between 30, 45 and 60 lines are within
  run-to-run noise; 15 lines' lead on the large tasks is the consistent part.

## Through the hook path (#1569 acceptance, `results/hook-claude-haiku-5-5.json`)

The `hook` arm (`harness/hook.mjs`) runs each task the way an IDE session with the yakcc hooks
runs it, not through the bench's own prompts:

- the system prompt is the discovery prompt as `yakcc init` installs it (D4 revision 3);
- the model has the production tools `yakcc_find_modules` and `yakcc_get_module` over B14's
  library, and calls them itself, or not;
- the code it writes goes through the hook's `adviseForEmission`, whose message is given back
  once, as Claude Code gives a hook's `additionalContext`.

A module fetched with `yakcc_get_module` is in scope as `lib.<name>`, standing in for
`yakcc_reference`'s import line. The system prompt is cached, as Claude Code caches it.

Haiku 5.5, 3 seeds, with the `routed` arm run the same day:

| | Routed | Hook path |
|---|---|---|
| Pass rate | 1.00 | 1.00 |
| **Dollars per passing task** | **$0.00083** | **$0.00137 (1.65×)** |
| Large (8) | $0.00110 | $0.00194 |
| Medium (2) | $0.00045 | $0.00040 |
| Small (3) | $0.00039 | $0.00049 |
| Small controls written at once | 100% | **100%** |
| Mean output tokens | 1,464 | 1,912 |

Per task, the hook path spends $0.00014 on the cached prompt, $0.00027 on other input and
$0.00096 on output; the routed arm, $0.00010 and $0.00073.

**Acceptance:** pass rate equal (met); small controls written at once at least 90% (met, 100%);
cost per passing task no worse than `routed` (**not met**, 1.65×). The gap is output on three
tasks the model writes at once although a module does them: `md5-hex` (5,527 output tokens
against 3,203), `sort-iso-timestamps` (5,862 against 3,639) and `name-based-uuid` (3,554 against
1,907). The routed arm's fixed first step (write in 15 lines, or name the module) sends those to
search. In a free session the model judges for itself, and judges them writable. B16 found the
same: no fixed rule on when to search settled it.

**What the runs changed (#1569):**

- **D4 revision 3.** Under revision 2 the model searched 56% of the small controls. It took
  `build-order` (32 lines) for over 15 lines. Revision 3 writes an algorithm the model knows from
  memory, even at two or three times 15 lines. Small controls written at once went from 56% to
  100%.
- **A `none` decision can still be a component.** uuid's `md5` takes bytes where the task has a
  string, so it fails the task's examples. Revision 3 lets the model pick it and convert around
  it.
- **The hook advises a search only past 45 lines.** Below that, the advice cost a turn on code
  the prompt says to write.
- **`yakcc_get_module` returns the root by default.** A semver closure was 20k input tokens.
- **`yakcc init` installs the prompt without its HTML comments,** a fifth of the file.

Hook-path cost per passing task went from $0.00195 to $0.00137.

**Candidates that run (#1705, run 5, `results/hook-stored-claude-haiku-5-5.json`).** Most candidates could not run on the examples: their
closures omit module-level values (semver's `MAX_LENGTH`, uuid's `byteToHex` table), so the
decision was `unverified`. `yakcc_find_modules` now runs a candidate from its stored module files
(the registry's behavior fragments; here, the corpus module through the bench sandbox). With it,
every search ran its candidates: 5 `reuse`, 5 `ambiguous`, 9 `none`, none `unverified`. The target
was reused in 23% of runs, against 18%. Cost per passing task was $0.00152 against $0.00137,
within run-to-run noise (one `best-compatible-version` run spent 10,219 output tokens). The
decision now rests on running, as D4 rule 4 intends, but it does not close the cost gap: that is
the model's own writing on the three tasks above.

**The system searches every request (#1705, `results/hook-shown-*.json`).** The model left to
judge when to search wrote md5 and ISO parsing itself. Now the prompt hook (`yakcc hook-prompt`,
DEC-HOOK-PROMPT-CONTEXT-001) runs `yakcc_find_modules` on each request without the model asking.
It shows the top three candidates with the request, and the model only picks one or writes the
code. The harness's `--shown` flag runs it.

The edit hook used to advise "search first" on code over 45 lines. That cost a rewrite turn on
`sort-iso-timestamps` and `deep-copy`. The prompt hook's candidates now count as a search
(`transcriptShowsSearch`), so the advice no longer fires. Haiku 5.5, 3 seeds, with `routed` the
same day:

| Run | Routed $/pass | Hook path $/pass | Ratio | Hook output tokens | Routed output tokens |
|---|---|---|---|---|---|
| Before (#1569, run 4) | $0.00083 | $0.00137 | 1.65× | 1,912 | 1,464 |
| Shown, edit hook still advising (run 6, `hook-shown-advised`) | $0.00085 | $0.00127 | 1.49× | 1,348 | 1,435 |
| Shown, counted as a search (run 7, `hook-shown`) | $0.00083 | $0.00106 | 1.28× | 1,192 | 1,456 |
| Run 7, conversation cached as Claude Code does (run 8, `hook-shown-cached`) | $0.00083 | $0.00096 | **1.16×** | 1,199 | 1,451 |
| Prompt revision 4, emission guide on demand (run 9, `hook-rev4`) | $0.00080 | $0.00082 | 1.03× | 1,173 | 1,403 |
| Run 9 repeated (run 9b, `hook-rev4b`) | $0.00089 | $0.00080 | 0.90× | 1,202 | 1,511 |
| **Runs 9 and 9b pooled (6 seeds)** | $0.00085 | $0.00081 | **0.96×** [0.81, 1.10] | 1,187 | 1,457 |

In runs 7 and 8:

- **Pass rate** is 1.00 on both arms.
- **The hook path writes 17% less than routed.** On `md5-hex` and `name-based-uuid` it now reuses
  a module, at about a third of routed's output.
- **Only `sort-iso-timestamps` is still written long.** date-fns `parseISO` is shown as the
  second candidate, and the model declines it.
- **The target module is picked** in 0.46 of runs, against 0.31 for routed.

`--cache-conversation` puts a cache breakpoint on the latest message each turn. Claude Code caches
the conversation that way, so run 8 is the faithful measure.

**At run 8 the criterion was not met (1.16×).** What remained was a fixed input cost on every
request, which the routed arm does not carry: the discovery prompt and tool definitions (about 7k
tokens, read from the cache each turn) and the shown cards (about 700 tokens). 2.8k of the prompt's
4.1k tokens were about composing by reference and writing atoms, not about reuse.

**Prompt revision 4 (runs 9 and 9b).** Those sections moved, unchanged, to the
`yakcc_emission_guide` tool, which the model calls only before it composes or emits
(DEC-V3-DISCOVERY-D4-001, revision 4). The prompt is now about 1.5k tokens. Both runs use
`--shown --cache-conversation`, 3 seeds each, with `routed` the same day. Pooled over the six
seeds:

- **Cost per passing task: 0.96× routed**, 95% interval [0.81, 1.10] by bootstrap over tasks.
- **Pass rate:** 1.00 on the hook path, 0.99 routed (one routed failure in run 9b).
- **Small controls written at once:** 18 of 18.
- The cache still works: about 2.9k tokens read from it per turn.

**Acceptance (#1569, #1705): met.** The hook path costs no more than routed per passing task, at
an equal or better pass rate. The interval includes parity, so the claim is "no worse", not
"cheaper".

**Found, not fixed:**

- The task text's "standard library only" made the model refuse a fetched module, until the
  task text named yakcc modules as allowed. A project's own rules can block reuse the same way.

**Runs that do not count.** The first run filtered the index's entries without its vectors, so
search ranked the wrong modules. Its hook rows are discarded; its routed rows are the comparison
above. All runs on this, including diagnostics, cost about $0.40; runs 6–8 (#1705), $0.23; runs 9 and 9b, about $0.10.

## Running

```sh
node scripts/build-module-index.mjs --all-builds \
  --descriptions bench/B12-need-to-code/results/descriptions.json \
  --out bench/B14-module-reuse/.cache/module-index-all-builds.json      # from the repo root
node --test harness/b14.test.mjs
node harness/run.mjs --dry-run --seeds 3
CLAUDE_API_KEY=... node harness/hook.mjs --seeds 3 --max-dollars 1.5      # the hook path (#1569)
node harness/run.mjs --client offline
CLAUDE_API_KEY=... node harness/run.mjs --client anthropic --seeds 3   # after the go-ahead
#   --arms scratch,reuse,routed (default all three); --route-lines N (default 15)
```

## Limitations

- **One module per task.** Real composition can need several modules; one keeps the realm
  simple (glue and module share a context).
- **The reuse arm sees the root definition only,** not the whole closure, because that is
  what calling by reference needs. A module whose root does not explain its use (a class
  with many methods) is harder to reuse than one that does.
- **The spec states the behavior the module has.** Where a library's defaults are a choice
  (validator's email rules), the spec spells them out, so scratch is not graded against
  an unstated convention.
