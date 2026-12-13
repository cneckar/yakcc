// SPDX-License-Identifier: Apache-2.0
/**
 * Specialization (#2022, DEC-SPECIALIZE-001): a stored root's graph with some parameters bound to
 * literals, reduced. The result is an ordinary graph in the current format.
 *
 * The reduction, each rule only where it is exact (refuse, do not guess):
 * 1. a pure operator on literal operands is evaluated (one that throws is left in place);
 * 2. a read of a bound object or array (`o.f`, `o[k]` with a literal `k`, `k in o`) folds to the
 *    field's value, only when the bound value never escapes: every use of it is such a read or a
 *    truthiness test;
 * 3. a bound object or array is truthy;
 * 4. a selection, or a branch, on a decided condition keeps the side taken;
 * 5. what is no longer reached is dropped: a node nothing uses that is not ordered on the heap, and
 *    so the links (free names) only the dropped paths read.
 * Loops and closures are kept as they are; calls are never evaluated.
 */
import type { DucBranch, DucGraph, DucNode, NodeId, ValueId } from "./types.js";

/** A value a parameter may be bound to: JSON's values, and `undefined`. */
export type Literal =
  | null
  | undefined
  | boolean
  | number
  | string
  | readonly Literal[]
  | { readonly [key: string]: Literal };

export class SpecializeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpecializeError";
  }
}

/** What a specialization did, for a report. */
export interface SpecializeReport {
  readonly graph: DucGraph;
  /** Operations and reads evaluated, selections decided. */
  readonly folded: number;
  /** Branches decided, keeping one side. */
  readonly branches: number;
  /** Nodes in the general graph, and in the specialized one (top level). */
  readonly nodesBefore: number;
  readonly nodesAfter: number;
}

const isPlainLiteral = (v: unknown, depth = 0): v is Literal => {
  if (depth > 32) return false;
  if (v === null || v === undefined || typeof v === "boolean" || typeof v === "string") return true;
  if (typeof v === "number") return Number.isFinite(v);
  if (Array.isArray(v)) return v.every((x) => isPlainLiteral(x, depth + 1));
  if (typeof v === "object") {
    if (Object.getPrototypeOf(v) !== Object.prototype) return false;
    return Object.values(v as object).every((x) => isPlainLiteral(x, depth + 1));
  }
  return false;
};

/** A literal-source label for a primitive, as the lifter writes it; undefined when it has none. */
function literalLabel(v: unknown): string | undefined {
  if (v === undefined) return "undefined";
  if (v === null) return "null";
  if (typeof v === "boolean") return String(v);
  if (typeof v === "string") return JSON.stringify(v);
  if (typeof v === "number" && Number.isFinite(v) && v >= 0 && !Object.is(v, -0)) return String(v);
  return undefined;
}

/** The value a literal-source label stands for, when it is a primitive this module reads. */
function labelValue(label: string | undefined): { ok: true; value: unknown } | { ok: false } {
  if (label === undefined) return { ok: false };
  if (label === "undefined") return { ok: true, value: undefined };
  try {
    const v = JSON.parse(label) as unknown;
    if (v === null || typeof v === "boolean" || typeof v === "string" || typeof v === "number")
      return { ok: true, value: v };
  } catch {
    // not JSON
  }
  return { ok: false };
}

