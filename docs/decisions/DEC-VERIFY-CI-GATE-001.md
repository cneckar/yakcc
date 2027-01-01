# DEC-VERIFY-CI-GATE-001: what fails the nightly's verify: a non-deterministic shave, and (after three claimed nights) a root that keeps its source text under a new identity

**Status:** Accepted. Decided by the steward on #1667, 2026-12-23 13:35 UTC (item 2), on the owner's word that these decisions are the steward's. Revised 2026-12-26 06:40 UTC (#1667, comment 8086536280), adopting lane:core's 05:56 proposal; the 05:40 wording ("a root the committed manifest names is no longer produced fails") is withdrawn. Revised 2026-12-28 10:40 UTC (#1667): rule 2's claim is the whole window's, and it is enforced from the 2026-12-30 run. Revised 2027-01-01 (#1667, the steward at 06:56, option (a)): `bootstrap.yml` is removed; the nightly's two shaves compared are the gate.
**Supersedes:** DEC-VERIFY-CI-ADVISORY-001 (verify "permanently advisory", #651 Option B, 2026-05-17).
**Code:** `.github/workflows/nightly.yml` (job `bootstrap-verify`), `scripts/bootstrap-twins.mjs` (`sinceLastNight`, `claimNight`), `scripts/pre-pr-check.sh` (the description's claim)

---

## Decision
The nightly shaves main twice, in two clean jobs, and compares the shaves with each other, with the committed manifest (`bootstrap/expected-roots.json`) and with the previous night's shave.

1. **Not deterministic** (the two shaves of one commit differ): fails the nightly.
2. **Same source text, new identity, night to night:** a root of the previous night's shave that tonight's does not hold, whose source text (`implSourceHash`) tonight's shave holds under another root. Reported with its count and split: a new contract (`specHash`), else a new parent (`parentBlockRoot`), else a new graph alone. **The night is claimed by its whole window** (revised 2026-12-28, below): when it has no such root, or when at least one pull request merged between the previous night's commit and tonight's says `Shave output changes` on a line of its own. It is unclaimed when it has such roots and none does. **An unclaimed night fails the nightly from the 2026-12-30 run on** (`RULE2_ENFORCED_FROM` in `nightly.yml`). So does a night whose window could not be read, or that has no previous night's shave to compare with, since its claim is not known.
3. **Source text edited, or a root gained:** the morning refresh's pull request (the nightly proposes the committed manifest merged with the shave). Fails nothing.

- **The claim.** From 2026-12-26, a pull request that touches the lift, the shave, canonical form or a contract's content says in its description, on a line of its own, either `Shave output changes: <which kind>` or `Shave output does not change`. `scripts/pre-pr-check.sh` asks for it when the diff touches those paths (`shave_paths` there names them).
- **"Three nights"** are three consecutive scheduled nightly runs that reached the comparison. A run that did not reach it (cancelled, or failed before it) breaks the run of three.
- **The window and the three nights (revised 2026-12-28, the steward on #1667 at 10:40, adopting lane:core's 10:19 proposal).**
  - Two shaves cannot say which merge moved a root: that would take a shave at every merge. So the claim is judged for the whole window: the nightly lists the commits between the previous night's shave (the commit its artifact was made from) and tonight's, and reads each one's merged pull request.
  - The 12-27 night (run 52049022346, 437 such roots) was claimed by #2664, #2666 and #2669. The 12-28 night (run 52215234300, 402) was claimed by #2694, #2719, #2727, #2732 and #2734.
  - The 12-29 run is the third, and from the 12-30 run on an unclaimed night fails the job (`scripts/bootstrap-twins.mjs --window-prs … --enforce`, exit 3). The refresh's pull request is still proposed on such a night.
  - If the 12-29 night is unclaimed, the run of three is broken. lane:core then moves `RULE2_ENFORCED_FROM` in a pull request that names the runs.
- **If the comparison of the two shaves goes red,** that is a determinism bug and fails the job. Nothing is undone to make it green.

## Why
- **Against the committed manifest, "no longer produced" fails every night.** The manifest only grows (DEC-BOOTSTRAP-MANIFEST-ACCUMULATE-001), so every root that was ever replaced stays in it: 7,586, 8,227 and 8,477 committed roots were not produced on 12-24, 12-25 and 12-26. Night to night, 648 (12-24 to 12-25) and 254 (12-25 to 12-26) roots vanished; 134 and 118 of them because their source text was edited, which is yakcc's own code changing and is no fault, and 514 and 136 with the same text under a new identity, which is what a change to the shave does (#1667, 12-26 05:56).
- **A root main gained fails nothing,** because the manifest lags main by one night by construction: the nightly finds the roots main gained since the last refresh, and the refresh lands the next morning. Failing on it would make every night red on which a lane changed yakcc's source.
- **Verify failed unseen from 12-05 to 12-23.** It was advisory (`continue-on-error: true`), so its job was green either way, and for eighteen days nobody read the miss. Worse, the verified-marker was written after a failure and cached as "verified", which skipped the next runs (fixed 12-23: the marker is written only when verify passed). An advisory check that nobody reads is no check.
- **The old reason no longer holds as stated.** DEC-VERIFY-CI-ADVISORY-001 kept verify advisory because about 80% of `bootstrap-accumulate` runs were cancelled by sister activity, so a manifest could lag the code without anything being wrong (DEC-BOOTSTRAP-MANIFEST-ACCUMULATE-001's eventual invariant). Since 12-23 the nightly shaves twice and compares. When the two agree, the manifest's gap is real and the nightly proposes the merged manifest as a pull request. So a miss can be fixed by merging that pull request, not just tolerated.
- **Three claimed nights first,** because rule 2 fails on a change nobody claimed, and the claim did not exist before 12-26: the three nights that count are nights on which every same-text root was claimed.

## `bootstrap.yml` removed (revised 2027-01-01)
**The gate is the nightly's: two shaves of main from nothing, compared with each other, with the previous night's shave and with the committed manifest (rules 1 to 3 above).** `bootstrap.yml` ran `yakcc bootstrap --verify` against the committed manifest, advisory (`continue-on-error: true`), at 04:41, on dispatch and on a push under `bootstrap/`. It read green while verify failed: the committed manifest lags main by construction (rule 3), so verify failed on most runs, and only its skipped "Write verified-marker" step showed it (run 53090232401 on 02a60ec7, 01-01). Made blocking, it would have been red on every such run for a gap rule 3 says fails nothing; checked against a manifest made in the same job, it would have repeated the nightly's `bootstrap-verify`. A job that reads green while its check fails is worse than no job (the steward, 06:56 UTC 01-01), so it is removed (the 12-26 05:40 note that its step stays as it was is withdrawn).

What reads `bootstrap/expected-roots.json` after it, and what each becomes:
- **The nightly** (`bootstrap-verify`, `scripts/bootstrap-twins.mjs`): compares its two shaves with it and proposes the merged manifest as a pull request. Unchanged: this is what keeps it current.
- **`bootstrap-accumulate.yml`**: shaves main each morning into it and publishes it with the registry. Unchanged.
- **`self-shave.yml`**: its own two-pass check, with verify blocking. Unchanged.
- **`yakcc bootstrap --verify`** (`packages/cli/src/commands/bootstrap.ts`, its default `--manifest`), and `seed-yakcc`, `compile-self` and `copy-seed-blocks.mjs`, which read or ship it: unchanged. Verify still runs by hand.
- **`LICENSE-ATOMS`** and **`README.md`**: name it as the manifest of yakcc shaved by itself, and its artifacts' license. Unchanged.
- **`docs/ROADMAP.md`** (its two placeholder hash fields) and **`packages/registry/src/index.ts`** (the manifest's format): unchanged; the registry's comment that CI re-derives it "on every CI run" now says the nightly does.
