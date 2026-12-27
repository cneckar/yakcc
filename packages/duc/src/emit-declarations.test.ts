// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  DeclarationsError,
  declaredNames,
  fileDeclarations,
  renamed,
  signatureParts,
} from "./emit-declarations.js";

describe("a declarations record read for the emitter (DEC-CONTRACT-DECLARATIONS-001)", () => {
  it("splits a signature, type parameters, optional and rest parameters included", () => {
    expect(
      signatureParts("<N, K>(state: DagRaw<N, K>, node?: N, ...more: K[]) => DagRaw<N, K>"),
    ).toEqual({
      typeParameters: "<N, K>",
      names: ["state", "node", "more"],
      inputs: ["DagRaw<N, K>", "N", "K[]"],
      optional: [false, true, false],
      rest: [false, false, true],
      output: "DagRaw<N, K>",
    });
  });

  it("refuses a signature that is not a function type, and declarations that are not types", () => {
    expect(() => signatureParts("string")).toThrow(DeclarationsError);
    expect(() => declaredNames("enum E { A }")).toThrow(/enum \(E\), a value at run time/);
    expect(() => declaredNames("const x = 1;")).toThrow(DeclarationsError);
    expect(declaredNames("interface A { a: B }\ntype B = string;\ndeclare class C {}")).toEqual([
      "A",
      "B",
      "C",
    ]);
  });

  it("renames identifiers only, not strings or members", () => {
    expect(renamed('type T = { T: "T"; u: T }', new Map([["T", "T2"]]))).toBe(
      'type T2 = { T: "T"; u: T2 }',
    );
  });

  it("writes a declaration two roots share once, and renames a name the file takes or two records give differently", () => {
    const a = {
      signature: "(o: Options) => Seed64",
      declarations: "interface Options { size: number }\ntype Seed64 = bigint;",
    };
    const b = {
      signature: "(o: Options, s: Seed64) => void",
      declarations: "interface Options { name: string }\ntype Seed64 = bigint;",
    };
    const out = fileDeclarations([a, b], new Set(["Seed64Taken"]));
    expect(out.text).toBe(
      "interface Options { size: number }\ntype Seed64 = bigint;\ninterface Options2 { name: string }",
    );
    expect(out.renames).toEqual([["Options", "Options2"]]);
    expect(out.signatures[1]?.inputs).toEqual(["Options2", "Seed64"]);
    const taken = fileDeclarations([a], new Set(["Options"]));
    expect(taken.text.startsWith("interface Options2 { size: number }")).toBe(true);
    expect(taken.signatures[0]?.inputs).toEqual(["Options2"]);
  });

  it("writes overloads as the contract's overloads: the implementation takes each position as any does", () => {
    const out = fileDeclarations(
      [
        {
          signature: [
            "(value: number, options?: BytesOptions) => string | null",
            "(value: string) => number | null",
          ],
          declarations: "interface BytesOptions { unit?: string }",
        },
      ],
      new Set(),
    );
    const [s] = out.signatures;
    expect(s?.overloads?.length).toBe(2);
    expect(s?.inputs).toEqual(["number | string", "BytesOptions | undefined"]);
    expect(s?.optional).toEqual([false, true]);
  });
});

describe("a root emitted with its record's signature", () => {
  it("writes the named types and type parameters the record declares, not `unknown`", async () => {
    const { liftAtom } = await import("./lift.js");
    const { emitTypeScript } = await import("./emit-ts.js");
    const out = fileDeclarations(
      [{ signature: "<N>(box: Box<N>) => N", declarations: "interface Box<N> { value: N }" }],
      new Set(),
    );
    const g = liftAtom("function first(box) { return box.value; }");
    const text = emitTypeScript(g, out.signatures[0], { name: "first" });
    expect(text).toContain("export function first<N>(box: Box<N>): N {");
    // Without the record, the contract's names are not the file's: `unknown`, as before.
    const bare = emitTypeScript(g, { inputs: ["Box<N>"], output: "N" }, { name: "first" });
    expect(bare).toContain("($v0: unknown): unknown {");
  });
});