/** The ECMAScript operators evaluated on literal operands, by label. */
const PURE: Readonly<Record<string, (...a: unknown[]) => unknown>> = {
  "js.add": (a, b) => (a as number) + (b as number),
  "js.sub": (a, b) => (a as number) - (b as number),
  "js.mul": (a, b) => (a as number) * (b as number),
  "js.div": (a, b) => (a as number) / (b as number),
  "js.mod": (a, b) => (a as number) % (b as number),
  "js.neg": (a) => -(a as number),
  "js.plus": (a) => +(a as number),
  "js.not": (a) => !a,
  "js.strict_eq": (a, b) => a === b,
  "js.strict_ne": (a, b) => a !== b,
  // biome-ignore lint/suspicious/noDoubleEquals: folds JavaScript's loose equality exactly
  "js.eq": (a, b) => a == b,
  // biome-ignore lint/suspicious/noDoubleEquals: folds JavaScript's loose inequality exactly
  "js.ne": (a, b) => a != b,
  "js.lt": (a, b) => (a as number) < (b as number),
  "js.le": (a, b) => (a as number) <= (b as number),
  "js.gt": (a, b) => (a as number) > (b as number),
  "js.ge": (a, b) => (a as number) >= (b as number),
  "js.typeof": (a) => typeof a,
  "js.bitand": (a, b) => (a as number) & (b as number),
  "js.bitor": (a, b) => (a as number) | (b as number),
  "js.bitxor": (a, b) => (a as number) ^ (b as number),
  "js.bitnot": (a) => ~(a as number),
  "js.shl": (a, b) => (a as number) << (b as number),
  "js.shr": (a, b) => (a as number) >> (b as number),
  "js.ushr": (a, b) => (a as number) >>> (b as number),
};
/** Short-circuit operators: the result is one operand. */
const SHORT = new Set(["js.or", "js.and", "js.nullish"]);

const isObjectLike = (v: unknown): v is object => typeof v === "object" && v !== null;

/** A read of a named property: `.f` (not a write, `.f=`). */
const readName = (label: string | undefined): string | undefined => {
  if (label === undefined || label.endsWith("=")) return undefined;
  // `o?.f` reads as `o.f` of an object, which a bound object is.
  if (label.startsWith("?.") && label.length > 2) return label.slice(2);
  return label.startsWith(".") && label.length > 1 ? label.slice(1) : undefined;
};

/**
 * The nodes in an order where each comes after the producers of its inputs: a graph's node list
 * need not be (a literal may be listed after its use). A cycle (none in a well-formed graph) keeps
 * the rest in their listed order.
 */
function topological(nodes: readonly DucNode[]): DucNode[] {
  const producer = new Map<ValueId, DucNode>();
  for (const n of nodes) for (const v of n.outputs) producer.set(v as ValueId, n);
  const done = new Set<DucNode>();
  const order: DucNode[] = [];
  const visiting = new Set<DucNode>();
  const visit = (n: DucNode): void => {
    if (done.has(n) || visiting.has(n)) return;
    visiting.add(n);
    for (const v of n.inputs) {
      const p = producer.get(v as ValueId);
      if (p !== undefined) visit(p);
    }
    visiting.delete(n);
    done.add(n);
    order.push(n);
  };
  for (const n of nodes) visit(n);
  return order;
}

export function specialize(
  general: DucGraph,
  bindings: ReadonlyMap<number, Literal> | Readonly<Record<number, Literal>>,
): SpecializeReport {
  const bound = new Map<number, Literal>(
    bindings instanceof Map
      ? [...bindings]
      : Object.entries(bindings).map(([k, v]) => [Number(k), v as Literal]),
  );
  for (const [i, v] of bound) {
    if (!Number.isInteger(i) || i < 0) throw new SpecializeError(`parameter ${i} is not an index`);
    if (!isPlainLiteral(v))
      throw new SpecializeError(
        `parameter ${i}: only literals are bound (JSON values and undefined)`,
      );
  }
  const params = general.nodes.filter((n) => n.kind === "param-source");
  for (const [i] of bound) {
    const p = params.find((n) => Number.parseInt(n.label ?? "", 10) === i);
    if (p === undefined) throw new SpecializeError(`the root has no parameter ${i}`);
    if (p.label?.endsWith("...") === true)
      throw new SpecializeError(`parameter ${i} is a rest parameter: not bound`);
  }

  // Fresh ids past the graph's own.
  let nextValue =
    1 + Math.max(0, ...general.values.map((v) => Number(/^v(\d+)$/.exec(v)?.[1] ?? 0)));
  let nextNode =
    1 + Math.max(0, ...general.nodes.map((n) => Number(/^n(\d+)$/.exec(n.id)?.[1] ?? 0)));
  const freshValue = (): ValueId => `v${nextValue++}` as ValueId;
  const freshNode = (): NodeId => `n${nextNode++}` as NodeId;

  // The bound objects never escape, or their reads are not folded: found by trying, and trying
  // again with each object that escaped left unknown, until none does.
  let unknownObjects = new Set<number>();
  for (let round = 0; round < 8; round++) {
    const attempt = reduce(general, bound, unknownObjects, freshValue, freshNode);
    if (attempt.escaped.size === 0)
      return {
        graph: attempt.graph,
        folded: attempt.folded,
        branches: attempt.branches,
        nodesBefore: general.nodes.length,
        nodesAfter: attempt.graph.nodes.length,
      };
    unknownObjects = new Set([...unknownObjects, ...attempt.escaped]);
  }
  throw new SpecializeError("the bound objects' uses did not settle");
}

