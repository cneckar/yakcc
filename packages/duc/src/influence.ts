// SPDX-License-Identifier: Apache-2.0
//
// @decision DEC-DUC-INFLUENCE-FACET-I-AXIS-001 (may-influence, I0)
// May-influence over a DUC graph is the closure of flows-to through opaque nodes:
// at an opaque node every input may affect every output — the complete
// input->output relation is the only sound assumption opacity permits (DUC Def
// 4.2). The relation is (a) sound for *every* interpretation of the opaque nodes
// (DUC Thm 4.5), (b) realized by a term model where subterm-occurrence *is*
// influence (DUC Thm 4.6), and therefore (c) the least sound relation the graph
// alone supports (DUC Cor 4.7). It is not "dependency" — the graph shows only
// that a value crossed a node's interface, which is why we compute an upper
// bound and hand back a structural witness rather than a claim of necessity.
//
// Complexity: one linear backward reachability per query. `mayInfluencePairs`
// materializes the full relation (for leastness tests / compose summaries) and is
// O(|V| * |edges|) in the worst case.

import type { DiamondLabel, DucGraph, DucNode, NodeId, ValueId } from "./types.js";
import { defMap, nodeIndex } from "./types.js";

// ---------------------------------------------------------------------------
// One-step influence index
// ---------------------------------------------------------------------------

/** Forward and backward one-step influence adjacency over values. */
export interface InfluenceIndex {
  /** v -> values w such that some node has v as input and w as output. */
  readonly forward: ReadonlyMap<ValueId, readonly ValueId[]>;
  /** w -> values v such that some node has v as input and w as output. */
  readonly backward: ReadonlyMap<ValueId, readonly ValueId[]>;
}

/** Build the one-step influence adjacency (the `⤳` relation of DUC Def 4.2). */
export function influenceIndex(graph: DucGraph): InfluenceIndex {
  const forward = new Map<ValueId, ValueId[]>();
  const backward = new Map<ValueId, ValueId[]>();
  for (const node of graph.nodes) {
    for (const input of node.inputs) {
      for (const output of node.outputs) {
        (forward.get(input) ?? setDefault(forward, input)).push(output);
        (backward.get(output) ?? setDefault(backward, output)).push(input);
      }
    }
  }
  // An operation nothing reads is kept only for its effect (canonical form removes only unread
  // literals and selections), and the caller observes its effect with the result: its output flows
  // to every observation (format version 8, #2348). Without it, a store that rebinds no name, or a
  // store through a copy of a name, would not reach the result it changes.
  const obs = new Set(graph.obs);
  for (const e of effectOutputs(graph)) {
    if (obs.has(e)) continue;
    for (const o of obs) {
      (forward.get(e) ?? setDefault(forward, e)).push(o);
      (backward.get(o) ?? setDefault(backward, o)).push(e);
    }
  }
  return { forward, backward };
}

function setDefault(map: Map<ValueId, ValueId[]>, key: ValueId): ValueId[] {
  const list: ValueId[] = [];
  map.set(key, list);
  return list;
}

/**
 * A per-node influence summary: the set of `` `${inputIndex}->${outputIndex}` ``
 * port pairs the node may propagate. A node *absent* from a summaries map keeps
 * the complete (opaque) input→output relation — the coarsest sound assumption.
 */
export type NodeSummary = ReadonlySet<string>;

/**
 * Build the one-step influence adjacency with per-node summaries applied: a
 * summarized node contributes only the input→output port pairs its summary
 * allows, instead of the complete relation. This is the operational core of DUC
 * Thm 6.2(2): influence over a graph with an opaque node's step replaced by a
 * callee's `Summ(·)` equals influence over the refined graph, *without
 * re-traversing the callee's body*. It is what lets a program's influence be
 * assembled from atom summaries.
 */
