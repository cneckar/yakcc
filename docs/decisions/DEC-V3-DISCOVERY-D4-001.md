# DEC-V3-DISCOVERY-D4-001: how an agent discovers code before writing it

**Status:** Accepted, revision 2 (2026-12-03, #1569). Revision 1 was the prompt's rule set from #578 onward.
**Governs:** `docs/system-prompts/yakcc-discovery.md` (the prompt every IDE integration installs), the
`yakcc_find_modules` tool's `examples` and `decision`, and the hook hand-over (#1654).

---

## The decision

1. **Route by size first.** If the agent can write the code correctly in about 15 lines or fewer, it
   writes it at once and calls no tool. Otherwise it names the capability, with no code.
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
   score bands.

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

## What stays

The compose-by-reference and verbatim paths (DEC-COMPOSE-BY-REF-REFERENCE-EMIT-001,
DEC-BENCH-B4-V5-SUBSTITUTION-DIRECTIVE-001) are unchanged, as is the atom-triplet format for
contributing new code. They now start from a decision to reuse, not from an `auto_accept` tier.
`yakcc_resolve` still returns `confidence_tier`; it orders candidates and is not a decision.

## Acceptance (#1569)

- The prompt and the hook follow rules 1–4.
- B14 rerun through the hook path: the cost per passing task is no worse than the `routed` arm's, at
  an equal pass rate.
- Small-task controls are written at once at least 90% of the time.

## Changing this

A change to the prompt's rules is a revision of this record, with the measurement that motivates
it. The prompt file's header names the revision in force.
