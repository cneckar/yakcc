# Findings: known bugs and vulnerabilities, attached to the graph

> **Planned. Nothing in this document is built.** It is the design for a future part of yakcc,
> written so that the pieces it depends on are built with it in mind. Tracking issue:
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
| `resolved` | An [improvement](IMPROVEMENTS.md) exists that the finding does not apply to. The finding still stands against the original. |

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

## Interfaces (planned)

| Need | Interface |
|---|---|
| List findings for a root or project | `yakcc audit <root\|dir> [--reachable] [--triggerable] [--json]`; MCP `yakcc_audit` |
| Show one finding with its evidence | `yakcc finding show <id>` |
| Submit a finding | `yakcc finding submit <dir>`; MCP `yakcc_submit_finding` |
| Check a finding's evidence locally | `yakcc finding check <id>` |
| Refute | `yakcc finding refute <id> <dir>` |
| Library | `auditClosure(registry, roots)`, `checkFinding(finding)`, `matchWitness(witnessGraph, projectClosure)` |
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
| SMT counterexamples | Built in `@yakcc/verify-l2`; not yet called by shave ([#1421](https://github.com/cneckar/yakcc/issues/1421)). |
| Reverse-closure index | Not built. |
| Sandbox for running probes with counters | Not built. The conformance check runs graphs in `node:vm` today; counters are new. |
| Graph-to-Lean lowering and a Lean model of the leaves | Not built. The largest new piece. |
| A pinned Lean checker | A runner exists in `@yakcc/proof-verifier`; nothing uses it. |

## Order of work

| Phase | Delivers | Needs |
|---|---|---|
| **1. Records and audit** | The finding format, registry tables, reverse-closure index, `yakcc audit` with *present* and *reachable*. Findings are `claimed`. | Nothing new. |
| **2. Evidence that already exists** | `counterexample`, `smt_result` and `graph_flow` checked by the receiver; findings filed automatically from verify-l2, corroboration and the checkers. Statuses `reproduced` and `proved`. *Triggerable* in the audit. | #1421. |
| **3. Surfacing** | Findings in resolve, the hook, `emit` and `build`; `--deny-findings`. Fix linkage to improvements. | [IMPROVEMENTS.md](IMPROVEMENTS.md) phase 1. |
| **4. Probes** | The instrumented sandbox with deterministic counters; `probe` evidence; `misbehaves` claims. | Phase 1. |
| **5. Lean** | Graph-to-Lean lowering, generated statements, pinned checker; `lean_proof` evidence. | A Lean model of the leaves. |
| **6. Sharing** | Federation endpoints, receiver checks, refutations, advisory import. | Phases 1 and 2. |

Phases 1 and 2 give most of the value: they need no new proof machinery and make use of results
the system already produces.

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
