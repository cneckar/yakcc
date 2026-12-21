// SPDX-License-Identifier: Apache-2.0
// A `var` a loop's body declares is the function's (#2128): the `private` package's
// `do var uniqueKey = …; while (hasOwn.call(uniqueKeys, uniqueKey)); return uniqueKeys[uniqueKey] = …`
// lost the name, so the condition and the return read undefined, and the second call never ended.
// Each case runs lifted and emitted, and in Node, and returns the same.
import { ts } from "ts-morph";
import { describe, expect, it } from "vitest";
import { emitTypeScript } from "./emit-ts.js";
import { liftAtom } from "./lift.js";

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
    name: "private's makeUniqueKey: an unbraced do body's var, read by the condition and after",
    source:
      "function f(keys) { var n = 0; do var key = 'k' + (n++); while (Object.prototype.hasOwnProperty.call(keys, key)); return keys[key] = key; }",
    args: [{ k0: 1, k1: 1 }],
  },
  {
    name: "a braced do body's var, read after the loop",
    source: "function f(xs) { var i = 0; do { var k = xs[i++]; } while (k < 3); return k; }",
    args: [[1, 2, 5, 7]],
  },
  {
    name: "an unbraced while body's var, read after the loop",
    source: "function f(xs) { var i = 0; while (i < xs.length) var k = xs[i++]; return k; }",
    args: [[4, 6, 9]],
  },
  {
    name: "a for body's var in a nested if, read after the loop",
    source:
      "function f(xs) { for (var i = 0; i < xs.length; i++) { if (xs[i] > 2) { var last = xs[i]; } } return [i, last]; }",
    args: [[1, 3, 2, 8]],
  },
  {
    name: "a for-of body's var read in the next pass before it is declared",
    source:
      "function f(xs) { var out = []; for (var x of xs) { out.push(prev); var prev = x; } return out.join(','); }",
    args: [[1, 2, 3]],
  },
  {
    name: "a labelled loop whose body's var is read after it",
    source:
      "function f(xs) { outer: for (var i = 0; i < xs.length; i++) { for (var j = 0; j < 2; j++) { var hit = xs[i] * j; if (hit > 5) break outer; } } return hit; }",
    args: [[1, 4, 9]],
  },
  {
    name: "a while body's var read by a closure made after the loop",
    source:
      "function f(n) { while (n > 0) { var seen = n; n--; } var get = function () { return seen; }; return get(); }",
    args: [3],
  },
];

describe("a var a loop's body declares is the function's (#2128)", () => {
  for (const c of CASES)
    it(c.name, () => {
      // Each side its own copy of the arguments: a case may write to them.
      expect(run(c.source, ...structuredClone(c.args))).toEqual(
        native(c.source, ...structuredClone(c.args)),
      );
    });

  it("private's makeUniqueKey called twice returns, as in Node", () => {
    const twice =
      "function f() { var keys = {}; var n = 0; function make() { do var key = 'k' + (n++ % 3); while (Object.prototype.hasOwnProperty.call(keys, key)); return keys[key] = key; } return [make(), make(), make()].join(','); }";
    expect(run(twice)).toBe(native(twice));
  });

  it("a body var used only within its pass still runs as it did", () => {
    const local =
      "function f(xs) { var t = 0; for (var i = 0; i < xs.length; i++) { var d = xs[i] * 2; t += d; } return t; }";
    expect(run(local, [1, 2, 3])).toBe(native(local, [1, 2, 3]));
  });
});
