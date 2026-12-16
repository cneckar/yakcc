// SPDX-License-Identifier: Apache-2.0
/**
 * How a graph uses a value (#2128): only through reads of named members (`m.a`, `m?.b`), or bound
 * as module names (`var m = …`), or in some other way, which reads it whole. A closure that
 * captures the value is followed into, as is a loop that reads it as an invariant. Anything this
 * does not recognize (a call that receives it, a computed key, a spread, a return, a selection, a
 * write to one of its members) reads it whole: refuse to narrow, never guess.
 */
import type { DucGraph, DucNode, ValueId } from "./types.js";

export interface MemberUses {
  /** The member names read, when the value is used only through them and bindings. */
  readonly members: ReadonlySet<string>;
  /** The module names it is bound as (`declares:[…]`): their readers say what is read of it. */
  readonly binds: ReadonlySet<string>;
  /** It is used some other way: every member may be read. */
  readonly whole: boolean;
}

/** A member read's name (`.f`, `?.f`), or undefined for any other label (a write `.f=` too). */
function memberName(label: string | undefined): string | undefined {
  if (label === undefined || label.endsWith("=")) return undefined;
  if (label.startsWith("?.") && label.length > 2) return label.slice(2);
  return label.startsWith(".") && label.length > 1 ? label.slice(1) : undefined;
}

/** The names a `declares:[…]` node binds, or undefined. */
export function declaresOf(label: string | undefined): string[] | undefined {
  if (label === undefined || !label.startsWith("declares:")) return undefined;
  try {
    const names = JSON.parse(label.slice("declares:".length)) as unknown;
    return Array.isArray(names) && names.every((n) => typeof n === "string")
      ? (names as string[])
      : undefined;
  } catch {
    return undefined;
  }
}

/** A closure graph's parameter value at an index (its captures come first). */
function paramOf(g: DucGraph, index: number): ValueId | undefined {
  for (const n of g.nodes)
    if (n.kind === "param-source" && n.label === String(index)) return n.outputs[0];
  return undefined;
}

/** The inputs of a node that carry data: an ordered node's last input is its heap token. */
const dataInputs = (n: DucNode): readonly ValueId[] =>
  n.order === 1 ? n.inputs.slice(0, -1) : n.inputs;

/** How `graph` uses each of `values` (the same value, read in several places), together. */
export function memberUses(graph: DucGraph, values: readonly ValueId[]): MemberUses {
  const members = new Set<string>();
  const binds = new Set<string>();
  let whole = false;
  const seen = new Set<string>();
  const visit = (g: DucGraph, v: ValueId, depth: number): void => {
    if (whole) return;
    const key = `${depth}:${v}`;
    if (seen.has(key) || depth > 32) {
      if (depth > 32) whole = true;
      return;
    }
    seen.add(key);
    if (g.obs.includes(v)) {
      // Returned, or the statement's observation: read whole by whoever gets it.
      whole = true;
      return;
    }
    for (const n of g.nodes) {
      const data = dataInputs(n);
      if (!data.includes(v)) continue;
      const declared = declaresOf(n.label);
      if (declared !== undefined) {
        // Bound as module names: the binding is the one whose value this is.
        const at = n.inputs.indexOf(v);
        const named = declared.length === n.inputs.length ? declared[at] : undefined;
        if (named === undefined) {
          whole = true;
          return;
        }
        binds.add(named);
        continue;
      }
      if (n.closure !== undefined) {
        // Captured: its uses inside the closure, where it is the parameter at its input's index.
        for (const [i, input] of n.inputs.entries()) {
          if (input !== v) continue;
          const p = paramOf(n.closure, i);
          if (p === undefined) {
            whole = true;
            return;
          }
          visit(n.closure, p, depth + 1);
        }
        continue;
      }
      if (n.kind === "loop" && n.loop !== undefined) {
        // An invariant of a loop: its uses in the body. A carried value is read whole.
        const carries = n.loop.carry.length;
        for (const [i, input] of n.inputs.entries()) {
          if (input !== v) continue;
          const inner = i >= carries ? n.loop.invariant[i - carries] : undefined;
          if (inner === undefined) {
            whole = true;
            return;
          }
          visit(g, inner, depth + 1);
        }
        continue;
      }
      const name = memberName(n.label);
      if (name !== undefined && data[0] === v && data.length === 1) {
        members.add(name);
        continue;
      }
      whole = true;
      return;
    }
  };
  for (const v of values) visit(graph, v, 0);
  return { members, binds, whole };
}

