// SPDX-License-Identifier: Apache-2.0
/**
 * The graph-only checks an improvement must pass before it is stored (#1694, DEC-IMPROVEMENTS-001,
 * docs/IMPROVEMENTS.md "The one rule"): the improving graph adds no parameter-to-output influence
 * the improved one lacks, and reaches no platform capability and makes no nondeterministic read that
 * the improved one does not. They need nothing from whoever claims the improvement; one that fails is
 * refused.
 */
import { type DucGraph, NODE, primitiveReport, refinesInfluence, unpackGraph } from "@yakcc/duc";
import type { Registry } from "@yakcc/registry";

export type GraphCheck = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/**
 * The capabilities a graph reaches on Node, the nondeterministic platform reads it makes (`Date.now`:
 * no capability, but an effect the improved graph may not have, #1694 phase 3), and the platform
 * names it reads that Node lacks.
 */
function reach(g: DucGraph): Set<string> {
  const r = primitiveReport(g, NODE);
  return new Set([
    ...r.uses.flatMap((u) => u.capabilities),
    ...r.uses
      .filter((u) => u.nondeterministic)
      .flatMap((u) =>
        u.members.length > 0
          ? u.members.map((m) => `nondeterministic ${u.symbol}.${m}`)
          : [`nondeterministic ${u.symbol}`],
      ),
    ...r.notOnTarget.map((n) => `?${n}`),
  ]);
}

/** Whether `by` may improve `improves`, from their stored graphs alone. */
export async function checkImprovementGraphs(
  registry: Pick<Registry, "findDucImplementationsByRoot">,
  improves: string,
  by: string,
): Promise<GraphCheck> {
  const [a] = await registry.findDucImplementationsByRoot(improves);
  const [b] = await registry.findDucImplementationsByRoot(by);
  if (a === undefined || b === undefined)
    return { ok: false, reason: `no stored graph for ${a === undefined ? improves : by}` };
  let ga: DucGraph;
  let gb: DucGraph;
  // (A graph stored without annotations has none to read: `unpackGraph` reads them unless undefined.)
  const packed = (r: typeof a) =>
    ({ ...r, annotations: r.annotations ?? undefined }) as Parameters<typeof unpackGraph>[0];
  try {
    ga = unpackGraph(packed(a));
    gb = unpackGraph(packed(b));
  } catch (e) {
    return { ok: false, reason: `a graph does not decode: ${e instanceof Error ? e.message : e}` };
  }
  const influence = refinesInfluence(gb, ga);
  if (!influence.refines)
    return {
      ok: false,
      reason:
        influence.reason === "boundary-mismatch"
          ? "the two take different parameters or give different results"
          : `it adds influence: ${influence.added.map((e) => `parameter ${e.paramIndex} → result ${e.obsIndex}`).join(", ")}`,
    };
  const had = reach(ga);
  const added = [...reach(gb)].filter((c) => !had.has(c));
  if (added.length > 0) return { ok: false, reason: `it reaches more: ${added.join(", ")}` };
  return { ok: true };
}
