// SPDX-License-Identifier: Apache-2.0
// TypeScript enums and namespaces lift as TypeScript emits them (#1883): the code that runs, with no
// construct summarized as text.
import { describe, expect, it } from "vitest";
import { emitTypeScript } from "./emit-ts.js";
import { declaredNamesOf, liftAtom } from "./lift.js";

/** The lifted module, emitted and run: `f()`'s result. */
function runF(source: string): unknown {
  const js = emitTypeScript(liftAtom(source)).replace(/^export \{[^}]*\};?$/gm, "");
  return new Function(`${js}\nreturn f();`)();
}

const opaque = (source: string): string[] =>
  liftAtom(source)
    .nodes.map((n) => n.label ?? "")
    .filter((l) => /#[0-9a-f]+$/.test(l));

describe("enums and namespaces as TypeScript emits them (#1883)", () => {
  it("a numeric enum: its values and the reverse mapping", () => {
    const src = "enum N { X, Y = 5, Z }\nexport function f() { return [N.X, N[5], N.Z, N[6]]; }";
    expect(opaque(src)).toEqual([]);
    expect(declaredNamesOf(liftAtom(src))).toEqual(["N", "f"]);
    expect(runF(src)).toEqual([0, "Y", 6, "Z"]);
  });

  it("a string enum, and an enum whose member reads another's", () => {
    const src =
      'export enum Kind { A = "a", B = "b" }\nenum Other { K = Kind.A.length }\nexport function f() { return [Kind.A, Kind.B, Other.K, Kind["a"]]; }';
    expect(opaque(src)).toEqual([]);
    expect(runF(src)).toEqual(["a", "b", 1, undefined]);
  });

  it("a namespace with a function and a nested enum", () => {
    const src =
      "export namespace util { export function id<T>(x: T): T { return x; } export enum E { P = 2 } }\nexport function f() { return [util.id(7), util.E.P]; }";
    expect(opaque(src)).toEqual([]);
    expect(runF(src)).toEqual([7, 2]);
  });

  it("a const enum (TypeScript inlines its uses) and an ambient one stay as they were", () => {
    expect(opaque("const enum C { A = 1 }\nexport const c = C.A;")).toHaveLength(1);
    expect(opaque("declare enum D { A }\nexport const d = 1;")).toEqual([]);
    expect(declaredNamesOf(liftAtom("declare enum D { A }\nexport const d = 1;"))).toEqual(["d"]);
  });
});
