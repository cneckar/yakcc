// SPDX-License-Identifier: Apache-2.0
//
// The source's names for a graph's values (DEC-CONTRACT-SOURCE-NAMES-001). The emitter names a
// value by its graph id (`$v12`, `$n15_v1` inside closure n15); the lift's origins say what the
// source called it. This reads them off a canonical graph into the map a contract carries as
// `names`, so every registry holding the contract emits the same names. Names are never identity.

import { freeNamesOf } from "./emit-ts.js";
import { RETURNED_NAME, RETURN_VALUE_NAME } from "./lift.js";
import type { DucGraph, DucNode } from "./types.js";

/** A name a value can be written by: an ASCII identifier, none the emitter writes (`$`). */
const PLAIN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Words that cannot be a binding's name in strict code, or that the emitter means otherwise. `get`,
 * `set` and `of` are not among them: a binding of that name reads and writes as itself wherever the
 * emitter writes one (#2348, the steward's 04:45 12-26: reserved by position, not by word). `async`
 * is: written bare as a `for … of` loop's target it does not parse.
 */
const NOT_A_NAME = new Set(
  (
    "break case catch class const continue debugger default delete do else enum export extends " +
    "false finally for function if import in instanceof new null return super switch this throw " +
    "true try typeof var void while with yield let static implements interface package private " +
    "protected public await arguments eval undefined NaN Infinity async"
  ).split(" "),
);

/** The emitter's own names, which a source name never takes. */
const EMITTER = new Set(["Fn_", "Self_", RETURNED_NAME, RETURN_VALUE_NAME]);

/** Origins whose text is the source's name for the node's value. */
const NAMED_KINDS = new Set(["Parameter", "Capture", "LoopCarry", "LoopElement", "IfJoin"]);

/** Whether `name` can be written as a value's name in emitted code. */
export function isSourceName(name: string): boolean {
  return PLAIN.test(name) && !NOT_A_NAME.has(name) && !EMITTER.has(name);
}

/** Whether `key` is the emitter's own name for a value: `$v3`, or `$n2_v3` inside closure n2. */
export function isEmitterValueName(key: string): boolean {
  return /^\$(?:n\d+_)*v\d+$/.test(key);
}

/**
 * The source's name for a node's first value, from its origin, if it gives one. A literal's is not
 * taken: the emitter writes a literal where it is used, never as a binding, and `let sum = 0` names
 * the loop's carried `sum` too, which is a binding.
 */
function nameOf(node: DucNode): string | undefined {
  const o = node.origin;
  if (o === undefined || node.kind === "literal-source") return undefined;
  if (o.name !== undefined) return o.name;
  return NAMED_KINDS.has(o.kind) ? o.text : undefined;
}

/**
 * The source's names for a canonical graph's values, keyed by the emitter's name for each (`$v12`,
 * `$n15_v1`), in the graph's canonical order. Only a name the source gave: never one made up. Every
 * value the lift gives a variable's name has it, so a variable the source reassigns names each of
 * its values (its joins, its loop carries, a reassigned parameter) and a name may repeat within a
 * function (steward, #2348 12-24 19:10). None is a name the graph reads free, declares as a
 * function or class (but a function that can name itself), or the emitter reserves. The emitter
 * decides which values of one name it writes as one `let`, and writes its own name where a name
 * cannot be used; the text it writes lifts back to the same graph either way.
 */
export function sourceNamesOf(graph: DucGraph): Record<string, string> {
  const out: Record<string, string> = {};
  const free = freeNamesOf(graph);
  const declared = new Set<string>();
  const declaredIn = (g: DucGraph): void => {
    for (const n of g.nodes) {
      // A function (not an arrow) that does not read itself is written naming itself,
      // `function path(..)`, where a value holds its name, so it does not keep the name from one
      // (path-to-regexp's `compile(path)` returns `function path(..)`, #2348).
      const selfNaming =
        n.closure !== undefined &&
        n.label !== "closure" &&
        n.label !== "async closure" &&
        !n.closure.nodes.some((x) => x.label === "function-self");
      if (n.name !== undefined && !selfNaming) declared.add(n.name);
      if (n.closure !== undefined) declaredIn(n.closure);
    }
  };
  declaredIn(graph);
  const walk = (g: DucGraph, prefix: string): void => {
    for (const n of g.nodes) {
      const name = nameOf(n);
      const v = n.outputs[0];
      if (
        v !== undefined &&
        name !== undefined &&
        isSourceName(name) &&
        // A function's own value is the binding it is named by, not a value beside it.
        !(n.closure !== undefined && n.name === name) &&
        !free.has(name) &&
        !declared.has(name)
      ) {
        out[`$${prefix}${v}`] = name;
      }
      if (n.closure !== undefined) walk(n.closure, `${prefix}${n.id}_`);
    }
  };
  walk(graph, "");
  return out;
}
