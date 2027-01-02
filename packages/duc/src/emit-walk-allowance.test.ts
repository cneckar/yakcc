// SPDX-License-Identifier: Apache-2.0
// The readable passes on a large closure (lane:core, #2348 01-02 17:39): edits applied in one pass
// over the text, and the passes' walk allowance (WALK_BUDGET).
import { describe, expect, it } from "vitest";
import {
  applied,
  inlineSingleUse,
  readableBudgetSpent,
  readableWalkSpent,
  readableWalked,
  withWalkAllowance,
} from "./emit-ts-inline.js";

const oneByOne = (text: string, edits: { pos: number; end: number; text: string }[]): string => {
  let out = text;
  for (const e of edits) out = out.slice(0, e.pos) + e.text + out.slice(e.end);
  return out;
};

describe("edits applied in one pass (applied)", () => {
  it("writes what applying them one after another writes, apart, touching or inserted at one place", () => {
    const text = "abcdefghijklmnopqrstuvwxyz";
    const cases = [
      [
        { pos: 20, end: 22, text: "U" },
        { pos: 10, end: 12, text: "" },
        { pos: 0, end: 1, text: "AA" },
      ],
      [
        { pos: 5, end: 8, text: "x" },
        { pos: 3, end: 5, text: "y" },
      ],
      [
        { pos: 4, end: 4, text: "1" },
        { pos: 4, end: 4, text: "2" },
        { pos: 0, end: 0, text: "3" },
      ],
      [],
    ];
    for (const edits of cases) expect(applied(text, edits)).toBe(oneByOne(text, edits));
  });

  it("applies edits one after another where one reaches into the next", () => {
    const text = "abcdefghij";
    const edits = [
      { pos: 4, end: 8, text: "X" },
      { pos: 2, end: 6, text: "Y" },
    ];
    expect(applied(text, edits)).toBe(oneByOne(text, edits));
  });
});

describe("the passes' walk allowance (WALK_BUDGET)", () => {
  let code = "";
  for (let i = 0; i < 40; i++)
    code += `export function f${i}(a) {\n  const $v1 = a + ${i};\n  const $v2 = $v1 * 2;\n  return $v2;\n}\n`;

  it("is not reached by a small closure, whose text is written whole", () => {
    const out = inlineSingleUse(code);
    expect(readableWalkSpent()).toBe(false);
    expect(out).toContain("return (a + 39) * 2;");
    expect(readableWalked()).toBeGreaterThan(code.length);
  });

  it("stops the passes where they are, says so, and keeps what they had written", () => {
    // Below one walk of the text, the passes write nothing: the text is the emitter's.
    const none = withWalkAllowance(code.length - 1, () => inlineSingleUse(code));
    expect(readableWalkSpent()).toBe(true);
    expect(readableBudgetSpent()).toBe(true);
    expect(none).toBe(code);
    // Past the first rounds, what they wrote is kept, and they stop within the allowance.
    const some = withWalkAllowance(code.length * 3, () => inlineSingleUse(code));
    expect(readableWalkSpent()).toBe(true);
    expect(readableWalked()).toBeLessThanOrEqual(code.length * 3);
    expect(some).toContain("return (a + 39) * 2;");
  });
});
