// SPDX-License-Identifier: Apache-2.0
// #2022 rule 7: which argument objects a function may write, established from its graph.
import { describe, expect, it } from "vitest";
import { knownHelper } from "./helpers.js";
import { liftAtom } from "./lift.js";
import { type CallSummary, type CalleeResolver, purityOf } from "./purity.js";
import { packGraph } from "./store.js";
import type { DucGraph, DucNode } from "./types.js";

const TYPEOF =
  'function _typeof(o) { "@babel/helpers - typeof"; return _typeof = "function" == typeof Symbol && "symbol" == typeof Symbol.iterator ? function (o) { return typeof o; } : function (o) { return o && "function" == typeof Symbol && o.constructor === Symbol && o !== Symbol.prototype ? "symbol" : typeof o; }, _typeof(o); }';

/** Resolves `_typeof` to the helper its graph is, as a caller resolving links would. */
const helpers: CalleeResolver = (symbol, path) =>
  symbol === "_typeof" && path.length === 0
    ? knownHelper(packGraph(liftAtom(TYPEOF)).identity)
    : undefined;

const purity = (src: string, resolve: CalleeResolver = () => undefined) =>
  purityOf(liftAtom(src), resolve);

describe("purityOf (#2022 rule 7)", () => {
  it("validator's merge, as Babel ships it, writes its first argument and nothing else", () => {
    const merge = `function merge() {
  var obj = arguments.length > 0 && arguments[0] !== undefined ? arguments[0] : {};
  var defaults = arguments.length > 1 ? arguments[1] : undefined;
  if (_typeof(obj) !== 'object' || obj === null) {
    obj = {};
  }
  for (var key in defaults) {
    if (typeof obj[key] === 'undefined') {
      obj[key] = defaults[key];
    }
  }
  return obj;
}`;
    expect(purity(merge, helpers)).toEqual({ pure: true, writes: [0] });
    // Without the helper known, `_typeof` is a call nothing establishes.
    expect(purity(merge)).toMatchObject({ pure: false, reason: expect.stringMatching(/_typeof/) });
  });

  it("writes to its parameters' objects, through reads, loops, arguments and closures", () => {
    expect(purity("function f(a, b) { b.x = 1; return a; }")).toEqual({ pure: true, writes: [1] });
    expect(purity("function f(a, b) { b.inner.list[0] = a; }")).toEqual({
      pure: true,
      writes: [1],
    });
    expect(
      purity("function f(a, b) { let o = a; for (const k in b) { o[k] = b[k]; } return o; }"),
    ).toEqual({ pure: true, writes: [0] });
    expect(purity("function f() { arguments[1].x = 1; }")).toEqual({ pure: true, writes: [1] });
    expect(purity("function f(a) { const g = function () { a.x = 1; }; return g; }")).toEqual({
      pure: true,
      writes: [0],
    });
    expect(purity("function f(a) { const o = { k: a }; o.k = 2; delete o.k; return o; }")).toEqual({
      pure: true,
      writes: [],
    });
  });

  it("a callee's writes land on what the caller passes", () => {
    const fill: CalleeResolver = (s) => (s === "fill" ? { writes: [0] } : undefined);
    expect(purity("function f(a, b) { fill(b, a); return a; }", fill)).toEqual({
      pure: true,
      writes: [1],
    });
    expect(purity("function f(a) { fill({}, a); return a; }", fill)).toEqual({
      pure: true,
      writes: [],
    });
  });

  it("refuses what it cannot establish", () => {
    const refused = [
      // Module state: written, or read as data (it may change between calls).
      "function f(a) { CACHE.x = a; }",
      "function f(a) { return a + LIMIT; }",
      // A call it does not resolve: a callback, a method of an argument, an unknown free name.
      "function f(a, cb) { return cb(a); }",
      "function f(a) { return a.push(1); }",
      "function f(a) { return g(a); }",
      // A call's result written: whose object it is, is not known.
      "function f(a) { const r = make(a); r.x = 1; }",
      // A function it makes, handed to a callee that may call it.
      "function f(a) { return each(a, function (x) { a.y = x; }); }",
      "function f(a) { return new Date(a); }",
      "async function f(a) { return await a; }",
    ];
    const lenient: CalleeResolver = (s) =>
      s === "make" || s === "each" ? { writes: [] } : undefined;
    for (const src of refused) expect(purity(src, lenient).pure, src).toBe(false);
  });

  it("a function a module makes: its captures are module state; a cell's helper is called through it", () => {
    // validator 13.15's util/merge.js as it ships: `_typeof` reassigns its own binding, so the module
    // keeps it in a cell that `merge` captures.
    const module = liftAtom(`"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.default = merge;
${TYPEOF}
function merge() {
  var obj = arguments.length > 0 && arguments[0] !== undefined ? arguments[0] : {};
  var defaults = arguments.length > 1 ? arguments[1] : undefined;
  if (_typeof(obj) !== 'object' || obj === null) { obj = {}; }
  for (var key in defaults) { if (typeof obj[key] === 'undefined') { obj[key] = defaults[key]; } }
  return obj;
}
module.exports = exports.default;
module.exports.default = exports.default;
`);
    const { node, cells } = madeIn(module, "merge");
    expect(cells.get(0)).toMatchObject({ writes: [] });
    expect(
      purityOf(node.closure as DucGraph, () => undefined, { count: 1, called: new Map(), cells }),
    ).toEqual({ pure: true, writes: [0] });
    // Without the cell's helper established, calling through it is not.
    expect(
      purityOf(node.closure as DucGraph, () => undefined, { count: 1, called: new Map() }).pure,
    ).toBe(false);
  });

  it("a capture read as data, or written, is module state and fails", () => {
    for (const src of [
      "var limit = 3; function f(a) { return a.length > limit; } exports.f = f; limit = 4;",
      "var seen = {}; function f(a) { seen[a] = true; return a; } exports.f = f;",
    ]) {
      const { node } = madeIn(liftAtom(src), "f");
      expect(
        purityOf(node.closure as DucGraph, () => undefined, {
          count: node.inputs.length,
          called: new Map(),
        }).pure,
        src,
      ).toBe(false);
    }
  });
});

/** The closure node a module makes under `name`, and the helpers held in the cells it captures. */
function madeIn(
  module: DucGraph,
  name: string,
): { node: DucNode; cells: Map<number, CallSummary> } {
  const producer = new Map(module.nodes.flatMap((n) => n.outputs.map((v) => [v, n] as const)));
  const node = module.nodes.find((n) => n.closure !== undefined && n.name === name) as DucNode;
  const cells = new Map<number, CallSummary>();
  node.inputs.forEach((v, i) => {
    if (producer.get(v)?.label !== 'object:["value"]') return;
    const assigned = module.nodes
      .filter((w) => w.label === ".value=" && w.inputs[0] === v)
      .map((w) => producer.get(w.inputs[1] as never)?.closure);
    const helper =
      assigned.length === 1 && assigned[0] !== undefined
        ? knownHelper(packGraph(assigned[0]).identity)
        : undefined;
    if (helper !== undefined) cells.set(i, helper);
  });
  return { node, cells };
}