interface Attempt {
  graph: DucGraph;
  folded: number;
  branches: number;
  /** Parameters whose bound object a kept node still uses in a way that is not a read. */
  escaped: Set<number>;
}

function reduce(
  g: DucGraph,
  bound: ReadonlyMap<number, Literal>,
  unknownObjects: ReadonlySet<number>,
  freshValue: () => ValueId,
  freshNode: () => NodeId,
): Attempt {
  const out: DucNode[] = [];
  /** What a value is known to be: a primitive, or a bound object (by the parameter it binds). */
  const known = new Map<ValueId, { value: unknown; param?: number }>();
  /** A value replaced by another (a decided selection, a folded read's token). */
  const alias = new Map<ValueId, ValueId>();
  const tokenAlias = new Map<ValueId, ValueId>();
  const resolve = (v: ValueId): ValueId => {
    let x = v;
    for (let i = 0; i < 64 && alias.has(x); i++) x = alias.get(x) as ValueId;
    return x;
  };
  const resolveToken = (v: ValueId): ValueId => {
    let x = v;
    for (let i = 0; i < 64 && (tokenAlias.has(x) || alias.has(x)); i++)
      x = (tokenAlias.get(x) ?? alias.get(x)) as ValueId;
    return x;
  };
  let folded = 0;

  // Branches decided: the side taken ("t" or "e"), by branch id.
  const taken = new Map<string, "t" | "e">();
  const branchOf = new Map((g.branches ?? []).map((b) => [b.id, b] as const));
  /** A node's region after the decided branches it lies in are inlined; null when on a dropped side. */
  const regionAfter = (region: string | undefined): string | undefined | null => {
    if (region === undefined) return undefined;
    const kept: string[] = [];
    for (const part of region.split("/")) {
      const m = /^(.+)\.([te])$/.exec(part);
      const side = m !== null ? taken.get(m[1] as string) : undefined;
      if (m !== null && side !== undefined) {
        if (side !== m[2]) return null;
        continue;
      }
      kept.push(part);
    }
    return kept.length > 0 ? kept.join("/") : undefined;
  };

  /** Makes a literal-source (or a construction of literals) for a value, in a region. */
  const materialize = (v: unknown, region: string | undefined): ValueId => {
    const label = literalLabel(v);
    const at = region !== undefined ? { region } : {};
    if (label !== undefined) {
      const value = freshValue();
      out.push({
        id: freshNode(),
        kind: "literal-source",
        inputs: [],
        outputs: [value],
        label,
        ...at,
      });
      known.set(value, { value: v });
      return value;
    }
    if (typeof v === "number") {
      // A negative number, as the lifter writes one: the negation of its magnitude.
      const magnitude = materialize(-v, region);
      const value = freshValue();
      out.push({
        id: freshNode(),
        kind: "op",
        inputs: [magnitude],
        outputs: [value],
        label: "js.neg",
        ...at,
      });
      known.set(value, { value: v });
      return value;
    }
    if (Array.isArray(v)) {
      const items = v.map((x) => materialize(x, region));
      const value = freshValue();
      out.push({
        id: freshNode(),
        kind: "op",
        inputs: items,
        outputs: [value],
        label: "ArrayLiteral",
        ...at,
      });
      return value;
    }
    const keys = Object.keys(v as object);
    const fields = keys.map((k) => materialize((v as Record<string, unknown>)[k], region));
    const value = freshValue();
    out.push({
      id: freshNode(),
      kind: "op",
      inputs: fields,
      outputs: [value],
      label: `object:${JSON.stringify(keys)}`,
      ...at,
    });
    return value;
  };

  /** The known value of an input, after aliases. */
  const knownValue = (v: ValueId): { value: unknown; param?: number } | undefined =>
    known.get(resolve(v));

  for (const n of topological(g.nodes)) {
    const region = regionAfter(n.region);
    if (region === null) continue; // on a side not taken
    const at = region !== undefined ? { region } : {};
    // Parameters: a bound one is its literal; the others keep their place, renumbered below.
    if (n.kind === "param-source") {
      const index = Number.parseInt(n.label ?? "", 10);
      if (bound.has(index)) {
        const v = bound.get(index);
        const value = materialize(v, region);
        alias.set(n.outputs[0] as ValueId, value);
        if (isObjectLike(v) && !unknownObjects.has(index))
          known.set(value, { value: v, param: index });
        else if (!isObjectLike(v)) known.set(value, { value: v });
        continue;
      }
      out.push({ ...n, ...at });
      continue;
    }
    if (n.kind === "literal-source") {
      const lv = labelValue(n.label);
      if (lv.ok) known.set(n.outputs[0] as ValueId, { value: lv.value });
      out.push({ ...n, ...at });
      continue;
    }
    const ordered = n.order === 1;
    const valueInputs = ordered ? n.inputs.slice(0, -1) : n.inputs;
    const tokenIn = ordered ? (n.inputs[n.inputs.length - 1] as ValueId) : undefined;
    const fold = (value: unknown): boolean => {
      // A primitive result is a literal; a bound object passes through as itself.
      const result = n.outputs[0] as ValueId;
      if (isObjectLike(value)) return false;
      if (
        literalLabel(value) === undefined &&
        !(typeof value === "number" && Number.isFinite(value))
      )
        return false;
      alias.set(result, materialize(value, region));
      if (tokenIn !== undefined) tokenAlias.set(result, tokenIn);
      folded++;
      return true;
    };
    if (n.kind === "op" && n.outputs.length === 1) {
      const label = n.label ?? "";
      const vals = valueInputs.map((v) => knownValue(v as ValueId));
      // 1. Pure operators on primitives.
      const pure = PURE[label];
      if (pure !== undefined && vals.every((x) => x !== undefined && !isObjectLike(x.value))) {
        let result: unknown;
        let threw = false;
        try {
          result = pure(...vals.map((x) => x?.value));
        } catch {
          threw = true;
        }
        if (!threw && fold(result)) continue;
      }
      // 3. Truthiness, and short-circuits whose first operand decides them.
      if (SHORT.has(label) && vals[0] !== undefined) {
        const a = vals[0].value;
        const takeFirst =
          label === "js.or" ? Boolean(a) : label === "js.and" ? !a : a !== null && a !== undefined;
        alias.set(
          n.outputs[0] as ValueId,
          resolve((takeFirst ? valueInputs[0] : valueInputs[1]) as ValueId),
        );
        if (tokenIn !== undefined) tokenAlias.set(n.outputs[0] as ValueId, tokenIn);
        folded++;
        continue;
      }
      if (label === "js.not" && vals[0] !== undefined && isObjectLike(vals[0].value)) {
        if (fold(false)) continue;
      }
      // 2. Reads of a bound object.
      const field = readName(label);
      if (field !== undefined && vals[0]?.param !== undefined && isObjectLike(vals[0].value)) {
        const v = (vals[0].value as Record<string, unknown>)[field];
        const own = Object.hasOwn(vals[0].value, field);
        if (own && isObjectLike(v)) {
          // A nested bound object: the read is that object, still bound.
          const value = materialize(v, region);
          known.set(value, { value: v, param: vals[0].param });
          alias.set(n.outputs[0] as ValueId, value);
          if (tokenIn !== undefined) tokenAlias.set(n.outputs[0] as ValueId, tokenIn);
          folded++;
          continue;
        }
        if (fold(own ? v : undefined)) continue;
      }
      if (
        label === "ElementAccess" &&
        vals[0]?.param !== undefined &&
        isObjectLike(vals[0].value) &&
        vals[1] !== undefined &&
        (typeof vals[1].value === "string" || typeof vals[1].value === "number")
      ) {
        const key = String(vals[1].value);
        const obj = vals[0].value as Record<string, unknown>;
        const own = Object.hasOwn(obj, key);
        if (!(own && isObjectLike(obj[key])) && fold(own ? obj[key] : undefined)) continue;
      }
      if (
        label === "js.in" &&
        vals[1]?.param !== undefined &&
        isObjectLike(vals[1].value) &&
        vals[0] !== undefined &&
        (typeof vals[0].value === "string" || typeof vals[0].value === "number")
      ) {
        if (fold(Object.hasOwn(vals[1].value, String(vals[0].value)))) continue;
      }
    }
    // 4. A selection on a decided condition.
    if (n.kind === "sel" && n.inputs.length === 3) {
      const c = knownValue(n.inputs[0] as ValueId);
      if (c !== undefined) {
        const pick = c.value ? n.inputs[1] : n.inputs[2];
        if (n.label === "heap")
          tokenAlias.set(n.outputs[0] as ValueId, resolveToken(pick as ValueId));
        else alias.set(n.outputs[0] as ValueId, resolve(pick as ValueId));
        folded++;
        continue;
      }
    }
    out.push({ ...n, ...at });
  }

  // Branches: a decided condition keeps one side; the nodes were walked in order, so a branch's
  // condition is known before its sides are reached only if decided first: walk again with them.
  // (The loop above decides selections; branch sides are decided here and the walk repeated.)
  let decidedNew = false;
  for (const b of g.branches ?? []) {
    if (taken.has(b.id)) continue;
    const c = knownValue(b.cond);
    if (c !== undefined) {
      taken.set(b.id, c.value ? "t" : "e");
      decidedNew = true;
    }
  }
  if (decidedNew) return reduceWith(g, bound, unknownObjects, freshValue, freshNode, taken);

  return finish(g, out, alias, tokenAlias, known, bound, unknownObjects, folded, taken, branchOf);
}

