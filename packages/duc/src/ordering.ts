// SPDX-License-Identifier: Apache-2.0
/**
 * The heap token for lowerings (#1285). In the graph, a heap operation's last input orders it (its
 * `order` flag), and the token's selects and carries join and carry it through branches and loops.
 * A lowering writes none of that: its statements run in order, so the order is that of the statements
 * it writes. `loweringView` gives the graph a lowering reads, the same graph without the token, and
 * for each heap operation the values it must come after.
 */
import { isHeapLabel } from "./heap-labels.js";
import { ecmaScriptLabel } from "./ops.js";
import type { DucGraph, DucLoop, DucNode, NodeId, ValueId } from "./types.js";

/** Whether a node is the heap token's: a select or a carry that computes nothing. */
export function isHeapToken(n: DucNode): boolean {
  return (
    (n.kind === "sel" && n.label === "heap") ||
    (n.kind === "carry-source" && n.label?.endsWith(":heap") === true)
  );
}

export interface LoweringView {
  /** The graph without heap tokens: no ordering inputs, token selects or token carries. */
  readonly graph: DucGraph;
  /**
   * For each heap operation, the operations (their values) it comes after. Such a value may lie inside
   * a branch or a loop body: the operation then comes after that branch or loop.
   */
  readonly after: ReadonlyMap<NodeId, readonly ValueId[]>;
}

export function loweringView(g: DucGraph): LoweringView {
  const producer = new Map<ValueId, DucNode>();
  for (const n of g.nodes) for (const v of n.outputs) producer.set(v, n);
  const heapCarries = new Map<NodeId, Set<number>>();
  for (const n of g.nodes) {
    if (n.loop === undefined) continue;
    const idx = new Set<number>();
    n.loop.carry.forEach((v, i) => {
      const p = producer.get(v);
      if (p !== undefined && isHeapToken(p)) idx.add(i);
    });
    if (idx.size > 0) heapCarries.set(n.id, idx);
  }

  // The real operations a token stands for: a select's two sides, a loop's last token in its body.
  // Each token is resolved once, its operations listed once each in the order first reached (a
  // dispatch loop's joins of joins were walked again for every heap operation after them).
  const resolved = new Map<ValueId, ValueId[]>();
  const resolving = new Set<ValueId>();
  const resolve = (v: ValueId): ValueId[] => {
    const known = resolved.get(v);
    if (known !== undefined) return known;
    if (resolving.has(v)) return [];
    resolving.add(v);
    const got = [...new Set(resolveOnce(v))];
    resolving.delete(v);
    resolved.set(v, got);
    return got;
  };
  const resolveOnce = (v: ValueId): ValueId[] => {
    const p = producer.get(v);
    if (p === undefined || p.kind === "literal-source") return [];
    if (p.kind === "sel" && p.label === "heap")
      return [...resolve(p.inputs[1] as ValueId), ...resolve(p.inputs[2] as ValueId)];
    if (p.kind === "carry-source" && isHeapToken(p)) return [];
    if (p.kind === "loop" && p.loop !== undefined) {
      const i = p.outputs.indexOf(v);
      const carries = heapCarries.get(p.id);
      if (carries?.has(i) === true) {
        const inside = resolve(p.loop.next[i] as ValueId);
        if (inside.length > 0) return inside;
        // A body with no heap operation of its own: the loop is one (an iteration reads its iterable
        // at each step), so what is ordered after it comes after the loop (#1292), by a value it
        // makes, or a value of its body (an element, a condition): after a value inside a loop body
        // is after the loop. A loop with neither is ordered by where it starts.
        const kept = p.outputs.filter((_, j) => !carries.has(j));
        const within = kept[0] ?? p.loop.iterate?.element ?? p.loop.cond;
        if (within !== undefined) return [within];
        return [...carries].flatMap((j) => resolve(p.inputs[j] as ValueId));
      }
    }
    return [v];
  };

  const after = new Map<NodeId, ValueId[]>();
  const nodes: DucNode[] = [];
  for (const n of g.nodes) {
    if (isHeapToken(n)) continue;
    let node: DucNode = n;
    if (n.order === 1) {
      const token = n.inputs[n.inputs.length - 1] as ValueId;
      const deps = resolve(token);
      if (deps.length > 0) after.set(n.id, deps);
      const { order: _order, ...rest } = n;
      node = { ...rest, inputs: n.inputs.slice(0, -1) };
    }
    const drop = heapCarries.get(n.id);
    if (drop !== undefined && n.loop !== undefined) {
      const keep = (_: unknown, i: number): boolean => !drop.has(i);
      const count = n.loop.carry.length;
      // The token the loop starts from orders the loop after the operation that made it.
      const starts = [...drop].flatMap((i) => resolve(n.inputs[i] as ValueId));
      if (starts.length > 0) after.set(n.id, [...new Set(starts)]);
      const loop: DucLoop = {
        ...n.loop,
        carry: n.loop.carry.filter(keep),
        next: n.loop.next.filter(keep),
      };
      node = {
        ...node,
        inputs: [...node.inputs.slice(0, count).filter(keep), ...node.inputs.slice(count)],
        outputs: node.outputs.filter(keep),
        loop,
      };
    }
    nodes.push(node);
  }
  return { graph: { ...g, nodes }, after };
}

