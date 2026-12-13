// SPDX-License-Identifier: Apache-2.0
/**
 * A flow with a witness (DEC-FINDINGS-PHASE2-001 §2, for `graph_flow` evidence): a value the
 * program does not control reaches a parameter of a subject, shown by a chain of value edges a
 * receiver re-derives edge by edge, trusting nothing in the search that found it.
 *
 * - **Sources:** the audited root's parameters, and the result of a system call that reads
 *   (`closureFacts(...).reads`, as `triggerableIn` judges it).
 * - **A value edge** is an input of a node to its output, where the node is an operation that
 *   carries the value (VALUE_OPS), a call to a leaf that converts it (VALUE_LEAVES), or a select,
 *   from either arm (not its condition). Never a node's
 *   heap token (its last input when it is marked `order`), never a call's callee, never a load: a
 *   value that goes through memory is not claimed until the memory model's regions are named in
 *   the graph. A flow only through memory gets no witness, which is a miss, not a wrong claim.
 * - **Across calls**, a path is realizable: first it may leave callees by their returns (a source
 *   inside a callee, returned to a site that calls it), then it may enter callees by their
 *   arguments. A call whose result carries an argument is crossed by a `through` step, which holds
 *   the callee's own witness from that parameter to a value it returns.
 * - Only an atom's top-level nodes are read: a value through a loop or a closure is not claimed.
 *
 * What a witness shows is a def-use chain: that the value, when that code runs, is what reaches the
 * parameter. It does not show that the code runs.
 */
import type { GraphClosure } from "./emit-closure.js";
import { paramIndex } from "./params.js";
import { closureFacts } from "./triggerable.js";
import type { DucGraph, DucNode, NodeId, ValueId } from "./types.js";

/** Operations whose result carries their operands' value. */
export const VALUE_OPS: ReadonlySet<string> = new Set([
  "js.add",
  "js.sub",
  "js.mul",
  "js.div",
  "js.mod",
  "js.neg",
  "js.bitor",
  "js.bitand",
  "js.bitxor",
  "js.bitnot",
  "js.shl",
  "js.sar",
  "js.shr",
  "f64.add",
  "f64.sub",
  "f64.mul",
  "f64.div",
  "f64.neg",
]);

/** The memory model's conversions (docs/LEAVES.md): a value in, the same value in another type out. */
export const VALUE_LEAVES: ReadonlySet<string> = new Set([
  "__ykI64",
  "__ykU64",
  "__ykNumToBig",
  "__ykBigToI32",
  "__ykBigToU32",
  "__ykBigToF64",
  "__ykF64ToI64",
  "__ykF32",
]);

export type FlowSource =
  /** The root's parameter `index`. */
  | { readonly kind: "parameter"; readonly index: number }
  /** What a reading system call, node `node` of atom `atom`, returns. */
  | { readonly kind: "syscall"; readonly atom: string; readonly node: NodeId };

export type FlowStep =
  /** Through node `node` of `atom`, from its input `from` to its output `to`. */
  | {
      readonly kind: "op";
      readonly atom: string;
      readonly node: NodeId;
      readonly from: ValueId;
      readonly to: ValueId;
    }
  /** Through call `node` of `atom`, from its argument `arg` to its result, by the callee's witness. */
  | {
      readonly kind: "through";
      readonly atom: string;
      readonly node: NodeId;
      readonly arg: number;
      readonly inner: readonly FlowStep[];
    }
  /** Into the callee of call `node` of `atom`, from its argument `arg` to that parameter. */
  | { readonly kind: "call"; readonly atom: string; readonly node: NodeId; readonly arg: number }
  /** Out of the callee of call `node` of `atom`, from a value it returns, `from`, to the call's result. */
  | {
      readonly kind: "return";
      readonly atom: string;
      readonly node: NodeId;
      readonly from: ValueId;
    };

export interface FlowWitness {
  readonly source: FlowSource;
  readonly steps: readonly FlowStep[];
  /** The subject's parameter the value reaches. */
  readonly param: number;
}

/** A place a value is: an atom and one of its values. */
interface Place {
  readonly atom: string;
  readonly value: ValueId;
}
const key = (p: Place): string => `${p.atom}\u0000${p.value}`;

