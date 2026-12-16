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
 *    so the links (free names) only the dropped paths read;
 * 9. a closure that captures a bound object (or a folded primitive) has it bound in its own graph,
 *    reduced there by these rules, and no longer captures it; an object it writes or passes on stays
 *    a capture, since the closure shares the one object across its calls;
 * 10. a bound object that escapes at one use only (a call it is passed to, a value stored, the
 *    return) is made once from its literal, and that use and every use not ordered before it take
 *    the object made; the uses before it fold, since nothing could have changed it yet. A closure
 *    made before that use folds its captured object only when its every use is a call before it;
 * 11. a method of Array.prototype that only reads its receiver (`indexOf`, `includes`, ..), read
 *    from a bound array and called at once, is called on a copy: no use of the bound array.
 * 7. (built-ins) a method of String.prototype, or a reader of Array.prototype, on a literal string
 *    or an array of literals with literal arguments is evaluated, on a copy;
 * 7. (linked atoms) a call of a free name's member chain on literal arguments is folded to what the
 *    caller's evaluator gives (`evaluateCall`, which has established the callee); an argument it
 *    changed, or that its result is, must have no other use and not be a module constant; an
 *    object result is bound like a parameter, so the rules that read bound objects read it;
 * 8. (the reducer's half) a free name given as a module constant reads as its literal where the
 *    root reads it by member, in the root and its closures; one the root lets escape is not read
 *    through anywhere, and never takes a last use, since the module shares it.
 * A read of a member the bound value inherits (`a.indexOf`, `o.toString`) is not folded; an
 * absent one reads undefined. Loops are kept as they are; calls to other atoms are not evaluated.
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
/**
 * Methods of `Array.prototype` that read their receiver's elements and return a primitive, keeping
 * no reference to it and calling no code of it (the elements of a bound array are literals).
 */
const ARRAY_READERS = new Set(["indexOf", "lastIndexOf", "includes", "join"]);
/**
 * Methods of `String.prototype` that, on a string and primitive arguments, run no user code and
 * depend on nothing but their operands (no locale): evaluated on literal operands (rule 7).
 */
const STRING_PURE = new Set([
  "at",
  "charAt",
  "charCodeAt",
  "codePointAt",
  "concat",
  "endsWith",
  "includes",
  "indexOf",
  "lastIndexOf",
  "normalize",
  "padEnd",
  "padStart",
  "repeat",
  "replace",
  "replaceAll",
  "slice",
  "startsWith",
  "substr",
  "substring",
  "toLowerCase",
  "toUpperCase",
  "trim",
  "trimEnd",
  "trimStart",
]);
/** Longest string a fold makes: past it, the call stays. */
const MAX_FOLDED_STRING = 65_536;

/**
 * A built-in method on a literal receiver and primitive arguments (rule 7, built-ins), run on a
 * copy; undefined when it throws or would make a string too long to fold.
 */
function callBuiltin(
  recv: unknown,
  method: string,
  args: readonly unknown[],
): { value: unknown } | undefined {
  if (
    (method === "repeat" || method === "padStart" || method === "padEnd") &&
    !(typeof args[0] === "number" && args[0] <= MAX_FOLDED_STRING)
  )
    return undefined;
  try {
    const proto = (typeof recv === "string"
      ? String.prototype
      : Array.prototype) as unknown as Record<string, (...a: unknown[]) => unknown>;
    const value = (proto[method] as (...a: unknown[]) => unknown).apply(
      typeof recv === "string" ? recv : structuredClone(recv),
      [...args],
    );
    if (typeof value === "string" && value.length > MAX_FOLDED_STRING) return undefined;
    return { value };
  } catch {
    return undefined;
  }
}
/** The first index a folded call's object result is bound under (rule 7), past any parameter's. */
const RESULT_BASE = 1_000_000;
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

/** What else the reduction may know (DEC-SPECIALIZE-001, amendment 1). */
export interface SpecializeOptions {
  /**
   * Rule 8: free names that are module constants, by name, with their literal value. The caller
   * establishes that each is a module binding no statement writes, holding a literal no code
   * changes. An object constant folds only where it never escapes the root: the module shares it.
   */
  readonly constants?: ReadonlyMap<string, Literal> | Readonly<Record<string, Literal>>;
  /**
   * Rule 7, linked atoms: a call of a free name's member chain (`(0, _merge.default)(o, d)`) on
   * literal arguments, evaluated by the caller where it has established the callee (DEC-SPECIALIZE-001):
   * the result, each argument as the call left it, and the argument the result is, if it is one.
   * Undefined leaves the call in place.
   */
  readonly evaluateCall?: CallEvaluator;
}

/** A call the reduction asks to have evaluated (rule 7): its callee and literal arguments. */
export interface EvaluatedCall {
  readonly symbol: string;
  readonly path: readonly string[];
  /**
   * A method call (`a.b.f(x)`): the function is called with the value `path` reads up to its last
   * member as `this`. Through a comma (`(0, a.b.f)(x)`), `this` is undefined.
   */
  readonly method: boolean;
  readonly args: readonly Literal[];
}

/** What an evaluated call gave. */
export interface CallResult {
  readonly value: Literal;
  /** Each argument after the call: a callee may write the objects it is given. */
  readonly argsAfter: readonly Literal[];
  /** The argument position whose object the result is, when it is one of them. */
  readonly resultIs?: number;
  /**
   * Every member the callee's chain reads is a data property (no getter runs): the reads go with
   * the call. Otherwise they stay, as reads.
   */
  readonly calleeReadsData?: boolean;
}

export type CallEvaluator = (call: EvaluatedCall) => CallResult | undefined;

export function specialize(
  general: DucGraph,
  bindings: ReadonlyMap<number, Literal> | Readonly<Record<number, Literal>>,
  options: SpecializeOptions = {},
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
  // Module constants are bound under indexes below 0, one per name.
  const constants = new Map<string, number>();
  const given = options.constants ?? {};
  for (const [name, v] of given instanceof Map ? [...given] : Object.entries(given)) {
    if (!isPlainLiteral(v))
      throw new SpecializeError(
        `constant ${name}: only literals are bound (JSON values and undefined)`,
      );
    const index = -1 - constants.size;
    constants.set(name, index);
    bound.set(index, v as Literal);
  }

  // Rule 10 makes an object for a last use: kept only where the result is smaller for it.
  let run: Attempt = settle(general, bound, true, constants, options.evaluateCall);
  if ((run as ReturnType<typeof settle>).lastUse.size > 0) {
    const plain = settle(general, bound, false, constants, options.evaluateCall);
    if (plain.graph.nodes.length <= run.graph.nodes.length) run = plain;
  }
  return {
    graph: run.graph,
    folded: run.folded,
    branches: run.branches,
    nodesBefore: general.nodes.length,
    nodesAfter: run.graph.nodes.length,
  };
}

/** What `reduce` needs besides the graph: the bindings, what is known of their uses, fresh ids. */
interface Context {
  readonly bound: ReadonlyMap<number, Literal>;
  /** Parameters whose bound object escapes in a way no rule handles: bound, never read through. */
  readonly unknownObjects: ReadonlySet<number>;
  /**
   * Parameters whose bound object escapes at one use only (rule 10), by that use: a node id, or
   * `obs` when it is returned. Its reads before that use fold; that use, and every one not before
   * it, take one object made from the literal.
   */
  readonly lastUse: ReadonlyMap<number, string>;
  /** Module constants (rule 8): a free name's index in `bound`, below 0. */
  readonly constants: ReadonlyMap<string, number>;
  /**
   * Rule 7's evaluated calls: the evaluator, and each folded call's object result bound under an
   * index of its own (from RESULT_BASE, by the call's node), added to `bound`.
   */
  readonly calls?: {
    readonly evaluate: CallEvaluator;
    readonly index: Map<string, number>;
    readonly bound: Map<number, Literal>;
  };
  readonly freshValue: () => ValueId;
  readonly freshNode: () => NodeId;
}

/**
 * The reduction, tried until the bound objects' uses settle: an object that escaped at one use is
 * tried with that use as its last (rule 10, when `lastUses`), and one that escaped otherwise is
 * left unknown. Returns the parameters left unknown or given a last use with the result.
 */
function settle(
  general: DucGraph,
  given: ReadonlyMap<number, Literal>,
  lastUses: boolean,
  constants: ReadonlyMap<string, number>,
  evaluate?: CallEvaluator,
): Attempt & { unknownObjects: ReadonlySet<number>; lastUse: ReadonlyMap<number, string> } {
  // Fresh ids past the graph's own.
  let nextValue =
    1 + Math.max(0, ...general.values.map((v) => Number(/^v(\d+)$/.exec(v)?.[1] ?? 0)));
  let nextNode =
    1 + Math.max(0, ...general.nodes.map((n) => Number(/^n(\d+)$/.exec(n.id)?.[1] ?? 0)));
  const freshValue = (): ValueId => `v${nextValue++}` as ValueId;
  const freshNode = (): NodeId => `n${nextNode++}` as NodeId;

  const unknownObjects = new Set<number>();
  const lastUse = new Map<number, string>();
  // Rule 7's object results join the bound values as the walk folds their calls.
  const bound = new Map(given);
  const calls =
    evaluate !== undefined ? { evaluate, index: new Map<string, number>(), bound } : undefined;
  // Each bound value moves at most twice (to a last use, then to unknown).
  for (let round = 0; round <= 2 * bound.size + 3; round++) {
    const attempt = reduce(general, {
      bound,
      unknownObjects,
      lastUse,
      constants,
      ...(calls !== undefined ? { calls } : {}),
      freshValue,
      freshNode,
    });
    if (attempt.escaped.size === 0 && attempt.conflicts.size === 0)
      return { ...attempt, unknownObjects, lastUse };
    for (const p of attempt.conflicts) {
      unknownObjects.add(p);
      lastUse.delete(p);
    }
    for (const [p, uses] of attempt.escaped) {
      if (unknownObjects.has(p)) continue;
      // A module constant is shared by every call: it never takes a last use.
      if (lastUses && p >= 0 && !lastUse.has(p) && uses.length === 1)
        lastUse.set(p, uses[0] as string);
      else {
        unknownObjects.add(p);
        lastUse.delete(p);
      }
    }
  }
  throw new SpecializeError("the bound objects' uses did not settle");
}

interface Attempt {
  graph: DucGraph;
  folded: number;
  branches: number;
  /**
   * Parameters whose bound object a kept node still uses in a way that is not a read, with those
   * uses: node ids, and `obs` when the graph returns it.
   */
  escaped: Map<number, string[]>;
  /** Parameters given a last use whose nested object a use at or after it takes (rule 10 refused). */
  conflicts: Set<number>;
}

/** The ids of the nodes a node depends on, through its inputs (heap tokens included). */
function ancestorsOf(nodes: readonly DucNode[], id: string): Set<string> {
  const producer = new Map<ValueId, DucNode>();
  for (const n of nodes) for (const v of n.outputs) producer.set(v as ValueId, n);
  const seen = new Set<string>();
  const start = nodes.find((n) => n.id === id);
  const stack = start !== undefined ? [...start.inputs] : [];
  while (stack.length > 0) {
    const p = producer.get(stack.pop() as ValueId);
    if (p === undefined || seen.has(p.id)) continue;
    seen.add(p.id);
    stack.push(...p.inputs);
  }
  return seen;
}

function reduce(g: DucGraph, ctx: Context): Attempt {
  const { bound, unknownObjects, lastUse, constants, freshValue, freshNode } = ctx;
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
  let innerBranches = 0;
  /**
   * A folded call's method read, dropped when that call was its one use: its token goes on to what
   * it was ordered after.
   */
  const dropCallee = (callee: ValueId): void => {
    const calls = g.nodes.filter((m) => m.inputs[0] === callee).length;
    if (calls !== 1 || !onlyCalled(callee)) return;
    const at = out.findIndex((m) => m.outputs[0] === callee);
    if (at < 0) return;
    const read = out[at] as DucNode;
    // A read that begins the heap's order has no token to hand on: it stays, as the first.
    if (read.order !== 1) return;
    tokenAlias.set(callee, read.inputs[read.inputs.length - 1] as ValueId);
    out.splice(at, 1);
  };
  /** The free name and member chain a callee value reads (through commas), from the graph. */
  const producerInG = new Map<ValueId, DucNode>();
  for (const m of g.nodes) for (const v of m.outputs) producerInG.set(v as ValueId, m);
  const calleeChain = (
    v: ValueId,
  ): { symbol: string; path: string[]; method: boolean } | undefined => {
    const path: string[] = [];
    let method: boolean | undefined;
    let x: ValueId | undefined = v;
    for (let d = 0; x !== undefined && d < 16; d++) {
      const p = producerInG.get(x);
      if (p === undefined) return undefined;
      if (p.kind === "diamond-source" && p.diamond !== undefined)
        return p.diamond.symbol === "arguments" || p.diamond.symbol === "require"
          ? undefined
          : { symbol: p.diamond.symbol, path: path.reverse(), method: method ?? false };
      const read = p.kind === "op" ? readName(p.label) : undefined;
      if (read !== undefined && !(p.label ?? "").startsWith("?.")) {
        method ??= true;
        path.push(read);
        x = p.inputs[0] as ValueId;
      } else if (p.kind === "op" && p.label === "," && p.order !== 1 && method === undefined) {
        method = false;
        x = p.inputs[p.inputs.length - 1] as ValueId;
      } else return undefined;
    }
    return undefined;
  };
  /**
   * A folded call's callee chain (its member reads and commas): a read the chain or the call alone
   * used is dropped, its token handed on to what it was ordered after; one that begins the heap's
   * order stays, as the first.
   */
  const dropChain = (callee: ValueId, callId: string): void => {
    const chain = new Set<string>([callId]);
    const reads: DucNode[] = [];
    for (let x: ValueId | undefined = callee, d = 0; x !== undefined && d < 16; d++) {
      const p = producerInG.get(x);
      if (p === undefined || p.kind !== "op") break;
      chain.add(p.id);
      if (p.label === ",") x = p.inputs[p.inputs.length - 1] as ValueId;
      else if (readName(p.label) !== undefined) {
        reads.push(p);
        x = p.inputs[0] as ValueId;
      } else break;
    }
    for (const read of reads) {
      if (read.order !== 1) continue;
      const v = read.outputs[0] as ValueId;
      const usedElsewhere =
        g.obs.includes(v) || g.nodes.some((m) => !chain.has(m.id) && m.inputs.includes(v));
      if (usedElsewhere) continue;
      const at = out.findIndex((m) => m.id === read.id);
      if (at < 0) continue;
      tokenAlias.set(v, read.inputs[read.inputs.length - 1] as ValueId);
      out.splice(at, 1);
    }
  };
  /**
   * Rule 7, linked atoms: a call the caller evaluates. Every argument must be a literal the walk
   * knows; an argument the call changed must have no other use, and must not be a module constant
   * (the module shares it); so must one the result is. An object result is bound under an index of
   * its own, so the rules that read bound objects read it.
   */
  const evaluateCall = (
    n: DucNode,
    valueInputs: readonly ValueId[],
    tokenIn: ValueId | undefined,
    region: string | undefined,
  ): boolean => {
    const calls = ctx.calls;
    if (calls === undefined) return false;
    const chain = calleeChain(valueInputs[0] as ValueId);
    if (chain === undefined) return false;
    const argIds = valueInputs.slice(1);
    const argKnown = argIds.map((v) => knownValue(v));
    const args: Literal[] = [];
    for (const k of argKnown) {
      if (k === undefined) return false;
      if (isObjectLike(k.value) && (k.param === undefined || unknownObjects.has(k.param)))
        return false;
      args.push(k.value as Literal);
    }
    let r: CallResult | undefined;
    try {
      r = calls.evaluate({
        symbol: chain.symbol,
        path: chain.path,
        method: chain.method,
        args: structuredClone(args),
      });
    } catch {
      return false;
    }
    if (r === undefined || !isPlainLiteral(r.value) || r.argsAfter.length !== args.length)
      return false;
    const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
    for (let i = 0; i < args.length; i++) {
      const k = argKnown[i] as { value: unknown; param?: number };
      const changed = !same(args[i], r.argsAfter[i]);
      if (!changed && r.resultIs !== i) continue;
      // A module constant changed, or handed back, would be the module's object: left in place.
      if (k.param !== undefined && k.param < 0) return false;
      // Changed or handed back: the argument's object is the call's from here, so it has no other
      // use, and it is a whole bound object (a nested one's parent would still be read).
      if (k.param !== undefined && k.value !== bound.get(k.param)) return false;
      if (!onlyUsedBy(argIds[i] as ValueId, n.id)) return false;
    }
    if (r.calleeReadsData === true) dropChain(valueInputs[0] as ValueId, n.id);
    const result = n.outputs[0] as ValueId;
    if (!isObjectLike(r.value)) {
      if (
        literalLabel(r.value) === undefined &&
        !(typeof r.value === "number" && Number.isFinite(r.value))
      )
        return false;
      alias.set(result, materialize(r.value, region));
      if (tokenIn !== undefined) tokenAlias.set(result, tokenIn);
      folded++;
      return true;
    }
    let index = calls.index.get(n.id);
    if (index === undefined) {
      index = RESULT_BASE + calls.index.size;
      calls.index.set(n.id, index);
    }
    calls.bound.set(index, r.value);
    const value = materialize(r.value, region);
    if (!unknownObjects.has(index)) known.set(value, { value: r.value, param: index });
    if (lastUse.has(index)) lateObject.set(index, materialize(r.value, undefined));
    alias.set(result, value);
    if (tokenIn !== undefined) tokenAlias.set(result, tokenIn);
    folded++;
    return true;
  };
  /** Reads of a built-in method on a literal receiver, by the value read: rule 7's callees. */
  const methodRead = new Map<ValueId, { recv: unknown; method: string }>();
  /** Whether a value is used by one node only, the one given. */
  const onlyUsedBy = (v: ValueId, id: string): boolean =>
    !g.obs.includes(v) && g.nodes.every((m) => m.id === id || !m.inputs.includes(v));
  /** A value whose every use is as the callee of a call, or as a heap token. */
  const onlyCalled = (f: ValueId): boolean => {
    if (g.obs.includes(f)) return false;
    for (const m of g.nodes)
      for (let i = 0; i < m.inputs.length; i++) {
        if (m.inputs[i] !== f) continue;
        const callee = i === 0 && (m.label === "CallExpression" || m.label === "CallExpression?.");
        const token = m.order === 1 && i === m.inputs.length - 1;
        if (!callee && !token) return false;
      }
    return true;
  };
  /**
   * A closure made before a bound object's last use runs its reads only when it is called: so its
   * captured object folds only when its every use is a call of it, before that last use.
   */
  const calledBefore = (closure: DucNode, p: number): boolean => {
    if (!lastUse.has(p)) return true;
    const f = closure.outputs[0] as ValueId;
    if (g.obs.includes(f)) return false;
    for (const m of g.nodes) {
      if (!m.inputs.includes(f)) continue;
      const call = m.label === "CallExpression" || m.label === "CallExpression?.";
      if (!call || m.inputs.indexOf(f, 1) !== -1 || m.inputs[0] !== f) return false;
      if (m.id === lastUse.get(p) || !isBefore(p, m.id)) return false;
    }
    return true;
  };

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

  // 10. A bound object with a last use: the nodes before it (all, when it is returned), and the one
  // object made from its literal that the last use and every use not before it take.
  const before = new Map<number, ReadonlySet<string> | "all">();
  for (const [p, use] of lastUse) before.set(p, use === "obs" ? "all" : ancestorsOf(g.nodes, use));
  const isBefore = (p: number, id: string): boolean => {
    const b = before.get(p);
    return b === undefined || b === "all" || b.has(id);
  };
  const lateObject = new Map<number, ValueId>();
  const conflicts = new Set<number>();
  /** A node's inputs, a bound object's replaced by its late object where the node is not before its last use. */
  const lateInputs = (n: DucNode): readonly ValueId[] => {
    if (lastUse.size === 0) return n.inputs;
    return n.inputs.map((v) => {
      const k = knownValue(v);
      if (k?.param === undefined || !isObjectLike(k.value)) return v;
      const use = lastUse.get(k.param);
      if (use === undefined || (use !== n.id && isBefore(k.param, n.id))) return v;
      const late = lateObject.get(k.param);
      if (k.value !== bound.get(k.param) || late === undefined) {
        // A nested object read before the last use is a copy, not the object's own field.
        conflicts.add(k.param);
        return v;
      }
      return late;
    });
  };
  const originalValues = new Set<ValueId>(g.values);

  for (const n0 of topological(g.nodes)) {
    const region = regionAfter(n0.region);
    if (region === null) continue; // on a side not taken
    const at = region !== undefined ? { region } : {};
    // Parameters: a bound one is its literal; the others keep their place, renumbered below.
    if (n0.kind === "param-source") {
      const n = n0;
      const index = Number.parseInt(n.label ?? "", 10);
      if (bound.has(index)) {
        const v = bound.get(index);
        const value = materialize(v, region);
        alias.set(n.outputs[0] as ValueId, value);
        if (isObjectLike(v) && !unknownObjects.has(index))
          known.set(value, { value: v, param: index });
        else if (!isObjectLike(v)) known.set(value, { value: v });
        if (lastUse.has(index)) lateObject.set(index, materialize(v, undefined));
        continue;
      }
      out.push({ ...n, ...at });
      continue;
    }
    // 8. A module constant: its literal, read where the root reads it.
    if (n0.kind === "diamond-source" && n0.diamond !== undefined) {
      const index = constants.get(n0.diamond.symbol);
      if (index !== undefined) {
        const v = bound.get(index);
        if (!isObjectLike(v)) known.set(n0.outputs[0] as ValueId, { value: v });
        else if (!unknownObjects.has(index))
          known.set(n0.outputs[0] as ValueId, { value: v, param: index });
      }
      out.push({ ...n0, ...at });
      continue;
    }
    if (n0.kind === "literal-source") {
      const n = n0;
      const lv = labelValue(n.label);
      if (lv.ok) known.set(n.outputs[0] as ValueId, { value: lv.value });
      out.push({ ...n, ...at });
      continue;
    }
    const n: DucNode = lastUse.size === 0 ? n0 : { ...n0, inputs: lateInputs(n0) };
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
      // An array literal of literals is known (rule 7's receivers); its reads are not folded.
      if (label === "ArrayLiteral" && vals.every((x) => x !== undefined && !isObjectLike(x.value)))
        known.set(n.outputs[0] as ValueId, { value: vals.map((x) => x?.value) });
      // 7. A built-in method called on a literal receiver with literal arguments.
      if (label === "CallExpression" || label === "CallExpression?.") {
        const callee = valueInputs[0] as ValueId;
        const read = methodRead.get(callee);
        const args = vals.slice(1);
        if (read !== undefined && args.every((x) => x !== undefined && !isObjectLike(x.value))) {
          const r = callBuiltin(
            read.recv,
            read.method,
            args.map((x) => x?.value),
          );
          if (r !== undefined && fold(r.value)) {
            dropCallee(callee);
            continue;
          }
        }
      }
      // 7. A call of a free name's member chain on literal arguments, evaluated by the caller.
      if ((label === "CallExpression" || label === "CallExpression?.") && ctx.calls !== undefined) {
        if (evaluateCall(n, valueInputs, tokenIn, region)) continue;
      }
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
        // An absent field reads undefined; an inherited one (`a.indexOf`, `o.toString`) is not folded.
        if ((own || !(field in vals[0].value)) && fold(own ? v : undefined)) continue;
        // 11. A method of Array.prototype that only reads its receiver and keeps none of it, called
        // at once: the call is given a copy of the array, so it is no use of the bound object.
        if (
          !own &&
          Array.isArray(vals[0].value) &&
          ARRAY_READERS.has(field) &&
          onlyCalled(n.outputs[0] as ValueId)
        ) {
          methodRead.set(n.outputs[0] as ValueId, { recv: vals[0].value, method: field });
          out.push({
            ...n,
            ...at,
            inputs: [materialize(vals[0].value, region), ...n.inputs.slice(1)],
          });
          continue;
        }
      }
      // A string's length; a method of a string, or of an array literal only this read takes, noted
      // for its call (rule 7).
      if (field !== undefined && vals[0] !== undefined && vals[0].param === undefined) {
        const recv = vals[0].value;
        if (typeof recv === "string" && field === "length" && fold(recv.length)) continue;
        if (
          (typeof recv === "string" && STRING_PURE.has(field)) ||
          (Array.isArray(recv) &&
            ARRAY_READERS.has(field) &&
            onlyUsedBy(valueInputs[0] as ValueId, n0.id))
        )
          methodRead.set(n.outputs[0] as ValueId, { recv, method: field });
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
        if (
          !(own && isObjectLike(obj[key])) &&
          (own || !(key in obj)) &&
          fold(own ? obj[key] : undefined)
        )
          continue;
      }
      if (
        label === "js.in" &&
        vals[1]?.param !== undefined &&
        isObjectLike(vals[1].value) &&
        vals[0] !== undefined &&
        (typeof vals[0].value === "string" || typeof vals[0].value === "number")
      ) {
        if (fold(String(vals[0].value) in vals[1].value)) continue;
      }
    }
    // 9. A closure that captures a bound object, or a folded primitive: the captures are bound in
    // its own graph and reduced there, when the object does not escape it.
    if (n.closure !== undefined) {
      const captures = new Map<number, Literal>();
      valueInputs.forEach((v, i) => {
        const k = knownValue(v as ValueId);
        if (k === undefined) return;
        if (isObjectLike(k.value)) {
          if (k.param !== undefined && !unknownObjects.has(k.param) && calledBefore(n, k.param))
            captures.set(i, k.value as Literal);
        } else if (!originalValues.has(resolve(v as ValueId)) && isPlainLiteral(k.value))
          captures.set(i, k.value as Literal);
      });
      const tried =
        captures.size > 0 || [...constants.keys()].some((c) => readsFree(n.closure as DucGraph, c))
          ? reduceCaptures(n.closure, captures, ctx)
          : undefined;
      for (const p of tried?.lostConstants ?? []) conflicts.add(p);
      const inner = tried?.reduced;
      if (inner !== undefined) {
        out.push({
          ...n,
          ...at,
          inputs: n.inputs.filter((_, i) => !inner.bound.has(i)),
          closure: inner.graph,
        });
        folded += inner.folded;
        innerBranches += inner.branches;
        continue;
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
  if (decidedNew) return reduceWith(g, ctx, taken);

  const done = finish(g, out, alias, tokenAlias, known, ctx, lateObject, folded);
  for (const p of conflicts) done.conflicts.add(p);
  return { ...done, branches: done.branches + innerBranches };
}

/** `reduce`, with the branches already decided. */
function reduceWith(g: DucGraph, ctx: Context, decided: ReadonlyMap<string, "t" | "e">): Attempt {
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
    // A branch on a side not taken goes with that side.
    branches: branches.flatMap((b) => {
      const w = inlineRegion(b.within, decided);
      if (w === null) return [];
      const { within: _w, ...rest } = b;
      return [{ ...rest, ...(w !== undefined ? { within: w } : {}) } as DucBranch];
    }),
  };
  // Joins of a decided branch are selections on its condition: they fold in the next walk, since
  // the condition is known there.
  const again = reduce(inlined, ctx);
  return { ...again, branches: again.branches + decided.size };
}

/**
 * A closure's graph with some captures bound (rule 9): an object capture that escapes inside is
 * left a capture, since a closure shares the one object across its calls, and the rest tried again.
 * Undefined when no capture stays bound.
 */
function reduceCaptures(
  closure: DucGraph,
  captures: ReadonlyMap<number, Literal>,
  outer: Context,
): {
  reduced?: { graph: DucGraph; folded: number; branches: number; bound: ReadonlySet<number> };
  /** Constants the closure lets escape: unknown everywhere, since the module shares them. */
  lostConstants: number[];
} {
  // The closure reads the module's constants by name too, under the same indexes.
  const bound = new Map(captures);
  for (const [, index] of outer.constants)
    if (!outer.unknownObjects.has(index)) bound.set(index, outer.bound.get(index) as Literal);
  for (;;) {
    const kept = [...bound.keys()].filter((p) => p >= 0);
    const r = settle(closure, bound, false, outer.constants, outer.calls?.evaluate);
    const lost = [...r.unknownObjects].filter((p) => p >= 0);
    const lostConstants = [...r.unknownObjects].filter((p) => p < 0);
    if (lostConstants.length > 0) return { lostConstants };
    if (lost.length === 0) {
      if (kept.length === 0 && r.folded === 0 && r.branches === 0) return { lostConstants };
      const reduced = {
        graph: r.graph,
        folded: r.folded,
        branches: r.branches,
        bound: new Set(kept),
      };
      return { reduced, lostConstants };
    }
    for (const p of lost) bound.delete(p);
  }
}

/** Whether a graph, or a closure in it, reads a free name. */
function readsFree(g: DucGraph, symbol: string): boolean {
  return g.nodes.some(
    (n) =>
      (n.kind === "diamond-source" && n.diamond?.symbol === symbol) ||
      (n.closure !== undefined && readsFree(n.closure, symbol)),
  );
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
  ctx: Context,
  lateObject: ReadonlyMap<number, ValueId>,
  folded: number,
): Attempt {
  const { bound, unknownObjects, lastUse } = ctx;
  const conflicts = new Set<number>();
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
  const objectOf = (v: ValueId): number | undefined => {
    const k = known.get(v);
    return k?.param !== undefined && isObjectLike(k.value) ? k.param : undefined;
  };
  // A bound object returned as its last use is returned as its late object.
  const obs = g.obs.map((v0) => {
    const v = resolve(v0);
    const p = objectOf(v);
    if (p === undefined || lastUse.get(p) !== "obs") return v;
    const late = lateObject.get(p);
    if (late === undefined || known.get(v)?.value !== bound.get(p)) {
      conflicts.add(p);
      return v;
    }
    return late;
  });

  // A branch's condition through the aliases too: a condition that was itself a folded selection is
  // the value it chose, as its joins' conditions are.
  const branches = (g.branches ?? []).map((b) => ({ ...b, cond: resolve(b.cond) }));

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
    for (const b of branches) used.add(b.cond);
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
  const escaped = new Map<number, string[]>();
  const escapes = (p: number, use: string): void => {
    if (unknownObjects.has(p) || !bound.has(p)) return;
    const uses = escaped.get(p) ?? [];
    if (!uses.includes(use)) uses.push(use);
    escaped.set(p, uses);
  };
  for (const n of nodes)
    for (const v of n.inputs) {
      const p = objectOf(v as ValueId);
      if (p !== undefined) escapes(p, n.id);
    }
  for (const v of obs) {
    const p = objectOf(v);
    if (p !== undefined) escapes(p, "obs");
  }

  const usedValues = new Set<ValueId>();
  for (const n of nodes) for (const v of n.outputs) usedValues.add(v as ValueId);
  const { branches: _unused, ...rest } = g;
  const graph: DucGraph = {
    ...rest,
    nodes,
    obs,
    values: [...usedValues],
    ...(branches.length > 0 ? { branches } : {}),
  };
  return { graph, folded, branches: 0, escaped, conflicts };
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
