// SPDX-License-Identifier: Apache-2.0
/**
 * A compact, lossless encoding of a canonical DUC graph (#1274 M5, #1275).
 *
 * The canonical form (`canonicalizeGraph`) numbers nodes `n0, n1, ...` and values `v0, v1, ...`,
 * so ids need not be stored: a node's id is its position, and a value's id is its index. Strings
 * (kinds, origin texts, diamond symbols) are interned into one table. `decodeGraph` reverses
 * `encodeGraph` exactly, and `encodeGraph` refuses a graph that is not in canonical numbering.
 */
import type {
  DiamondLabel,
  DucGraph,
  DucLoop,
  DucNode,
  FunctionMode,
  IterateKind,
  NodeOrigin,
  ValueId,
} from "./types.js";

export interface CompactGraph {
  /** Format version. */
  readonly v: 1 | 2;
  /** String table: kinds, origin kinds and texts, diamond reasons, symbols, modules. */
  readonly s: readonly string[];
  /** Nodes in canonical order. */
  readonly n: readonly CompactNode[];
  /** Observations, as value indices. */
  readonly o: readonly number[];
  /** The atom's function mode (async, a generator), when it has one. */
  readonly m?: FunctionMode;
  /**
   * Branches, as `[branchNumber, conditionValueIndex, withinIndex]`; branch ids are canonical
   * `b<number>`. `withinIndex` is the string index of the enclosing region, or -1 at the top level.
   */
  readonly b: readonly (readonly [number, number, number])[];
}

/**
 * `[kind, inputs, outputs, origin, diamond, label, region]`. `origin` is `[kindIndex, textIndex]` (textIndex
 * is -1 when absent), with a third element `nameIndex` when the origin carries the source's name for
 * the value (DEC-CONTRACT-SOURCE-NAMES-001), or null. `diamond` is `[reasonIndex, symbolIndex, moduleIndex]` (moduleIndex
 * is -1 when absent), or null. `label` is the structural label's string index, or -1 when absent.
 */
export type CompactNode = readonly [
  number,
  readonly number[],
  readonly number[],
  readonly [number, number] | readonly [number, number, number] | null,
  readonly [number, number, number] | null,
  number,
  number,
  // Loop: [id, carry, invariant, next, cond (-1: none), element (-1: none), kind of iteration (-1, 0 values, 1 keys)]
  (
    | readonly [
        number,
        readonly number[],
        readonly number[],
        readonly number[],
        number,
        number,
        number,
      ]
    | null
  ),
  // Closure: its own graph, encoded the same way, or null.
  CompactGraph | null,
  // Ordering (#1285, format 2): 1 when the last input is the heap token.
  (1 | 0)?,
  // The function's or class's name (#1825, graph format 6): its string index, or -1 when the computed
  // key of the entry that defines it names it; absent when it has none.
  number?,
];

const NODE_ID = /^n(\d+)$/;
const VALUE_ID = /^v(\d+)$/;

function valueIndex(v: ValueId): number {
  const m = VALUE_ID.exec(v);
  if (m === null) throw new Error(`encodeGraph: value ${v} is not in canonical numbering`);
  return Number(m[1]);
}

export function encodeGraph(g: DucGraph): CompactGraph {
  const table: string[] = [];
  const index = new Map<string, number>();
  const intern = (s: string): number => {
    const known = index.get(s);
    if (known !== undefined) return known;
    const i = table.length;
    table.push(s);
    index.set(s, i);
    return i;
  };

  const nodes: CompactNode[] = g.nodes.map((node, i) => {
    const m = NODE_ID.exec(node.id);
    if (m === null || Number(m[1]) !== i) {
      throw new Error(
        `encodeGraph: node ${node.id} at position ${i} is not in canonical numbering`,
      );
    }
    let origin: [number, number] | [number, number, number] | null = null;
    if (node.origin !== undefined) {
      const kind = intern(node.origin.kind);
      const text = node.origin.text === undefined ? -1 : intern(node.origin.text);
      // The source's name, only when there is one: an origin without it encodes as before.
      origin =
        node.origin.name === undefined ? [kind, text] : [kind, text, intern(node.origin.name)];
    }
    const diamond: [number, number, number] | null = node.diamond
      ? [
          intern(node.diamond.reason),
          intern(node.diamond.symbol),
          node.diamond.module === undefined ? -1 : intern(node.diamond.module),
        ]
      : null;
    const label = node.label === undefined ? -1 : intern(node.label);
    const region = node.region === undefined ? -1 : intern(node.region);
    const loop: [number, number[], number[], number[], number, number, number] | null =
      node.loop === undefined
        ? null
        : [
            intern(node.loop.id),
            node.loop.carry.map(valueIndex),
            node.loop.invariant.map(valueIndex),
            node.loop.next.map(valueIndex),
            node.loop.cond === undefined ? -1 : valueIndex(node.loop.cond),
            node.loop.iterate === undefined ? -1 : valueIndex(node.loop.iterate.element),
            node.loop.iterate === undefined ? -1 : ITERATE_KINDS.indexOf(node.loop.iterate.of),
          ];
    const encoded: CompactNode = [
      intern(node.kind),
      node.inputs.map(valueIndex),
      node.outputs.map(valueIndex),
      origin,
      diamond,
      label,
      region,
      loop,
      node.closure === undefined ? null : encodeGraph(node.closure),
      node.order === 1 ? 1 : 0,
    ];
    // The name last, only when there is one: a graph with none encodes as it did before (#1825).
    if (node.name === undefined && node.namedByKey === undefined) return encoded;
    const [k, ins, outs, or, d, l, r, lp, c] = encoded;
    const named = node.name !== undefined ? intern(node.name) : -1;
    return [k, ins, outs, or, d, l, r, lp, c, node.order === 1 ? 1 : 0, named];
  });
  const branches = (g.branches ?? []).map((br): [number, number, number] => {
    const m = /^b(\d+)$/.exec(br.id);
    if (m === null) throw new Error(`encodeGraph: branch ${br.id} is not in canonical numbering`);
    return [Number(m[1]), valueIndex(br.cond), br.within === undefined ? -1 : intern(br.within)];
  });
  return {
    v: 2,
    s: table,
    n: nodes,
    o: g.obs.map(valueIndex),
    b: branches,
    ...(g.mode !== undefined ? { m: g.mode } : {}),
  };
}