/** The closure as both the search and the check read it. */
function reader(closure: GraphClosure, rootName: string) {
  const facts = closureFacts(closure, rootName);
  const nodesOf = new Map<string, Map<NodeId, DucNode>>();
  const node = (atom: string, id: NodeId): DucNode | undefined => {
    let m = nodesOf.get(atom);
    if (m === undefined) {
      const g = facts.atoms.get(atom);
      m = new Map((g?.nodes ?? []).map((n) => [n.id, n]));
      nodesOf.set(atom, m);
    }
    return m.get(id);
  };
  /** The top-level value of the atom's parameter `i`. */
  const paramValue = (atom: string, i: number): ValueId | undefined =>
    facts.atoms.get(atom)?.nodes.find((n) => n.kind === "param-source" && paramIndex(n.label) === i)
      ?.outputs[0];
  /** A node's inputs that feed it: without its heap token. */
  const fed = (n: DucNode): readonly ValueId[] =>
    n.order === 1 ? n.inputs.slice(0, -1) : n.inputs;
  /** The atom a call calls, when it is one of the closure's. */
  const calleeOf = (atom: string, n: DucNode): string | null => {
    const c = facts.callee(facts.defOf(atom), n);
    return c !== null && facts.atoms.has(c) ? c : null;
  };
  /** Whether a node carries input `from` to output `to` as a value. */
  const carries = (atom: string, n: DucNode, from: ValueId, to: ValueId): boolean => {
    if (n.loop !== undefined || n.closure !== undefined || n.outputs[0] !== to) return false;
    // A select carries the arm it takes, not its condition; a select of the heap token, nothing.
    if (n.kind === "sel") return n.label !== "heap" && n.inputs.slice(1, 3).includes(from);
    if (n.kind !== "op") return false;
    if (n.label !== undefined && VALUE_OPS.has(n.label)) return fed(n).includes(from);
    const leaf = facts.fnSymbol(facts.defOf(atom), n);
    return leaf !== undefined && VALUE_LEAVES.has(leaf) && fed(n).slice(1).includes(from);
  };
  /** Whether a node of an atom is a reading system call. */
  const readingSyscall = (atom: string, n: DucNode): boolean =>
    n.kind === "op" &&
    facts.fnSymbol(facts.defOf(atom), n) === "__yk_syscall" &&
    facts.reads(atom, n);
  return { facts, node, paramValue, fed, calleeOf, carries, readingSyscall };
}

type Reader = ReturnType<typeof reader>;

/** The parameters of each atom that reach a value it returns, by a witness inside it (a fixed point). */
function summaries(r: Reader): Map<string, Map<number, readonly FlowStep[]>> {
  const out = new Map<string, Map<number, readonly FlowStep[]>>();
  for (let changed = true; changed; ) {
    changed = false;
    for (const [atom, graph] of r.facts.atoms) {
      const mine = out.get(atom) ?? new Map<number, readonly FlowStep[]>();
      const params = graph.nodes.filter((n) => n.kind === "param-source");
      for (const p of params) {
        const i = paramIndex(p.label);
        const v = p.outputs[0];
        if (mine.has(i) || v === undefined || !Number.isInteger(i)) continue;
        const path = within(r, out, atom, graph, v, new Set(graph.obs));
        if (path !== undefined) {
          mine.set(i, path.steps);
          changed = true;
        }
      }
      out.set(atom, mine);
    }
  }
  return out;
}

/**
 * A shortest chain inside one atom from `start` to one of `goals`, by value edges and `through`
 * steps over calls whose result carries the argument.
 */
function within(
  r: Reader,
  sums: Map<string, Map<number, readonly FlowStep[]>>,
  atom: string,
  graph: DucGraph,
  start: ValueId,
  goals: ReadonlySet<ValueId>,
): { end: ValueId; steps: FlowStep[] } | undefined {
  const prev = new Map<ValueId, { from: ValueId; step: FlowStep } | null>([[start, null]]);
  const queue = [start];
  while (queue.length > 0) {
    const v = queue.shift() as ValueId;
    if (goals.has(v)) {
      const steps: FlowStep[] = [];
      for (let at = prev.get(v); at; at = prev.get(at.from)) steps.unshift(at.step);
      return { end: v, steps };
    }
    for (const n of graph.nodes) {
      const to = n.outputs[0];
      if (to === undefined || prev.has(to)) continue;
      let step: FlowStep | undefined;
      if (r.carries(atom, n, v, to)) step = { kind: "op", atom, node: n.id, from: v, to };
      else if (n.kind === "op" && n.loop === undefined && n.closure === undefined) {
        const c = r.calleeOf(atom, n);
        const args = r.fed(n).slice(1);
        const arg = c === null ? -1 : args.findIndex((a, i) => a === v && sums.get(c)?.has(i));
        if (c !== null && arg >= 0)
          step = {
            kind: "through",
            atom,
            node: n.id,
            arg,
            inner: sums.get(c)?.get(arg) ?? [],
          };
      }
      if (step === undefined) continue;
      prev.set(to, { from: v, step });
      queue.push(to);
    }
  }
  return undefined;
}

