# Contributing to yakcc

Working on yakcc itself? Start here.

## Where the developer docs live

The full developer documentation — architecture decisions, design rationale, verification ladder, agent cornerstones, federation spec, and ADRs — lives in [`docs/archive/developer/`](archive/developer/) to keep the top-level focused on end-user material.

- [`MASTER_PLAN.md`](archive/developer/MASTER_PLAN.md) — decision log and work-item history (load-bearing audit trail)
- [`DESIGN.md`](archive/developer/DESIGN.md) — extended design rationale and contract philosophy
- [`VERIFICATION.md`](archive/developer/VERIFICATION.md) — verification ladder, triplet identity, TCB
- [`AGENTS.md`](archive/developer/AGENTS.md) — sister-agent operating guide and orchestration cornerstones
- [`FEDERATION.md`](archive/developer/FEDERATION.md) — F0..F4 federation trust/scale axis
- [`MANIFESTO.md`](archive/developer/MANIFESTO.md) — project voice and intent
- [`PRIOR_ART.md`](archive/developer/PRIOR_ART.md) — defensive publication of substrate's novel mechanisms
- [`V2_SELF_HOSTING_DEMO.md`](archive/developer/V2_SELF_HOSTING_DEMO.md) — v2 self-hosting technical walkthrough
- [`adr/`](archive/developer/adr/) — architecture decision records

The original root-level paths (`MASTER_PLAN.md`, `DESIGN.md`, etc.) are now 3-line stubs pointing at the archive, preserving external links and PR references.

## Where to start

1. Read [`DESIGN.md`](archive/developer/DESIGN.md) for the design principles and contract philosophy.
2. Read [`MASTER_PLAN.md`](archive/developer/MASTER_PLAN.md) for open work items and prior decisions.
3. Check [github.com/cneckar/yakcc/issues](https://github.com/cneckar/yakcc/issues) for the open issue queue — pick a `ready` issue.
4. Work in a git worktree on a feature branch — never directly on `main`.
5. Follow the `@decision` annotation format for any significant new code (50+ lines).

## Sending a PR

- Feature branches: `feature/<issue-number>-short-description`
- Commit message: imperative mood, reference the issue number.
- PR description: include the `Closes #<N>` trailer so the issue auto-closes on merge.
- CI must pass: `pr-ci` (build, typecheck, lint, and this PR's own tests).

### Testing a PR: prove the change, not the project

A PR runs the tests that prove *its* change. The whole suite, whole-corpus shaves and sweeps run nightly, not on each PR.

**Locally, before you push (aim for under 10 minutes):**
1. `pnpm --filter <package> lint`, then `pnpm --filter <package> exec tsc --noEmit`, for each package you changed (typecheck after lint: lint's fixes can break types).
2. `node scripts/pr-tests.mjs`. It runs the test files you changed, and the test files named for the source files you changed (`X.ts` → `X.test.ts`, `X-*.test.ts`). `--list` shows the selection without running it.
3. If your change needs a heavy suite (the C/C++ shaves `raise-c-*`/`raise-cpp-*`, `emit-llvm-shaved`/`-program`/`-node`, `typescript-native`, `atoms-v8`), name it on a `Tests:` line in the PR description. Name only the ones your change is about. CI runs what you name.

**Not on a PR (the nightly's job, or a milestone's):**
- the whole suite (`pnpm -r test`, or `vitest run` over a whole package such as `duc`);
- `yakcc bootstrap`, the self-shave and two-pass equivalence;
- whole-corpus sweeps: an identity comparison over every atom, `measure-npm`, `survey-native`, the full test262 sweep;
- heavy suites your change doesn't touch.

If a change could reach further than its tests (identities, a shared front end), say so in the PR. The nightly checks it, and the owning lane fixes any break the next day.

**In CI:** `pr-ci`'s `test (this PR's tests)` job runs the same script, with the PR description's `Tests:` lines. A green `pr-ci` means mergeable. Don't wait on advisory or nightly workflows.

## Proof submission

Beyond atom shaving, the highest-leverage contribution path is **proof submission** against atoms in the registry. The proof market funds machine-checked Lean (or Coq) refinement proofs against atom specs; accepted proofs accrue +50 RC of reputation per accept and unlock the atom for security-critical use via `proof_requirement: "required"` in `yakcc_resolve`.

- Browse open bounties: `gh issue list --label proof-layer --search "is:issue is:open bounty"` (or via the proof market CLI when #1095 ships)
- Tutorial: [`docs/PROOF_BOUNTY_WALKTHROUGH.md`](./PROOF_BOUNTY_WALKTHROUGH.md)
- Full guide (three roles — Requester, Claimant, Verifier): [`docs/PROOFS.md`](./PROOFS.md)
- Economic parameters (accrual rates, decay, slash rules): [`docs/proof-incentive-economics.md`](./proof-incentive-economics.md)

## Questions

File a GitHub issue or leave a comment on the relevant open issue. The team triages within 72 hours for substantive contributions.
