// SPDX-License-Identifier: Apache-2.0
// #2022 rule 7: a probe's emit tags each function a graph makes with where it is made, so a function
// a run gives back is found in the closure; an ordinary emit writes no such thing.
import { describe, expect, it } from "vitest";
import { emitTypeScript } from "./emit-ts.js";
import { liftAtom } from "./lift.js";

const SOURCE =
  "export function f(a: number): any { const g = function (x: number): number { return x + a; }; return g; }";

const load = (code: string): ((...a: unknown[]) => unknown) =>
  new Function(`${code.replace("export ", "")}; return f;`)() as (...a: unknown[]) => unknown;

describe("a probe's emit tags the functions a graph makes (#2022)", () => {
  it("with `tag`, each made function names its node; without, nothing is added", () => {
    const g = liftAtom(SOURCE);
    const tagged = emitTypeScript(g, undefined, { tag: "atom_x" });
    const made = load(tagged)(1) as { __yakccNode?: unknown } & ((x: number) => number);
    expect(made.__yakccNode).toMatch(/^atom_x:\$?n\d+$/);
    expect(made(2)).toBe(3);
    expect(Object.keys(made)).toEqual([]);
    expect(emitTypeScript(g)).not.toContain("__yakccNode");
  });
});