/**
 * A witness that a value the program does not control reaches `subjectName`'s parameter `param`,
 * in the closure of `rootName`; undefined when none is found (which says nothing: a flow may still
 * go through memory, a loop or a closure).
 */
export function flowWitness(
  closure: GraphClosure,
  rootName: string,
  subjectName: string,
  param: number,
): FlowWitness | undefined {
  const r = reader(closure, rootName);
  if (!r.facts.atoms.has(rootName) || !r.facts.atoms.has(subjectName)) return undefined;
  const sink = r.paramValue(subjectName, param);
  if (sink === undefined) return undefined;
  const sums = summaries(r);

  // Breadth first over places, in two phases: returns (up) may come only before calls (down).
  type State = { place: Place; down: boolean };
  const sk = (s: State) => `${s.down ? "d" : "u"}${key(s.place)}`;
  const prev = new Map<string, { from: State; step: FlowStep } | null>();
  const starts: { state: State; source: FlowSource }[] = [];
  const rootParams = r.facts.atoms.get(rootName)?.nodes.filter((n) => n.kind === "param-source");
  for (const p of rootParams ?? []) {
    const v = p.outputs[0];
    if (v !== undefined && Number.isInteger(paramIndex(p.label)))
      starts.push({
        state: { place: { atom: rootName, value: v }, down: true },
        source: { kind: "parameter", index: paramIndex(p.label) },
      });
  }
  for (const [atom, graph] of r.facts.atoms)
    for (const n of graph.nodes)
      if (n.outputs[0] !== undefined && r.readingSyscall(atom, n))
        starts.push({
          state: { place: { atom, value: n.outputs[0] }, down: false },
          source: { kind: "syscall", atom, node: n.id },
        });
  const sourceOf = new Map<string, FlowSource>();
  const queue: State[] = [];
  for (const s of starts) {
    if (prev.has(sk(s.state))) continue;
    prev.set(sk(s.state), null);
    sourceOf.set(sk(s.state), s.source);
    queue.push(s.state);
  }

  // Each call site of each atom, for the returns.
  const sites = new Map<string, { atom: string; node: DucNode }[]>();
  for (const [atom, graph] of r.facts.atoms)
    for (const n of graph.nodes) {
      if (n.kind !== "op" || n.loop !== undefined || n.closure !== undefined) continue;
      const c = r.calleeOf(atom, n);
      if (c !== null) sites.set(c, [...(sites.get(c) ?? []), { atom, node: n }]);
    }

  while (queue.length > 0) {
    const s = queue.shift() as State;
    const { atom, value } = s.place;
    if (atom === subjectName && value === sink) {
      const steps: FlowStep[] = [];
      let origin = s;
      for (let at = prev.get(sk(s)); at; at = prev.get(sk(at.from))) {
        steps.unshift(at.step);
        origin = at.from;
      }
      const source = sourceOf.get(sk(origin));
      return source === undefined ? undefined : { source, steps, param };
    }
    const next: { state: State; step: FlowStep }[] = [];
    const graph = r.facts.atoms.get(atom) as DucGraph;
    for (const n of graph.nodes) {
      const to = n.outputs[0];
      if (to === undefined) continue;
      if (r.carries(atom, n, value, to))
        next.push({
          state: { place: { atom, value: to }, down: s.down },
          step: { kind: "op", atom, node: n.id, from: value, to },
        });
      if (n.kind !== "op" || n.loop !== undefined || n.closure !== undefined) continue;
      const c = r.calleeOf(atom, n);
      if (c === null) continue;
      r.fed(n)
        .slice(1)
        .forEach((a, i) => {
          if (a !== value) return;
          const inner = sums.get(c)?.get(i);
          if (inner !== undefined)
            next.push({
              state: { place: { atom, value: to }, down: s.down },
              step: { kind: "through", atom, node: n.id, arg: i, inner },
            });
          const pv = r.paramValue(c, i);
          if (pv !== undefined)
            next.push({
              state: { place: { atom: c, value: pv }, down: true },
              step: { kind: "call", atom, node: n.id, arg: i },
            });
        });
    }
    // Up: a value the atom returns, to each site that calls it, before any call was entered.
    if (!s.down && graph.obs.includes(value))
      for (const site of sites.get(atom) ?? []) {
        const to = site.node.outputs[0];
        if (to !== undefined)
          next.push({
            state: { place: { atom: site.atom, value: to }, down: false },
            step: { kind: "return", atom: site.atom, node: site.node.id, from: value },
          });
      }
    for (const x of next) {
      if (prev.has(sk(x.state))) continue;
      prev.set(sk(x.state), { from: s, step: x.step });
      queue.push(x.state);
    }
  }
  return undefined;
}

