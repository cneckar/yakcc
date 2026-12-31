# Verification and trust

A shared registry is only worth using if an atom can be trusted without trusting whoever wrote it.
This document says what is checked, when, and how much of it is enforced today.

Related: [ATOMS.md](ATOMS.md) for the evidence an atom carries, [GRAPH.md](GRAPH.md) for the
analyses, [REGISTRY.md](REGISTRY.md) for federation.

## The principle

Trust comes from **recomputing**, never from identity. No atom carries an author, and no check
asks who sent it. Each check is something the receiver can run itself, and checks are ordered
cheapest first so a bad submission costs as little as possible to reject.

## What is enforced

| When | Check | What it guarantees | Where |
|---|---|---|---|
| Emitting an atom | **Strict subset** | The implementation is analyzable: no `any`, `eval`, reflection, mutable globals, import-time effects. Shaved code is lifted whole and is not held to it. | `validateStrictSubset`, `@yakcc/ir`, through `yakcc emit-atom` |
| Shaving | **Conservation gate** | The atom lifts to a well-formed graph, and the lift is faithful (lift, emit, lift again agree). Rejects by default. | `runDucConservationGate`, `@yakcc/shave` |
| Shaving | **Property tests** | The atom carries tests, and they pass. | `emit-atom`, `extractCorpus` |
| Shaving | **Mutation gate** | The tests are not vacuous: they kill at least 80% of mutated implementations. Raised C, C++ and Rust atoms skip it; their evidence is the native original's vectors. | `runMutationTesting`, `@yakcc/variance` |
| Receiving an atom | **Integrity** | The bytes received hash to the root they claim. | `deserializeWireBlockTriplet`, `@yakcc/federation` |
| Receiving a graph | **Nine checks** | See below. | `checkSharedSubmission`, `@yakcc/federation` |
| Selecting a replacement | **Refinement** | An atom claiming to be a stricter replacement adds no input-to-output influence. | `refinesInfluence`, `@yakcc/duc` |

## What a registry checks before it accepts an atom

A graph submission is one closed batch: every reference resolves inside the batch, to a contract
already stored, or to a platform primitive. Each implementation in it goes through these checks in
order, and a check runs only if all before it passed
([DEC-DUC-TRUST-MODEL-001](decisions/DEC-DUC-TRUST-MODEL-001.md)):

| # | Check | Protects against |
|---|---|---|
| 1 | **Decode**, with a size cap before decompression: `max(4 MiB, 16 × compressed)`, at most 256 MiB | Corrupt bytes, unknown formats, decompression bombs |
| 2 | **Well-formedness** | A graph that cannot mean anything or that crashes a backend |
| 3 | **Integrity**: recompute identity, root and contract hash; re-run the operation naming and refuse a graph that changes; refuse a contract whose source names are not plain identifiers | One implementation stored under another's name; a link swapped under an unchanged structure |
| 4 | **No external code** | Source text to execute, or an opaque node whose meaning is text |
| 5 | **Closure** | References to things the receiver does not have |
| 6 | **Capabilities** | A graph reaching authority its contract does not declare |
| 7 | **Types** | A graph whose types contradict its contract |
| 8 | **Conformance**: run the submitted evidence against the graph | A graph that does not do what its own evidence says |
| 9 | **Corroboration**: compare with other stored implementations of the same contract | Implementations of one contract that disagree |

Passing checks 1 to 7 admits the pair (contract, graph) as **claimed**. Passing 8 raises it to
**conforming**. Agreeing with another implementation at 9 raises it to **corroborated**. A graph
that fails its own evidence is refused; a disagreement at 9 is recorded against both.

