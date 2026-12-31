// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { examplesStateResults, fittingFunction, pureFunction } from "./written-fits.js";

const SQ = `/** Sum of squares. */
export function sq(xs: number[]): number {
  let t = 0;
  for (const x of xs) t += square(x);
  return t;
}
function square(x: number): number {
  return x * x;
}
`;
const EX = [{ args: [[1, 2]], returns: 5 }];

describe("pureFunction (the steward, #1667 16:00 UTC 12-31)", () => {
  it("a function that reads only its parameters, pure globals and pure helpers is pure", () => {
    expect(pureFunction(SQ, "sq")).toEqual({ pure: true, helpers: ["square"] });
    expect(pureFunction("export function m(a: number) { return Math.max(a, 0); }", "m").pure).toBe(
      true,
    );
    expect(pureFunction("const K = 3;\nexport const f = (x: number) => x * K;", "f").pure).toBe(
      true,
    );
  });
  it("randomness, the clock, I/O, outside state and async are not", () => {
    for (const [code, name] of [
      ["export function r() { return Math.random(); }", "r"],
      ["export function d() { return Date.now(); }", "d"],
      ["export function l(x: number) { console.log(x); return x; }", "l"],
      ["let n = 0;\nexport function c() { n++; return n; }", "c"],
      ["const seen: number[] = [];\nexport function p(x: number) { seen.push(x); return x; }", "p"],
      ["const box = { v: 0 };\nexport function s(x: number) { box.v = x; return x; }", "s"],
      ["export async function a(x: number) { return x; }", "a"],
      ["export function g(x: number) { return globalThis.foo ?? x; }", "g"],
    ] as const)
      expect(pureFunction(code, name).pure, code).toBe(false);
  });
});

describe("fittingFunction", () => {
  it("takes the function that reproduces every example, with only the helpers it calls", () => {
    const r = fittingFunction(`export function other(s: string) { return s; }\n${SQ}`, EX);
    expect("fits" in r && r.fits.name).toBe("sq");
    const src = "fits" in r ? r.fits.source : "";
    expect(src).toContain("export function sq");
    expect(src).toContain("function square");
    expect(src).not.toContain("other");
    expect(src).toContain("/** Sum of squares. */");
  });
  it("nothing when no function reproduces them, when it is impure, or when the examples state nothing", () => {
    expect("fits" in fittingFunction(SQ, [{ args: [[1, 2]], returns: 6 }])).toBe(false);
    expect(
      fittingFunction(
        `let n = 0;\nexport function sq(xs: number[]) { n++; return xs.reduce((a, x) => a + x * x, 0); }`,
        EX,
      ),
    ).toMatchObject({ why: expect.stringMatching(/not pure/) });
    expect(examplesStateResults([{ args: [1] }])).toBe(false);
    expect(examplesStateResults([])).toBe(false);
  });
});