/** The values a graph reads a free name as (its diamond sources for `symbol`). */
export function freeValuesOf(graph: DucGraph, symbol: string): ValueId[] {
  const out: ValueId[] = [];
  for (const n of graph.nodes)
    if (n.kind === "diamond-source" && n.diamond?.symbol === symbol && n.outputs[0] !== undefined)
      out.push(n.outputs[0]);
  return out;
}

/** The values of `require("<spec>")` calls in a graph, by the literal specifier. */
export function requireCallsOf(graph: DucGraph): Map<string, ValueId[]> {
  const requireValues = new Set(freeValuesOf(graph, "require"));
  const literal = new Map<ValueId, string>();
  for (const n of graph.nodes)
    if (n.kind === "literal-source" && n.label !== undefined && n.outputs[0] !== undefined) {
      try {
        const v = JSON.parse(n.label) as unknown;
        if (typeof v === "string") literal.set(n.outputs[0], v);
      } catch {
        // Not a string literal.
      }
    }
  const out = new Map<string, ValueId[]>();
  for (const n of graph.nodes) {
    if (n.label !== "CallExpression") continue;
    const data = dataInputs(n);
    const callee = data[0];
    const spec = data[1] !== undefined ? literal.get(data[1]) : undefined;
    if (callee === undefined || !requireValues.has(callee) || spec === undefined) continue;
    if (data.length !== 2 || n.outputs[0] === undefined) continue;
    out.set(spec, [...(out.get(spec) ?? []), n.outputs[0]]);
  }
  return out;
}

/**
 * The names a module statement exports by writing them (`exports.a = …`, `module.exports.a = …`,
 * `Object.defineProperty(exports, "a", …)`), or undefined when it writes the module's exports in
 * another way (`module.exports = …`, a computed key, the object passed elsewhere): then any read
 * of the exports may read what it writes.
 */
export function exportWritesOf(graph: DucGraph): Set<string> | undefined {
  const exportsValues = new Set(freeValuesOf(graph, "exports"));
  const moduleValues = new Set(freeValuesOf(graph, "module"));
  // `module.exports` read: the exports object too.
  for (const n of graph.nodes) {
    const data = dataInputs(n);
    if (n.label === ".exports" && data.length === 1 && moduleValues.has(data[0] as ValueId))
      for (const o of n.outputs) exportsValues.add(o);
  }
  const objectValues = new Set(freeValuesOf(graph, "Object"));
  const definers = new Set<ValueId>();
  for (const n of graph.nodes) {
    const data = dataInputs(n);
    if (n.label === ".defineProperty" && data.length === 1 && objectValues.has(data[0] as ValueId))
      for (const o of n.outputs) definers.add(o);
  }
  const literal = new Map<ValueId, string>();
  for (const n of graph.nodes)
    if (n.kind === "literal-source" && n.label !== undefined && n.outputs[0] !== undefined) {
      try {
        const v = JSON.parse(n.label) as unknown;
        if (typeof v === "string") literal.set(n.outputs[0], v);
      } catch {
        // Not a string literal.
      }
    }
  const names = new Set<string>();
  for (const n of graph.nodes) {
    const data = dataInputs(n);
    // `module.exports = …`: the whole object replaced.
    if (n.label === ".exports=" && moduleValues.has(data[0] as ValueId)) return undefined;
    const uses = data.filter((v) => exportsValues.has(v));
    if (uses.length === 0) continue;
    const label = n.label ?? "";
    if (label.startsWith(".") && label.endsWith("=") && label.length > 2 && data[0] !== undefined) {
      if (!exportsValues.has(data[0])) return undefined; // stored as a value elsewhere
      if (data.slice(1).some((v) => exportsValues.has(v))) return undefined;
      names.add(label.slice(1, -1));
      continue;
    }
    if (
      label === "CallExpression" &&
      data[0] !== undefined &&
      definers.has(data[0]) &&
      data[1] !== undefined &&
      exportsValues.has(data[1]) &&
      data[2] !== undefined &&
      literal.has(data[2]) &&
      !data.slice(3).some((v) => exportsValues.has(v))
    ) {
      names.add(literal.get(data[2]) as string);
      continue;
    }
    if (memberName(label) !== undefined && data.length === 1) continue; // a read of a member
    return undefined;
  }
  return names;
}