export function influenceIndexWithSummaries(
  graph: DucGraph,
  summaries: ReadonlyMap<NodeId, NodeSummary>,
): InfluenceIndex {
  const forward = new Map<ValueId, ValueId[]>();
  const backward = new Map<ValueId, ValueId[]>();
  for (const node of graph.nodes) {
    const summ = summaries.get(node.id);
    for (let i = 0; i < node.inputs.length; i++) {
      const input = node.inputs[i] as ValueId;
      for (let j = 0; j < node.outputs.length; j++) {
        if (summ !== undefined && !summ.has(`${i}->${j}`)) continue;
        const output = node.outputs[j] as ValueId;
        (forward.get(input) ?? setDefault(forward, input)).push(output);
        (backward.get(output) ?? setDefault(backward, output)).push(input);
      }
    }
  }
  return { forward, backward };
}

// ---------------------------------------------------------------------------
// Reachability
// ---------------------------------------------------------------------------

/**
 * The influence cone of `target`: every value E ≠ target with E ⤳* target
 * (may-influence, transitive). This is the "observability face" of DUC Cor 4.10 —
 * exactly what a vantage at `target` can reflect of the rest of the computation.
 */
export function influenceCone(
  graph: DucGraph,
  target: ValueId,
  index: InfluenceIndex = influenceIndex(graph),
): ReadonlySet<ValueId> {
  const cone = new Set<ValueId>();
  const stack = [...(index.backward.get(target) ?? [])];
  while (stack.length > 0) {
    const value = stack.pop() as ValueId;
    if (cone.has(value) || value === target) continue;
    cone.add(value);
    for (const pred of index.backward.get(value) ?? []) stack.push(pred);
  }
  return cone;
}

/** Whether `a` may-influence `b` (a ⤳* b), a ≠ b. */
export function mayInfluence(graph: DucGraph, a: ValueId, b: ValueId): boolean {
  if (a === b) return false;
  return influenceCone(graph, b).has(a);
}

/** All ordered pairs (E, F), E ≠ F, with E ⤳* F. The materialized relation. */
export function mayInfluencePairs(graph: DucGraph): ReadonlyArray<readonly [ValueId, ValueId]> {
  const index = influenceIndex(graph);
  const pairs: Array<readonly [ValueId, ValueId]> = [];
  for (const target of graph.values) {
    for (const source of influenceCone(graph, target, index)) {
      pairs.push([source, target]);
    }
  }
  return pairs;
}

// ---------------------------------------------------------------------------
// Unknown-support (usupp)
// ---------------------------------------------------------------------------

/** One diamond-source in a value's unknown-support. */
export interface DiamondSupport {
  readonly value: ValueId;
  readonly label: DiamondLabel;
}

/**
 * The unknown-support of `value` (DUC Cor 4.10, `usupp`): the diamond-sources
 * whose output may-influences `value` (or equals it). Every claim downstream of
 * `value` is conditioned on exactly these declared unknowns — this is the
 * computed fact that replaces shave's informal "candidate pending audit" status.
 * Computable by one reachability query.
 */
/** Pre-built lookups shared across many usupp queries over the same graph. */
export interface UsuppMaps {
  readonly nodes: ReadonlyMap<NodeId, DucNode>;
  readonly def: ReadonlyMap<ValueId, NodeId>;
}

export function usupp(
  graph: DucGraph,
  value: ValueId,
  index: InfluenceIndex = influenceIndex(graph),
  maps?: UsuppMaps,
): readonly DiamondSupport[] {
  const cone = influenceCone(graph, value, index);
  const nodes = maps?.nodes ?? nodeIndex(graph);
  const def = maps?.def ?? defMap(graph);
  const support: DiamondSupport[] = [];
  const consider = (candidate: ValueId): void => {
    const definer = def.get(candidate);
    if (definer === undefined) return;
    // `definer` is a node id drawn from the same graph, so it always indexes.
    const node = nodes.get(definer) as DucNode;
    if (node.diamond !== undefined) {
      support.push({ value: candidate, label: node.diamond });
    }
  };
  consider(value);
  for (const candidate of cone) consider(candidate);
  return support;
}

