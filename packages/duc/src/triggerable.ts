// SPDX-License-Identifier: Apache-2.0
/**
 * Whether a program can feed a finding's subject the input that triggers it (#1693, FINDINGS.md
 * "Triggerable"): whether a value the program does not control may reach the parameters the
 * finding's trigger names.
 *
 * May-influence (influence.ts) inside each atom, joined at the calls the closure links:
 *
 * - **Uncontrolled values** are the audited root's parameters, what a system call that reads hands
 *   in, and any reference the closure does not resolve that is not a known leaf (a value from
 *   outside the closure may be anything).
 * - **A system call reads** when its number is one of READING_SYSCALLS, or is mmap with an fd
 *   other than -1, or is not known. Numbers and descriptors are folded as constants through the
 *   memory model's conversions and across calls: a parameter's values are those every call in the
 *   closure passes it (musl passes the number to its `__syscallN` helpers as a parameter).
 * - **A call** to an atom of the closure is a source when that atom, or any atom it reaches, holds
 *   one (`tainted`). A call through a function pointer is one when any atom of the closure is. A
 *   call's results may depend on all of its inputs, the memory order it receives included, so data
 *   written to memory before a call reaches it.
 * - From the subject's trigger parameters, every call to the subject in the closure is followed
 *   back: the influence cone of the arguments at those positions, and of the call's memory order,
 *   gives the caller's parameters that feed them (followed back in turn) and any source among them.
 *   A function whose address is taken is called, as far as the graph can tell, by every call
 *   through a pointer, with all of its inputs.
 *
 * Influence is an upper bound (DUC Thm 4.5), so `no` is sound: no value the program does not
 * control can reach those inputs. `yes` says one may, and names it: a parameter of the root, or a
 * source and the atom it is in. The memory model threads one order through every store, so `yes`
 * is often coarse; `no` is what the analysis promises.
 */
import type { GraphClosure } from "./emit-closure.js";
import { type InfluenceIndex, influenceCone } from "./influence.js";
import { paramIndex } from "./params.js";
import type { DucGraph, DucNode, ValueId } from "./types.js";

/** The leaf through which a program reads from outside: a system call. */
export const UNCONTROLLED_LEAVES: ReadonlySet<string> = new Set(["__yk_syscall"]);

/**
 * Linux x86-64 system calls (musl's numbering, the C library shaved here) that hand a program data
 * from outside: read, pread64, readv, recvfrom, recvmsg, preadv, recvmmsg, preadv2. mmap (9) does
 * too unless its fd is -1.
 */
export const READING_SYSCALLS: ReadonlySet<number> = new Set([0, 17, 19, 45, 47, 295, 299, 327]);
const SYS_MMAP = 9;

/** The memory model's conversions, which keep a constant a constant. */
const CONVERSIONS: ReadonlySet<string> = new Set([
  "__ykNumToBig",
  "__ykI64",
  "__ykU64",
  "__ykBigToI32",
  "__ykBigToU32",
  "__ykBigToF64",
]);

/** The operations a constant is folded through, with ECMAScript's meaning (a unary one's b is 0). */
const FOLD: Readonly<Record<string, (a: number, b: number) => number>> = {
  "js.neg": (a) => -a,
  "f64.neg": (a) => -a,
  "f64.add": (a, b) => a + b,
  "f64.sub": (a, b) => a - b,
  "f64.mul": (a, b) => a * b,
  "js.add": (a, b) => a + b,
  "js.sub": (a, b) => a - b,
  "js.mul": (a, b) => a * b,
  "js.bitor": (a, b) => a | b,
  "js.bitand": (a, b) => a & b,
  "js.bitxor": (a, b) => a ^ b,
  "js.bitnot": (a) => ~a,
  "js.shl": (a, b) => a << b,
  "js.sar": (a, b) => a >> b,
  "js.shr": (a, b) => a >>> b,
};

/**
 * References the closure leaves unresolved that bring nothing in by themselves: the C memory
 * model's leaves (`__yk*`, docs/LEAVES.md; the system call is judged by its number) and `Error`.
 */
function isKnownLeaf(symbol: string): boolean {
  return symbol.startsWith("__yk") || symbol === "Error";
}

export type TriggerSource =
  | { readonly kind: "parameter"; readonly index: number }
  | { readonly kind: "source"; readonly symbol: string; readonly in: string };

export type Triggerable =
  | { readonly verdict: "no" }
  | { readonly verdict: "yes"; readonly by: TriggerSource }
  | { readonly verdict: "unknown"; readonly why: string };

