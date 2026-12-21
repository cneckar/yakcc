// SPDX-License-Identifier: Apache-2.0
// A `var` a `for` header declares, read by a function in its scope (#2128: babel-traverse's
// `for (var _iterator = …, _isArray = …, _i = 0; ;)` read by `var _loop2 = function () { … }`).
// The `var` is the function's, not the loop's: the lifted graph reads the scope's binding, and the
// emitted function returns what the source does.
import { ts } from "ts-morph";
import { describe, expect, it } from "vitest";
import { emitTypeScript } from "./emit-ts.js";
import { atomShape, declaredNamesOf, liftAtom } from "./lift.js";

const run = (source: string, ...args: unknown[]): unknown => {
  const code = ts.transpileModule(emitTypeScript(liftAtom(source)), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const f = new Function(`${code.replace(/^export /m, "")}; return f;`)() as (
    ...a: unknown[]
  ) => unknown;
  return f(...args);
};
const native = (source: string, ...args: unknown[]): unknown =>
  (new Function(`${source}; return f;`)() as (...a: unknown[]) => unknown)(...args);

const CASES: { name: string; source: string; args: unknown[] }[] = [
  {
    name: "babel's _loop2 shape: the closure is declared before the loop",
    source:
      "function f(xs) { var seen = []; var step = function () { seen.push(_isArray ? xs[_i] : -1); }; for (var _it = xs, _isArray = Array.isArray(_it), _i = 0; _i < 2; _i++) { step(); } return seen.join(','); }",
    args: [[7, 8, 9]],
  },
  {
    name: "a closure in the body reads the counter",
    source:
      "function f() { var seen = []; var step = function () { seen.push(k); }; for (var k = 0; k < 3; k++) { step(); } return seen.join(','); }",
    args: [],
  },
  {
    name: "a labelled loop, the closure after it",
    source:
      "function f() { var out = 0; outer: for (var i = 0; i < 4; i++) { if (i === 2) break outer; out += i; } var get = function () { return i; }; return [out, get()].join(','); }",
    args: [],
  },
];

describe("a for header's var that a function reads (#2128)", () => {
  for (const c of CASES)
    it(c.name, () => {
      expect(run(c.source, ...c.args)).toEqual(native(c.source, ...c.args));
    });

  it("a loop no function reads the names of still runs as it did", () => {
    const loop = "function f() { var t = 0; for (var k = 0; k < 3; k++) { t += k; } return t; }";
    expect(run(loop)).toBe(native(loop));
  });
});

describe("atomShape names a hoisted header's names, as the lift declares them (#2128)", () => {
  // base64-js's shape: a top-level `for (var i = 0, len = …)`, and functions that name `i` and `len`.
  const BASE64 = [
    "var lookup = [];",
    "var code = 'ABCD';",
    "for (var i = 0, len = code.length; i < len; ++i) { lookup[i] = code[i]; }",
    "function at(n) { var i = n; var len = 1; return lookup[i].length * len; }",
    "module.exports = at;",
  ].join("\n");

  it("a module whose function reuses the names", () => {
    const shape = atomShape(BASE64);
    expect(shape.kind).toBe("statement");
    expect(shape.kind === "statement" ? shape.names : []).toEqual(
      declaredNamesOf(liftAtom(BASE64)),
    );
  });

  it("a module with no function naming them: the header's names are still the module's", () => {
    const plain = "var t = 0;\nfor (var k = 0; k < 3; k++) { t += k; }\nmodule.exports = t;";
    const shape = atomShape(plain);
    expect(shape.kind === "statement" ? shape.names : []).toEqual(declaredNamesOf(liftAtom(plain)));
    expect(declaredNamesOf(liftAtom(plain))).toContain("k");
  });

  it("a top-level loop lifted as its own statement declares its header's names", () => {
    // A program lifted a statement at a time (`yakcc build --native`): a later statement reads `i`.
    const loop = "for (var i = 0, len = 3; i < len; ++i) { total += i; }";
    expect(declaredNamesOf(liftAtom(loop))).toEqual(["i", "len"]);
    const shape = atomShape(loop);
    expect(shape.kind === "statement" ? shape.names : []).toEqual(["i", "len"]);
  });
});
