// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  type ModuleIndexLike,
  SCAN_LINES,
  pinBehaviorIndex,
  scanWritten,
  signatureTypes,
  typedArgs,
  writtenFunctions,
} from "./missed-reuse.js";

// Two stored roots: a checksum over bytes, and a slug maker over text.
const pin: ModuleIndexLike = {
  entries: [
    {
      id: "lib@1.0.0/sum.js#checksum",
      pkg: "lib@1.0.0",
      sourceFile: "sum.js",
      name: "checksum",
      text: "lib@1.0.0 › checksum(bytes: ArrayLike<number>) → number [entry]\nno host APIs",
      closure: ["lib@1.0.0/sum.js#checksum", "lib@1.0.0/sum.js#mix"],
    },
    {
      id: "lib@1.0.0/slug.js#slug",
      pkg: "lib@1.0.0",
      sourceFile: "slug.js",
      name: "slug",
      text: "lib@1.0.0 › slug(text: string) → string [entry]\nno host APIs",
      closure: ["lib@1.0.0/slug.js#slug"],
    },
  ],
  sources: {
    "lib@1.0.0/sum.js#checksum":
      "const checksum = (bytes) => { let h = 7; for (let i = 0; i < bytes.length; i++) h = mix(h, bytes[i]); return h >>> 0; };",
    "lib@1.0.0/sum.js#mix": "function mix(h, b) { return Math.imul(h ^ b, 16777619); }",
    "lib@1.0.0/slug.js#slug":
      "function slug(text) { return text.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); }",
  },
};

// The checksum written by hand, over more lines.
const byHand = `export function solve(data: Uint8Array): number {
  let h = 7;
  for (let i = 0; i < data.length; i++) {
    h = step(h, data[i]);
  }
  return h >>> 0;
}
function step(h: number, b: number): number {
  return Math.imul(h ^ b, 16777619);
}
`;

describe("the missed-reuse scan (#2793 P3)", () => {
  it("draws arguments by the kind of each declared type, and none for a type it cannot read", () => {
    const bytes = typedArgs(["Uint8Array"]);
    expect(bytes.length).toBeGreaterThanOrEqual(10);
    expect(bytes.every((a) => typeof a[0] === "object" && a[0] !== null && "$bytes" in a[0])).toBe(
      true,
    );
    expect(
      typedArgs(["string", "number"]).every(
        ([s, n]) => typeof s === "string" && typeof n === "number",
      ),
    ).toBe(true);
    expect(typedArgs(["number[]"])[0]).toEqual([[1, 2, 3]]);
    expect(typedArgs(["Options"])).toEqual([]);
    expect(typedArgs([])).toEqual([]);
  });

  it("reads parameter types from a catalog line, generics and all", () => {
    expect(signatureTypes(pin.entries[0]?.text ?? "", "checksum")).toEqual(["ArrayLike<number>"]);
    expect(signatureTypes("p › f(a: Map<string, number>, b?: string) → x", "f")).toEqual([
      "Map<string, number>",
      "string",
    ]);
    expect(signatureTypes("p › g() → x", "g")).toEqual([]);
    expect(signatureTypes("p › g() → x", "h")).toBeNull();
  });

  it("measures a written function with the file's functions it calls", () => {
    const fns = writtenFunctions(byHand);
    const solve = fns.find((f) => f.name === "solve");
    expect(solve?.paramTypes).toEqual(["Uint8Array"]);
    expect(solve?.lines).toBe(10);
    expect(fns.find((f) => f.name === "step")?.lines).toBe(3);
    expect(SCAN_LINES).toBe(15);
  });

  it("gives each pinned root its own examples, run on its own code", () => {
    const { index, skipped } = pinBehaviorIndex(pin);
    expect(skipped).toEqual([]);
    const sum = index.entries.find((e) => e.name === "checksum");
    expect(sum?.examples.length).toBeGreaterThanOrEqual(10);
    expect(sum?.examples.every((x) => x.run.ok)).toBe(true);
  });

  it("finds a hand-written rewrite of a stored root, by bytes alone", async () => {
    const { index } = pinBehaviorIndex(pin);
    const s = await scanWritten(byHand, index, [], 5);
    expect(s.missed).toEqual([{ name: "solve", atom: "lib@1.0.0/sum.js#checksum" }]);
  });

  it("counts it as reuse, not a missed one, when the session fetched that root", async () => {
    const { index } = pinBehaviorIndex(pin);
    const s = await scanWritten(byHand, index, ["lib@1.0.0/sum.js#checksum"], 5);
    expect(s.missed).toEqual([]);
    expect(s.functions.find((f) => f.name === "solve")?.fetched).toBe(true);
  });

  it("does not flag a near variant: one that differs on an input tried", async () => {
    const { index } = pinBehaviorIndex(pin);
    // Keeps underscores, which the stored slug turns into a dash.
    const variant = `export function solve(text: string): string {
  const lower = text.toLowerCase().trim();
  const dashed = lower.replace(/[^a-z0-9_]+/g, "-");
  return dashed.replace(/^-|-$/g, "");
}`;
    const s = await scanWritten(variant, index, [], 1);
    expect(s.missed).toEqual([]);
  });

  it("leaves out functions under the line rule, and says why code does not load", async () => {
    const { index } = pinBehaviorIndex(pin);
    expect((await scanWritten(byHand, index)).functions).toEqual([]);
    const s = await scanWritten(
      'import x from "y";\nexport function solve(a: string) { return x(a); }',
      index,
      [],
      1,
    );
    expect(s.functions[0]?.unchecked).toMatch(/code_not_loadable/);
  });
});
