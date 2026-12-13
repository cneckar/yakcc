// SPDX-License-Identifier: Apache-2.0
//
// verify-l2 on named roots (DEC-FINDINGS-PHASE2-001 §1): a root's graph links the roots it calls,
// so the calls between functions, which no block holds, are checked here: each callee's contract
// assumed at its call, and its precondition an obligation there (`call_<symbol>_<n>_pre_<k>`).
// Everything is read from stored rows: the contracts a root implements that state conditions, and
// each callee's, from the root its link resolves to. A receiver derives the same, trusting nothing.

import type { DucGraph, DucNode } from "@yakcc/duc";
import type { L2VerdictRow, Registry } from "@yakcc/registry";
import { type L2CallBreak, type L2RootCallee, l2RootReport } from "@yakcc/shave";
import { collectClosure } from "./emit-root.js";

type Spec = L2RootCallee["spec"];

/** What verify-l2 decided for one contract a root implements. */
export interface RootL2 {
  readonly graphRoot: string;
  readonly specHash: string;
  readonly verdict: L2VerdictRow;
  /** Each call that can break its callee's precondition, with arguments that do. */
  readonly breaks: readonly L2CallBreak[];
  /** The verifier and version that decided it. */
  readonly encoder: string;
}

/** The registry a root's L2 run reads. */
export type RootL2Registry = Pick<
  Registry,
  | "findDucImplementationsByRoot"
  | "getDucContract"
  | "getDucImplementation"
  | "getBlock"
  | "listRootNames"
  | "listDucModules"
> &
  Partial<Pick<Registry, "getL2RootVerdicts" | "getL2Verdicts">> &
  Parameters<typeof collectClosure>[0];

/** The contracts a root implements that state a precondition or a postcondition, oldest first. */
export async function conditionedContracts(
  registry: Pick<Registry, "findDucImplementationsByRoot" | "getDucContract">,
  graphRoot: string,
): Promise<{ specHash: string; spec: Spec }[]> {
  const out: { specHash: string; spec: Spec }[] = [];
  for (const impl of await registry.findDucImplementationsByRoot(graphRoot)) {
    const bytes = await registry.getDucContract(impl.specHash);
    if (bytes === null) continue;
    let spec: Spec;
    try {
      spec = JSON.parse(new TextDecoder().decode(bytes)) as Spec;
    } catch {
      continue;
    }
    if ((spec.preconditions?.length ?? 0) + (spec.postconditions?.length ?? 0) === 0) continue;
    out.push({ specHash: impl.specHash, spec });
  }
  return out;
}

/** Whether a contract is L2-proven for a root: its root verdict, else its block's. */
async function provenFor(
  registry: RootL2Registry,
  specHash: string,
  graphRoot: string,
): Promise<boolean> {
  const own = (await registry.getL2RootVerdicts?.(graphRoot, specHash)) ?? [];
  if (own.length > 0) return own[own.length - 1]?.verdict === "proven";
  const impl = await registry.getDucImplementation(specHash, graphRoot);
  const block = impl?.blockMerkleRoot;
  if (block === null || block === undefined) return false;
  const verdicts =
    (await registry.getL2Verdicts?.(
      block as Parameters<NonNullable<Registry["getL2Verdicts"]>>[0],
    )) ?? [];
  return verdicts[verdicts.length - 1]?.verdict === "proven";
}

function* allNodes(graph: DucGraph): Generator<DucNode> {
  for (const n of graph.nodes) {
    yield n;
    if (n.closure !== undefined) yield* allNodes(n.closure);
  }
}

/** A root's own graph, as its closure holds it, and the callees its links reach, by link key. */
export async function rootL2Inputs(
  registry: RootL2Registry,
  graphRoot: string,
): Promise<{ graph: DucGraph; callees: Record<string, L2RootCallee> } | undefined> {
  const [first] = await registry.findDucImplementationsByRoot(graphRoot);
  if (first === undefined) return undefined;
  const closure = await collectClosure(registry, [{ specHash: first.specHash, graphRoot }]);
  const self = closure.atoms.find((a) => a.graphRoot === graphRoot);
  if (self === undefined) return undefined;
  const bySpec = new Map(
    closure.atoms.filter((a) => a.specHash !== undefined).map((a) => [a.specHash as string, a]),
  );
  const callees: Record<string, L2RootCallee> = {};
  for (const n of allNodes(self.graph)) {
    const spec = n.kind === "diamond-source" ? n.diamond?.spec : undefined;
    if (spec === undefined || callees[spec] !== undefined) continue;
    const target = bySpec.get(spec)?.graphRoot;
    if (target === undefined || target === graphRoot) continue;
    const theirs = await conditionedContracts(registry, target);
    const [first] = theirs;
    if (first === undefined) continue;
    // Every condition stated for the callee's graph binds the call, whoever stated it: a root shaved
    // from a definition whose block states `@requires`, and an atom written for another spec.yak with
    // the same graph, are one callee (#1693). Its contract is their conditions together, in the order
    // stored; contracts that name the inputs otherwise are left out, their conditions reading other names.
    const inputs = (c: { spec: Spec }) => JSON.stringify((c.spec.inputs ?? []).map((p) => p.name));
    const same = theirs.filter((c) => inputs(c) === inputs(first));
    type Conditions = Spec["preconditions"];
    const union = (pick: (c: Spec) => Conditions): NonNullable<Conditions> => {
      const seen = new Map<string, NonNullable<Conditions>[number]>();
      for (const c of same) for (const k of pick(c.spec) ?? []) seen.set(JSON.stringify(k), k);
      return [...seen.values()];
    };
    let proven = true;
    for (const c of same) proven = proven && (await provenFor(registry, c.specHash, target));
    callees[spec] = {
      spec:
        same.length === 1
          ? first.spec
          : {
              ...first.spec,
              preconditions: union((c) => c.preconditions),
              postconditions: union((c) => c.postconditions),
            },
      proven,
      root: target,
    };
  }
  return { graph: self.graph, callees };
}

/**
 * verify-l2 on a named root against each contract it implements that states conditions, with the
 * contracts of the roots it links as callees. A root that links no callee with conditions is not
 * run: its block's own verdict already covers the same graph without calls to assume.
 */
export async function verifyRootL2(
  registry: RootL2Registry,
  graphRoot: string,
  options: { readonly timeoutMs?: number } = {},
): Promise<RootL2[]> {
  const contracts = await conditionedContracts(registry, graphRoot);
  if (contracts.length === 0) return [];
  const inputs = await rootL2Inputs(registry, graphRoot);
  if (inputs === undefined || Object.keys(inputs.callees).length === 0) return [];
  const out: RootL2[] = [];
  for (const c of contracts) {
    const r = await l2RootReport(inputs.graph, c.spec, inputs.callees, options.timeoutMs);
    if (r !== undefined) out.push({ graphRoot, specHash: c.specHash, ...r });
  }
  return out;
}
