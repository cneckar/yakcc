// SPDX-License-Identifier: Apache-2.0
/**
 * Which of its arguments' objects a function may write, read from its graph (#2022 rule 7,
 * DEC-SPECIALIZE-001): established, never assumed. A function passes when every write it makes is
 * to an object one of its parameters holds (or one reached from it) or one it makes itself, and
 * every call it makes is to a function a summary is given for, whose writes land on the same.
 * Anything else fails, with the reason: a write to an object a free name holds, a free name read
 * as data (module state, which may change), a call of a value the graph does not resolve to a free
 * name's member (a callback, a method of an argument, a closure), `new`, `await`, `yield`.
 *
 * The summary holds for arguments that are plain data (rule 7 applies it to literals): an argument
 * with a getter, a setter or a proxy would run its own code on a read.
 *
 * Origins are tracked by value: `p<i>` for parameter i's object and what is read from it; `own` for
 * an object or array the function makes; `fn` for a closure it makes; `args` for `arguments`;
 * `free` for a free name's value; `unknown` for a call's result. A read keeps its object's
 * origins; a selection, a short-circuit, a comma and a loop's carries join them.
 */
import type { DucGraph, DucNode, ValueId } from "./types.js";

/** A callee's summary: the argument positions whose objects it may write; nothing else. */
export interface CallSummary {
  readonly writes: readonly number[];
}

/**
 * The summary of a call of a free name's member chain (`_typeof`, `_merge.default`), when the
 * caller has established one (a known helper, or a linked atom that passed this analysis).
 */
export type CalleeResolver = (symbol: string, path: readonly string[]) => CallSummary | undefined;

export type Purity =
  | { readonly pure: true; readonly writes: readonly number[] }
  | { readonly pure: false; readonly reason: string };

class Impure extends Error {}

const READ = /^\??\.([^=]+)$/;
const isCall = (label: string | undefined): boolean =>
  label === "CallExpression" || label === "CallExpression?.";

/** Which argument objects a function graph may write, or why that is not established. */
export function purityOf(g: DucGraph, resolveCallee: CalleeResolver): Purity {
  try {
    const writes = new Set<number>();
    analyse(g, new Map(), resolveCallee, writes);
    return { pure: true, writes: [...writes].sort((a, b) => a - b) };
  } catch (e) {
    if (e instanceof Impure) return { pure: false, reason: e.message };
    throw e;
  }
}

/**
 * One graph: `outer` gives a closure's captured parameters' origins (by parameter index). Writes
 * to the outermost function's parameters are added to `writes`.
 */