export function decodeGraph(c: CompactGraph): DucGraph {
  if (c.v !== 1 && c.v !== 2) throw new Error(`decodeGraph: unknown format version ${String(c.v)}`);
  const str = (i: number): string => {
    const s = c.s[i];
    if (s === undefined) throw new Error(`decodeGraph: string index ${i} out of range`);
    return s;
  };
  const value = (k: number): ValueId => `v${k}` as ValueId;
  const nodes: DucNode[] = c.n.map(
    ([kind, inputs, outputs, origin, diamond, label, region, loop, closure, order, name], i) => {
      const node: {
        id: DucNode["id"];
        inputs: ValueId[];
        outputs: ValueId[];
        kind: DucNode["kind"];
        origin?: NodeOrigin;
        diamond?: DiamondLabel;
        label?: string;
        region?: string;
        loop?: DucLoop;
        closure?: DucGraph;
        order?: 1;
        name?: string;
        namedByKey?: 1;
      } = {
        id: `n${i}` as DucNode["id"],
        inputs: inputs.map(value),
        outputs: outputs.map(value),
        kind: str(kind) as DucNode["kind"],
      };
      if (origin !== null) {
        node.origin = {
          kind: str(origin[0]),
          ...(origin[1] !== -1 ? { text: str(origin[1]) } : {}),
          ...(origin[2] !== undefined ? { name: str(origin[2]) } : {}),
        };
      }
      if (label !== -1) node.label = str(label);
      if (order === 1) node.order = 1;
      if (name === -1) node.namedByKey = 1;
      else if (name !== undefined) node.name = str(name);
      if (region !== -1) node.region = str(region);
      if (closure !== null && closure !== undefined) node.closure = decodeGraph(closure);
      if (loop !== null) {
        node.loop = {
          id: str(loop[0]),
          carry: loop[1].map(value),
          invariant: loop[2].map(value),
          next: loop[3].map(value),
          ...(loop[4] !== -1 ? { cond: value(loop[4]) } : {}),
          ...(loop[5] !== -1
            ? { iterate: { element: value(loop[5]), of: iterateKind(loop[6]) } }
            : {}),
        } as DucLoop;
      }
      if (diamond !== null) {
        node.diamond = {
          reason: str(diamond[0]) as DiamondLabel["reason"],
          symbol: str(diamond[1]),
          ...(diamond[2] !== -1 ? { module: str(diamond[2]) } : {}),
        };
      }
      return node;
    },
  );
  const values: ValueId[] = [];
  for (const node of nodes) for (const out of node.outputs) values.push(out);
  const branches = c.b.map(([n, cond, within]) => ({
    id: `b${n}`,
    cond: value(cond),
    ...(within !== -1 ? { within: str(within) } : {}),
  }));
  return {
    nodes,
    values,
    obs: c.o.map(value),
    ...(branches.length > 0 ? { branches } : {}),
    ...(c.m !== undefined ? { mode: c.m } : {}),
  };
}

/** The iteration kinds, by their encoded index (#1330: `async values` is 2). */
const ITERATE_KINDS: readonly IterateKind[] = ["values", "keys", "async values"];

function iterateKind(index: unknown): IterateKind {
  const kind = ITERATE_KINDS[index as number];
  if (kind === undefined)
    throw new Error(`an iteration of kind ${String(index)} is not one this reads`);
  return kind;
}
