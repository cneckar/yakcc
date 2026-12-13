# DEC-FINDINGS-PHASE2-001: what the rest of findings' phase 2 needs

**Status:** Proposed. Section 3 (the contract subject and `disagreement` evidence) is built and reached from the CLI through `yakcc emit-atom`, which stores each atom's graph under its own `spec.yak`; shave still never stores two implementations of one contract, since it names each spec after its source. Section 1 is built (verify-l2 on named roots at `yakcc shave <dir>`, schema 33, and `smt_result` evidence filed from it), with the amendment below. Section 2's first policy is built: `flowWitness`/`checkFlowWitness`, the audit's `shown`, and `graph_flow` evidence. A flow through memory is not claimed yet.
**Issue:** #1693 ([FINDINGS.md](../FINDINGS.md), phase 2)
**Built before it:**
- `counterexample` evidence (#2056);
- findings filed from verify-l2's disproven postconditions at shave (#2058);
- findings filed from near-equivalents' disagreements (#2061).

---

## Question

Phase 2 lists three more things:
- `smt_result` evidence;
- `graph_flow` evidence;
- findings filed from every check the system already runs.

Each turned out to need something that does not exist yet. This note says what, and proposes how,
so that the owner and lane:core can object before code is written.

## 1. verify-l2 on named roots, for `smt_result`

**What was found.** verify-l2 runs at the block, when shave stores an atom, with no callees. But
the calls between functions are not inside an atom:
- a file shaved alone is one atom;
- a directory is stored module by module, and its named roots (`shifted → halfRoot`) get no L2 run
  of their own.

So the obligation `smt_result` exists for, `call_<symbol>_<n>_pre_<k>` (a call that can break its
callee's precondition), never arises. A first attempt that passed the plan's other atoms as
callees was tried and dropped: there were none to pass.

**Proposal.**
- Run verify-l2 on each named root's linked graph after the root catalog is written.
- `verifyL2` takes a `DucGraph`. Each callee is the link's contract, keyed by the link's spec, as
  `L2Options.callees` documents, with `proven` taken from that callee's own root verdict when it
  has one.
- Verdicts are kept per graph root, not per block, in a new table `l2_root_verdicts`
  (`graph_root`, `verdict`, `record`, `record_hash`, `at`), shaped as `l2_verdicts`.
- That is a schema bump, to 33 if nothing lands first; lane:core assigns the number.

**Amendment, found by building it.**
- The contracts a directory shave stores for its named roots (the module-whole atoms) are named
  from their intent and carry **no conditions**. The `@requires`/`@ensures` are only on the block
  shaved for each definition, whose graph has no links. So the link's own contract has nothing to
  check.
- The fix: when shave stores a definition's root, it also records that root as an implementation of
  the block's contract, when that contract states conditions.
  - This is one more `duc_implementations` row, stored after the root's own so readers that take a
    root's first implementation are unchanged.
  - No spec, root or identity changes, so there is no format bump. The conditions stay the
    author's claims, as they are for the block, and verify-l2 is what checks them.
- verify-l2 on a root then runs against every contract the root implements that states conditions.
  Each callee's contract is the conditions of every contract the root its link resolves to
  implements, together, in the order stored: a shaved definition's stated contract and an atom
  written for another `spec.yak` with the same graph are one callee, and a condition either states
  binds the call. Contracts that name the inputs otherwise than the first are left out. `proven` holds
  when it holds for each, from that root's verdict, else its block's.
- A root that links no callee with conditions is not run: its block's verdict already covers the
  same graph.
- Built: `verifyRootL2` (`packages/compile/src/l2-roots.ts`), run by `yakcc shave <dir>` after the
  catalog, which prints `verify-l2: N roots checked with their callees; M calls can break a callee's
  precondition`.
- Verdicts are kept with the contract as well as the root (`graph_root`, `spec_hash`, …), since a
  root can implement more than one contract.

**`smt_result` then.**
- Form: `{ "form": "smt_result", "obligation": "<id>", "encoder": "verify-l2/<n>", "args": [...] }`,
  for the claim `undefined-corner` (a call outside its callee's contract has no determined
  result).
- The receiver refuses an encoder other than its own, re-runs verify-l2 on the stored linked graph
  with the callees from its links, and requires the same obligation `disproven`.
- Filing is as for postconditions: at the end of the shave, for verdicts kept during it.

**Cost.** One more L2 run per named root with a condition. Shave already runs one per block. The
ship gate's `shave-c-budget` has room since #2055, and raised C has no conditions today.

## 2. A must-flow checker, for `graph_flow`

**What was found.** The only flow analysis built is triggerable's may-influence
(`packages/duc/src/triggerable.ts`). Its `no` is sound. Its `yes` is an upper bound: every store
threads the memory order, so a `yes` can be a value that never arrives. `graph_flow` is listed
under *proved* evidence; filing a may-influence `yes` as one would over-claim.

**Proposal.**
- A separate checker that answers `flows` only with a **witness**: a chain of value edges from the
  source to the sink, through calls the closure links, with no memory-order edge in it.
- The receiver re-derives the chain edge by edge. That is cheap, and needs no trust in the
  checker's search.
- Flows through memory (a store, then a load of the same address) need the C memory model's
  regions to be named in the graph. Until they are, those flows are not claimed. A program whose
  only flow is through memory gets no `graph_flow` finding, which is a miss, not a wrong claim.
- First policy: "a value a reading system call hands in reaches parameter `p` of `<subject>`", the
  question `trigger.params` already asks.

**Built, and what building it decided.**
- Value edges come from the graph alone. A node marked `order` has its last input as the heap token, and that input is never followed. A call's callee is never followed either. A load is not a value edge, so nothing through memory is claimed.
- Only listed operations carry a value: arithmetic and bitwise operations, the memory model's conversion leaves, and either arm of a `sel` (not its condition, and not a `heap` select). An operation not listed gives no edge: a miss, not a wrong claim. A comparison does not carry its operands.
- Paths are realizable without matching call sites: returns (up) only before calls (down). A call whose result carries an argument is crossed by a `through` step holding the callee's own witness, which is computed as a fixed point of per-atom summaries.
- Only an atom's top-level nodes are read; a loop or a closure is not entered.
- The consumer is `yakcc audit`: a hit whose `triggerable` is `yes` carries `shown` when a witness is found. That witness, as `graph_flow` evidence with the policy `uncontrolled-reaches-parameter`, is checked by re-deriving it.
- Ship gate step `finding-graph-flow`.

## 3. A contract subject, for disagreements no contract decides

**What was found.** #2061 files a disagreement only when one side breaks its own postcondition.
When both sides keep their contracts, the contracts leave that input open: FINDINGS.md's
`undefined-corner` against the **contract**. The only subject form built is one implementation.

**Proposal.**
- Build the subject form `{ "contract": <specHash> }`, already in FINDINGS.md's design.
- Its first evidence is a `disagreement`: two stored implementations of that same spec hash and an
  input meeting the preconditions on which their results differ.
- The receiver runs both, as `counterexample` runs one.
- Near links between roots of *different* contracts are not evidence: those are two needs, not one
  contract left open.
- `yakcc audit` reports a contract finding on every root whose closure holds an implementation of
  that contract.

## Order

1, then 3, then 2.
- 1 is a schema change that others should see first.
- 3 reuses what #2056 built.
- 2 is the largest, and its first policy has no consumer until `trigger.params` findings are
  common.
