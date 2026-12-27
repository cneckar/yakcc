// SPDX-License-Identifier: Apache-2.0
// The receive check of a declarations record (DEC-CONTRACT-DECLARATIONS-001 point 5): what it
// stores, and each counterexample it refuses.
import { describe, expect, it } from "vitest";
import { declarationsRefusal } from "./declarations.js";

const DAG = [
  "interface DagRaw<N, K> { nodes: N[]; keys: K[] }",
  "interface Dag<N, K> { roots: N[]; byKey: Map<K, N> }",
  "type ParseOptions = { strict?: boolean; limit: number };",
  "declare class Edge { from: string; to: string; weight(): number }",
].join("\n");
const parse = {
  signature: ["<N, K>(dag: DagRaw<N, K>, opts?: ParseOptions) => Dag<N, K>"],
  declarations: DAG,
  source: "dist/index.d.ts",
};
const unknownContract = {
  inputs: [{ type: "unknown" }, { type: "unknown", optional: true }],
  outputs: [{ type: "unknown" }],
};

describe("a declarations record is checked against its contract (DEC-CONTRACT-DECLARATIONS-001)", () => {
  it("stores a generic signature over interfaces, an alias and a declared class", () => {
    expect(declarationsRefusal(parse, unknownContract)).toBeUndefined();
    expect(
      declarationsRefusal(
        { signature: ["(e: Edge, w: number) => number"], declarations: DAG },
        { inputs: [{ type: "unknown" }, { type: "number" }], outputs: [{ type: "number" }] },
      ),
    ).toBeUndefined();
  });

  it("stores a stated type the declaration gives by its name (an alias of the contract's structure)", () => {
    expect(
      declarationsRefusal(
        { signature: ["(o: ParseOptions) => string"], declarations: DAG },
        {
          inputs: [{ type: "{ strict?: boolean; limit: number }" }],
          outputs: [{ type: "string" }],
        },
      ),
    ).toBeUndefined();
  });

  it("stores an optional parameter the contract has required (a default in the source), and compares it without its undefined", () => {
    expect(
      declarationsRefusal(
        {
          signature: ["(name: string, opt?: Options | undefined) => string"],
          declarations: "interface Options { path?: string }",
        },
        {
          inputs: [{ type: "string" }, { type: "{ path?: string | undefined }" }],
          outputs: [{ type: "string" }],
        },
      ),
    ).toBeUndefined();
  });

  it("stores an overloaded root's signatures, each checked against its own overload in order", () => {
    const overloaded = {
      inputs: [{ type: "number | string" }, { type: "{ unit?: string }", optional: true }],
      outputs: [{ type: "string | null | number" }],
      overloads: [
        {
          inputs: [{ type: "number" }, { type: "{ unit?: string }", optional: true }],
          output: "string | null",
        },
        { inputs: [{ type: "string" }], output: "number | null" },
      ],
    };
    const record = {
      signature: [
        "(value: number, options?: BytesOptions) => string | null",
        "(value: string) => number | null",
      ],
      declarations: "interface BytesOptions { unit?: string }",
    };
    expect(declarationsRefusal(record, overloaded)).toBeUndefined();
    // Out of order, the first is checked against the second overload.
    expect(
      declarationsRefusal({ ...record, signature: [...record.signature].reverse() }, overloaded),
    ).toMatch(/signature 1: the signature has 1 parameters, the contract 2/);
    // One signature where the contract has two overloads, and two where it has none.
    expect(
      declarationsRefusal({ ...record, signature: [record.signature[0]] }, overloaded),
    ).toMatch(/1 signatures, the contract 2 overloads/);
    expect(
      declarationsRefusal(record, { inputs: overloaded.inputs, outputs: overloaded.outputs }),
    ).toMatch(/2 signatures, the contract no overloads/);
    // A second overload's type that is not its overload's.
    expect(
      declarationsRefusal(
        { ...record, signature: [record.signature[0], "(value: number) => number | null"] },
        overloaded,
      ),
    ).toMatch(/not the contract's/);
  });

  it.each([
    [
      "a function body",
      { signature: ["() => void"], declarations: "function f() { return 1; }" },
      { inputs: [], outputs: [] },
      /more than types/,
    ],
    [
      "a const",
      { signature: ["() => void"], declarations: "const x = 1;" },
      { inputs: [], outputs: [] },
      /more than types/,
    ],
    [
      "an enum",
      { signature: ["(e: E) => void"], declarations: "enum E { A }" },
      { inputs: [{ type: "unknown" }], outputs: [] },
      /value at run time/,
    ],
    [
      "a class that is not declared",
      { signature: ["(e: C) => void"], declarations: "class C { m() { return 1; } }" },
      { inputs: [{ type: "unknown" }], outputs: [] },
      /not declared/,
    ],
    [
      "an unresolved name",
      { signature: ["(m: Missing) => void"], declarations: "" },
      { inputs: [{ type: "unknown" }], outputs: [] },
      /not declared|Cannot find name/,
    ],
    [
      "two parameters for the contract's one",
      { signature: ["(a: string, b: string) => void"], declarations: "" },
      { inputs: [{ type: "string" }], outputs: [] },
      /2 parameters, the contract 1/,
    ],
    [
      "a type that is not the contract's",
      { signature: ["(x: number) => void"], declarations: "" },
      { inputs: [{ type: "string" }], outputs: [] },
      /not the contract's/,
    ],
    [
      "a return that is not the contract's",
      { signature: ["(x: string) => number"], declarations: "" },
      { inputs: [{ type: "string" }], outputs: [{ type: "string" }] },
      /not the contract's/,
    ],
    [
      "a required parameter the contract has optional",
      { signature: ["(x: string) => void"], declarations: "" },
      { inputs: [{ type: "string", optional: true }], outputs: [] },
      /optional in the contract and required in the declaration/,
    ],
    [
      "two call signatures",
      { signature: ["{ (a: string): void; (a: number): void }"], declarations: "" },
      { inputs: [{ type: "unknown" }], outputs: [] },
      /not one call signature/,
    ],
    [
      "declarations that do not parse",
      { signature: ["() => void"], declarations: "interface {" },
      { inputs: [], outputs: [] },
      /do not parse/,
    ],
    ["not an object", "text", { inputs: [] }, /not an object/],
    [
      "a signature that is text, not a list",
      { signature: "() => void", declarations: "" },
      { inputs: [] },
      /not a list/,
    ],
    ["an empty list", { signature: [], declarations: "" }, { inputs: [] }, /not a list/],
  ])("refuses %s", (_what, record, contract, why) => {
    expect(declarationsRefusal(record, contract)).toMatch(why);
  });
});