/**
 * Re-derives a witness edge by edge in the closure of `rootName` (DEC-FINDINGS-PHASE2-001 §2): its
 * source is one, each step is a value edge, a `through`'s inner witness runs from the callee's
 * parameter to a value it returns, no return follows a call, and it ends at `subjectName`'s
 * parameter. Returns why not, or undefined when it holds.
 */
export function checkFlowWitness(
  closure: GraphClosure,
  rootName: string,
  subjectName: string,
  witness: FlowWitness,
): string | undefined {
  const r = reader(closure, rootName);
  if (!r.facts.atoms.has(rootName)) return `${rootName} is not in the closure`;
  if (!r.facts.atoms.has(subjectName)) return `${subjectName} is not in the closure`;
  let at: Place;
  const src = witness.source;
  if (src.kind === "parameter") {
    const v = r.paramValue(rootName, src.index);
    if (v === undefined) return `${rootName} has no parameter ${src.index}`;
    at = { atom: rootName, value: v };
  } else {
    const n = r.node(src.atom, src.node);
    if (n === undefined || !r.readingSyscall(src.atom, n))
      return `${src.node} of ${src.atom} is not a system call that reads`;
    at = { atom: src.atom, value: n.outputs[0] as ValueId };
  }
  const walked = walk(r, at, witness.steps, true);
  if (typeof walked === "string") return walked;
  const sink = r.paramValue(subjectName, witness.param);
  if (walked.atom !== subjectName || walked.value !== sink)
    return `it ends at ${walked.value} of ${walked.atom}, not ${subjectName}'s parameter ${witness.param}`;
  return undefined;
}

/** Follows steps from a place; returns where they end, or why a step does not hold. */
function walk(
  r: Reader,
  start: Place,
  steps: readonly FlowStep[],
  mayReturn: boolean,
): Place | string {
  let at = start;
  let entered = false;
  for (const [i, step] of steps.entries()) {
    const n = r.node(step.atom, step.node);
    const where = `step ${i} (${step.kind} at ${step.node} of ${step.atom})`;
    if (n === undefined) return `${where}: no such node`;
    if (step.kind === "op") {
      if (at.atom !== step.atom || at.value !== step.from)
        return `${where}: does not start where the last step ended`;
      if (!r.carries(step.atom, n, step.from, step.to)) return `${where}: not a value edge`;
      at = { atom: step.atom, value: step.to };
      continue;
    }
    if (n.kind !== "op" || n.loop !== undefined || n.closure !== undefined)
      return `${where}: not a call`;
    const callee = r.calleeOf(step.atom, n);
    if (callee === null) return `${where}: does not call an atom of the closure`;
    if (step.kind === "return") {
      if (!mayReturn || entered) return `${where}: a return after a call`;
      const g = r.facts.atoms.get(callee) as DucGraph;
      if (at.atom !== callee || at.value !== step.from || !g.obs.includes(step.from))
        return `${where}: does not return the value the last step ended at`;
      at = { atom: step.atom, value: n.outputs[0] as ValueId };
      continue;
    }
    const arg = r.fed(n).slice(1)[step.arg];
    if (at.atom !== step.atom || arg === undefined || at.value !== arg)
      return `${where}: its argument ${step.arg} is not where the last step ended`;
    const pv = r.paramValue(callee, step.arg);
    if (pv === undefined) return `${where}: ${callee} has no parameter ${step.arg}`;
    if (step.kind === "call") {
      entered = true;
      at = { atom: callee, value: pv };
      continue;
    }
    // through: the callee's own witness, from that parameter to a value it returns, no returns.
    const inner = walk(r, { atom: callee, value: pv }, step.inner, false);
    if (typeof inner === "string") return `${where}: inside ${callee}, ${inner}`;
    const g = r.facts.atoms.get(callee) as DucGraph;
    if (inner.atom !== callee || !g.obs.includes(inner.value))
      return `${where}: inside ${callee}, it does not end at a value ${callee} returns`;
    at = { atom: step.atom, value: n.outputs[0] as ValueId };
  }
  return at;
}