/** Every node of a graph, the graphs of the closures it makes included. */
function* allNodes(graph: DucGraph): Generator<DucNode> {
  for (const n of graph.nodes) {
    yield n;
    if (n.closure !== undefined) yield* allNodes(n.closure);
  }
}

/**
 * Whether the program a root's closure is can feed `subject`'s parameters `params` a value it does
 * not control.
 */
export function triggerableIn(
  closure: GraphClosure,
  rootName: string,
  subjectName: string,
  params: readonly number[],
): Triggerable {
  const atoms = new Map(closure.atoms.map((a) => [a.name, a.graph]));
  if (!atoms.has(rootName)) return { verdict: "unknown", why: `${rootName} is not in the closure` };
  if (!atoms.has(subjectName))
    return { verdict: "unknown", why: `${subjectName} is not in the closure` };
  const { graphOf, unresolvedSource, viewOf, defOf, fnSymbol, callee, escapes, reads } =
    closureFacts(closure, rootName);

  // Each atom's own source, if it holds one; then the atoms that reach one (least fixed point).
  const own = new Map<string, string | null>();
  for (const name of atoms.keys()) {
    const def = defOf(name);
    let found: string | null = null;
    for (const n of allNodes(graphOf(name))) {
      if (unresolvedSource(n)) found = n.diamond?.symbol ?? "?";
      else if (fnSymbol(def, n) === "__yk_syscall" && reads(name, n)) found = "__yk_syscall";
      if (found !== null) break;
    }
    own.set(name, found);
  }
  const tainted = new Set<string>();
  for (let changed = true; changed; ) {
    changed = false;
    for (const name of atoms.keys()) {
      if (tainted.has(name)) continue;
      let hit = own.get(name) !== null;
      const def = defOf(name);
      for (const n of hit ? [] : allNodes(graphOf(name))) {
        const c = callee(def, n);
        if (c !== null && (c === INDIRECT ? tainted.size > 0 : tainted.has(c))) {
          hit = true;
          break;
        }
      }
      if (hit) {
        tainted.add(name);
        changed = true;
      }
    }
  }

  const arity = (name: string): number =>
    graphOf(name).nodes.filter((n) => n.kind === "param-source").length;

  // Which of each atom's parameters must be controlled for the subject's to be.
  const needed = new Map<string, Set<number>>([[subjectName, new Set(params)]]);
  const work = [subjectName];
  while (work.length > 0) {
    const target = work.pop() as string;
    const want = needed.get(target) ?? new Set<number>();
    if (target === rootName && want.size > 0)
      return { verdict: "yes", by: { kind: "parameter", index: Math.min(...want) } };
    const viaPointer = escapes(target);
    const n = arity(target);
    for (const name of atoms.keys()) {
      const def = defOf(name);
      const starts: ValueId[] = [];
      for (const node of allNodes(graphOf(name))) {
        const c = callee(def, node);
        if (c === target) {
          for (const k of want) {
            const v = node.inputs[1 + k];
            if (v !== undefined) starts.push(v);
          }
          // The memory order, and anything past the parameters.
          starts.push(...node.inputs.slice(1 + n));
        } else if (c === INDIRECT && viaPointer) starts.push(...node.inputs.slice(1));
      }
      if (starts.length === 0) continue;
      const graph = graphOf(name);
      const index = viewOf(name).index;
      const cone = new Set<ValueId>(starts);
      for (const v of starts) for (const w of influenceCone(graph, v, index)) cone.add(w);
      const grown = new Set(needed.get(name) ?? []);
      for (const v of cone) {
        const d = def.get(v);
        if (d === undefined) continue;
        if (d.kind === "param-source") {
          const i = paramIndex(d.label);
          // A parameter of a function made inside the atom is given by whoever calls that function.
          if (!viewOf(name).topParams.has(d.id) || !Number.isInteger(i))
            return {
              verdict: "yes",
              by: { kind: "source", symbol: "a closure's parameter", in: name },
            };
          grown.add(i);
          continue;
        }
        if (d.kind !== "diamond-source" || d.diamond === undefined) continue;
        const s = d.diamond.symbol;
        if (
          unresolvedSource(d) ||
          tainted.has(s) ||
          (s === "__yk_syscall" && own.get(name) === "__yk_syscall") ||
          (s === "__ykFnAt" && tainted.size > 0)
        )
          return { verdict: "yes", by: { kind: "source", symbol: s, in: name } };
      }
      if (grown.size > (needed.get(name)?.size ?? 0)) {
        needed.set(name, grown);
        work.push(name);
      }
    }
  }
  return { verdict: "no" };
}