**Capabilities (check 6)** work from the [base set's](LEAVES.md#the-platform-base-set) labels. A
primitive labeled with capability `c` is admitted only by a contract effect that is `c` or starts
with `c:` (for example `network:api.example.com`). A nondeterministic result is admitted only by
the effect `nondeterministic`, and from graph format version 8 so is a nondeterministic value that
reaches an operation kept for its effect (a store into state, a call whose result nothing reads):
the effect says that a result or an effect can differ between runs. A contract with no effects is pure and admits neither. This is what
makes "minimal attack surface" checkable: an atom's reach is in its graph, and its contract has to
account for it.

## The verification ladder

A contract's `level` says how strongly its atom is verified.

| Level | Evidence | State |
|---|---|---|
| **L0** | Property tests (`property_tests`) | **Enforced.** Every atom in a registry is at least L0; one written with `yakcc emit-atom` is also in the strict subset. Federation accepts L0 atoms. |
| **L1** | L0 plus a totality argument | Not built. An L1 manifest is validated as L0. |
| **L2** | L1 plus an SMT certificate that the postconditions follow from the preconditions | **Run at shave.** `verifyL2` in `@yakcc/verify-l2` proves an atom's contract over its graph with Z3 (IEEE binary64 semantics; counterexamples are replayed by execution). Each obligation ends proven, disproven, unknown, timeout or unsupported. An atom is L2 only when it has at least one postcondition, every obligation is proven, and its preconditions are satisfiable. **Shave calls it** on every atom whose contract states a condition (`@requires`, `@ensures`), with a 2-second bound per obligation (`L2_TIMEOUT_MS`). The verdict and its record are kept in the registry's `l2_verdicts`, beside the block and outside its identity (#1421). A timeout or `unknown` is kept as such, never as proven. `yakcc query` shows it (`l2=proven`), `yakcc_get_atom` returns the verdicts as a second item, and `/v1/search` hits carry it; the ship gate's `shave-l2` step checks one proven and one disproven contract. `yakcc shave <dir>` also checks each named root against the contracts of the roots it calls (`l2_root_verdicts`), and files a disproven postcondition as a finding (ship-gate steps `shave-l2-roots`, `finding-counterexample`). The block's `level` stays `L0`. |
| **L3** | A machine-checked proof (`lean_proof`, `coq_proof`) | Manifest validation exists. A Lean runner exists (`runLeanCheck`); the Coq runner is a stub. No atom has an L3 proof. |

There is a second axis for the graph layer itself:

| Level | Meaning | State |
|---|---|---|
| **I0** | The atom passed the conservation gate. | Enforced at shave. |
| **I1** | The atom's graph is within the fragment the mechanized soundness proof covers, so the influence analyses on it are backed by a checked theorem. | `issueDucAttestation` in `@yakcc/proof-verifier` runs the Rocq development and signs an attestation. Covers straight-line graphs only. Not called by the product. |

## What is trusted

The trusted base is deliberately small and named:

- the implementations of the [leaves](LEAVES.md) in each backend;
- the lifter's faithfulness for each atom, which the conservation gate tests per atom but does not
  prove in general;
- BLAKE3 and the canonical encodings;
- the external tools a check runs (Z3, Rocq, clang, `llc`, the linker);
- for native programs today, the hand-written runtime that is
  [being replaced by atoms](EMISSION.md#the-runtime).

## The proof market

The idea: someone who needs an atom verified to a higher level posts a bounty; someone else
submits a proof; independent verifiers check it; an accepted proof raises the atom's level for
everyone.

**What exists**

- `@yakcc/proof-market`: a bounty state machine over the registry's tables, using commit-reveal so
  a claimant cannot copy another's proof. States run open, commit, reveal, check, then accept or
  reject; acceptance needs two thirds of attestations to say valid.
- Three CLI verbs: `yakcc proof bounty post`, `yakcc proof claim commit`,
  `yakcc proof claim reveal`.
- `@yakcc/proof-verifier`: an Ed25519 verifier identity, a Lean runner, and signed attestations.
- `proof_requirement` on the `yakcc_resolve` tool, with a score bonus for proven atoms and a
  penalty for retracted proofs.

**What does not**

- Reputation, stakes and slashing: helper functions and ledger tables exist, but no code path
  calls them, so nothing is accrued, escrowed or slashed.
- Proof retraction as a running flow.
- Signature checking on attestations at finalization.
- A verifier service that watches for claims.
- Any atom with an accepted proof. `proof_requirement: "required"` therefore matches nothing.

The market is a direction, not a feature; see [ROADMAP.md](ROADMAP.md#verification).

## Findings and improvements

Two extensions build on this document's checks.

- **[Findings](FINDINGS.md)** turn a failed check into a durable record: a counterexample from the
  SMT verifier, a disagreement between two implementations of one contract, or a flow found by a
  checker becomes a finding against the atoms responsible, visible in every graph that contains
  them.
- **[Improvements](IMPROVEMENTS.md)** turn the refinement checks into edges: a root that refines
  another, with proof, is registered as an improvement of it and can be swapped in.

Both are partly built: a finding from an L2 counterexample, a disagreement or a probe is checked and
stored locally (`yakcc finding`, `yakcc audit`), and a fix is registered as an improvement
(`yakcc finding fix`, `yakcc improve`); each document says what remains. Both reuse the rule above:
a receiver re-checks, and status comes from what was checked.

## Interfaces

| Need | Use | Package |
|---|---|---|
| Validate evidence for a level | `validateProofManifestL0`, `validateProofManifestL2`, `validateProofManifestL3`, `validateProofManifestForLevel` | `@yakcc/contracts` |
| Mutation-test an atom | `runMutationTesting` | `@yakcc/variance` |
| Check a submission | `checkSharedSubmission`, `receiveDucSubmission` | `@yakcc/federation` |
| Prove a contract with SMT | `verifyL2`, `recheckL2`, `l2RecordHash` | `@yakcc/verify-l2` |
| Issue an attestation | `issueL2Attestation`, `issueDucAttestation`, `verifyAttestation` | `@yakcc/proof-verifier` |
| Graph analyses | `isWellFormed`, `graphNI`, `refinesInfluence`, `closureOf`, `primitiveReport` | `@yakcc/duc` |
| Bounties | `ProofMarket` | `@yakcc/proof-market` |
