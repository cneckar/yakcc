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

  it("takes held-out examples in the shape of examples (#2022 step 3)", () => {
    const ok = validateNeedSpec({
      need: "v4 UUID",
      examples: [{ args: ["a"], returns: false }],
      heldOut: [{ args: ["b"], returns: false }],
    });
    expect(ok.ok).toBe(true);
    const bad = validateNeedSpec({ need: "x", examples: [], heldOut: [{ args: [1] }, {}] });
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.errors.join("\n")).toMatch(/heldOut\[0\] says nothing/);
    expect(bad.errors.join("\n")).toMatch(/heldOut\[1\] needs args/);
    expect(validateNeedSpec({ need: "x", examples: [], heldOut: "no" }).ok).toBe(false);
  });
});
