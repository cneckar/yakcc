// SPDX-License-Identifier: Apache-2.0
/**
 * A fix is an improvement (#1694 phase 3, docs/IMPROVEMENTS.md "Kinds", DEC-IMPROVEMENTS-001): a root
 * registered as fixing a finding against another, checked by re-running the finding's own evidence on
 * the fixing root.
 *
 * @decision DEC-IMPROVEMENTS-001 (fix)
 * title: a `fix` keeps the contract, passes the graph-only checks, and the finding's evidence, re-run
 *   on it, does not show the claim
 * status: decided (#1694, phase 3 first slice)
 * rationale:
 *   "A fix for a vulnerability is just an improvement over the vulnerable graph": its evidence is
 *   that the finding's check no longer succeeds, plus the ordinary refinement checks, so a fix cannot
 *   quietly change behavior that was not broken. In this slice the fixing root implements the same
 *   contract as the finding's subject: equal in everything but its `name` (shave names a contract
 *   after its source's AST hash, so a fix shaved from the patched source has another name for the
 *   same contract). A changed contract is a `tightening`, phase 4. The evidence forms re-run:
 *   - `counterexample`: the fixing root, run on the finding's arguments, gives a result on which the
 *     postcondition holds. One that throws there is not shown fixed: the contract does not say it
 *     may throw.
 *   - `smt_result`: verify-l2, run on the fixing root against its contract with the callees its
 *     links reach, proves every obligation; one obligation it cannot decide leaves it unshown.
 *   Probe, graph-flow and disagreement evidence are refused with a reason: a probe and a witness name
 *   the subject's own graph (re-running them on the fix needs the probe's links retargeted, phase 2's
 *   apply), and a disagreement is about a contract, fixed by defining the corner (a tightening).
 *   The record (kind `fix`, claim: the finding; evidence: the form and what the re-run saw) is
 *   `checked`. The finding is not changed: it still stands against the original, and is shown
 *   `resolved` wherever a fix of it is stored (auditRoot).
 */
import type { SpecYak } from "@yakcc/contracts";
import { type FindingRecord, findingId } from "@yakcc/duc";
import {
  type ImprovementRecord,
  type Registry,
  canonicalJson,
  improvementId,
} from "@yakcc/registry";
import { type CheckOptions, FINDING_CHECKER, checkCounterexample } from "./findings.js";

export { fixesOf } from "./findings.js";
import { checkImprovementGraphs } from "./improvement-checks.js";
import { verifyRootL2 } from "./l2-roots.js";

export type FixCheck =
  | {
      /** The finding fixed. */
      readonly finding: string;
      /** The record to store: kind `fix`, status `checked`. */
      readonly improvement: ImprovementRecord;
      /** What the re-run saw, for a person. */
      readonly checkedBy: string;
    }
  | { readonly finding: string; readonly refused: string };

const short = (hex: string): string => hex.slice(0, 12);

/** A contract as JSON without its name: two contracts equal here say the same. */
function sameAs(spec: SpecYak): string {
  const { name: _name, ...rest } = spec as SpecYak & { name?: unknown };
  return canonicalJson(rest);
}

async function contractOf(
  registry: Pick<Registry, "getDucContract">,
  specHash: string,
): Promise<SpecYak | undefined> {
  const bytes = await registry.getDucContract(specHash);
  if (bytes === null) return undefined;
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as SpecYak;
  } catch {
    return undefined;
  }
}

/**
 * Whether `by` (a graph root) fixes `finding`, and the improvement record that says so. Checked
 * cheapest first: the finding's subject is an implementation; `by` is another stored root that
 * implements the same contract; it passes the graph-only improvement checks; and the finding's
 * evidence, re-run on it, does not show the claim. A failure at any step refuses it.
 */
export async function checkFix(
  registry: Registry,
  finding: FindingRecord,
  by: string,
  options: CheckOptions = {},
): Promise<FixCheck> {
  const id = findingId(finding);
  const refuse = (refused: string): FixCheck => ({ finding: id, refused });
  if ("contract" in finding.subject)
    return refuse(
      "it is a finding against a contract: that is fixed by defining the corner in the contract (a tightening), not by an implementation",
    );
  const subject = finding.subject.implementation;
  if (by === subject.graphRoot) return refuse("it is the finding's own subject");
  const theirs = await contractOf(registry, subject.specHash);
  if (theirs === undefined)
    return refuse(`the finding's subject's contract ${short(subject.specHash)} is not stored`);
  const implementations = await registry.findDucImplementationsByRoot(by);
  if (implementations.length === 0) return refuse(`${short(by)} is not in this registry`);
  // The contract it keeps: one it implements that says what the subject's says.
  let kept: string | undefined;
  for (const impl of implementations) {
    const mine = await contractOf(registry, impl.specHash);
    if (mine !== undefined && sameAs(mine) === sameAs(theirs)) {
      kept = impl.specHash;
      break;
    }
  }
  if (kept === undefined)
    return refuse(
      `${short(by)} implements no contract that says what the subject's ${short(subject.specHash)} says; a fix keeps the contract (a changed one is a tightening)`,
    );
  const graphs = await checkImprovementGraphs(registry, subject.graphRoot, by);
  if (!graphs.ok) return refuse(graphs.reason);
  const evidence = finding.evidence;
  let saw: string;
  if (evidence.form === "counterexample") {
    const ran = await checkCounterexample(
      registry,
      { specHash: kept, graphRoot: by },
      subject.specHash,
      evidence,
      options.sandbox,
      id,
      (refused) => ({ id, refused }),
    );
    if ("refused" in ran) return refuse(ran.refused.replace(/^its subject/, short(by)));
    if (!("holdsNot" in ran))
      return refuse(`the finding still holds on ${short(by)}: ${ran.checkedBy}`);
    saw = ran.holdsNot.replace(/^its subject/, short(by));
  } else if (evidence.form === "smt_result") {
    let results: Awaited<ReturnType<typeof verifyRootL2>>;
    try {
      results = await verifyRootL2(registry, by);
    } catch (e) {
      return refuse(`verify-l2 could not run on ${short(by)}: ${(e as Error).message}`);
    }
    const mine = results.find((r) => r.specHash === kept);
    if (mine === undefined)
      return refuse(
        `verify-l2 has nothing to check on ${short(by)}: it links no callee with conditions`,
      );
    if (mine.encoder !== evidence.encoder)
      return refuse(
        `the finding's encoder is ${evidence.encoder}; this verifier is ${mine.encoder}`,
      );
    const [hit] = mine.breaks;
    if (hit !== undefined)
      return refuse(
        `verify-l2 still disproves ${hit.obligation} (${hit.condition}) on ${short(by)}`,
      );
    if (mine.verdict.verdict !== "proven")
      return refuse(`verify-l2 does not prove ${short(by)} (${mine.verdict.verdict})`);
    saw = `verify-l2 proves every obligation on ${short(by)} (${mine.encoder})`;
  } else {
    return refuse(
      `a fix of ${evidence.form} evidence is not checked yet: ${evidence.form === "disagreement" ? "a disagreement is fixed in the contract" : "it names the subject's own graph, which a fix does not have"}`,
    );
  }
  const content = {
    improves: subject.graphRoot,
    by,
    kinds: ["fix" as const],
    claims: { fix: { finding: id } },
    evidence: { fix: { form: evidence.form, checker: FINDING_CHECKER, saw } },
  };
  return {
    finding: id,
    improvement: { id: improvementId(content), ...content, status: "checked" },
    checkedBy: saw,
  };
}