/** `reduce`, with the branches already decided. */
function reduceWith(
  g: DucGraph,
  bound: ReadonlyMap<number, Literal>,
  unknownObjects: ReadonlySet<number>,
  freshValue: () => ValueId,
  freshNode: () => NodeId,
  decided: ReadonlyMap<string, "t" | "e">,
): Attempt {
  // Repeat the walk with the decisions fixed from the start: the sides not taken are skipped, so
  // what only they computed is never made, and a condition decided only now decides its branch.
  const branches = (g.branches ?? []).filter((b) => !decided.has(b.id));
  const inlined: DucGraph = {
    ...g,
    nodes: g.nodes.flatMap((n) => {
      const r = inlineRegion(n.region, decided);
      if (r === null) return [];
      const { region: _drop, ...rest } = n;
      return [{ ...rest, ...(r !== undefined ? { region: r } : {}) } as DucNode];
    }),
    branches: branches.map((b) => {
      const w = inlineRegion(b.within, decided);
      const { within: _w, ...rest } = b;
      return { ...rest, ...(w !== undefined && w !== null ? { within: w } : {}) } as DucBranch;
    }),
  };
  // Joins of a decided branch are selections on its condition: they fold in the next walk, since
  // the condition is known there.
  const again = reduce(inlined, bound, unknownObjects, freshValue, freshNode);
  return { ...again, branches: again.branches + decided.size };
}

