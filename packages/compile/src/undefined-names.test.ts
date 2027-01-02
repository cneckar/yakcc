// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { undefinedNames, undefinedNamesRefusal } from "./undefined-names.js";

describe("undefinedNames (#1667 04:35 UTC 01-02)", () => {
  it("names what a shaved function reads from its module", () => {
    // uuid's `validate`, as the shave stores it: `regex_js_1` is its module's `require` binding.
    const uuid =
      "const validate = (uuid) => {\n    return typeof uuid === 'string' && regex_js_1.default.test(uuid);\n};";
    expect(undefinedNames(uuid)).toEqual(["regex_js_1"]);
  });

  it("names nothing in code that defines what it reads", () => {
    const code = `const REGEX = /^a$/;
      function twice(n: number): number { const m = n; return helper(m) * 2; }
      function helper(x: number) { return x; }
      export const test = (s: string) => REGEX.test(s) && twice(s.length) > 0;`;
    expect(undefinedNames(code)).toEqual([]);
  });

  it("counts the library's and the running Node's globals as defined", () => {
    const code = `export function f(s: string) {
      console.log(JSON.stringify(Math.max(1, 2)), process.argv.length, Buffer.from(s), globalThis, undefined);
      return new Map<string, number>().size + Number.parseInt(s, 10);
    }`;
    expect(undefinedNames(code)).toEqual([]);
  });

  it("does not count members, keys, labels, declarations or types", () => {
    const code = `type T = Missing;
      interface I { p: AlsoMissing }
      export function f(o: { a: number }): T {
        out: for (const k of [1]) { if (k) break out; }
        const { a: b } = o;
        const r = { key: b, other: o.a };
        return r as unknown as T;
      }`;
    expect(undefinedNames(code)).toEqual([]);
  });

  it("counts a shorthand property, an extended class and a call, each once, in order", () => {
    const code = `export class A extends Base {}
      export const f = () => ({ thing, n: make() + make() });`;
    expect(undefinedNames(code)).toEqual(["Base", "thing", "make"]);
  });

  it("gives the refusal text with the entry's emit, and none for a module that runs", () => {
    const manifest = (entry: string) =>
      ({ entry, entries: [{ blockMerkleRoot: entry, specHash: "5pec" }] }) as never;
    expect(
      undefinedNamesRefusal({
        source: "export function f() { return g(); }",
        manifest: manifest("r"),
      }),
    ).toBe(
      "refused: the compiled module reads `g`, which no block in it defines (the block is its source as shaved, without what its module gave it), so it cannot run; `yakcc emit 5pec` writes it with what it reads, from its links",
    );
    expect(
      undefinedNamesRefusal({
        source: "export function f() { return 1; }",
        manifest: manifest("r"),
      }),
    ).toBeUndefined();
  });
});
