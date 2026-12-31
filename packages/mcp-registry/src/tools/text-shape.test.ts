// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { card } from "./lookup.js";
import { machineShapedLine, textShape } from "./text-shape.js";

const readable = `export function clamp(value: number, low: number, high: number): number {
  const lower = Math.max(value, low);
  return Math.min(lower, high);
}
`;

const flags = `export function find(xs: number[], want: number): number {
  let $d = false;
  let $r = -1;
  let $i = 0;
  for (let $j = 0; $j < xs.length && !$d; $j++) {
    if (xs[$j] === want) { $r = $j; $d = true; }
  }
  return $r + $i;
}
`;

describe("textShape: the instrument's rule (criterion 6b, the steward 14:26 UTC 12-31)", () => {
  it("counts variables declared under a `$` name, and a readable text is not machine-shaped", () => {
    const none = { unreadBindings: 0, noopStatements: 0, voidThenSet: 0 };
    expect(textShape(readable)).toEqual({
      generatedNames: 0,
      wrapper: false,
      ...none,
      machineShaped: false,
    });
    expect(textShape(flags)).toEqual({
      generatedNames: 4,
      wrapper: false,
      ...none,
      machineShaped: true,
    });
  });

  it("three generated names is still readable; four is machine-shaped", () => {
    const three = "let $a = 1;\nlet $b = 2;\nconst $c = $a + $b;\nexport const x = $c;\n";
    expect(textShape(three, "x").machineShaped).toBe(false);
    expect(textShape(`${three}let $d = $c;\n`, "x").machineShaped).toBe(true);
  });

  it("a `$` parameter or a `$` in a string is not a declared local", () => {
    const t = 'export function f($x: number) { const s = "$a $b $c $d"; return $x + s.length; }\n';
    expect(textShape(t).generatedNames).toBe(0);
  });

  it("a module replayed whole is machine-shaped whatever its names", () => {
    const t = "const module_0123456789ab = (() => { const exports = {}; return exports; })();\n";
    expect(textShape(t)).toMatchObject({ wrapper: true, machineShaped: true });
  });
});

describe("what a reader trips on (the steward's third read, #1667 17:29 UTC 12-31)", () => {
  it("a top-level value nothing reads is machine-shaped; the exported function is not counted", () => {
    const t =
      "const TABLE = [1, 2];\nconst UNUSED = { a: 1 };\nexport function f() { return TABLE; }\n";
    expect(textShape(t, "f")).toMatchObject({ unreadBindings: 1, machineShaped: true });
    const read = "const TABLE = [1, 2];\nexport function f() { return TABLE; }\n";
    expect(textShape(read, "f")).toMatchObject({ unreadBindings: 0, machineShaped: false });
  });

  it("a value only assigned is not read; a member name of the same spelling is not a read", () => {
    const t =
      "let seen = 0;\nseen = 1;\nexport function f(o: Record<string, number>) { return o.seen; }\n";
    expect(textShape(t, "f").unreadBindings).toBe(1);
  });

  it("`void 0;` and a bare name are statements that do nothing; a directive is not", () => {
    const t = '"use strict";\nexport function f(x: number) { void 0; x; return x; }\n';
    expect(textShape(t, "f")).toMatchObject({ noopStatements: 2, machineShaped: true });
    expect(
      textShape('"use strict";\nexport function f() { return 1; }\n', "f").noopStatements,
    ).toBe(0);
    expect(textShape("export function f(g: () => void) { void g(); }\n", "f").noopStatements).toBe(
      0,
    );
  });

  it("`let X; X = void 0; { X = … }` is a value set in two steps", () => {
    const t =
      'let NAMES: any;\nNAMES = void 0;\n{\n  NAMES = ["Jan"];\n}\nexport function f() { return NAMES; }\n';
    expect(textShape(t, "f")).toMatchObject({ voidThenSet: 1, machineShaped: true });
    const once = 'const NAMES = ["Jan"];\nexport function f() { return NAMES; }\n';
    expect(textShape(once, "f")).toMatchObject({ voidThenSet: 0, machineShaped: false });
  });
});

describe("the one line, on the card and nowhere for a readable text", () => {
  it("says what the steward's ruling says, and nothing for a readable text", () => {
    expect(machineShapedLine(textShape(flags))).toBe(
      "verified; its text is machine-shaped: 4 generated names",
    );
    expect(machineShapedLine(textShape(readable))).toBeUndefined();
    expect(machineShapedLine(undefined)).toBeUndefined();
    const none = { unreadBindings: 0, noopStatements: 0, voidThenSet: 0 };
    expect(
      machineShapedLine({ generatedNames: 1, wrapper: true, ...none, machineShaped: true }),
    ).toBe("verified; its text is machine-shaped: a module replayed whole, 1 generated name");
    expect(
      machineShapedLine({
        generatedNames: 1,
        wrapper: false,
        unreadBindings: 5,
        noopStatements: 1,
        voidThenSet: 1,
        machineShaped: true,
      }),
    ).toBe(
      "verified; its text is machine-shaped: 5 values it never reads, 1 statement that does nothing, 1 value set in two steps",
    );
  });

  it("the card carries it under the head when given, and no line when not", () => {
    const base = {
      id: "lib/find@1",
      module: "find(xs, want): first index of want",
      closureTokens: 90,
    };
    const shaped = card(
      1,
      { ...base, writesLines: 9, textShape: machineShapedLine(textShape(flags)) as string },
      undefined,
    );
    expect(shaped.split("\n")).toContain(
      "   verified; its text is machine-shaped: 4 generated names",
    );
    const plain = card(1, { ...base, writesLines: 4 }, undefined);
    expect(plain).not.toMatch(/machine-shaped/);
    expect(plain.split("\n").length).toBe(shaped.split("\n").length - 1);
  });
});

describe("the card loops pass the root's name (lane:c, #1667 18:15 UTC 12-31)", () => {
  it("a root that is a const of an arrow, not exported in its text, is not called machine-shaped", () => {
    const bundle = "const sumOf = (xs: number[]): number => xs.reduce((a, x) => a + x, 0);\n";
    // Without its name the root reads as a value nothing reads; with it, as the root it is.
    expect(machineShapedLine(textShape(bundle))).toBeDefined();
    expect(machineShapedLine(textShape(bundle, "sumOf"))).toBeUndefined();
  });
});