/** The unknown-support of every observation of the graph, keyed by obs value. */
export function usuppOfObservations(
  graph: DucGraph,
): ReadonlyMap<ValueId, readonly DiamondSupport[]> {
  const index = influenceIndex(graph);
  // Build the node/def indices once and thread them through every query.
  const maps: UsuppMaps = { nodes: nodeIndex(graph), def: defMap(graph) };
  const out = new Map<ValueId, readonly DiamondSupport[]>();
  for (const observed of graph.obs) out.set(observed, usupp(graph, observed, index, maps));
  return out;
}

// ---------------------------------------------------------------------------
// Term-model witness (DUC Thm 4.6)
// ---------------------------------------------------------------------------

/**
 * The symbolic provenance term of a value under the term interpretation. Every
 * influence claim comes with such a witness: an inspectable structural object in
 * which subterm-occurrence *is* influence. For a source it is a leaf; otherwise
 * it is `kind_outport(child terms...)`.
 */
export interface WitnessTerm {
  readonly value: ValueId;
  readonly kind: string;
  /** Present for source leaves (`param-source` / `literal-source` / `diamond-source`). */
  readonly source?: { readonly kind: string; readonly symbol?: string };
  readonly children: readonly WitnessTerm[];
}

/**
 * Build the witness term of `value`. The graph is acyclic (WF-A), so the
 * recursion terminates; equal sub-values share a memoized sub-term.
 */
export function witness(graph: DucGraph, value: ValueId): WitnessTerm {
  const def = defMap(graph);
  const nodes = nodeIndex(graph);
  const memo = new Map<ValueId, WitnessTerm>();

  const build = (current: ValueId): WitnessTerm => {
    const cached = memo.get(current);
    if (cached !== undefined) return cached;
    const definerId = def.get(current);
    const node = definerId !== undefined ? nodes.get(definerId) : undefined;
    if (node === undefined || node.inputs.length === 0) {
      // Source leaf (or, defensively, a dangling value: a leaf with no children).
      const term: WitnessTerm = {
        value: current,
        kind: node?.kind ?? "unknown",
        ...(node?.diamond !== undefined
          ? { source: { kind: "diamond-source", symbol: node.diamond.symbol } }
          : node !== undefined
            ? { source: { kind: node.kind } }
            : {}),
        children: [],
      };
      memo.set(current, term);
      return term;
    }
    const term: WitnessTerm = {
      value: current,
      kind: node.kind,
      children: node.inputs.map(build),
    };
    memo.set(current, term);
    return term;
  };

  return build(value);
}

/** Render a witness term as a compact S-expression, for logs and reports. */
export function renderWitness(term: WitnessTerm): string {
  if (term.children.length === 0) {
    if (term.source?.symbol !== undefined) return `♦${term.source.symbol}`;
    return term.source?.kind ?? term.kind;
  }
  return `${term.kind}(${term.children.map(renderWitness).join(", ")})`;
}

/**
 * The outputs of a graph's computing operations that nothing reads, returns, carries or branches
 * on: what the lifter keeps only for an operation's effect (format version 8, #2348).
 */
export function effectOutputs(graph: DucGraph): ValueId[] {
  const read = new Set<ValueId>(graph.nodes.flatMap((n) => n.inputs));
  for (const b of graph.branches ?? []) read.add(b.cond);
  for (const n of graph.nodes) {
    if (n.loop === undefined) continue;
    for (const v of n.loop.next) read.add(v);
    if (n.loop.cond !== undefined) read.add(n.loop.cond);
  }
  for (const o of graph.obs) read.add(o);
  const out: ValueId[] = [];
  for (const node of graph.nodes) {
    if (node.kind !== "op" && node.kind !== "sel" && node.kind !== "loop") continue;
    for (const e of node.outputs) if (!read.has(e)) out.push(e);
  }
  return out;
}
