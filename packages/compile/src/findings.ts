// SPDX-License-Identifier: Apache-2.0
/**
 * Findings over a registry (#1693, docs/FINDINGS.md phase 1): checking a finding's evidence before
 * it is stored, and the audit of a root, which findings its closure contains and by what chain of
 * links it reaches each.
 *
 * The closure is the one `yakcc emit` collects (`collectClosure`): an audit reports what an emit of
 * the same root would contain, through the same choice of implementation for each link.
 */
import {
  type CClosureRun,
  type FindingRecord,
  type GraphClosure,
  type Triggerable,
  describeRun,
  findingId,
  runCClosure,
  runMatches,
  triggerableIn,
} from "@yakcc/duc";
import type { FindingRow, FindingStatus, Registry } from "@yakcc/registry";
import { type GraphRootRef, collectClosure } from "./emit-root.js";

/** What checking a finding gave: the status to store it with, or why it is refused. */
export type FindingCheck =
  | {
      readonly id: string;
      readonly status: FindingStatus;
      /** What checked it and what it saw, for the record. */
      readonly checkedBy: string;
      readonly run: CClosureRun;
    }
  | { readonly id: string; readonly refused: string };

/** Who checks: the tool and the check's version. */
export const FINDING_CHECKER = "yakcc finding check@1";

/**
 * A finding's evidence, re-run (FINDINGS.md, Receiver checks, cheapest first): its subject and its
 * probe are stored; the probe's closure contains the subject; the probe, run over the C memory
 * model, gives the stated verdict. Any failure refuses it. A finding that passes is `reproduced`.
 */
export async function checkFinding(
  registry: Registry,
  finding: FindingRecord,
): Promise<FindingCheck> {
  const id = findingId(finding);
  const refuse = (refused: string): FindingCheck => ({ id, refused });
  const subject = finding.subject.implementation;
  const { probe, entry, args, verdict } = finding.evidence;
  if ((await registry.getDucImplementation(subject.specHash, subject.graphRoot)) === null)
    return refuse(`its subject ${short(subject.graphRoot)} is not in this registry`);
  if ((await registry.getDucImplementation(probe.specHash, probe.graphRoot)) === null)
    return refuse(`its probe ${short(probe.graphRoot)} is not in this registry`);
  let closure: GraphClosure;
  try {
    closure = await collectClosure(registry, [probe]);
  } catch (e) {
    return refuse(`its probe's closure could not be collected: ${(e as Error).message}`);
  }
  if (!closure.atoms.some((a) => a.graphRoot === subject.graphRoot))
    return refuse(`its probe's closure does not contain its subject ${short(subject.graphRoot)}`);
  const run = runCClosure(
    closure,
    entry,
    args.map((a) => (Number.isSafeInteger(Number(a)) ? Number(a) : BigInt(a))),
  );
  if ("unrunnable" in run) return refuse(`its probe could not be run: ${run.unrunnable}`);
  if (!runMatches(run, verdict))
    return refuse(
      `its probe does not give its verdict (${JSON.stringify(verdict)}): it ${describeRun(run)}`,
    );
  return { id, status: "reproduced", checkedBy: `${FINDING_CHECKER}: ${describeRun(run)}`, run };
}

/** A checked finding as the registry stores it. */
export function findingRow(finding: FindingRecord, check: FindingCheck): FindingRow {
  if ("refused" in check) throw new Error(`a refused finding is not stored: ${check.refused}`);
  return {
    id: check.id,
    record: JSON.stringify(finding),
    status: check.status,
    checkedBy: check.checkedBy,
    subjects: [
      { ...finding.subject.implementation, role: "subject" },
      ...(finding.evidence.probe.graphRoot !== finding.subject.implementation.graphRoot
        ? [{ ...finding.evidence.probe, role: "probe" as const }]
        : []),
    ],
  };
}