/** A region with the decided branches inlined; null when it lies on a side not taken. */
function inlineRegion(
  region: string | undefined,
  decided: ReadonlyMap<string, "t" | "e">,
): string | undefined | null {
  if (region === undefined) return undefined;
  const kept: string[] = [];
  for (const part of region.split("/")) {
    const m = /^(.+)\.([te])$/.exec(part);
    const side = m !== null ? decided.get(m[1] as string) : undefined;
    if (m !== null && side !== undefined) {
      if (side !== m[2]) return null;
      continue;
    }
    kept.push(part);
  }
  return kept.length > 0 ? kept.join("/") : undefined;
}

function finish(
  g: DucGraph,
  out: DucNode[],
  alias: Map<ValueId, ValueId>,
  tokenAlias: Map<ValueId, ValueId>,
  known: Map<ValueId, { value: unknown; param?: number }>,
  bound: ReadonlyMap<number, Literal>,
  unknownObjects: ReadonlySet<number>,
  folded: number,
  _taken: Map<string, "t" | "e">,
  _branchOf: Map<string, DucBranch>,
): Attempt {
  const resolve = (v: ValueId): ValueId => {
    let x = v;
    for (let i = 0; i < 64 && alias.has(x); i++) x = alias.get(x) as ValueId;
    return x;
  };
  const resolveToken = (v: ValueId): ValueId => {
    let x = v;
    for (let i = 0; i < 64 && (tokenAlias.has(x) || alias.has(x)); i++)
      x = (tokenAlias.get(x) ?? alias.get(x)) as ValueId;
    return x;
  };
  // Inputs through the aliases: a token through the token aliases.
  let nodes = out.map((n) => {
    const ordered = n.order === 1;
    const heapJoin = n.kind === "sel" && n.label === "heap";
    const inputs = n.inputs.map((v, i) =>
      (ordered && i === n.inputs.length - 1) || (heapJoin && i > 0)
        ? resolveToken(v as ValueId)
        : resolve(v as ValueId),
    );
    return { ...n, inputs } as DucNode;
  });
  const obs = g.obs.map((v) => resolve(v));

  // 5. Drop what nothing reaches: a node is kept when an output is read by a kept node or observed,
  // or when it is ordered on the heap (a call, a write, a read that may run a getter), a loop, or a
  // parameter. Token edges keep nothing alive by themselves.
  const keep = (n: DucNode): boolean =>
    n.kind === "param-source" ||
    n.kind === "loop" ||
    n.order === 1 ||
    (n.kind === "op" && isEffect(n.label));
  let changed = true;
  let live = new Set<DucNode>();
  while (changed) {
    changed = false;
    const used = new Set<ValueId>(obs);
    for (const n of nodes)
      if (live.has(n) || keep(n)) for (const v of n.inputs) used.add(v as ValueId);
    for (const b of g.branches ?? []) used.add(b.cond);
    const next = new Set(
      nodes.filter((n) => keep(n) || n.outputs.some((v) => used.has(v as ValueId))),
    );
    if (next.size !== live.size) changed = true;
    live = next;
  }
  nodes = nodes.filter((n) => live.has(n));

  // Parameters keep their order, renumbered past the bound ones.
  const remaining = nodes
    .filter((n) => n.kind === "param-source")
    .sort((a, b) => Number.parseInt(a.label ?? "", 10) - Number.parseInt(b.label ?? "", 10));
  const renumber = new Map(remaining.map((n, i) => [n, i] as const));
  nodes = nodes.map((n) =>
    n.kind === "param-source"
      ? ({ ...n, label: (n.label ?? "").replace(/^\d+/, String(renumber.get(n))) } as DucNode)
      : n,
  );

  // A bound object a kept node still takes as an input, other than its own construction, escaped.
  const escaped = new Set<number>();
  const objectValues = new Map<ValueId, number>();
  for (const [v, k] of known)
    if (k.param !== undefined && isObjectLike(k.value)) objectValues.set(v, k.param);
  for (const n of nodes)
    for (const v of n.inputs) {
      const p = objectValues.get(v as ValueId);
      if (p !== undefined && !unknownObjects.has(p) && bound.has(p)) escaped.add(p);
    }
  for (const v of obs) {
    const p = objectValues.get(v);
    if (p !== undefined && !unknownObjects.has(p)) escaped.add(p);
  }

  const usedValues = new Set<ValueId>();
  for (const n of nodes) for (const v of n.outputs) usedValues.add(v as ValueId);
  const branches = g.branches ?? [];
  const { branches: _unused, ...rest } = g;
  const graph: DucGraph = {
    ...rest,
    nodes,
    obs,
    values: [...usedValues],
    ...(branches.length > 0 ? { branches } : {}),
  };
  return { graph, folded, branches: 0, escaped };
}

