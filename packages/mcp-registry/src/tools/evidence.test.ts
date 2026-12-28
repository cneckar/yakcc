// SPDX-License-Identifier: Apache-2.0
// What a `reuse` answer shows beside the decision (#2347, the steward 01:15 UTC 12-28): the module's
// own words, a call its description gives, and its outputs on inputs made from the examples.
import { describe, expect, it } from "vitest";
import { loadFunction } from "../behavior.js";
import { reuseLead } from "./lookup.js";
import {
  type ModuleExample,
  descriptionExample,
  evidenceInputs,
  evidenceOf,
  evidenceSeed,
} from "./modules.js";

// The optimal string alignment distance: Levenshtein plus a neighbouring swap as one step.
const OSA = `function editDistance(a, b) {
  const d = [];
  for (let i = 0; i <= a.length; i++) { d.push([i]); for (let j = 1; j <= b.length; j++) d[i].push(i === 0 ? j : 0); }
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    const c = a[i - 1] === b[j - 1] ? 0 : 1;
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}`;
const TEXTBOOK: ModuleExample[] = [
  { args: ["kitten", "sitting"], returns: 3 },
  { args: ["flaw", "lawn"], returns: 2 },
  { args: ["", "abc"], returns: 3 },
  { args: ["same", "same"], returns: 0 },
];

describe("evidenceInputs", () => {
  it("is the same for the same seed, and never an example's own arguments", () => {
    const a = evidenceInputs(TEXTBOOK, 7);
    expect(evidenceInputs(TEXTBOOK, 7)).toEqual(a);
    expect(a.length).toBeGreaterThan(3);
    const own = new Set(TEXTBOOK.map((e) => JSON.stringify(e.args)));
    for (const args of a) expect(own.has(JSON.stringify(args))).toBe(false);
  });
  it("keeps each argument's type", () => {
    for (const args of evidenceInputs([{ args: [3, "ab", [1, 2]], returns: 1 }], 3)) {
      expect(typeof args[0]).toBe("number");
      expect(typeof args[1]).toBe("string");
      expect(Array.isArray(args[2])).toBe(true);
    }
  });
  it("makes nothing from examples without arguments", () => {
    expect(evidenceInputs([{ args: [], returns: 1 }], 1)).toEqual([]);
  });
});

describe("descriptionExample", () => {
  it("reads a call in call form, and nothing from prose", () => {
    expect(
      descriptionExample('Distance. `editDistance("ab", "ba")` returns `1`.', "editDistance"),
    ).toBe('editDistance("ab", "ba") returns 1');
    expect(descriptionExample("pad(3) → 03", "pad")).toBe("pad(3) returns 03");
    expect(descriptionExample("`gmial` is one step from `gmail`.", "editDistance")).toBeUndefined();
  });
});

describe("evidenceOf and the reuse answer", () => {
  const loaded = loadFunction(OSA, "editDistance");
  const text =
    "pkg › editDistance(a: string, b: string) → number [entry]\nThe optimal string alignment distance: Levenshtein plus the swap of two neighbouring characters, each costing one.\nno host APIs";

  it("carries the card's description line and outputs on at most three made inputs", () => {
    const e = evidenceOf(loaded, text, "editDistance", TEXTBOOK, evidenceSeed("x"));
    expect(e.line).toMatch(/^The optimal string alignment distance/);
    expect(e.outputs.length).toBeGreaterThan(0);
    expect(e.outputs.length).toBeLessThanOrEqual(3);
    expect(e.example).toBeUndefined();
  });

  it("opens with the module's own words and makes the fetch conditional on its outputs", () => {
    const e = evidenceOf(loaded, text, "editDistance", TEXTBOOK, evidenceSeed("x"));
    const lead = reuseLead(
      "pkg#editDistance",
      "the only candidate that reproduces every example",
      'yakcc_get_module({ id: "pkg#editDistance" })',
      { ...e, example: 'editDistance("ab", "ba") returns 1' },
      "editDistance",
    );
    const lines = lead.split("\n");
    expect(lines[0]).toBe(
      "Decision — reuse pkg#editDistance, which says of itself: The optimal string alignment distance: Levenshtein plus the swap of two neighbouring characters, each costing one.",
    );
    expect(lines[1]).toBe("Why: the only candidate that reproduces every example");
    expect(lines[2]).toBe('For example (its description): editDistance("ab", "ba") returns 1');
    expect(lines[3]).toMatch(/^On inputs made from your examples it returns: editDistance\("/);
    expect(lines[4]).toMatch(
      /^Fetch it only if what it says of itself and those outputs are what your need says: yakcc_get_module/,
    );
  });

  it("without evidence, answers as before", () => {
    expect(reuseLead("a#f", "why", "FETCH", undefined, "f")).toBe(
      "Decision — reuse a#f: why\nFetch it: FETCH",
    );
  });
});