/** One finding an audited root's closure contains. */
export interface AuditHit {
  readonly finding: FindingRow;
  readonly record: FindingRecord;
  /** The subject as the closure names it. */
  readonly subject: { readonly name: string; readonly graphRoot: string };
  /** The chain of links from the audited root down to the subject, each atom by name and root. */
  readonly chain: readonly { readonly name: string; readonly graphRoot: string }[];
  /**
   * Whether a value the root does not control (its parameters, what the system hands in, a
   * reference outside the closure) may reach the parameters the finding's trigger names
   * (triggerableIn). `unknown` when the trigger names none.
   */
  readonly triggerable: Triggerable;
}

export interface Audit {
  readonly root: GraphRootRef;
  /** How many atoms the closure has. */
  readonly atoms: number;
  readonly hits: readonly AuditHit[];
  /**
   * The references the closure does not resolve (collectClosure's holes): a finding in what they
   * would link is not seen, and each is a value from outside for `triggerable`.
   */
  readonly holes: readonly { readonly symbol: string; readonly kind: string }[];
}

/**
 * The audit of a root (FINDINGS.md, Seeing the findings in a project): the findings whose subject
 * is in the root's closure, each with the chain of links from the root to it. In this phase a hit
 * is *present*: the closure follows only the references the root's atoms make, so what is present
 * is what its calls reach; telling the two apart needs an analysis of which branches run.
 */
export async function auditRoot(registry: Registry, root: GraphRootRef): Promise<Audit> {
  const open: { symbol: string; kind: string }[] = [];
  const closure = await collectClosure(registry, [root], {
    onHoles: (hs) => {
      for (const h of hs) open.push({ symbol: h.symbol, kind: h.kind });
    },
  });
  const roots = closure.atoms.flatMap((a) => (a.graphRoot !== undefined ? [a.graphRoot] : []));
  const rows = (await registry.findingsAbout?.(roots)) ?? [];
  const hits: AuditHit[] = [];
  if (rows.length === 0) return { root, atoms: closure.atoms.length, hits, holes: open };
  // (Each atom's callees, by the names its links call: the closure names a function by its symbol.)
  const byName = new Map(closure.atoms.map((a) => [a.name, a]));
  const top = closure.atoms.find((a) => a.graphRoot === root.graphRoot);
  for (const finding of rows) {
    const record = JSON.parse(finding.record) as FindingRecord;
    const want = record.subject.implementation.graphRoot;
    const target = closure.atoms.find((a) => a.graphRoot === want);
    if (target === undefined) continue;
    // (The shortest chain, breadth first from the root.)
    const from = new Map<string, string | null>();
    const queue: string[] = [];
    if (top !== undefined) {
      from.set(top.name, null);
      queue.push(top.name);
    }
    while (queue.length > 0 && !from.has(target.name)) {
      const name = queue.shift() as string;
      for (const n of byName.get(name)?.graph.nodes ?? []) {
        const callee = n.diamond?.spec !== undefined ? n.diamond.symbol : undefined;
        if (callee === undefined || from.has(callee) || !byName.has(callee)) continue;
        from.set(callee, name);
        queue.push(callee);
      }
    }
    const chain: { name: string; graphRoot: string }[] = [];
    for (let at: string | null | undefined = target.name; at != null; at = from.get(at)) {
      chain.unshift({ name: at, graphRoot: byName.get(at)?.graphRoot ?? "" });
      if (!from.has(at)) break;
    }
    const params = record.trigger.params;
    const triggerable: Triggerable =
      params === undefined
        ? { verdict: "unknown", why: "the finding's trigger names no parameters" }
        : top === undefined
          ? { verdict: "unknown", why: "the root is not in its closure" }
          : triggerableIn(closure, top.name, target.name, params);
    hits.push({
      finding,
      record,
      subject: { name: target.name, graphRoot: want },
      chain,
      triggerable,
    });
  }
  return { root, atoms: closure.atoms.length, hits, holes: open };
}

const short = (hex: string): string => hex.slice(0, 12);