/** Operations with an effect even when unordered (a throw, a call, a write). */
function isEffect(label: string | undefined): boolean {
  if (label === undefined) return false;
  return (
    label === "throw" ||
    label === "CallExpression" ||
    label === "NewExpression" ||
    label.endsWith("=") ||
    label === "delete" ||
    label.startsWith("await") ||
    label.startsWith("yield")
  );
}

/** The arguments the general root is called with: the specialized root's, the bound ones put back. */
export function withBindings(
  args: readonly unknown[],
  bindings: ReadonlyMap<number, Literal> | Readonly<Record<number, Literal>>,
): unknown[] {
  const bound = new Map<number, Literal>(
    bindings instanceof Map
      ? [...bindings]
      : Object.entries(bindings).map(([k, v]) => [Number(k), v as Literal]),
  );
  const full: unknown[] = [];
  let next = 0;
  const width = args.length + bound.size;
  for (let i = 0; i < width; i++) {
    if (bound.has(i)) full.push(structuredClone(bound.get(i)));
    else full.push(args[next++]);
  }
  return full;
}

/** One input on which the two differ, or none. */
export type Differential =
  | { readonly agree: true; readonly ran: number }
  | {
      readonly agree: false;
      readonly input: readonly unknown[];
      readonly general: string;
      readonly specialized: string;
    };

/**
 * Runs the general root (with the bound arguments put back) and the specialized one on the same
 * inputs, and compares what each returns or throws (#2022, DEC-SPECIALIZE-001). `general` and
 * `specialized` are the two as callable functions, however the caller made them (emitted and
 * loaded with their closure, or in a test, from emitted TypeScript).
 */
export function differential(
  general: (...a: unknown[]) => unknown,
  specialized: (...a: unknown[]) => unknown,
  bindings: ReadonlyMap<number, Literal> | Readonly<Record<number, Literal>>,
  inputs: readonly (readonly unknown[])[],
): Differential {
  const outcome = (f: () => unknown): string => {
    try {
      const v = f();
      return `ok ${JSON.stringify(v) ?? String(v)}`;
    } catch (e) {
      return `throw ${e instanceof Error ? e.name : typeof e}`;
    }
  };
  for (const input of inputs) {
    const a = outcome(() => general(...withBindings(input, bindings)));
    const b = outcome(() => specialized(...input));
    if (a !== b) return { agree: false, input, general: a, specialized: b };
  }
  return { agree: true, ran: inputs.length };
}
