# DEC-VERIFY-CI-GATE-001: `bootstrap --verify` fails the nightly once the two shaves have agreed three nights running

**Status:** Accepted. Decided by the steward on #1667, 2026-12-23 13:35 UTC (item 2), on the owner's word that these decisions are the steward's.
**Supersedes:** DEC-VERIFY-CI-ADVISORY-001 (verify "permanently advisory", #651 Option B, 2026-05-17).
**Code:** `.github/workflows/nightly.yml` (job `bootstrap-verify`), `.github/workflows/bootstrap.yml` (step "Verify content-addressed manifest"), `scripts/bootstrap-twins.mjs`

---

## Decision
`yakcc bootstrap --verify` asks whether every root yakcc's shave of itself holds is in the committed manifest (`bootstrap/expected-roots.json`). Its miss may fail the nightly once the nightly's two-shave comparison has been green three nights running. That comparison checks that the two independent shaves are byte-identical. Until then, verify reports and does not fail.

- **"Green three nights running"** means the `bootstrap-verify` job's comparison of the two shaves passed on three consecutive scheduled nightly runs. A run that did not reach the comparison (cancelled, or failed before it) breaks the run of three.
- **When the condition holds,** a lane flips verify to failing in its own pull request: `continue-on-error: false` on the step in `bootstrap.yml`, and a verify miss fails `bootstrap-verify` in `nightly.yml`. The pull request names the three runs. Nothing flips it automatically.
- **If the comparison goes red after the flip,** that is a determinism bug and fails the job as it does today. The flip is not undone to make it green.

## Why
- **Verify failed unseen from 12-05 to 12-23.** It was advisory (`continue-on-error: true`), so its job was green either way, and for eighteen days nobody read the miss. Worse, the verified-marker was written after a failure and cached as "verified", which skipped the next runs (fixed 12-23: the marker is written only when verify passed). An advisory check that nobody reads is no check.
- **The old reason no longer holds as stated.** DEC-VERIFY-CI-ADVISORY-001 kept verify advisory because about 80% of `bootstrap-accumulate` runs were cancelled by sister activity, so a manifest could lag the code without anything being wrong (DEC-BOOTSTRAP-MANIFEST-ACCUMULATE-001's eventual invariant). Since 12-23 the nightly shaves twice and compares. When the two agree, the manifest's gap is real and the nightly proposes the merged manifest as a pull request. So a miss can be fixed by merging that pull request, not just tolerated.
- **Three nights first,** because a verify that fails while the shave itself is not yet deterministic would fail on noise. The comparison going green three nights running is the evidence that the shave is stable enough for verify's miss to mean a missing root.

## Not decided here
Whether the per-push `bootstrap.yml` run fails a pull request on a miss. This record covers the nightly. The step in `bootstrap.yml` stays advisory until the same flip, and a pull request that changes it says so.
