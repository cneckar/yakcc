// SPDX-License-Identifier: Apache-2.0
/**
 * A Python slice with a step (#1652): `s[::-1]`, `xs[1::2]`, raised with Python's own index rules
 * (PySlice_AdjustIndices) and checked against CPython on every start, stop and step in a range,
 * on strings (with a character outside the BMP, taken whole) and on lists.
 */
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { pythonAst, raisePythonFunction } from "./raise-py.js";

const python = (() => {
  try {
    execFileSync("python3", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const BOUNDS: (number | null)[] = [null, -9, -6, -5, -3, -1, 0, 1, 2, 4, 5, 6, 9];
const STEPS = [-7, -3, -2, -1, 1, 2, 3, 7];
const VALUES: (string | number[])[] = ["", "abcde", "a😀bc", [1, 2, 3, 4, 5], []];

describe.skipIf(!python)("a Python slice with a step (#1652)", () => {
  it("is CPython's on every bound and step, for strings and lists", () => {
    const ts = raisePythonFunction(pythonAst("def f(s, a, b, c):\n    return s[a:b:c]\n"));
    // The raised function is JavaScript as it stands (no annotations).
    const f = new Function(`${ts.replace(/^export /, "")}\nreturn f;`)() as (
      ...args: unknown[]
    ) => unknown;
    const cases: [string | number[], number | null, number | null, number][] = [];
    for (const v of VALUES)
      for (const a of BOUNDS)
        for (const b of BOUNDS) for (const c of STEPS) cases.push([v, a, b, c]);
    const expected = JSON.parse(
      execFileSync(
        "python3",
        [
          "-c",
          "import json,sys\ncases=json.load(sys.stdin)\nprint(json.dumps([v[a:b:c] for v,a,b,c in cases]))",
        ],
        { input: JSON.stringify(cases), encoding: "utf8", maxBuffer: 1 << 26 },
      ),
    ) as unknown[];
    const got = cases.map(([v, a, b, c]) => f(v, a, b, c));
    expect(got).toEqual(expected);
  });

  it("raises on a zero step, as CPython does", () => {
    const ts = raisePythonFunction(pythonAst("def f(s):\n    return s[::0]\n"));
    const f = new Function(`${ts.replace(/^export /, "")}\nreturn f;`)() as (s: string) => unknown;
    expect(() => f("abc")).toThrow("slice step cannot be zero");
  });

  it("reverses a string: is_palindrome", () => {
    const ts = raisePythonFunction(
      pythonAst("def is_palindrome(s):\n    return s == s[::-1]\n"),
      "is_palindrome",
    );
    const f = new Function(`${ts.replace(/^export /, "")}\nreturn f;`)() as (s: string) => unknown;
    expect([f("level"), f("ab"), f("a😀a"), f("")]).toEqual([true, false, true, true]);
  });
});