/**
 * The order a lowering keeps among reads its contract's types made unordered (#2793). The lifter
 * writes a function's first heap operation with no token, and what follows reads its value as the
 * token. Where the types make that first one unordered (a string's `.length`; `byMeaning`), the
 * operation after it still reads its value: the graph's identity names which read came first. Lifted
 * again, the first heap read written is the one the token names, so each other heap read the types
 * left unordered in the same region (the lifter orders every heap read but the first) is written
 * after it. A lowering whose text already has that order is written as before.
 */
export function firstReadOrder(g: DucGraph): Map<NodeId, ValueId[]> {
  const out = new Map<NodeId, ValueId[]>();
  const producer = new Map<ValueId, DucNode>();
  for (const n of g.nodes) for (const v of n.outputs) producer.set(v, n);
  const tokens = new Set<ValueId>();
  for (const n of g.nodes) {
    if (n.order === 1 && n.inputs.length > 0) tokens.add(n.inputs[n.inputs.length - 1] as ValueId);
    if (n.kind === "sel" && n.label === "heap") for (const v of n.inputs.slice(1)) tokens.add(v);
    if (n.loop !== undefined) {
      const l = n.loop;
      l.carry.forEach((c, i) => {
        const p = producer.get(c);
        if (p === undefined || !isHeapToken(p)) return;
        const first = n.inputs[i];
        if (first !== undefined) tokens.add(first);
      });
    }
  }
  const unorderedRead = (n: DucNode): boolean =>
    n.kind === "op" && n.order !== 1 && isHeapLabel(ecmaScriptLabel(n.label ?? ""));
  // A head is a read whose operation the types chose (`str.length.units16` for `.length`). The
  // first heap operation the lifter writes is also unmarked, and under format version 8 `byMeaning`
  // leaves the chain's first ordered operation so; it is first already, and ordering the reads the
  // types made unordered after it would put a call's argument after the method read written inside
  // the same call (`line.substring("ab".length)`: a cycle, diff's `parseGitDiffHeader`).
  const chosen = (n: DucNode): boolean => ecmaScriptLabel(n.label ?? "") !== (n.label ?? "");
  const heads = g.nodes.filter(
    (n) => unorderedRead(n) && chosen(n) && n.outputs.some((v) => tokens.has(v)),
  );
  for (const head of heads) {
    const value = head.outputs[0] as ValueId;
    // What the first read is made from comes before it.
    const before = new Set<NodeId>();
    const stack = [...head.inputs];
    for (let v = stack.pop(); v !== undefined; v = stack.pop()) {
      const p = producer.get(v);
      if (p === undefined || before.has(p.id)) continue;
      before.add(p.id);
      stack.push(...p.inputs);
    }
    for (const n of g.nodes) {
      if (n === head || before.has(n.id) || n.region !== head.region || !unorderedRead(n)) continue;
      const at = out.get(n.id);
      if (at === undefined) out.set(n.id, [value]);
      else if (!at.includes(value)) at.push(value);
    }
  }
  return out;
}
