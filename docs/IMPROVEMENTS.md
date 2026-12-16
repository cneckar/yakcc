# Improvements: a root that is better than another, with proof

> **Mostly planned.** Built so far (#1694, DEC-IMPROVEMENTS-001): the record and its registry table,
> the graph-only checks for influence, capability and nondeterministic reads, and `performance`
> improvements registered from an equivalence link with timing (`yakcc_check_duplicates`), in the
> measured form, status `claimed`; `fix` improvements (phase 3, first slice: `yakcc finding fix
> <id> <root>`, `checkFix` in `@yakcc/compile`): the fixing root keeps the finding's subject's
> contract (equal but for its name, so a fix shaved from patched source qualifies), passes the
> graph-only checks, and the finding's `counterexample`, `smt_result` or `probe` evidence, re-run on it
> (a probe with the fixing root in the subject's place), does not show the claim; stored `checked`, and the finding shown `resolved` by `yakcc audit`; and
> `yakcc improve [<root>...]`, which lists the improvements of a project's roots
> (`.yakcc/manifest.json`) or of the roots given, and of every atom in their closures with the chain
> of links down to it (`improvementsIn`); and `yakcc improve --apply` (phase 2, first
> slice), which takes them as block substitutions in the project's manifest that `yakcc build`
> builds, references unchanged. Derived improvement records, a fix of graph-flow or
> disagreement evidence, and every other kind, are not built. The rest of
> this document is the design for those parts, written so that the pieces it depends on are built
> with it in mind. Tracking issue:
> [#1694](https://github.com/cneckar/yakcc/issues/1694). The companion design is
> [FINDINGS.md](FINDINGS.md): a fix for a finding is an improvement.

## The goal

A graph root can register itself as an improvement of another root, saying what it improves and
proving it. Anyone looking at a graph can then see every improvement available anywhere inside it,
and take one by swapping a sub-graph, with no other change to their program.

This is how the registry gets better without versions. Nothing is upgraded in place. A better atom
is a new atom; an **improvement** is the checked statement that it can stand in for an older one.

## The one rule

> **An improvement cannot change contracted behavior.** It may tighten the contract, and it may
> carry new attestations. Everything a caller could rely on before, it can still rely on after.

So a swap is always safe for a caller who relied only on the contract. That is what makes it
possible to take an improvement deep inside someone else's graph without reading it.

Precisely, `B` may improve `A` only if `B`'s contract **refines** `A`'s:

| What | Condition | Why |
|---|---|---|
| Inputs | `B` accepts every input `A` accepts: `A`'s preconditions imply `B`'s. Input types the same or wider. | A caller that satisfied `A` still satisfies `B`. |
| Outputs | On every input `A` accepts, what `B` guarantees implies what `A` guaranteed. Output types the same or narrower. | A caller that used `A`'s guarantees still has them. |
| Invariants | `B` keeps every invariant `A` states. | Same. |
| Effects | `B`'s effects are a subset of `A`'s. | `B` does nothing to the outside world that `A` did not. |
| Capabilities | `B`'s graph reaches no capability `A`'s contract did not admit. | Checked from the graph, not the contract's word. |
| Influence | `B` adds no parameter-to-output influence that `A` lacked. | A value that could not affect a result still cannot. `refinesInfluence` in `@yakcc/duc` checks this today. |

If `B` and `A` have the same contract (the same `spec_hash`), the first three hold trivially and
only the graph checks remain.

### What is not an improvement

A change that callers of the old contract could notice is a **different contract**, and so a
different atom, not an improvement. Sometimes that is exactly what a fix needs: the old contract
*required* the unsafe behavior. That case is recorded differently, as a **successor**: an advisory
link from the old root to the new one that says "use this instead; callers must change". A
successor is shown in an audit and is never swapped in automatically.

| | Improvement | Successor |
|---|---|---|
| Contract | Refines the old one | Differs from it |
| Callers | Need no change | Must be reviewed |
| Applied by | `yakcc improve --apply` | A person or an agent editing the caller |

## What an improvement is

An **improvement** is a record, named by the hash of its content, with no author, never deleted.

| Field | Meaning |
|---|---|
| `improves` | The root being improved: a `graph_root`. |
| `by` | The improving root. |
| `kinds` | One or more of the kinds below. |
| `claims` | For each kind, the specific statement: which bound, which condition, which finding. |
| `evidence` | For each claim, the proof. Uses the same artifact forms as an atom's evidence and a [finding's](FINDINGS.md#evidence). |

```
improvement_id = BLAKE3(canonical JSON of { improves, by, kinds, claims, evidence_root })
```

### Kinds

| Kind | Says | Contract | Evidence |
|---|---|---|---|
| **`performance`** | `B` costs less than `A`: fewer operations, less memory, a better bound. | Same, or adds a stronger `nonFunctional` bound. | A proof of the bound; or an instrumented comparison (below). |
| **`tightening`** | `B`'s contract is stricter in a way that is wanted: a stronger postcondition, a weaker precondition, fewer effects, `constant_time`, totality. | Refines `A`'s. | A refinement proof (SMT or Lean) of the conditions in the table above. |
| **`attestation`** | `B` is verified to a higher level than `A`, or carries a property `A` did not: an L2 proof, a Lean proof, a mechanized influence attestation. | Same. | The new proof itself, in `B`'s own evidence. |
| **`fix`** | A named [finding](FINDINGS.md) against `A` does not apply to `B`. | Same or tightened. | The finding's own check, run against `B`, failing to hold; or a proof of the negation of its claim for `B`. |
| **`size`** | `B`'s closure is smaller: fewer atoms, fewer leaf operations, fewer capabilities reached. | Same. | Computed from the two graphs. No submitted evidence needed. |

A record may carry several: a fix that is also faster says both, each with its own evidence.

**A fix for a vulnerability is just an improvement over the vulnerable graph.** There is no
separate patch mechanism. The fix's evidence is that the finding's check no longer succeeds, plus
the ordinary refinement checks, so a fix cannot quietly change behavior that was not broken.

Where the finding was `undefined-corner` (the contract did not say what happens), the fix is a
`tightening`: the new contract defines the corner. That is allowed, because defining what was
undefined takes nothing away from a caller.

### Evidence for performance

Performance claims are the ones most often made loosely, so the forms are specific.

| Form | Statement | Checked by |
|---|---|---|
| **Bound** | `B`'s contract states a complexity bound (`nonFunctional.time`, `space`) that is stronger than `A`'s, and it is proved. | The proof, as for any contract condition. |
| **Counted** | On a stated set of inputs, `B` executes fewer leaf operations (or allocates fewer bytes) than `A`, counted on the reference lowering. | Re-running both under the instrumented sandbox. Deterministic, machine-independent. |
| **Measured** | On a stated machine class and input set, `B` takes less wall-clock time than `A` when lowered natively. | Re-running, with a tolerance. Marked as machine-dependent; the weakest form. |

The counted form uses the same instrumented sandbox as a finding's
[probe](FINDINGS.md#evidence). A measured claim alone never outranks a counted or bounded one.

### How much to believe an improvement

As with atoms and findings, status comes from what the registry checked.

| Status | Meaning |
|---|---|
| `claimed` | Well formed; both roots exist; the graph-only refinement checks pass. Evidence not checked. Shown, never applied automatically. |
| `checked` | Evidence re-run and it holds (a counted comparison, a finding's check failing on `B`). |
| `proved` | A proof checked (SMT refinement, Lean). |
| `refuted` | A later record shows it is not an improvement: a counterexample to the refinement, or a finding against `B` that `A` does not have. |

An improvement that fails a graph-only check (it adds an effect, a capability or an influence
edge) is refused outright. Those checks need nothing from the submitter and cannot be argued with.

## Improvements compose

This is what makes "swap a sub-graph" sound.

A root commits to its links, so replacing atom `A` with `B` inside a graph `G` gives a new graph
`G′` with a new root. `G′` was not submitted by anyone. It is **derived**: the same structure as
`G`, with one link retargeted.

- **`G′` improves `G`**, and the registry can record that without new evidence: refinement is
  monotone under composition (replacing a part by a refinement of it refines the whole). For
  influence the graph layer already has this, as `refine` and `refinementIsMonotone`: replacing a
  node by a sub-graph only removes influence. For contracts it is the usual substitution argument,
  which holds because a caller's own proof used only the callee's contract. It is not mechanized;
  stating and proving it over the graph model is part of this work.
- The derived improvement's evidence is the child's evidence plus the composition rule. Its
  status is the child's status.
- Its kinds carry over where composition preserves them: `fix`, `tightening`, `attestation` and
  `size` do. `performance` carries over as "no worse", since a faster part does not make the
  whole faster by any stated amount.

So improvements propagate upward through the reverse of the links, exactly as findings do. An
audit of a project shows a finding deep in its closure; the improvement view shows the fix for it
and the new root the project would have after taking it.

## Seeing and taking improvements

```bash
yakcc improvements <root | project>
```

For every atom in the closure that has improvements, it lists:

| Column | From |
|---|---|
| The atom, and the chain of links from your root to it | The closure walk |
| Each improvement: kinds, claims, status | The records |
| What taking it changes: which roots above it change, and the resulting root of your project | Derivation |
| Findings it resolves, and findings it would introduce | A join with [findings](FINDINGS.md) |

```bash
yakcc improve <root | project> --apply [--only fix,attestation] [--min-status proved]
```

`--apply` retargets the links, stores the derived graphs, records the derived improvements, and
for a project updates its manifest of roots. It applies only improvements at or above the status
asked for; the default is `proved` or `checked`. Emission then proceeds from the new root. Nothing
else in the project changes, and the old root still exists and still builds.

### Choosing between improvements

Improvements are edges; a root can have many. Within one kind they are ordered by their claim, so
"the best proved fix" is well defined. Across kinds they need not agree: one alternative is
faster, another is smaller, a third is proved.

- The registry does not pick. It stores every edge.
- A **policy** picks. A project states what it prefers, in order: for example fixes first, then
  proved over checked, then fewest capabilities, then counted cost. The default policy takes
  fixes and attestations and leaves performance alone.
- Two different atoms can each improve the other in different kinds. That is not a contradiction,
  because no single kind's order contains a cycle.

Discovery uses the same edges: `yakcc_resolve` and module search return the best root reachable
by improvements under the caller's policy, not merely the one that matched, and say which
improvements separate them.

## Where improvements come from

1. **Submission**: a new atom arrives with a record naming what it improves.
2. **Automatically, on upsert.** When a new implementation of an existing contract is stored, the
   registry can compute `size` and the counted `performance` comparison against the others, and
   record what holds. Corroboration already compares implementations of one contract.
3. **From verification.** When an atom gains an L2 or Lean proof, that is an `attestation`
   improvement of its unproved self, recorded with no submission.
4. **From a fix.** Whoever resolves a finding submits the new atom and the improvement together;
   the finding's status becomes `resolved`.
5. **By derivation**, as above, for every graph that contains an improved atom.

## Storage and exchange

| Piece | Design |
|---|---|
| Registry tables | `improvements` (id, improves, by, status), `improvement_claims` (improvement, kind, claim, evidence root), `successors` (old root, new root, reason), and derived rows marked as such with the child improvement they follow from. The unused `strictness_edges` table is the earlier sketch of this and is replaced by it. |
| Index | By `improves`, for lookup; and the reverse-closure index shared with findings, for propagation. |
| Federation | `GET /v1/improvements?root=…`, `GET /v1/improvement/<id>`, `POST /v1/improvements/submit`. Improvements mirror with the atoms they connect. |
| Receiver checks, cheapest first | Decode; both roots exist; id matches content; **types, effects, capabilities and influence refine** (graph only); the contract refines, by re-checking the submitted proof, or else the record stays `claimed`; evidence per kind; for a `fix`, the finding's check re-run on `by`. |
| Monotonicity | Improvements, refutations and statuses are added, never changed. A refuted improvement that was applied is reported by the next audit of every graph derived from it. |

## Interfaces (planned)

| Need | Interface |
|---|---|
| List improvements in a graph | `yakcc improvements <root\|dir> [--kind …] [--min-status …] [--json]`; MCP `yakcc_improvements` |
| Apply them | `yakcc improve <root\|dir> --apply [--only …] [--policy <file>]` |
| Register one | `yakcc improvement submit <dir>`; MCP `yakcc_submit_improvement` |
| Check one locally | `yakcc improvement check <id>` |
| Register a successor | `yakcc successor submit <old> <new> --reason <text>` |
| Library | `refinesContract(a, b)`, `checkImprovement(record)`, `deriveImprovements(registry, root)`, `applyImprovements(registry, root, policy)` |

An improvement directory:

```
my-improvement/
  improvement.json    improves, by, kinds, claims
  evidence/
    manifest.json     one entry per claim
    refinement.smt2   or proof.lean, or counted.json, or the finding id whose check is re-run
```

The improving atom itself is submitted as any atom is, with its own contract and evidence. The
improvement record only connects it to what it improves.

## What this depends on

| Needs | State |
|---|---|
| Atoms keyed by graph root; links in the registry | Built. |
| Closure walk; retargeting a link and re-rooting | Closure walk built ([#1651](https://github.com/cneckar/yakcc/issues/1651)); retargeting is new. |
| Influence refinement, capability report, type inference | Built in `@yakcc/duc` (`refinesInfluence`, `primitiveReport`, `inferTypes`). |
| Monotone composition | For influence: built (`refine`, `refinementIsMonotone`). For contracts: to be stated and proved. |
| Contract refinement by SMT | The encoder exists in `@yakcc/verify-l2` for one atom's conditions; proving one contract refines another is a new query over the same encoding. |
| Behaviorally equivalent neighbors on upsert | Planned separately ([#1342](https://github.com/cneckar/yakcc/issues/1342)); feeds source 2 above. |
| Instrumented sandbox with counters | Not built; shared with [findings](FINDINGS.md). |
| Lean | Not built; shared with findings. |

## Order of work

| Phase | Delivers | Needs |
|---|---|---|
| **1. Records, graph checks, listing** | The improvement and successor formats, registry tables, the graph-only refinement checks, `yakcc improvements`. Same-contract improvements only. `size` computed automatically. | Findings phase 1 (the reverse-closure index). |
| **2. Apply and derive** | Link retargeting, derived graphs and derived improvements, `yakcc improve --apply`, policies. **Started:** `yakcc improve --apply` takes improvements as block substitutions in `.yakcc/manifest.json`, which `yakcc build` builds; the derived root is lazy, computed by the build; the policy is `--only` and `--min-status` (ship gate `apply-fix`). `yakcc emit --improved` and `yakcc audit --improved` take them in a graph's closure (`collectClosure`'s `substitutions`): a function's graph in place of a function's, a module or a module's statement on either side refused (`SubstitutionError`). Derived improvement records, and substitutions of modules, are not built. | Phase 1. |
| **3. Fixes** | The `fix` kind: a finding's check re-run against the improving root; findings become `resolved`; audit shows the fix and the resulting root. **Started:** `counterexample`, `smt_result` and `probe` evidence (the probe run with the fix in the subject's place), same contract (`yakcc finding fix`, ship gate `finding-fix`). Graph-flow evidence shows a flow to the subject's parameter, which reaches the fix's alike, so it says nothing of the fix; a contract's `disagreement` is a tightening. | Findings phase 2. |
| **4. Tightening** | Contract refinement by SMT; the `tightening` kind; `attestation` recorded automatically when an atom gains a proof. | #1421. |
| **5. Performance** | The counted form on the instrumented sandbox; bounds; measured as a last resort. Automatic comparison on upsert. | Findings phase 4; #1342. |
| **6. Discovery and sharing** | Resolve and module search return the best root under a policy; federation endpoints and receiver checks. | Phases 1 to 3. |

Phases 1 to 3 are the vulnerability story end to end: see a finding, see its fix, take it with one
command, and know from the checks that nothing else changed.

## Open questions

1. **Equal contracts, different unspecified behavior.** Two implementations of one contract may
   differ where the contract is silent. A caller that depended on the silence breaks on a swap.
   The design says that is the contract's fault and files an `undefined-corner` finding against
   it. Should `--apply` refuse a swap between implementations that are known to differ on some
   input, unless asked? (Phase 2.)
2. **Types as refinement.** The contract's types are TypeScript type text. Deciding "the same or
   wider" needs the graph layer's type inference to be the judge, not text comparison. (Phase 1.)
3. **Error behavior.** Is throwing a different error a change in contracted behavior? Only if the
   contract's `errorConditions` say so. Contracts that leave errors unstated will be common and
   will make many improvements look safe that are not. (Phase 4.)
4. **Derived rows at scale.** One improvement to a widely used atom derives a new root for every
   graph above it. Derive eagerly and store, or lazily at audit and apply? The design leans to
   lazy, with the result cached. (Phase 2.)
5. **Policy language.** Small and declarative, or a checker atom the project supplies? (Phase 2.)
6. **Retracting an applied improvement.** If an improvement is refuted after projects took it,
   they are told at their next audit. Should there be a push notification through federation?
   (Phase 6.)
7. **Performance across targets.** A graph that is cheaper in counted leaf operations may be
   slower on one backend. Is a `performance` claim per target, or only for the reference?
   (Phase 5.)
