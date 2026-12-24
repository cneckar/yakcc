# DEC-V3-DISCOVERY-D4-001: how an agent discovers code before writing it

**Status:** Accepted, revision 11 (2026-12-24, #2346). Each revision is recorded below.
**Governs:** `docs/system-prompts/yakcc-discovery.md` (the prompt every IDE integration installs), the
`yakcc_find_modules` tool's `examples` and `decision`, and the hook hand-over (#1654).

---

## The decision

1. **Route by size first.** If the agent can write the code correctly in about 15 lines or fewer, it
   writes it at once and calls no tool. Otherwise it names the capability, with no code. It
   searches for what it would have to work out (a standard's, a format's or another library's
   rules, a hash, a parser), not for what it knows from memory: an algorithm it can write from
   memory is written, even at two or three times 15 lines. When unsure, it writes. (Revision 3.)
2. **Search at module size.** The capability is searched among whole modules (entry points and
   shared cores whose closures do substantial work), with `yakcc_find_modules`. The top 5 are
   shown by their deterministic names (#1309), with what each costs to write.
3. **Pick one, or NONE, as a required step.** The agent answers `PICK <n>` or `NONE` after every
   search, before writing. It does not choose whether to look, and it does not widen a query to
   force a match. Where a hook can show candidates itself, it does (#1654), so the model does not
   hunt.
4. **Decide by running, not by score.** Where the need has example calls, every candidate is run
   on them in a sandbox. A candidate is reused only if it is the one that reproduces every
   example, and there are at least two. A retrieval score is never the decision; there are no
   score bands. A candidate that fails the examples is not reused as a drop-in; one that does the
   heavy lifting with other inputs or outputs (bytes where the task has a string) may be picked
   and wrapped, and the examples then test the wrapper. (Revision 3.) A candidate is run from its
   stored module files where the registry has them (#1705): a closure alone omits the
   module-level values it reads, and most could not run.

## Why (the evidence it rests on)

Revision 1 said: query before any code, break every need into the narrowest intents ("zoom in,
never zoom out"), and accept a match at a retrieval score of 0.85. Our benchmarks measured each of
those and found it cost more than it saved.

| Rule in revision 1 | Measured | Benchmark |
|---|---|---|
| Query before any generic code | A function-sized helper costs more to find than to write: about 0.2× leverage | B12 |
| | Reuse lost on small tasks (+47% cost) and medium ones (+93%) | B14 |
| Zoom in to the narrowest intent | Reuse pays at module size: a median of 6.5–8× leverage, 3.5–5.4× fewer output tokens on the semver tasks | B13, B14 |
| Accept at score ≥ 0.85 | The production score separates right from wrong matches at AUROC 0.64, barely above chance | B12 |
| | Running the shortlist on the need's example calls: 0.95, no false reuse on the 8 negatives | B12, stage 2 |
| The model searches and decides alone | Shown the right module, the model picks it 95% of the time and says NONE when it is absent; a fixed confirm step makes it look | B11, B13 |

**Routing** is B14's `routed` arm, now its default: 43% cheaper than writing from scratch at equal
correctness. It wrote at once 87% of the time, at no extra cost. The 15-line threshold was tuned
over 15, 30, 45 and 60 lines on Haiku (B14, "Tuning the threshold").

An outside write-up on agent work reuse found the same pattern across research and coding tasks:

- agents searching a shared pool of past work spent more tokens than redoing the work;
- a tool that picked the relevant work and handed it over spent far fewer, at the same accuracy;
- search that listed the right work was not enough, because agents often did not open it; a fixed
  structure fixed that, and better search did not.

## Revision 3: B14 through the hook path

B14's `hook` arm runs the tasks as an IDE session does: this prompt as `yakcc init` installs it,
the production `yakcc_find_modules` and `yakcc_get_module`, and the hook's advice
(bench/B14-module-reuse/README.md, "Through the hook path").

| Change | Measured (Haiku 5.5, 3 seeds) |
|---|---|
| Write what is known from memory, even at 2–3× 15 lines | Small controls written at once: 56% → 100% |
| A `none` may be a component, wrapped | uuid's bytes-in `md5` became pickable for a string task |
| The hook advises a search only past 45 lines | Advice no longer costs a turn on code the prompt says to write |
| `yakcc_get_module` returns the root by default | A semver closure was about 20k input tokens per fetch |
| `init` installs the prompt without its HTML comments | A fifth of the prompt, read on every turn |

Hook-path cost per passing task went from $0.00195 to $0.00137, at a pass rate of 1.00. The routed
arm costs $0.00083, so the cost criterion below is **not met** (1.65×). The gap is three tasks the
model writes at once although a module does them (`md5-hex`, `sort-iso-timestamps`,
`name-based-uuid`). The routed arm's fixed first step sends those to search; in a free session
the model judges them writable. B16 found that no fixed rule on when to search settles this.

## Since revision 3: the system searches every request (#1705)

The prompt is unchanged. A UserPromptSubmit hook, `yakcc hook-prompt` (DEC-HOOK-PROMPT-CONTEXT-001),
now runs `yakcc_find_modules` on each request and shows the top three candidates with it. The
model does not judge whether to search; it only picks (rule 3) or writes. The search the hook
makes counts as one, so the edit hook's search-first advice no longer fires after it.

Measured on B14 through the hook path, with the conversation cached as Claude Code caches it:

- pass rate 1.00, equal to routed;
- output tokens 17% below routed;
- cost per passing task 1.16× the routed arm's ($0.00096 against $0.00083; it was 1.65×).

The remaining gap is fixed input on every request: this prompt and the tool definitions (about 7k
tokens, read from the cache) and the shown cards. 2.8k of the prompt's 4.1k tokens are the
compose-by-reference and atom-emission sections below. Loading those only when needed would
close the gap. That is left as a decision.

## Revision 4: composition and emission on demand (#1705)

The compose-by-reference, verbatim and atom-triplet sections moved out of the prompt, unchanged,
into `docs/system-prompts/yakcc-emission.md`. The MCP tool `yakcc_emission_guide` returns them
(DEC-MCP-EMISSION-GUIDE-001), and the prompt tells the model to call it once in a session before
it writes a picked atom or emits a new one. Most requests need neither. The prompt went from
about 4.1k to 1.5k tokens, read on every turn. B4's harnesses measure composition, so they load
both files, as their prompt was before.

## What stays

The compose-by-reference and verbatim paths (DEC-COMPOSE-BY-REF-REFERENCE-EMIT-001,
DEC-BENCH-B4-V5-SUBSTITUTION-DIRECTIVE-001) are unchanged, as is the atom-triplet format for
contributing new code (revision 4 moved them to the guide). They now start from a decision to reuse, not from an `auto_accept` tier.
`yakcc_resolve` still returns `confidence_tier`; it orders candidates and is not a decision.

## Acceptance (#1569)

- The prompt and the hook follow rules 1–4.
- B14 rerun through the hook path: the cost per passing task is no worse than the `routed` arm's, at
  an equal pass rate.
- Small-task controls are written at once at least 90% of the time.

Measured at revision 3:

- pass rate equal (1.00);
- small controls written at once 100%;
- cost per passing task 1.65× the routed arm's, so the cost criterion is not met.

With the prompt hook (#1705), the cost per passing task is 1.16×. The criterion is still not met.

Measured at revision 4, with the prompt hook (B14 runs 9 and 9b, 6 seeds pooled):

- pass rate 1.00 (routed 0.99);
- small controls written at once 100% (18 of 18);
- cost per passing task 0.96× the routed arm's, 95% interval [0.81, 1.10].

**All three criteria are met.**

## Revision 5: shown modules are used whenever one fits (#1822)

The project owner's direction: the shaved modules are used **always** when one is available.
Measured before it (B18, real Claude Code sessions): the prompt hook showed modules with every
request and ranked the target in the top 3 for 9 of 13 tasks, yet the model fetched one in 4 of
30 large and medium sessions (10 of 30 after #1811). The size rule let it write a shown module
it judged small.

- A module shown with the request that does what is asked is used, at any size. The size rule now
  governs only whether to search when nothing was shown.
- Writing instead is said out loud, on a line starting `yakcc: NONE` with the reason. The edit
  hook holds a code write until the session has fetched a module or said that
  (DEC-HOOK-REUSE-GATE-001).
- `yakcc_get_module` returns a bundle that runs where it is put, and `into` writes it into the
  file, so reuse costs the model no copying.

Its measurement is B18's rerun after #1822 (bench/B18-claude-code-session/README.md).

## Revision 6: when the shown modules do not settle it, search by need-spec (#1854)

B19 measured the prompt hook's top candidate doing the job for 5 of 13 B14 tasks. A need-spec,
with example calls and postconditions decided by running, reached 12 of 13 when hand-written and
10 of 13 when Haiku wrote it from the task (DEC-NEED-SPEC-001).

- When the model cannot tell from the shown lines which module does what is asked, it calls
  `yakcc_find_modules({ spec })`, and the module the result decides is used.
- The reuse gate counts a spec search as looking, even one that decides none does it.
- **6b, after S3's first run:** no session searched by spec (0 of 39). 14 said NONE without
  searching, when the shown cards, found from the words of the request, were wrong. A NONE now
  passes the gate only after a spec search in the same request.
- **6c, after 6b's run:** 15 of 39 sessions searched by spec; a search decided the right module
  8 times and the model fetched it 4 times. A spec search that decided a module now passes the
  gate only once that module is fetched, the result gives the fetch call, and the tool fills a
  spec from a `need` or `examples` beside it instead of refusing it.
- **6d, after 6c's run:** a decided module was fetched 6 times of 7, but the tool decided date-fns
  `formatISO` for a UTC need on a UTC machine, and the gate held the model's correct NONE until
  the session stopped. Candidates now run in two time zones; a decision whose results depend on
  the zone carries a caveat and is not held; a decided module is held once, and a NONE that says
  how it fails then goes through.
- **6e, after 6d's run:** the tool takes specs as models write them (swap at any arity, list
  adapters) and names the checks no candidate passes. B18 S3: job 0.67 (bar 0.70), H1 1.00.

Its measurement is #1854's S3: B18 rerun (bench/B18-claude-code-session/README.md).

## Revision 7: the calling code goes in the same call (#1854 H4)

On B18's three small tasks, the yakcc arm cost 1.66× and 1.64× the plain arm (H4's bar is 1.42×) at about the same number of turns. After `yakcc_get_module({ into })` wrote the bundle, the session had to Read the whole file, because Claude Code's Edit needs a Read first, just to add the few lines that call it.

- The prompt, the card's fetch line and a decided result's fetch line give `yakcc_get_module({ id, into, append })`. `append` is the calling code, and the tool writes it after the bundle, so the file is not read back.
- B18 r1854k: 28 of the 30 fetching sessions passed `append`. Small-task cost was 1.58× (still not met), and S3 was 0.73 (met).
- What is left of H4 is fixed context: the prompt, the two module tools loaded upfront and the cards.

## Revision 8: atom details left to the tools' descriptions (#1854 H4)

After revision 7 and the card change (B18 r1854l and r1854m), small tasks cost 1.47× plain pooled, against a bar of 1.42×. Sessions shown no fitting module now take as many turns as plain, so what is left is mostly fixed context, read again on every turn. The prompt carried two sections, on building an intent card for `yakcc_resolve` and on inspecting an atom, that only an atom search uses. `yakcc_resolve`'s own description gives the same rules, and that tool is loaded only when it is used.

- The prompt keeps the atom rules that decide: use `yakcc_resolve` only past the 15-line rule and when no module covers the need; its tier orders candidates and does not decide; reuse an atom only on its contract. It also keeps the call to `yakcc_emission_guide`. The intent-card section is now one line, and the inspection section is gone: about 940 characters (about 235 tokens).
- Measured by B18 r1854n and r1854o, pooled, against the same bars. The protocol was fixed before the runs: two runs decide, and no runs are added to reach a bar.

## Tried and not adopted: rationale and citations removed (#1854 H4)

After revision 8, the prompt was tried without the measurement given beside each rule: B12's AUROC, B13's pick rate, the adaptation ratio, and the size of the returned cards. That took it from 6,723 to 6,096 characters, with no rule changed. The test was three B18 runs, pooled, with the protocol and bars fixed before the runs: r1854p, r1854q and r1854r.

- S3 fell from 0.78 to 0.63, below its bar of 0.70.
- Small tasks went from 1.43× to 1.49× plain.
- H1 was 0.966, met.

The reasons beside the rules are part of what makes a session pick and fetch a shown module, so revision 8 stays in force.

## #1854 closed as measured: H4 accepted at 1.43×

Revision 8 is the revision #1854 ends on. Its two pooled B18 runs (r1854n, r1854o) measured:

| Bar | Measured | |
|---|---|---|
| S3 job | 0.78 | met (0.70) |
| H1 correctness | 1.00, with the scorer's standard globals (DEC-B18-SCORER-GLOBALS-001) | met (0.95) |
| H4 small tasks | 1.43× plain | missed (1.42×) by 0.01×, inside the run-to-run spread of 0.12–0.16× |

The owner accepted the result as it stands (2026-12-11). None of the remaining levers is taken: small writes do not skip the reuse gate (DEC-HOOK-REUSE-GATE-001), the cards keep no relevance cutoff (DEC-HOOK-PROMPT-CONTEXT-001), and the module tools stay loaded upfront. The rule that a shaved module is used whenever available stays. Most of what H4 measures is that rule's cost on a one-line task, where the gate asks for a spec search the answer does not need. No further prompt revision is made for H4. (The first of these was tried again on evidence since 12-11 and not adopted: it missed B16's H1; see "Tried and not adopted: small writes go through the reuse gate" below, #1667.)

## Tried and not adopted: search the parts when the whole decides none (#2008)

B22 stage 3 put each of 15 narrow needs inside a job of three or four parts and ran the product as shipped, 3 seeds each. All 45 sessions passed their jobs. Each one spec-searched the whole job once, was told none, and wrote every part. No session searched a part, and no module was fetched. That includes the 7 parts where a module of fit ≤ 2 exists: B22 stage 4 scored 0 of 7, against a bar of 3.

**The change tried:**
- The prompt and `yakcc_find_modules`' note on a `none` decision said: when the search for the whole request decides none, spec-search each part that one library call could do, whatever its size, before writing it.
- The bar was stated on #2008 before the rerun: stage 4 ≥ 3 of 7, and job passes falling by no more than 2 of 45.

**The result (`bench/B22-need-fit/results/stage3.r9.*`):**
- Stage 4 scored **0 of 7: missed.** All 45 jobs passed, at $0.0062 a session against $0.0058.
- Sessions that searched a part went from 0 to 7 of 45.
- Most part searches still decided none. Some specced the part with the job's glue still in it ("decode base64 to UTF-8 text"); others specced the wrong part (the day difference, not the date parse).
- One session fetched a module.
- The first rerun read no tool answer, so its trigger could not fire. It is kept as `stage3.r9-invalid.*` and not counted.

The change missed its bar, so the prompt stays at revision 8 and the note is unchanged.

## Tried and not adopted: the tool asks once, the session answers (#2023)

The owner approved a change to `yakcc_find_modules`' contract.
- When several candidates pass and none calls the others, the tool runs them on generated inputs of the spec's types and shows the inputs on which they differ (`ask.distinguish`). When none differs, it decides the smallest as equivalent on that evidence.
- When the whole need is not decided and reads as several parts, the tool names them (`ask.parts`) and takes a `parts` list, each part searched and decided by running.
- A call with `round: 2` asks nothing more. The prompt said to answer either ask once, from the task.

**The bars, posted on #2023 before building:** B22 stage 2 ≥ 4 of 7; B22 stage 4 ≥ 3 of 7; B18 small tasks ≤ 1.43× (three runs pooled); no new false reuse on stage 1's specs.

**The result:**
- **No new false reuse** on stage 1's specs: held.
- **Stage 4: 0 of 7, missed.** All 45 jobs passed, and about 35 sessions were shown the parts ask. None answered it: there was no call with `round: 2` or `parts`.
- **B18 small tasks: 1.44× pooled, missed** (1.43×, 1.46×, 1.44×). S3 fell from 0.78 to 0.68.
- **Stage 2: missed on every arm.** With one answer round from the harness, the shipped arm reached 2 of 7 (1 without asks), the least arm 3 (2) and the writer 3 (3), against a bar of 4. False reuse went 3 → 3, 3 → 2 and 4 → 8; four came through an answer.

Sessions do not answer an ask, so the change missed its bars. The prompt stays at revision 8 and the tool's contract is unchanged. The code is in PR #2037's history. #2034 restored it as the experiment arm `asks-on` (off by default; docs/INTERFACES.md), whose project prompt is revision 9. One fix stays: B22 stage 2 found that a candidate's async function could reject outside the sandbox and end the process. A promise result is now the failure `async`, and its rejection is caught.

## Tried and not adopted: a reason code on every NONE, and yakcc_feedback named (#2030)

The change, which would have been revision 10:
- The shown-cards note and the prompt said `// yakcc: NONE <code> <the reason>` and listed the closed codes (`REASON_CODES`).
- The prompt named the optional `yakcc_feedback` tool in one line.

**The bar, posted on #2030 before any run:** B18 small tasks ≤ 1.43× plain, three runs pooled, with no runs added. S3 and H1 are reported beside it. A control on revision 8, with the same build and the same module index, was added before any valid run, because #2024 had changed the index under the 1.43× baseline.

**The result (`bench/B18-claude-code-session/results/claude-haiku-5-5.r2030*`):**

| | Revision 10 (r2030a, b, c) | Revision 8 control (r2030ctla, b, c) |
|---|---|---|
| H4 small tasks, pooled | **1.53×** (1.41, 1.52, 1.67): **missed** | 1.46× (1.45, 1.47, 1.46) |
| S3 job | 0.83 | 0.76 |
| H1 correctness | 1.00 | 1.00 |
| NONEs written with a code | 27 of 27 | 0 of 34 |
| `yakcc_feedback` calls | 0 | 0 |

- **H4 missed.** Under the protocol, no runs are added.
- The control is also above 1.43×, at 1.46×. Part of the rise comes from #2024's index, not from this prompt.
- A first r2030a was void: B18's cached index was stale after #2024, so no cards were shown. A second was lost when the harness wrote its summary over its rows. Its log gives 1.50× for small tasks. Neither run is counted.

The change missed its bar, so the prompt stays at revision 8. `yakcc_feedback` and the `said` fields stay (#2095). They cost nothing unless called, and the edit hook already reads a code when a NONE gives one.

## Tried and not adopted: the tools check a session's claim about a candidate it turns down (#2129)

The change, as the experiment arm `check-claims` (#2133; off by default and not offered):
- `yakcc_feedback` took an `input` and an `expected` with code `behaviour-differs`. It ran the candidate on that input and answered with what it returns, and whether that matches the claim.
- `yakcc_find_modules` showed a failing candidate's actual output beside each failing example's expected one (`got`).

**The bars, posted on #2129 before any run:** the 11 hard B16 tasks at parity (H1); B18 small tasks ≤ 1.43×, three runs pooled. Both had to hold.

**The result (`bench/B16-frontier-parity/results/phase4-*`, `bench/B18-claude-code-session/results/claude-haiku-5-5.r2129*`):**

| | check-claims | Default control |
|---|---|---|
| B16 hard, mean pass@1 | 0.89 | 0.91 |
| H1, mean (G − best scratch) | −0.073 [−0.164, +0.018]: **missed** | −0.055 [−0.145, +0.055]: missed |
| B18 small tasks, pooled | **1.37×**: held | 1.38× |
| `yakcc_feedback` calls | 0 of 110 (B16), 0 of 351 (B18) | 0 |

The claim check was built and unit-tested, but no session called it. B16 missed, so the arm is not adopted.

## What #2023, #2030 and #2129 show: a session does not take up anything optional

In three changes, each added something a session could choose to use, and none was used:
- an ask to answer: 0 answers in about 35 sessions shown one (#2023);
- a tool to name: 0 calls (#2030);
- a claim to have checked: 0 calls in 461 sessions (#2129).

What a session does use is what it is already doing: it calls `yakcc_find_modules` and reads the cards and the decision. So a change that is to reach sessions goes in what those return, or in what the tools do without being asked. It does not go in a further step the session may take. A proposal for an optional step states why this finding does not apply to it.

## Tried and not adopted: small writes go through the reuse gate before a search (#1667, #2223)

**Status: reverted on 2026-12-20, the same day.** Bar 2 missed: B16's H1 failed with the floor on. Per the rule stated before the runs ("if the owner says no, or bar 2 misses, the change is reverted in one pull request"), the gate, its tests, AGENTS.md and the prompt are back to revision 8. The 12-11 decision stands. It was tried as revision 9 of the prompt and is recorded here instead, so the prompt stays at revision 8.

**What the 12-11 decision was.** When #1854 closed (above), the owner took none of the remaining levers: "small writes do not skip the reuse gate (DEC-HOOK-REUSE-GATE-001)", the cards keep no relevance cutoff, and the module tools stay loaded upfront. The rule that a shaved module is used whenever available stays.

**What B3 v2 showed since** (#2089, run 2; the split on #2089 and #1667). On real work in four outside repositories, 65 paired none-class tasks:
- The yakcc arm cost 1.17× plain (1.22× pooled, 95% interval [1.06, 1.53]), and no module was kept.
- 71% of the extra cost is more turns and 29% is dearer turns.
- The gate held 84 writes. 79 of them were held because no search had been made, and 77 came before the session's first search; 48 of the 65 tasks were held at least once.
- 43 of 54 searches found nothing that passes. After a NONE, the median written function was 8 lines.

**What the gate did while it was on** (PR 2223, merged 2026-12-20 as 8a341ffa, reverted the same day):
- Before a spec search, it holds only a write of more than `ROUTE_LINES` (15) code lines. That is the routing rule's own number, from rule 1 above. A smaller write goes through, NONE included.
- After a spec search that decided a module, it holds a code write of any size until that module is fetched. This part is unchanged.
- The rule that a shaved module is used whenever one fits is unchanged. Only the hold on small writes before a search is lifted.

**The bars, posted on #1667 before the change was built** (bar 2's baseline corrected there before any run):
1. **B3 v2 run 3**, none-class tasks: pooled cost ≤ 1.05× plain, with the pass rate within ±0.05. **KILL** if it stays above 1.10×. Run 3 is reported as **in-sample for this change**: the change was proposed from run 2's rows on the same tasks.
2. **No loss where reuse works.** B16 hard tasks, phase 6's protocol: H1 still holds, and at least 149 of 165 sessions fetch a module: no more than 5 fewer than phase 6's 154. (The proposal first said 160 against a misread baseline of 165; the steward corrected it to 149 on #1667 before B16 ran.)
3. **B18 small tasks:** cost no higher than the last recorded 1.44×.
4. **A small job still takes the module it is shown** (added by the steward on #1667, 2026-12-20, before B18 ran): B18's S3 job rate ≥ 0.70 and H1 ≥ 0.95, its registered bars, on the pooled runs that measure the small tasks' cost, with S3 scored as in r1854n/o. Revision 8 had S3 at 0.78. This is what the 12-11 decision protected.

**The rule, fixed by the steward for the owner before any of the four results:**
- **Ships** if B16 holds H1 with ≥ 149 of 165 sessions fetching, B18 S3 ≥ 0.70 and H1 ≥ 0.95, B18 small tasks ≤ 1.44×, and B3 v2's none-class cost comes down (≤ 1.05× is the bar; between 1.05× and 1.10× it ships as an improvement, with the bar reported as missed).
- **Reverted in one pull request, the same day,** if B16's fetch count or B18's S3 misses: the floor then costs the reuse it was meant to make cheaper, and the 12-11 decision was right.
- **Killed as a lever** (reverted, and the next proposal is the dearer turns) if B3 v2 stays above 1.10×.
- B3 v2 run 3 is in-sample and is reported as such. B16 and B18 decide.

**The results** (#1667; rows in `bench/B16-frontier-parity/results/phase7-floor/` and `bench/B18-claude-code-session/results/claude-haiku-5-5.r1667{a,b,c}.*`):

| Bar | Result | Phase 6 / revision 8 | |
|---|---|---|---|
| 2. B16 H1, mean (G − best scratch) | −0.079, 95% interval [−0.182, +0.006] | −0.036 [−0.091, +0.012] | **missed** (≥ −0.05, lower end > −0.10) |
| 2. B16 sessions that fetch | 151 of 165 | 154 | held (≥ 149) |
| 3. B18 small tasks, pooled over r1667a–c | 1.30× | 1.43× | held (≤ 1.44×) |
| 4. B18 S3 job, large and medium | 0.77 (69 of 90) | 0.78 | held (≥ 0.70) |
| 4. B18 H1 | 0.99 | 0.94 | held (≥ 0.95) |
| 1. B3 v2 run 3 | stopped after 3 task pairs, no result | 1.17× / 1.22× | not restarted (the steward, #1667) |

- On B16, 19 of 165 sessions failed, against phase 6's 12, all on the edge inputs phases 5 and 6 already failed on. Most of the difference is coerce-version: 8 of 15 passed, against 13. Searches barely moved (93 against 91).
- So the run does not show how the floor would cost those sessions. 19 against 12 is within what two runs of one product can differ by, but the bar was stated before the run and it missed.
- On B18, the floor did what it was for: the small tasks were cheaper (iso-utc-string 1.85× → 1.13×), and a small job still took the module it was shown.
- B18's small-task cost fell from 1.43× to 1.30× with S3 unchanged, so the gate's hold on small writes is real cost with no reuse behind it. The harm is on tasks where the code is long and the session wrote it instead of fetching. That is not a reason to try a variant of the floor now.
- B3 v2 run 3 stopped after 3 task pairs (excalidraw #13020, #13013 and #13008; both arms failed on all three). cal.diy's install then failed twice before the model started, and the run stopped as its rule says, most likely on disk. The steward ruled on #1667 not to restart it once the floor was reverted: it has no result. Its rows are in `bench/B3v2/results/run3/`.

## Revision 9: the rules cut to routing, one lookup decides (#2347)

Track B of the 0.9.0 release (#2345, #2347): every request carried 4,107 tokens of yakcc on a fresh
install (step 0), 2,530 of them these rules and 1,576 the sixteen tools' definitions; the bar is
≤ 2,500. Revision 9 keeps four rules, about 250 tokens a model reads:
1. a shown module that does what is asked is fetched, at any size;
2. before a generic function of more than about 15 lines, one `yakcc_lookup` with the need and two
   example calls from the task; `reuse` is fetched, `none` is written with `// yakcc: NONE`;
3. small code and the project's own logic are written at once;
4. offline, write it and say REGISTRY_UNREACHABLE.

PICK/NONE as a ritual, the score citations, the decision words, atoms against modules and the
emission guide moved into the tools' descriptions or out. The default MCP surface became the
lookup and the fetch (`--tools all` serves the rest, `find_modules` and `resolve` as aliases;
`--tools legacy` the surface before). The prompt hook's card is capped at about 400 tokens.

**Bars (fixed on #2347 before the change; a miss reverts it, words come back, re-measured):**
per-request overhead ≤ 2,500 tokens; B16 parity holds with ≥ 149 of 165 sessions fetching; B18 S3
≥ 0.70 and small tasks ≤ 1.44×; B3 v2's none-class cost not above the cost run's measurement;
lookup p95 ≤ 300 ms warm without running, ≤ 5 s running. The skip rate is reported beside B16's
fetches and S3. Results: on #2347 and below, before the change merges.

**The bypass, tried and taken out.** The first B16 run of revision 9 (`phase9-compact`, stopped at 32
of 165) offered `// yakcc: skip <reason>` in rule 3, the gate's message and the prompt card, and the
gate honored it. 12 of the 32 sessions wrote with it, among them every national-ID session (0 of 9
fetched; phase 6 passed 13–15 of 15 by fetching validator's checks), and 18 of 32 fetched against
phase 6's 154 of 165. A bypass of the gate is used where the gate matters, so it was taken out of the
rules, the messages and the gate.

## Revision 10: the glue lines out, one line to keep the module (#2347, 12-22)

Revision 9 as merged carried three lines in rule 2: "A fetched module is your base: write the glue
around it …, test that code with the task's examples, and fix the glue, not the module." On B16 they
took the national-ID tasks from 30 to 37 of 45. On B18 they cost the small tasks, which fetch nothing
that needs glue: sessions wrote and ran a check file (5.3 shell calls against 3.7).

Judged by the paired rule (the change against a same-day control on the same build, paired by task
for S3 and by task, seed and run for cost), 3 runs per arm, alternated:

| arm, against the control (legacy surface, revision 8) | S3, arm − control | small-task cost, arm / control |
|---|---|---|
| compact, revision 9 without the glue lines | 0.000 [−0.09, 0.11] | 1.06 [0.98, 1.16] |
| legacy, revision 8 plus the glue lines | +0.056 [−0.01, 0.14] | 1.13 [1.03, 1.24] |
| compact, revision 9 as merged | −0.033 [−0.17, 0.07] | 1.10 [1.01, 1.20] |
| compact, the glue line only after a fetch | −0.022 [−0.14, 0.09] | 1.22 [1.10, 1.32] |

The glue lines are the cost on either surface; the compact surface is not. A conditional wording was
worse, not better.

**What the one line is for.** The part of the glue lines that helped B16 was keeping the fetched
module and adapting around it; the part that cost B18 was testing with the task's examples. Revision
10 keeps the first alone, after "Do not search again with a broader query.":

> Do not rewrite a module you fetched. If it differs from the task in one case, handle that case in
> your own code around the call.

Against revision 9 without the glue lines, on the same build (main with the card fix, 47ee1ac3):

| | revision 10 − without the glue lines | interval |
|---|---|---|
| B18 S3, 3 runs each, paired by task | +0.078 (0.68 against 0.60) | [+0.02, +0.13] |
| B18 small-task cost, paired by task, seed and run | 0.90× | [0.82, 1.00] |
| B16 pass, 10 hard tasks × 15 seeds, paired by task and seed | −0.020 (135 against 138 of 150) | [−0.067, +0.013] |
| B16 national IDs (bulgarian-egn, czech-birth-number) | 21 against 20 of 30 | |

(Intervals recomputed on 12-23 with the benchmarks' shared generator, `scripts/rng.cjs`: the
scripts' earlier generator was not uniform. Only the small-task cost's upper end moved, from 1.01.)

It passes both by the paired rule (the steward's 14:35 test), so it is revision 10. It is the first
rules change on #2347 whose S3 gain is outside the noise, from separating what a line asked for rather
than rewording it. B16's one task that moved is coerce-version (10 against 13 of 15). The national-ID
tasks stay below revision 9 as merged (37 of 45 there); that difference is the price of dropping the
testing.

The price, on the same build against revision 9 as merged (B16, paired by task and seed):

| against revision 9 as merged | pass | paired difference | national IDs of 30 |
|---|---|---|---|
| revision 9 without the glue lines | 138 vs 140 | −0.013 [−0.08, +0.04] | 20 vs 25 |
| revision 10 | 135 vs 140 | −0.033 [−0.11, +0.03] | 21 vs 25 |

Four national-ID passes in 30, mostly czech-birth-number (9 against 13); neither overall difference
is outside the noise. The rows are `bench/B16-frontier-parity/results/phase10{a-noglue,b-keep,c-glue}`
(`harness/paired.mjs`); three sessions of phase10c were killed by the operator and run again, the
first rows kept as `rows.before-rerun.jsonl`.

## Revision 11: no marker in the code (#2346, 12-24)

**What changed.** Revision 10's rule 2 said a `none` is written "starting with `// yakcc: NONE <the
reason>`", and the edit hook's holds asked for the same first-line comment. Users kept it: in cost
run A, 14 of 21 excalidraw diffs carried the marker into the code they kept. Revision 11 writes no
comment about yakcc into the code: rule 2 reads "`none` → write it, with no comment about yakcc in
the code", a hold over a decided module asks for the decline in the session's reply, and
`yakcc_lookup`'s `none` says to write the code with no comment. It is the `no-marker` arm
(`noMarker`, `packages/contracts/src/arms.ts`), now the default; the gate still reads a
`yakcc: NONE` said in the reply or written in the code.

**The bars** (the steward's, set before the runs): B18 S3's interval includes 0 with the point at
least −0.03; pass no worse; small-task cost's interval includes 1; no marker in any session's final
code; and on B16, the paired rule (interval includes 0, point at least −0.03).

B18, 13 tasks × 3 seeds × 3 runs, 117 sessions per arm, build 03632b2f, against the default of the
same day (`bench/B18-claude-code-session/harness/paired-2347.mjs`, files `abc2ctl*` and
`abc2no-marker*`):

| | no marker − revision 10 | interval |
|---|---|---|
| S3, paired by task | +0.022 (0.644 against 0.622) | [−0.067, +0.111] |
| pass | 117 against 117 of 117 | |
| small-task cost, 27 pairs | 1.020× | [0.946, 1.102] |
| sessions whose final code has the marker | 0 against 35 of 117 | |
| sessions that fetched | 82 against 82 | |

B16, 10 hard tasks × 15 seeds, harness 2, same build, after the default's run and not beside it
(`bench/B16-frontier-parity/harness/paired.mjs`, `results/phase15-nomarker` against
`results/phase15-ctl`):

| | no marker − revision 10 | interval |
|---|---|---|
| pass, paired by task and seed | 0.000 (135 against 135 of 150) | [−0.093, +0.073] |
| national IDs (bulgarian-egn, czech-birth-number) | 21 against 23 of 30 | |
| sessions that fetched | 125 against 131 | |
| sessions writing the marker | 0 of 146 against 23 of 147 (transcripts kept) | |

It passes both, so it is revision 11. The fetch counts differ by 6 of 150; the `own-cards-free` arm,
whose setting cannot act on B16's fresh projects, fetched in 125 of the same 150 on the same day, so
a difference that size is within what two runs of one setting give there. A first B18 run of this arm
(build caeb81dc) applied only its tool half: `init` did not read `YAKCC_ARM` (fixed in
cneckar/yakcc#2559) and 19 sessions kept the marker; it is not counted.

## The gate and the project's own code (#2346, 12-24)

**What changed.** The edit hook's reuse gate held a write when the prompt hook had shown cards and
the session had not searched, whatever the cards were. In a project whose registry is its own shave,
the cards are the project's own functions, and in cost run A a session sometimes fetched the very
function it was editing to get past the hold (two cal.diy sessions, two next-ai-draw-io sessions).
From 12-24 the gate does not hold when every card shown is the project's own code: an id whose
package has no version, or whose package name is the name in a `package.json` above the file being
written (`isOwnPackage`, `packages/hooks-base/src/reuse-gate.ts`). When any card shown is not the
project's own, the gate decides every write as before. It is the `own-cards-free` arm
(`ownCardsFree`, `packages/contracts/src/arms.ts`), now the default; `own-cards-hold` restores the
old behaviour as a control.

**The bars** (the steward's, 12-24 14:45): holds on own-only cards go to 0; holds where a card that
is not the project's own was shown are identical, hold for hold; the sessions that fetched the
function they were editing had their holds on own-only cards.

**The replay.** Cost run A's transcripts were not kept, so the hook inputs were replayed in the part
that decides B exactly: a B3 v2 session gets one prompt, so the prompt hook ran once, on the request
text, against the repository's shave. Each repository was shaved again at cost run A's build
(2c253abe) and `hook-prompt` run on all 94 requests; the cards' count matched the session's recorded
`prompt.cards` in every session. Each card was judged own or not by `isOwnPackage` against the files
the session changed, with the `package.json` files at the task's parent commit. The holds are cost run
A's own `gate.held` events.

**The limit.** A hold cannot be tied to its write: the rows record each hold, not the file it held, so
own-ness is judged against the session's changed files. It does not change the result here: in all
four repositories the cards' package is named as the root `package.json` is, so they are own from
every file in the repository.

| repository | sessions | held (default) | holds | holds on own-only cards | under `own-cards-free` | cards' count matched |
|---|---|---|---|---|---|---|
| excalidraw | 24 | 23 | 37 | 37 | 0 | 24 of 24 |
| cal.diy | 25 | 22 | 41 | 41 | 0 | 25 of 25 |
| reactive-resume | 24 | 20 | 34 | 34 | 0 | 24 of 24 |
| next-ai-draw-io | 21 | 21 | 37 | 37 | 0 | 21 of 21 |
| **all** | **94** | **86** | **149** | **149** | **0** | **94 of 94** |

Every card shown in a held session was the project's own: in all four repositories the shave's
package is named as the root `package.json` is, so the gate meets that name from any file. One
session (cal.diy #30084) was shown a card that is not the project's own (`rfc6902@6.0.0`, a shaved
dependency); it had no hold under the default, and none under the change. The four sessions that
fetched the function they were editing (cal.diy #29857 and #29740, next-ai-draw-io #1102 and #1039)
were shown only their own project's code, and each fetched one of the cards it was shown: the cause
is removed.

**Identical when a card is not the project's own.** `reuseGate` returns early only when every shown
id is own; otherwise it runs the same code. The test "with a card that is not the project's own,
decides every write as own-cards-hold does, hold for hold" runs six sessions of writes (before a
search, after one and two holds, after a search, after a NONE, after a hold and a search) on three
files under both settings and checks that the decisions match and include both holds and passes.

**Sessions.** B18, 117 sessions per arm (where sessions can fetch from packs): S3 paired by task
+0.022 [−0.044, +0.089], pass 117 against 117, small-task cost 0.933× [0.836, 1.044]. B16's hard
tasks never show the project's own code, so the setting does not arise there.

## Pack candidates run first (#2346, 12-24)

**What changed.** A lookup runs its candidates on the examples within a time budget. In a large project
the project's own roots filled that budget, and lookups ended "unread" because candidates were not run
in time. From 12-24 the lookup runs pack and commons candidates before the project's own, and recall by
fit walks own roots last (`packFirst`, `packages/contracts/src/arms.ts`; the order in
`packages/mcp-registry/src/tools/modules.ts`). What counts as own is the gate's rule (a package with no
version, or the name in a `package.json` above the file). `own-first` restores the old order as a
control.

**The bars** (the steward's, 12-24 07:10): the share of lookups ending unread for lack of time falls;
no true reuse is lost. B18 passed and B16 −0.013 [−0.05, 0.03] (passes), as ruled then.

**The replay.** Each `yakcc_lookup` cost run A's sessions made in calcom, excalidraw and
reactive-resume (the rows' `yakccTrace`, 67 calls) was run again under both orders, on one build,
against the repository's registry shaved at cost run A's build (2c253abe). Each repository ran in a
process of its own, since the module index is cached per process.

| repository | lookups | unread for lack of time, old order | pack first | reuses, both orders |
|---|---|---|---|---|
| cal.diy | 23 | 11 | 11 | 0 |
| excalidraw | 23 | 11 | 9 | 1 (`@fast-csv/format`'s `prefixFieldIfFormulaInjectionRisk`) |
| reactive-resume | 21 | 8 | 6 | 2, the project's own: `dayKeyOf`, and `hasValue` on yes/no examples (the false reuse noted 12-23) |
| **all** | **67** | **30** | **26** | **3, the same** |

Every other decision was the same. The four that changed went from unread to none, and a none is
only given when every candidate ran (a none with candidates left unrun is answered unread), so each
is a lookup that was finished, not cut shorter. Scripts and rows: `bench/B3v2/results/pack-first-replay`.

## A module whose output depends on the machine is not a reuse (#2346, 12-24)

**What changed.** A candidate that reproduces every example was already run again in a second time
zone (America/St_Johns, −03:30). One whose results changed was marked and preferred less, but was
still decided when it was the only one. From 12-24 (the steward's ruling at 19:40) it is never
decided:

- **Dynamic check:** a candidate that passes in both zones is also run in UTC with the sandbox's
  locale defaults set to `tr-TR`. That covers `toLocale*String`, `toLocaleUpperCase`/`LowerCase`,
  `localeCompare` and the `Intl` constructors called with no locale, restored afterwards. If the
  outputs change in either run, and no candidate free of that passes, the answer is unread. It names
  the candidate and the reason ("…reproduces every example on this machine, but its results depend
  on the machine's time zone/locale…"), and the session decides.
- **Static mark:** what the candidate's source reads of the machine (the clock, randomness,
  local-time `Date` members, the default locale, the environment) is named in a reuse's caveat,
  whether or not the examples differed (`machineReads`).

`YAKCC_MACHINE_CHECK=off` keeps the old behaviour, for replays; there is no arm. The fixture is
`packages/mcp-registry/src/tools/machine-dependence.test.ts`: formatISO's logic on B18
`iso-utc-string`'s examples, and a locale case. `scripts/pr-tests.mjs` selects it whenever the
lookup's decision code changes. B18's `iso-utc-string` is noted as a task whose listed target is not
a correct reuse (`targetNote` in B14's tasks), and S3 on it reads 0 by rights.

**The bars** (the steward's, 12-24 19:40):
- false reuses from machine dependence: 0;
- no true reuse lost: every other decision unchanged, on the lookups B18 and B16 recorded;
- lookup p95 no worse than +10%.

**The replay.** Every distinct `yakcc_lookup` input B18 recorded (the `nr*`/`abc2*` rows'
`lookups`) and every input B16's sessions sent on 12-24 (from their transcripts) was run against
B18's registry with the switch off and on, alternately. One build, the sessions' own 3.5 s budget,
three processes.

| | lookups | same decision | changed by the check | changed by timing | reuses, off → on | p95, off → on |
|---|---|---|---|---|---|---|
| B18 | 290 | 258 | 31 | 1 | 143 → 113 | 9.9 s → 9.6 s |
| B16 | 873 | 871 | 0 | 2 | 594 → 593 | 5.8 s → 5.8 s |
| **all** | **1163** | **1129** | **31** | **3** | **737 → 706** | **7.77 s → 7.79 s (+0.3%)** |

- **The 31 changed by the check** are every B18 `iso-utc-string` lookup. Each was a reuse of date-fns
  `formatISO` and is now unread with the time-zone reason. That is the false reuse the bar names,
  so false reuses from machine dependence are 0.
- **The 3 changed by timing:**
  - `spell-suggest`: ambiguous off, reuse on;
  - `czech-birth-number-valid-brief`: reuse off, unread on, "10 were not run within the time budget";
  - another Czech lookup: unread off, none on.

  Each was run again under both switches and decided the same way every time. The spell-suggest
  lookup ran 4 times without the budget (`fastest-levenshtein`'s `distance`). The two Czech
  lookups ran 6 times at the budget and once without it (`validator`'s `csCzCheck`; none). No
  true reuse is lost.
- **Caveats:** 175 answers gained one naming what the code reads. Every one is `validator`'s
  `bgBgCheck` or `csCzCheck` (Bulgarian EGN, Czech birth number), "the clock, local time". Both
  reach `isDate`, which reads `new Date().getFullYear()` to place a two-digit year. The decisions
  are unchanged.
- **Indices 0–2** were run as a pair after the rest (the replay resumed past them) and decided the
  same under both switches.

Scripts and rows: `bench/B3v2/results/machine-check-replay`.

**The mark follows reach, and a named locale is not a read (steward, 22:15 UTC 12-24).**
- **Reach:** the static mark reads only the top-level statements the root reaches: its own
  declaration, what that names, and statements that name something reached
  (`Foo.prototype.x = …`). Code emitted beside a root and never called by it is not counted.
- **Named locales:** a locale call that names its locale (`Intl.Collator("de")`,
  `n.toLocaleString("en-US")`, `a.localeCompare(b, "de")`) reads no default. A call with no
  locale, or with one taken from a variable (which may be `undefined` or `true`), does.
- **On the starter pack's 95 roots,** the whole-file mark named 5 roots and the reached mark
  names 2: `cookie-es`'s `parseSetCookie` (the clock) and `pretty-bytes`' `prettyBytes` (the
  locale). Both left the pack. The 3 dropped were `iso8601-duration`'s `parse` and `diff`'s
  `tokenize` (reads emitted beside them but not reached) and `@justrelate/slugify` (a named
  locale).
- Record: `bench/starter-pack/machine-check`.

## Changing this

A change to the prompt's rules is a revision of this record, with the measurement that motivates
it. The prompt file's header names the revision in force.
