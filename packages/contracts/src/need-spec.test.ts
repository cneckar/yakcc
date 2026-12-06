// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { validateNeedSpec } from "./need-spec.js";

describe("validateNeedSpec (#1854)", () => {
  it("accepts a spec with examples and postconditions", () => {
    const r = validateNeedSpec({
      need: "deep copy",
      examples: [{ args: [{ a: 1 }] }, { args: [1], returns: 1 }, { args: [null], throws: true }],
      postconditions: ["(out, v) => out !== v"],
      effects: [],
      inputs: [{ name: "value", type: "T" }],
      output: "T",
    });
    expect(r.ok).toBe(true);
  });

  it("says what is wrong", () => {
    const r = validateNeedSpec({
      need: "",
      examples: [{ args: [1] }, { args: [2], returns: 2, throws: true }, { nope: 1 }],
      effects: "none",
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.join("\n")).toMatch(/need must be/);
    expect(r.errors.join("\n")).toMatch(/examples\[0\] says nothing/);
    expect(r.errors.join("\n")).toMatch(/examples\[1\] cannot both/);
    expect(r.errors.join("\n")).toMatch(/examples\[2\] needs args/);
    expect(r.errors.join("\n")).toMatch(/effects must be/);
    expect(validateNeedSpec([]).ok).toBe(false);
  });
});