/**
 * What the analyses of a root's closure share (#1693): each atom's graph and view, which atom a
 * call calls (or "indirect", through a pointer), whether a function may be called through a pointer,
 * the constants a value may have (folded through the memory model's conversions and across calls),
 * and whether a system call reads from outside.
 */
export function closureFacts(closure: GraphClosure, rootName: string) {
  const atoms = new Map(closure.atoms.map((a) => [a.name, a.graph]));
  const graphOf = (name: string): DucGraph => atoms.get(name) as DucGraph;

  const unresolvedSource = (n: DucNode): boolean =>
    n.kind === "diamond-source" &&
    n.diamond !== undefined &&
    !atoms.has(n.diamond.symbol) &&
    !isKnownLeaf(n.diamond.symbol);

  const views = new Map<string, AtomView>();
  const viewOf = (name: string): AtomView => {
    let v = views.get(name);
    if (v === undefined) {
      v = atomView(graphOf(name));
      views.set(name, v);
    }
    return v;
  };
  const defOf = (name: string): Map<ValueId, DucNode> => viewOf(name).def;
  const fnSymbol = (def: Map<ValueId, DucNode>, n: DucNode): string | undefined => {
    if (n.kind !== "op" || n.inputs.length === 0) return undefined;
    const f = def.get(n.inputs[0] as ValueId);
    return f?.kind === "diamond-source" ? f.diamond?.symbol : undefined;
  };
  /** The atom a call calls, "indirect" through a pointer, or null for anything else. */
  const callee = (def: Map<ValueId, DucNode>, n: DucNode): string | null => {
    const s = fnSymbol(def, n);
    if (s !== undefined) return atoms.has(s) ? s : null;
    if (n.kind === "op" && n.inputs.length > 0) {
      const f = def.get(n.inputs[0] as ValueId);
      if (f !== undefined && fnSymbol(def, f) === "__ykFnAt") return INDIRECT;
    }
    return null;
  };

  // A function whose value is used other than as a call's callee may be called through a pointer.
  const escapeCache = new Map<string, boolean>();
  const escapes = (name: string): boolean => {
    const had = escapeCache.get(name);
    if (had !== undefined) return had;
    let out = false;
    for (const caller of atoms.keys()) {
      const def = defOf(caller);
      for (const n of allNodes(graphOf(caller))) {
        // A loop or a closure carries the value into its body; a use there is judged there.
        if (n.loop !== undefined || n.closure !== undefined) continue;
        const asCallee = callee(def, n) === name;
        const mine = (v: ValueId): boolean => {
          const d = def.get(v);
          return d?.kind === "diamond-source" && d.diamond?.symbol === name;
        };
        if (n.inputs.some((v, i) => mine(v) && !(i === 0 && asCallee))) out = true;
        if (out) break;
      }
      if (out) break;
    }
    escapeCache.set(name, out);
    return out;
  };

  // The constant values a value may have; null: not known.
  const argCache = new Map<string, Set<number> | null>();
  const valuesAt = (name: string, v: ValueId, depth: number): Set<number> | null => {
    if (depth > 64) return null;
    const d = defOf(name).get(v);
    if (d === undefined) return null;
    if (d.kind === "literal-source") {
      const x = Number(d.label);
      return Number.isFinite(x) ? new Set([x]) : null;
    }
    if (d.kind === "param-source")
      return viewOf(name).topParams.has(d.id)
        ? argValues(name, paramIndex(d.label), depth + 1)
        : null;
    const s = fnSymbol(defOf(name), d);
    if (s !== undefined && CONVERSIONS.has(s) && d.inputs[1] !== undefined)
      return valuesAt(name, d.inputs[1] as ValueId, depth + 1);
    if (d.kind === "op" && d.label !== undefined && d.label in FOLD && d.inputs.length <= 2) {
      const operands = d.inputs.map((x) => valuesAt(name, x as ValueId, depth + 1));
      if (operands.some((o) => o === null)) return null;
      const f = FOLD[d.label] as (a: number, b: number) => number;
      const [a, b = new Set([0])] = operands as Set<number>[];
      const out = new Set<number>();
      for (const x of a as Set<number>) for (const y of b) out.add(f(x, y));
      return out.size <= 64 ? out : null;
    }
    return null;
  };
  /** Every value the closure's calls pass `name`'s parameter `k`. */
  const argValues = (name: string, k: number, depth: number): Set<number> | null => {
    const key = `${name}#${k}`;
    if (argCache.has(key)) return argCache.get(key) ?? null;
    argCache.set(key, null); // (while it is worked out, and for good if it cannot be)
    // The root's parameters, and those of a function called through a pointer, are anyone's.
    if (name === rootName || !Number.isInteger(k) || escapes(name)) return null;
    const out = new Set<number>();
    for (const caller of atoms.keys()) {
      const def = defOf(caller);
      for (const n of allNodes(graphOf(caller))) {
        if (callee(def, n) !== name) continue;
        const v = n.inputs[1 + k];
        const got = v === undefined ? null : valuesAt(caller, v as ValueId, depth);
        if (got === null) return null;
        for (const x of got) out.add(x);
      }
    }
    argCache.set(key, out);
    return out;
  };

  const reads = (name: string, n: DucNode): boolean => {
    const at = (i: number): Set<number> | null =>
      n.inputs[i] === undefined ? null : valuesAt(name, n.inputs[i] as ValueId, 0);
    const nr = at(1);
    if (nr === null) return true;
    for (const x of nr) {
      if (READING_SYSCALLS.has(x)) return true;
      if (x === SYS_MMAP) {
        const fd = at(1 + 5);
        if (fd === null || [...fd].some((f) => f !== -1)) return true;
      }
    }
    return false;
  };

  return { atoms, graphOf, unresolvedSource, viewOf, defOf, fnSymbol, callee, escapes, reads };
}

