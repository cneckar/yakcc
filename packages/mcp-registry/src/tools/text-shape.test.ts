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
    expect(textShape(readable)).toEqual({
      generatedNames: 0,
      wrapper: false,
      machineShaped: false,
    });
    expect(textShape(flags)).toEqual({ generatedNames: 4, wrapper: false, machineShaped: true });
  });

  it("three generated names is still readable; four is machine-shaped", () => {
    const three = "let $a = 1;\nlet $b = 2;\nconst $c = $a + $b;\nexport const x = $c;\n";
    expect(textShape(three).machineShaped).toBe(false);
    expect(textShape(`${three}let $d = 0;\n`).machineShaped).toBe(true);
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

describe("the one line, on the card and nowhere for a readable text", () => {
  it("says what the steward's ruling says, and nothing for a readable text", () => {
    expect(machineShapedLine(textShape(flags))).toBe(
      "verified; its text is machine-shaped: 4 generated names",
    );
    expect(machineShapedLine(textShape(readable))).toBeUndefined();
    expect(machineShapedLine(undefined)).toBeUndefined();
    expect(machineShapedLine({ generatedNames: 1, wrapper: true, machineShaped: true })).toBe(
      "verified; its text is machine-shaped: a module replayed whole, 1 generated name",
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
