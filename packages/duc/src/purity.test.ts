// SPDX-License-Identifier: Apache-2.0
// #2022 rule 7: which argument objects a function may write, established from its graph.
import { describe, expect, it } from "vitest";
import { knownHelper } from "./helpers.js";
import { liftAtom } from "./lift.js";
import { type CalleeResolver, purityOf } from "./purity.js";
import { packGraph } from "./store.js";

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
});