/** A call through a pointer, as `closureFacts(...).callee` gives it. */
export const INDIRECT_CALL = "\u0000indirect";

const INDIRECT = INDIRECT_CALL;

/** An atom's graph as the analysis reads it. */
interface AtomView {
  /** Each value's defining node, a value a loop or closure carries in mapped to the outer one's. */
  readonly def: Map<ValueId, DucNode>;
  /** The atom's own parameters (not those of a function it makes). */
  readonly topParams: ReadonlySet<string>;
  /** One-step influence with a loop's and a closure's carried values joined to what they carry. */
  readonly index: InfluenceIndex;
}

function atomView(graph: DucGraph): AtomView {
  const def = new Map<ValueId, DucNode>();
  const alias = new Map<ValueId, ValueId>();
  const backward = new Map<ValueId, ValueId[]>();
  const edge = (to: ValueId, from: ValueId | undefined): void => {
    if (from === undefined) return;
    const list = backward.get(to);
    if (list === undefined) backward.set(to, [from]);
    else list.push(from);
  };
  const walk = (g: DucGraph): void => {
    for (const n of g.nodes) {
      for (const o of n.outputs) {
        def.set(o, n);
        for (const i of n.inputs) edge(o, i);
      }
      const loop = n.loop;
      if (loop !== undefined) {
        const carries = n.outputs.length;
        const after = carries + (loop.iterate !== undefined ? 1 : 0);
        loop.carry.forEach((c, j) => {
          edge(c, n.inputs[j]);
          // (Not an alias: a carried value changes from one iteration to the next.)
          edge(c, loop.next[j]);
        });
        loop.invariant.forEach((v, i) => {
          const outer = n.inputs[after + i];
          edge(v, outer);
          if (outer !== undefined) alias.set(v, outer);
        });
        if (loop.iterate !== undefined) edge(loop.iterate.element, n.inputs[carries]);
        n.outputs.forEach((o, j) => {
          edge(o, loop.next[j]);
          edge(o, loop.cond);
        });
      }
      if (n.closure !== undefined) {
        const params = n.closure.nodes
          .filter((p) => p.kind === "param-source")
          .sort((a, b) => paramIndex(a.label) - paramIndex(b.label));
        n.inputs.forEach((captured, i) => {
          const p = params[i]?.outputs[0];
          if (p === undefined) return;
          edge(p, captured);
          alias.set(p, captured);
        });
        walk(n.closure);
      }
    }
  };
  walk(graph);
  for (const [v, to] of alias) {
    let at = to;
    for (let hops = 0; alias.has(at) && hops < 64; hops++) at = alias.get(at) as ValueId;
    const d = def.get(at);
    if (d !== undefined) def.set(v, d);
  }
  const topParams = new Set(graph.nodes.filter((n) => n.kind === "param-source").map((n) => n.id));
  return { def, topParams, index: { forward: new Map(), backward } };
}