function analyse(
  g: DucGraph,
  outer: ReadonlyMap<number, ReadonlySet<string>>,
  resolveCallee: CalleeResolver,
  writes: Set<number>,
): void {
  // An async function or a generator suspends: what runs between its steps is not its own.
  if (g.mode !== undefined) throw new Impure(`is ${g.mode}`);
  const producer = new Map<ValueId, DucNode>();
  for (const n of g.nodes) for (const v of n.outputs) producer.set(v as ValueId, n);
  const params = g.nodes
    .filter((n) => n.kind === "param-source")
    .map((n) => Number.parseInt(n.label ?? "", 10));
  const allParams = (): string[] => params.map((i) => `p${i}`);

  const origins = new Map<ValueId, Set<string>>();
  const of = (v: ValueId | undefined): ReadonlySet<string> =>
    (v !== undefined ? origins.get(v) : undefined) ?? new Set();
  let changed = true;
  const add = (v: ValueId | undefined, from: Iterable<string>): void => {
    if (v === undefined) return;
    let set = origins.get(v);
    if (set === undefined) {
      set = new Set();
      origins.set(v, set);
    }
    for (const o of from)
      if (!set.has(o)) {
        set.add(o);
        changed = true;
      }
  };
  /** A value read from `x`: its objects' origins, `arguments` read as every parameter. */
  const readFrom = (x: ReadonlySet<string>): string[] =>
    [...x].flatMap((o) => (o === "args" ? allParams() : [o]));

  while (changed) {
    changed = false;
    for (const n of g.nodes) {
      const out = n.outputs[0] as ValueId | undefined;
      const ordered = n.order === 1;
      const ins = (ordered ? n.inputs.slice(0, -1) : n.inputs) as ValueId[];
      if (n.kind === "param-source") {
        const i = Number.parseInt(n.label ?? "", 10);
        const captured = outer.get(i);
        add(out, captured ?? (n.label?.endsWith("...") === true ? ["unknown"] : [`p${i}`]));
        continue;
      }
      if (n.kind === "diamond-source") {
        add(out, n.diamond?.symbol === "arguments" ? ["args"] : ["free"]);
        continue;
      }
      if (n.kind === "loop" && n.loop !== undefined) {
        const { carry, invariant, next, iterate } = n.loop;
        carry.forEach((c, k) => {
          add(c as ValueId, of(n.inputs[k] as ValueId));
          add(c as ValueId, of(next[k] as ValueId));
          add(n.outputs[k] as ValueId, of(c as ValueId));
        });
        const after = carry.length + (iterate !== undefined ? 1 : 0);
        invariant.forEach((v, j) => add(v as ValueId, of(n.inputs[after + j] as ValueId)));
        if (iterate !== undefined && iterate.of !== "keys")
          add(iterate.element as ValueId, readFrom(of(n.inputs[carry.length] as ValueId)));
        continue;
      }
      if (n.closure !== undefined) {
        add(out, ["fn"]);
        continue;
      }
      if (n.kind === "sel") {
        if (n.label !== "heap") {
          add(out, of(n.inputs[1] as ValueId));
          add(out, of(n.inputs[2] as ValueId));
        }
        continue;
      }
      if (n.kind !== "op") continue;
      const label = n.label ?? "";
      if (READ.test(label)) add(out, readFrom(of(ins[0])));
      else if (label === "ElementAccess") {
        const key = producer.get(ins[1] as ValueId);
        const index = key?.kind === "literal-source" ? Number(key.label) : Number.NaN;
        const recv = of(ins[0]);
        for (const o of recv)
          add(out, o !== "args" ? [o] : Number.isInteger(index) ? [`p${index}`] : allParams());
      } else if (label.startsWith("object:") || label === "ArrayLiteral") add(out, ["own"]);
      else if (label === "js.or" || label === "js.and" || label === "js.nullish")
        for (const v of ins) add(out, of(v));
      else if (label === ",") add(out, of(ins[ins.length - 1]));
      else if (isCall(label) || label === "NewExpression") add(out, ["unknown"]);
    }
  }

  /** A written object's origins: a parameter's object (recorded) or the function's own. */
  const written = (v: ValueId | undefined, what: string): void => {
    for (const o of of(v)) {
      if (o === "own" || o === "fn") continue;
      const m = /^p(\d+)$/.exec(o);
      if (m !== null && !outer.has(Number(m[1]))) {
        writes.add(Number(m[1]));
        continue;
      }
      if (m !== null) {
        // A closure's captured parameter: the outer function's origins, already in `outer`.
        for (const p of outer.get(Number(m[1])) ?? []) {
          const q = /^p(\d+)$/.exec(p);
          if (q !== null) writes.add(Number(q[1]));
          else if (p !== "own" && p !== "fn") throw new Impure(`${what} writes a ${p} object`);
        }
        continue;
      }
      throw new Impure(`${what} writes ${o === "args" ? "arguments" : `a ${o} object`}`);
    }
  };

  /** The free name and member chain a callee value reads, through commas; undefined if none. */
  const calleeChain = (v: ValueId): { symbol: string; path: string[] } | undefined => {
    const path: string[] = [];
    let x: ValueId | undefined = v;
    for (let depth = 0; x !== undefined && depth < 16; depth++) {
      const p = producer.get(x);
      if (p === undefined) return undefined;
      if (
        p.kind === "diamond-source" &&
        p.diamond !== undefined &&
        p.diamond.symbol !== "arguments"
      )
        return { symbol: p.diamond.symbol, path: path.reverse() };
      const m = p.kind === "op" ? READ.exec(p.label ?? "") : null;
      if (m !== null) {
        path.push(m[1] as string);
        x = p.inputs[0] as ValueId;
      } else if (p.kind === "op" && p.label === ",")
        x = (p.order === 1 ? p.inputs[p.inputs.length - 2] : p.inputs[p.inputs.length - 1]) as
          | ValueId
          | undefined;
      else return undefined;
    }
    return undefined;
  };

  // Every value a free name gives is a callee, or read toward one: module state read as data may
  // change between calls.
  const calleeValues = new Set<ValueId>();
  for (const n of g.nodes) {
    if (n.kind !== "op" || !isCall(n.label)) continue;
    for (let x: ValueId | undefined = n.inputs[0] as ValueId; x !== undefined; ) {
      calleeValues.add(x);
      const p = producer.get(x);
      if (p?.kind === "op" && READ.test(p.label ?? "")) x = p.inputs[0] as ValueId;
      else if (p?.kind === "op" && p.label === ",")
        x = (p.order === 1 ? p.inputs[p.inputs.length - 2] : p.inputs[p.inputs.length - 1]) as
          | ValueId
          | undefined;
      else x = undefined;
    }
  }

  for (const n of g.nodes) {
    const label = n.label ?? "";
    const ordered = n.order === 1;
    const ins = (ordered ? n.inputs.slice(0, -1) : n.inputs) as ValueId[];
    if (n.kind === "diamond-source" && n.diamond?.symbol !== "arguments") {
      const v = n.outputs[0] as ValueId;
      const usedAsData = g.nodes.some(
        (m) =>
          (m.order === 1 ? m.inputs.slice(0, -1) : m.inputs).includes(v) && !calleeValues.has(v),
      );
      if (usedAsData || g.obs.includes(v))
        throw new Impure(`reads ${n.diamond?.symbol ?? "a free name"}, which may change`);
      continue;
    }
    if (n.closure !== undefined) {
      // A closure's own writes, to what it captures: its captured parameters are its first ones.
      const captured = new Map<number, ReadonlySet<string>>();
      ins.forEach((v, i) => captured.set(i, new Set(readFrom(of(v)))));
      analyse(n.closure, captured, resolveCallee, writes);
      continue;
    }
    if (n.kind !== "op") continue;
    if (label === "NewExpression") throw new Impure("constructs with new");
    if (label.startsWith("await") || label.startsWith("yield"))
      throw new Impure(`${label} suspends`);
    if (label === "delete" || (label.endsWith("=") && label !== "=")) {
      written(ins[0], label);
      continue;
    }
    if (!isCall(label)) continue;
    const chain = calleeChain(ins[0] as ValueId);
    if (chain === undefined) throw new Impure("calls a value it does not resolve to a free name");
    const summary = resolveCallee(chain.symbol, chain.path);
    const name = [chain.symbol, ...chain.path].join(".");
    if (summary === undefined) throw new Impure(`calls ${name}, which is not established`);
    const args = ins.slice(1);
    for (const a of args)
      if (of(a).has("fn")) throw new Impure(`passes a function it makes to ${name}`);
    for (const j of summary.writes) written(args[j], `${name} (argument ${j})`);
  }
}
