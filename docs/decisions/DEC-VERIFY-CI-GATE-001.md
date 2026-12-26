# DEC-VERIFY-CI-GATE-001: what fails the nightly's verify: a non-deterministic shave, and (after three claimed nights) a root that keeps its source text under a new identity

**Status:** Accepted. Decided by the steward on #1667, 2026-12-23 13:35 UTC (item 2), on the owner's word that these decisions are the steward's. Revised 2026-12-26 06:40 UTC (#1667, comment 8086536280), adopting lane:core's 05:56 proposal; the 05:40 wording ("a root the committed manifest names is no longer produced fails") is withdrawn.
**Supersedes:** DEC-VERIFY-CI-ADVISORY-001 (verify "permanently advisory", #651 Option B, 2026-05-17).
**Code:** `.github/workflows/nightly.yml` (job `bootstrap-verify`), `scripts/bootstrap-twins.mjs` (`sinceLastNight`), `scripts/pre-pr-check.sh` (the description's claim)

---

## Decision
The nightly shaves main twice, in two clean jobs, and compares the shaves with each other, with the committed manifest (`bootstrap/expected-roots.json`) and with the previous night's shave.

1. **Not deterministic** (the two shaves of one commit differ): fails the nightly.
2. **Same source text, new identity, night to night:** a root of the previous night's shave that tonight's does not hold, whose source text (`implSourceHash`) tonight's shave holds under another root. Reported with its count and split: a new contract (`specHash`), else a new parent (`parentBlockRoot`), else a new graph alone. Advisory until three nights on which every such root is claimed by a pull request whose description says "shave output changes"; then it fails when one is unclaimed. A lane flips it in its own pull request, naming the runs.
3. **Source text edited, or a root gained:** the morning refresh's pull request (the nightly proposes the committed manifest merged with the shave). Fails nothing.

- **The claim.** From 2026-12-26, a pull request that touches the lift, the shave, canonical form or a contract's content says in its description, on a line of its own, either `Shave output changes: <which kind>` or `Shave output does not change`. `scripts/pre-pr-check.sh` asks for it when the diff touches those paths (`shave_paths` there names them).
- **"Three nights"** are three consecutive scheduled nightly runs that reached the comparison. A run that did not reach it (cancelled, or failed before it) breaks the run of three.
- **If the comparison of the two shaves goes red,** that is a determinism bug and fails the job. Nothing is undone to make it green.

## Why
- **Against the committed manifest, "no longer produced" fails every night.** The manifest only grows (DEC-BOOTSTRAP-MANIFEST-ACCUMULATE-001), so every root that was ever replaced stays in it: 7,586, 8,227 and 8,477 committed roots were not produced on 12-24, 12-25 and 12-26. Night to night, 648 (12-24 to 12-25) and 254 (12-25 to 12-26) roots vanished; 134 and 118 of them because their source text was edited, which is yakcc's own code changing and is no fault, and 514 and 136 with the same text under a new identity, which is what a change to the shave does (#1667, 12-26 05:56).
- **A root main gained fails nothing,** because the manifest lags main by one night by construction: the nightly finds the roots main gained since the last refresh, and the refresh lands the next morning. Failing on it would make every night red on which a lane changed yakcc's source.
- **Verify failed unseen from 12-05 to 12-23.** It was advisory (`continue-on-error: true`), so its job was green either way, and for eighteen days nobody read the miss. Worse, the verified-marker was written after a failure and cached as "verified", which skipped the next runs (fixed 12-23: the marker is written only when verify passed). An advisory check that nobody reads is no check.
- **The old reason no longer holds as stated.** DEC-VERIFY-CI-ADVISORY-001 kept verify advisory because about 80% of `bootstrap-accumulate` runs were cancelled by sister activity, so a manifest could lag the code without anything being wrong (DEC-BOOTSTRAP-MANIFEST-ACCUMULATE-001's eventual invariant). Since 12-23 the nightly shaves twice and compares. When the two agree, the manifest's gap is real and the nightly proposes the merged manifest as a pull request. So a miss can be fixed by merging that pull request, not just tolerated.
- **Three claimed nights first,** because rule 2 fails on a change nobody claimed, and the claim did not exist before 12-26: the three nights that count are nights on which every same-text root was claimed.

## Not decided here
Whether the per-push `bootstrap.yml` run fails a pull request on a miss: its step stays as it is (the steward, 12-26 05:40).
