# Findings: known bugs and vulnerabilities, attached to the graph

> **Partly built.** The first slice of phase 1 works: the finding record and its id, the registry
> tables, `yakcc finding submit|check|show`, `yakcc audit <root>` (present, with the chain of
> links, and triggerable), one evidence form pulled forward from phase 4, a `probe` run over the C
> memory model, for raised C, C++ and Rust, and phase 2's first, a `counterexample` to a contract's
> postcondition. One real finding is carried end to end in the ship gate. See
> [What is built](#what-is-built); the rest of this document is design. Tracking issue:
> [#1693](https://github.com/cneckar/yakcc/issues/1693). The companion design is
> [IMPROVEMENTS.md](IMPROVEMENTS.md): a fix for a finding is an improvement.

## The goal

Anyone building a program from atoms can see, at once, every known bug and vulnerability anywhere
in the graph of their project, with the evidence for each and whether it can actually be reached
from their own inputs.

Today a vulnerability is filed against a package name and a version range. That says nothing about
whether your program contains the faulty code, calls it, or can feed it the input that triggers it.
In yakcc a program is a graph of content-addressed atoms, so a finding can name exactly the atoms
needed for the bug to appear, and "am I affected" becomes a question the graph answers.

## What a finding is

A **finding** is a record that says: *this sub-graph does this wrong thing, and here is the
evidence.* Like an atom it is named by the hash of its content, carries no author, and is never
deleted.

| Field | Meaning |
|---|---|
| `subject` | The atoms needed for the fault to present itself. See [the subject](#the-subject). |
| `claim` | What is wrong, as a statement that can be checked. See [claims](#claims). |
| `trigger` | Which inputs of the subject must be controlled, and by what kind of value, for the fault to occur. |
| `evidence` | Why to believe the claim. See [evidence](#evidence). |
| `class` | Classification for people and filters: a CWE id, an impact (`wrong-result`, `crash`, `read-out-of-bounds`, `capability-gain`, `information-flow`, `resource-exhaustion`, `timing`), and a suggested severity. Not part of what is checked. |
| `summary` | One paragraph for a person. Not part of what is checked. |

```
finding_id = BLAKE3(canonical JSON of { subject, claim, trigger, evidence_root })
```

`class` and `summary` are outside the identity, as an atom's reader annotations are, so rewording
a description does not make a new finding.

### The subject

A fault may sit inside one atom, or only appear when several are combined. The subject names the
smallest set that is enough.

| Form | Names | Use when |
|---|---|---|
| **One implementation** | A `graph_root` | The bug is in this exact graph with these exact links. |
| **One structure** | A graph `identity` | The bug is in the structure whatever it is linked to. Every root with that identity is affected. |
| **One contract** | A `spec_hash` | The contract itself is at fault: it permits the bad behavior, so every implementation of it is suspect. |
| **A combination** | A **witness graph**: a small atom whose graph links to each atom involved, connected the way they must be connected for the fault to appear | The bug needs A's output to reach B, for example a parser that accepts what a later decoder mishandles. |

A witness graph is an ordinary graph with an ordinary root. It is the minimal program that
exhibits the bug. Using a graph for this, and not a list, is what lets matching be exact: a project
is affected by a combination finding when the witness's links embed in the project's graph, that
is, when the same atoms are connected by the same references.

### Claims

A claim is a statement about the subject that a machine can check. Four kinds cover what is needed.

| Kind | Statement | Typical evidence |
|---|---|---|
| `violates-contract` | There is an input that meets the preconditions for which the result breaks a postcondition or an invariant. The implementation is wrong. | A counterexample; an SMT result; a Lean proof of the existential. |
| `undefined-corner` | There is an input that meets the preconditions for which the contract does not determine the result, or for which the operation's meaning is undefined (an out-of-bounds access, a signed overflow in C, a division by zero). The contract is incomplete. | A Lean proof; two conforming implementations that disagree on the input. |
| `violates-property` | The subject breaks a property stated outside its contract: a named policy such as "no untrusted input reaches `exec`", "runs in time independent of the secret", "reaches no capability but `io`". | A flow found in the graph by a checker; an instrumented check. |
| `misbehaves` | The subject does something observably bad that neither of the above can express formally: unbounded memory growth, a hang, a timing difference. | An instrumented check. |

The first two are what the user-facing feature is mostly about: a proof of an undefined or
contract-breaking corner. The last two exist because not everything that matters can be stated as
a theorem over the graph's semantics.

### Evidence

Evidence comes in two families, and a finding says which it has. A receiver never takes the
submitter's word: each form is something the receiver can re-run.

**Proved: the claim follows mathematically.**

| Form | What it is | How a receiver checks it |
|---|---|---|
| `lean_proof` | A Lean proof of the claim, stated over the graph's meaning. | Runs the pinned Lean checker on the proof against the statement it generates itself from the subject and the claim. |
| `smt_result` | A solver result that an obligation is *disproven*, with its counterexample. | Replays the counterexample on the reference lowering. Re-running the solver is optional. |
| `graph_flow` | A source-to-sink flow found by a declared checker, with its witness. | Re-derives it from the graph. No execution. |
| `counterexample` | Concrete inputs and the observed, wrong output. | Runs the subject on the inputs in the reference lowering and compares. |

**Observed: the claim is shown by running an instrumented check.**

| Form | What it is | How a receiver checks it |
|---|---|---|
| `probe` | A small atom, the **probe**, that takes the subject, exercises it under instrumentation, and returns a verdict. | Runs the probe against the subject in a sandbox and compares the verdict. |

A probe is itself an atom: it has a contract, a graph and a root, it is stored and shared like any
other, and its capabilities are visible in its graph. That keeps "a small check that instruments
the behavior" from becoming a way to ship arbitrary code: a receiver can see what a probe can reach
before running it, and refuses one that reaches more than the instrumentation interface.

**Instrumentation that does not depend on the machine.** Where possible a probe measures in units
the graph defines, by running on the reference lowering with counters: leaf operations executed,
bytes allocated, calls made, loop iterations, which branches were taken. "Memory grows without
bound in the length of the input" and "the number of operations depends on the secret" are then
exact, repeatable statements. Wall-clock time and real memory are allowed as a last resort and are
marked as such.

### Lean proofs need the graph in Lean

A proof must be about the graph, not about a hand-written model of it. So this feature needs one
more lowering: **graph to Lean**, a definition of the atom's function in Lean over a Lean model of
the [leaves](LEAVES.md). It sits beside the lowering to SMT that `@yakcc/verify-l2` already has,
and has the same rule: a construct it cannot model exactly is refused, never approximated.

Given that, a finding's statement is generated, not written:

```lean
-- violates-contract
theorem finding : ∃ x, Pre x ∧ ¬ Post x (f x)

-- undefined-corner
theorem finding : ∃ x, Pre x ∧ Undefined (f x)
```

where `f` is the emitted definition, `Pre` and `Post` are the contract's conditions, and
`Undefined` covers the leaves' stated domains (an access outside a live block, for example). The
submitter supplies only the proof term. The receiver generates the statement from the subject and
checks the term against it, so a proof of some other statement proves nothing.

The trusted base this adds is named: the Lean kernel, the graph-to-Lean lowering, and the Lean
model of the leaves.

### How much to believe a finding

A stored finding has a status, derived from what the registry has checked, never asserted by the
submitter.

| Status | Meaning |
|---|---|
| `claimed` | Well formed; its subject exists; evidence not yet checked. Shown, marked as unverified. |
| `reproduced` | An observed form was re-run and gave the stated verdict. |
| `proved` | A proved form was checked. |
| `refuted` | A later record shows the claim does not hold. See below. |
| `resolved` | An [improvement](IMPROVEMENTS.md) exists that the finding does not apply to. The finding still stands against the original. **Built** as read, not stored: `yakcc audit` shows a finding `resolved` while a `fix` improvement of it is stored (`yakcc finding fix`, #1694 phase 3). |

**Nothing is deleted.** A wrong finding is answered by a **refutation**: a record naming the
finding and carrying evidence of the opposite (a proof that the claimed input cannot exist; a
probe run that does not reproduce, with the conditions). Both stay. A finding with a checked
proof cannot be refuted by an observation.

## Seeing the findings in a project

The registry keeps, for every root, the roots whose closure contains it (the reverse of the links).
A finding's reach is then a lookup.

```bash
yakcc audit <root | project>
```

For each finding that matches, an audit reports:

| Column | From |
|---|---|
| The finding, its claim, class and status | The finding |
| **Where**: the atom or atoms, and the chain of links from your root down to them | The closure walk |
| **Present or reachable** | *Present*: the subject is in your closure. *Reachable*: your root actually calls it along the linked path. |
| **Triggerable** | Whether a value you do not control can reach the inputs the `trigger` names. This is `mayInfluence` from your program's parameters and unresolved sources to those inputs. `no` here means the vulnerable code is present and cannot be fed the bad input by this program. |
| **Fix available** | Improvements that resolve it, and what swapping them in would change. |

The third and fourth columns are what package-level advisories cannot offer. Most "affected"
results in today's tools are code that is installed and never reached; here that distinction is
computed, with a witness, from the same influence analysis the registry already uses.

Findings also surface where code is chosen, so a known-bad atom is never picked up silently:

| Where | Behavior |
|---|---|
| `yakcc_resolve`, `yakcc_find_modules`, `yakcc query` | Each candidate carries its open findings and any improved alternative. A candidate with a proved, unresolved finding is ranked below one without. |
| The IDE hook | Advises when an edit introduces or keeps a reference to an atom with an open finding. |
| `yakcc emit`, `yakcc build` | Print the audit summary. `--deny-findings <class or severity>` makes the command fail. |
| `yakcc shave` | Checks new atoms against stored findings by structure, so re-shaving a known-vulnerable function is flagged at once. |

## Where findings come from

1. **People and agents**, by submitting a finding directory, as an atom is submitted.
2. **The system's own checks, automatically.** Several things yakcc already computes are findings
   that are currently thrown away:
   - `@yakcc/verify-l2` returns `disproven` with a replayed counterexample: a `violates-contract`
     finding with `smt_result` evidence.
   - A registry's corroboration check finds two implementations of one contract that disagree on
     an input: an `undefined-corner` finding against the contract, or a `violates-contract`
     finding against one of them.
   - The declared checkers (`packages/duc/checkers`) find source-to-sink flows: `violates-property`
     findings with `graph_flow` evidence.
   - The mutation gate finds mutants that the tests do not kill: not a finding against the atom,
     but a statement about how little its evidence shows.
3. **Imports from existing advisory databases.** An advisory names a package and versions; shaving
   those versions gives the atoms; a person or an agent then narrows the advisory to the atoms
   responsible and supplies evidence. Until that is done the import is a `claimed` finding against
   every root shaved from the affected files, marked as coarse.

## Storage and exchange

| Piece | Design |
|---|---|
| Registry tables | `findings` (id, claim, trigger, class, summary, evidence kind and root, status), `finding_subjects` (finding, root or identity or spec, role), `finding_refutations`, and a reverse-closure index from each root to the roots that contain it. |
| Artifacts | Proof terms, counterexample vectors and probe roots are stored as evidence artifacts, as an atom's are. |
| Federation | `GET /v1/findings?root=…`, `GET /v1/finding/<id>`, `POST /v1/findings/submit`. Findings mirror with the atoms they concern. |
| Receiver checks, cheapest first | Decode with a size cap; the subject exists; the id matches the content; the claim is well formed for the subject's contract; then the evidence check for its form. A failure at any step refuses the finding. |
| Monotonicity | Findings, refutations and statuses are added, never changed. |

## Interfaces

| Need | Interface |
|---|---|
| List findings for a root or project | `yakcc audit <root> [--json]` **built**, with *triggerable* on every hit and a *shown* witness when one is found; a project directory, `--reachable` and MCP `yakcc_audit` planned |
| Show one finding with its evidence | `yakcc finding show <id>` **built** |
| Submit a finding | `yakcc finding submit <dir>` **built** (stored locally); MCP `yakcc_submit_finding` planned |
| Check a finding's evidence locally | `yakcc finding check <id>` **built** |
| Refute | `yakcc finding refute <id> <dir>` |
| Library | **Built**: `parseFinding`, `findingId`, `runCClosure` in `@yakcc/duc`; `checkFinding(registry, finding)`, `auditRoot(registry, root)` in `@yakcc/compile`. Planned: `matchWitness(witnessGraph, projectClosure)` |
| Lean statement for a claim | `emitLean(graph)`, `findingStatement(subject, claim)` in `@yakcc/duc` |

A finding directory mirrors an atom directory:

```
my-finding/
  finding.json        subject, claim, trigger, class, summary
  evidence/
    manifest.json     the form, and the files below
    proof.lean        or counterexample.json, or probe/ (an atom directory)
```

## What this depends on

| Needs | State |
|---|---|
| Atoms keyed by graph root | Built. |
| Closure walk from a registry root | Built with `yakcc emit` ([#1651](https://github.com/cneckar/yakcc/issues/1651)). |
| Root catalog | Built ([#1657](https://github.com/cneckar/yakcc/issues/1657)). |
| Influence analysis, checker specs, witnesses | Built in `@yakcc/duc`. |
| SMT counterexamples | Built in `@yakcc/verify-l2`, run by shave on every atom whose contract states a condition ([#1421](https://github.com/cneckar/yakcc/issues/1421)); a confirmed disproof is filed as a finding (see [What is built](#what-is-built)). A directory shave also runs it on each named root that links a callee with conditions, so a call that can break its callee's precondition is found (DEC-FINDINGS-PHASE2-001 §1); each is kept as a verdict (`l2_root_verdicts`) and filed as an `smt_result` finding. |
| Reverse-closure index | Not built. |
| Sandbox for running probes with counters | In part. A raised C closure runs over the C memory model (`runCClosure`), which observes traps exactly; counters are new. |
| Graph-to-Lean lowering and a Lean model of the leaves | Not built. The largest new piece. |
| A pinned Lean checker | A runner exists in `@yakcc/proof-verifier`; nothing uses it. |

## Order of work

| Phase | Delivers | Needs |
|---|---|---|
| **1. Records and audit** | The finding format, registry tables, reverse-closure index, `yakcc audit` with *present* and *reachable*. Findings are `claimed`. **Built in part**: see [What is built](#what-is-built). | Nothing new. |
| **2. Evidence that already exists** | `counterexample`, `smt_result` and `graph_flow` checked by the receiver; findings filed automatically from verify-l2, corroboration and the checkers. Statuses `reproduced` and `proved`. *Triggerable* in the audit. | #1421. What is left is in [DEC-FINDINGS-PHASE2-001](decisions/DEC-FINDINGS-PHASE2-001.md). |
| **3. Surfacing** | Findings in resolve, the hook, `emit` and `build`; `--deny-findings`. Fix linkage to improvements. | [IMPROVEMENTS.md](IMPROVEMENTS.md) phase 1. |
| **4. Probes** | The instrumented sandbox with deterministic counters; `probe` evidence; `misbehaves` claims. | Phase 1. |
| **5. Lean** | Graph-to-Lean lowering, generated statements, pinned checker; `lean_proof` evidence. | A Lean model of the leaves. |
| **6. Sharing** | Federation endpoints, receiver checks, refutations, advisory import. | Phases 1 and 2. |

Phases 1 and 2 give most of the value: they need no new proof machinery and make use of results
the system already produces.

## What is built

| Piece | State |
|---|---|
| The record | `finding.json` (subject, claim, trigger, class, summary) and `evidence/manifest.json`; `parseFinding` refuses any member the format does not have. `trigger.params`, optional, names the subject's parameters (by index, from 0) the trigger's inputs arrive through; absent, the id is what it was without it. `findingId` is BLAKE3 of the canonical JSON of subject, claim, trigger and the evidence root. Nothing feeds an atom's identity. |
| Subject forms | **One implementation** (`subject.implementation`: spec hash and graph root), or **a contract** (`subject.contract`: its spec hash), shown only by `disagreement` evidence. Identity and witness forms are refused as not built. |
| Evidence | **`probe`**: a stored root whose closure contains the subject, its entry called with integer arguments, and the verdict it gives (`{ "trap": "store" \| "load" }` or `{ "returns": "<n>" }`). The check collects the probe's closure as `yakcc emit` does, lowers each atom to TypeScript, links them over one C memory with musl's library (`runCClosure`), and runs it. The memory leaves trap on any access outside a live region, so an out-of-bounds store or load is observed exactly, the same on every machine. No counters yet (phase 4's instrumentation). |
| | **`counterexample`** (phase 2), for the claim `violates-contract` only: `{ "form": "counterexample", "postcondition": <i>, "args": [...] }`, the postcondition broken by its index in the subject's contract and one argument for each of the contract's inputs, as JSON in the tagged-value codec the module search runs candidates with (`{ "$type": "NaN" }`, `{ "$bigint": "1" }`, `{ "$bytes": [...] }`; `-0` cannot be written). The conditions are the contract's own: each is lifted and emitted as an atom is, as a function of the inputs (and `result`), so what runs is the strict subset. A contract whose condition is prose, not an expression, cannot be checked, and its finding is refused. |
| | **`disagreement`** (DEC-FINDINGS-PHASE2-001), for a contract subject and the claim `undefined-corner` only: `{ "form": "disagreement", "implementations": [<ref>, <ref>], "args": [...] }`, two distinct stored implementations of that contract and arguments in the same codec. The contract leaves the input open: both meet its preconditions and differ. Results are compared by the codec's key (the encoded result, or its hash when long), so values the codec writes alike, `0` and `-0`, are not a disagreement. |
| | **`smt_result`** (DEC-FINDINGS-PHASE2-001 §1), for the claim `undefined-corner` only: `{ "form": "smt_result", "obligation": "call_<symbol>_<n>_pre_<k>", "encoder": "verify-l2/<n>", "args": [...] }`. On the subject's linked graph, with the contracts of the roots it links assumed at their calls, a call can break its callee's precondition: outside the callee's contract its result is not determined. The arguments are the solver's, in the codec, for the reader. The receiver does not take them as proof. |
| | **`graph_flow`** (DEC-FINDINGS-PHASE2-001 §2), for the claim `violates-property` only: `{ "form": "graph_flow", "policy": "uncontrolled-reaches-parameter", "root": <ref>, "witness": {source, steps, param} }`. In the root's closure, a value the program does not control reaches the subject's parameter, which `trigger.params` must name. The witness is the one `yakcc audit --json` gives as `shown`. |
| Checking | `yakcc finding submit <dir>` checks, cheapest first: the record is well formed; the subject and the probe are stored; the probe's closure contains the subject; the probe gives its verdict. For a counterexample: the subject is stored; its contract has the postcondition named and takes that many arguments; the preconditions hold on the arguments; the subject's closure, emitted as `yakcc emit --target ts` emits it and run in the sandbox (a fresh context with no host globals), returns a result on which the postcondition is false. A subject that throws gives no result and is refused. For a disagreement: both implementations are stored; the contract is stored and takes that many arguments; its preconditions hold; each implementation, emitted and run in the sandbox, returns a result, and the two differ. For a graph flow: the root is stored, its closure collected as `yakcc emit` collects it holds the subject, and the witness is re-derived in it edge by edge (`checkFlowWitness`): the source is one, each step is a value edge, a `through` step's inner chain runs from the callee's parameter to a value it returns, no return follows a call, and it ends at the subject's parameter. Nothing is run. For an SMT result: the encoder is this verifier's, and verify-l2, run again on the subject's linked graph against the subject's contract with the callees derived from the stored links (as shave derives them, `verifyRootL2`), disproves the obligation named; nothing else in the finding is trusted. A contract finding is stored under both implementations, and `yakcc audit` reports it on any root whose closure holds an implementation of the contract. A failure refuses the finding. One that passes is stored as `reproduced`, with what the run gave. `yakcc finding check <id>` re-runs a stored finding. |
| Storage | Registry schema 32: `findings` (id, record, status, what checked it) and `finding_subjects` (each finding's subject and probe, by graph root). Added once, never changed. |
| Audit | `yakcc audit <root> [--json]`: the findings whose subject is in the root's closure, each with the shortest chain of links from the root down to it. A hit is **present**: the closure follows only the references the root's atoms make. *Reachable* as a separate column needs an analysis of which branches run, and is not printed until something can tell the two apart. The forward walk needs no reverse-closure index; that index comes with project-wide audits and surfacing (phase 3). A closure that is not closed is audited as far as it goes, and its holes are listed: a finding in what they would link is not seen. |
| Triggerable | Every hit says whether a value the root does not control may reach the subject's `trigger.params` (`triggerableIn`, `packages/duc/src/triggerable.ts`): may-influence inside each atom, joined at the calls the closure links. Uncontrolled values are the root's parameters, what a system call that reads hands in (read, pread64, readv, recvfrom, recvmsg, preadv, recvmmsg, preadv2, and mmap of anything but anonymous memory; the number and descriptor folded as constants across calls), and any reference the closure does not resolve. A call to an atom that reaches one, and a call through a pointer when any atom does, are sources too; a function whose address is taken is called by every call through a pointer. `no` is sound: influence is an upper bound. `yes` names the value: the root's parameter, or the source and the atom it is in. The memory order every store threads makes `yes` coarse; `no` is what it promises. `unknown` when the trigger names no parameters. |
| Shown | When `triggerable` is `yes`, the audit looks for a **witness** (`flowWitness`, `packages/duc/src/flow-witness.ts`, DEC-FINDINGS-PHASE2-001 §2): a chain of value edges from the root's parameter, or from what a reading system call returns, to the trigger's parameter, and reports it as `shown`. A value edge goes from an input of an arithmetic or bitwise operation, a conversion leaf, or either arm of a select, to its result. It is never a heap token, a callee, or a load. The path is realizable across calls: it may first leave callees by their returns, then enter callees by their arguments, and it crosses a call whose result carries an argument with the callee's own witness. A flow only through memory, a loop or a closure gets no witness. That is a miss, not a wrong claim, and `yes` then stays an upper bound. A witness shows a def-use chain, not that the code on it runs. |
| Filing from verify-l2 | At the end of `yakcc shave`, each block whose L2 verdict, kept during that shave, has a `disproven` postcondition is run through verify-l2 again (the kept record has the outcome, not the counterexample; the verifier is deterministic). Each postcondition it disproves with a counterexample that running the atom confirmed becomes a `violates-contract` finding with `counterexample` evidence against the block's implementation, checked as `yakcc finding submit` checks it and stored if it reproduces (`fileL2Findings`, `packages/compile/src/findings.ts`). The shave prints what it filed. A counterexample with an argument the codec cannot write (`-0`) is not filed. A directory shave does the same for the named roots it ran verify-l2 on (DEC-FINDINGS-PHASE2-001 §1): each call that can break its callee's precondition becomes an `undefined-corner` finding with `smt_result` evidence against the root's implementation of the contract it was checked against. |
| Filing from corroboration | When `yakcc_check_duplicates`, given a root, records a **near** link, each input the two disagree on (up to `DISAGREEMENTS_TRIED`, 4) is tried on each side: a side whose result breaks one of its own contract's postconditions is the subject of a `violates-contract` finding with `counterexample` evidence, checked and stored if it reproduces (`fileDisagreementFindings`). The tool's `links.findings` lists them. When the two are implementations of one contract, the disagreement is also an `undefined-corner` finding against that contract, with `disagreement` evidence. Two roots of different contracts that differ are two needs, not a contract left open, and are not filed. Through the CLI it is reached with `yakcc emit-atom`: each atom's graph is stored as an implementation of its own `spec.yak`, so two atoms written for one `spec.yak` are two implementations of one contract (ship-gate step `finding-contract-disagreement`). Shave does not reach it: it names each contract after its source's canonical AST hash, so it never stores two implementations of one contract. |
| Sharing | None. Findings stay in the local registry in every mode; nothing is sent (phase 6). |

**The first finding: CVE-2022-37434.** zlib through 1.2.12 copies a gzip header's extra field past
the caller's buffer in `inflate()` when the field is longer than `head->extra_max` and arrives in
more than one call (`head->extra_max - len` underflows). The fixture
[`packages/duc/vendor/zlib-1.2.12`](../packages/duc/vendor/zlib-1.2.12/README.yakcc.md) holds
1.2.12's inflate and what it needs, unmodified, and the probe `yk_cve_2022_37434`. The finding in
its `finding/` directory names the shaved `inflate` as its subject and the probe as its evidence:
shaved and run, the probe traps on a store just past the 16-byte buffer. The ship gate's
`audit-finding-zlib` step shaves it, submits the finding (`reproduced`), audits the probe's root
(the finding, by `yk_cve_2022_37434 → inflate`, not triggerable: the probe's bytes are its own
constants), `yk_read_gzip_header`'s (a function that inflates the bytes its caller hands it: the
same finding, triggerable by its parameter 0) and `inflateCopy`'s (none), and shaves the same
probe over zlib 1.3.1, where the same claim is refused: the probe returns `Z_OK`.

**Limits of the slice, as found.**

- A finding names exact roots. A finding against 1.2.12's `inflate` does not match 1.2.11's, which
  has the same bug and a different root; matching by structure is the `yakcc shave` row above.
- A probe must be a stored atom, and the shave stores a raised C function only when its run agrees
  with the native original's on the vectors it records. A probe whose native run returns with the
  overflow unnoticed, while the memory model traps, differs from its original and is refused by the
  shave. One that crashes natively records no vector and is stored, as CVE-2022-37434's does.
- Roots depend on the format: when the graph format's version changes, the committed finding's
  roots change with the fixture's, and the finding is written again against the new roots.

**A finding follows its source shaved again (#2882).** A shave that gives a catalogued root a new
graph records the old root as replaced by the new one (`superseded_roots`), on every route
(TypeScript, C and the other raised languages, Python). Right after, in the same command, each
finding about a replaced implementation is carried: every implementation the record names that was
replaced is named by its successor, and the record is checked again as `yakcc finding submit`
checks it. It is stored on the new roots only where it reproduces there; nothing is copied
unchecked, and the finding on the old roots stays where it is. The shave prints one line,
`findings: <n> of <m> on replaced roots carried`, and why each one not carried was not.

A finding's subject is often not a catalogued root but a function one calls (zlib's `inflate`,
under the probe). Its successor is found from the closures of the roots the shave replaced, two
ways, and none where they disagree or either names several:

- **by name:** the function a replaced root's old closure reached under the subject's name, and its
  new closure reaches under that name, one in each. An edit to the callee gives it a new graph and,
  since a shaved contract is named after its source, a new contract, and so its callers new roots.
- **by contract:** a call is linked to a contract, so after a re-shave the old and the new roots'
  closures alike resolve the subject's contract to its newest implementation. Where the new
  closures resolve it to one other graph, that one. A format change keeps the contract and changes
  the graph.

Which graph only chooses what the finding is checked against. The ship gate's
`audit-finding-zlib-carries` step shaves zlib 1.2.12, submits CVE-2022-37434, edits one error
message in `inflate.c` and shaves again (carried to the new `inflate`, and `yakcc audit` of the new
probe reports it), then applies 1.2.13's fix and shaves again (does not reproduce: reported, not
stored, and the probe audits clean). From 0.8.0-alpha.0's format 7 to format 8, the same finding
submitted on a version-7 shave is carried by the version-8 shave of the same source and is the
finding a version-8 submit stores: the same id.

**A link follows too.** In the same command, each equivalence or near link on a replaced root
(`equivalence_links`, as `yakcc_check_duplicates` records one) is run again: the new root and the
link's other end (its own successor, if the shave replaced it too) are emitted, loaded in the
sandbox and called on the inputs the link records, and judged by the rules the tool records a link
by (both throwing agrees, a timeout is not counted, and `equivalent` or `near` as B15 set them). It
is stored on the new root, `observed_by` saying it was carried, only where it is still equivalent or
near; otherwise nothing is stored and the shave prints why (`run again on its 8 inputs it is
different (6 of 8 agree)`). The link on the old root stays where it is. The shave prints `links: <n>
of <m> on replaced roots carried`. Test history and L2 verdicts are not carried: a re-shave writes
the new root's test history and L2 verdicts fresh, from runs on its own graph.

## Open questions

These need a decision before the phase that meets them.

1. **Disclosure.** A commons is public and never deletes. A finding submitted to it is disclosed
   to everyone at once. Options: findings stay in a private registry until the submitter
   federates them; or the commons accepts a commitment (the finding's hash) first and the content
   after a stated time, as the proof market's commit-reveal already does. (Phase 6.)
2. **Spam and cost.** Checking evidence costs the receiver. Checks are ordered cheapest first and
   capped in size and time; an unchecked finding is shown as `claimed`. Is that enough, or does
   submission need a stake? (Phase 6.)
3. **Severity.** Who decides it? The design keeps it out of identity and treats it as an opinion
   attached to a fact. A project's own policy file should be able to re-rank. (Phase 3.)
4. **Contract-level findings.** When a contract is at fault, every implementation is flagged.
   Should selection then refuse the contract altogether, or only warn? (Phase 3.)
5. **Probe determinism.** Which instrumentation counters are part of the format, and so cannot
   change without a version bump? (Phase 4.)
6. **The Lean model of the leaves** must match each backend's implementation of them. It becomes
   part of the trusted base and needs its own tests against the reference implementations.
   (Phase 5.)
7. **Languages with undefined behavior.** For atoms raised from C, "undefined" has a precise
   source meaning that the raised graph may have fixed one way. Does an `undefined-corner` finding
   refer to the source's meaning or the graph's? The design says the graph's, with the source's
   noted. (Phase 5.)
