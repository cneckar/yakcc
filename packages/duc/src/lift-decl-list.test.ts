// SPDX-License-Identifier: Apache-2.0
// A statement that declares several names, one of them a function (#2351, found by lane:c in a
// native build): `const o = { a: 1 }, f = function g() {}` lifted as the function alone, so `o` was
// never declared; and `const f = function g() {}` took the variable's name, where the function's
// `name` is its own. Both are module statements now, which declare every name and keep `g`.
import { describe, expect, it } from "vitest";
import { emitTypeScript } from "./emit-ts.js";
import { atomShape, liftAtom } from "./lift.js";

/** The emitted module run, its declared names' values read back. */
const run = (source: string, names: readonly string[]): unknown[] => {
  const code = emitTypeScript(liftAtom(source)).replace(/^export \{ \w+ \};$/gm, "");
  return new Function(`${code}; return [${names.join(", ")}];`)() as unknown[];
};

describe("a declaration list with a function in it (#2351)", () => {
  it("declares every name, not the function alone", () => {
    const src = "const o = { a: 1 }, f = function g(x) { return x; };";
    expect(atomShape(src)).toEqual({ kind: "statement", names: ["o", "f"] });
    const [o, f] = run(src, ["o", "f"]) as [{ a: number }, (x: number) => number];
    expect(o).toEqual({ a: 1 });
    expect(f(3)).toBe(3);
    expect(f.name).toBe("g");
  });

  it("let, and an anonymous function after the other names", () => {
    const src = "let q = 5, k = function (x) { return x + q; };";
    expect(atomShape(src)).toEqual({ kind: "statement", names: ["q", "k"] });
    const [q, k] = run(src, ["q", "k"]) as [number, (x: number) => number];
    expect(q).toBe(5);
    expect(k(1)).toBe(6);
  });

  it("a named function expression keeps its own name", () => {
    const src = "const f = function g(x) { return x; };";
    expect(atomShape(src)).toEqual({ kind: "statement", names: ["f"] });
    const [f] = run(src, ["f"]) as [(x: number) => number];
    expect(f.name).toBe("g");
  });

  it("one function, named as its variable or not named, is still the function", () => {
    for (const src of [
      "const f = function f(x) { return x; };",
      "const f = function (x) { return x; };",
      "const f = (x) => x;",
    ])
      expect(atomShape(src)).toEqual({ kind: "function", name: "f" });
  });
});
