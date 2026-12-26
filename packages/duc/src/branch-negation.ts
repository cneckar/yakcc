// SPDX-License-Identifier: Apache-2.0
//
// Rewrite N (DEC-EMIT-NEGATED-BRANCH-001): the emitter writes a branch on `c` whose then-arm is
// empty, `if (c) {} else { … }`, as a branch on `!c` with the arms swapped, `if (!c) { … }`. The
// negation is an operation of its own, so the text lifts to another graph; this undoes N on a
// lifted graph, for the round trip: lift(emitted) with N undone is the stored graph.

import type { DucGraph, DucNode, ValueId } from "./types.js";

/**
 * A negation as a lift writes it (`js.not`), and as the shave's choice by meaning writes it where
 * its operand is a boolean (`bool.not`): a graph compared with a stored one has both undone.
 */
const NEGATIONS: ReadonlySet<string> = new Set(["js.not", "bool.not"]);

/**
 * The graph with each branch on a negation that nothing else reads written back as a branch on
 * the negation's operand with its arms swapped: the branch's condition is the operand, each region
 * segment `<b>.t` is `<b>.e` and each `<b>.e` is `<b>.t` (in a node's region and a branch's
 * `within`), each `sel` on the negation selects the operand with its two values swapped, and the
 * negation goes. A negation read by anything but its branches' conditions and the conditions of
 * `sel`s (as a value, by a closure, by the result) is left as it is: N writes a negation only its
 * branch reads. Undone until no negation is left to undo; `undone` counts the branches written
 * back, closures' included.
 */
export function undoNegatedBranches(g: DucGraph): { graph: DucGraph; undone: number } {
  let undone = 0;
  const walk = (graph: DucGraph): DucGraph => {
    const nodes = graph.nodes.map((n) =>
      n.closure === undefined ? n : { ...n, closure: walk(n.closure) },
    );
    const branches = graph.branches ?? [];
    // Each negation whose every reader is a branch's condition or a `sel`'s condition.
    const swap = new Map<ValueId, ValueId>();
    for (const n of nodes) {
      if (n.kind !== "op" || !NEGATIONS.has(n.label ?? "") || n.inputs.length !== 1) continue;
      const v = n.outputs[0] as ValueId;
      if (!branches.some((b) => b.cond === v) || graph.obs.includes(v)) continue;
      const readers = nodes.filter((m) => m.inputs.includes(v));
      const onlyConditions = readers.every(
        (m) => m.kind === "sel" && m.inputs[0] === v && m.inputs.indexOf(v, 1) < 0,
      );
      if (onlyConditions) swap.set(v, n.inputs[0] as ValueId);
    }
    if (swap.size === 0) return nodes === graph.nodes ? graph : { ...graph, nodes };
    const swapped = new Set(branches.filter((b) => swap.has(b.cond)).map((b) => b.id));
    undone += swapped.size;
    const region = (r: string | undefined): string | undefined =>
      r
        ?.split("/")
        .map((seg) => {
          const m = /^(.*)\.([te])$/.exec(seg);
          if (m === null || !swapped.has(m[1] as string)) return seg;
          return `${m[1]}.${m[2] === "t" ? "e" : "t"}`;
        })
        .join("/");
    const out: DucNode[] = [];
    for (const n of nodes) {
      if (n.kind === "op" && NEGATIONS.has(n.label ?? "") && swap.has(n.outputs[0] as ValueId))
        continue;
      let m: DucNode = n;
      const cond = n.kind === "sel" ? swap.get(n.inputs[0] as ValueId) : undefined;
      if (cond !== undefined)
        m = { ...m, inputs: [cond, n.inputs[2], n.inputs[1], ...n.inputs.slice(3)] as ValueId[] };
      if (n.region !== undefined) m = { ...m, region: region(n.region) as string };
      out.push(m);
    }
    // A negation of a negation is a branch's only reader once the outer one goes (`!!x`, where the
    // source's own `!x` is read by the branch and a `?:`): undone again until none is left.
    return walk({
      ...graph,
      nodes: out,
      values: graph.values.filter((v) => !swap.has(v)),
      branches: branches.map((b) => {
        const cond = swap.get(b.cond);
        const within = region(b.within);
        return {
          ...b,
          ...(cond !== undefined ? { cond } : {}),
          ...(within !== undefined ? { within } : {}),
        };
      }),
    });
  };
  const graph = walk(g);
  return { graph, undone };
}
