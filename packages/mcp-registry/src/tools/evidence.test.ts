// SPDX-License-Identifier: Apache-2.0
// What a `reuse` answer shows beside the decision (#2347, the steward 01:15 UTC 12-28): the module's
// own words, a call its description gives, and its outputs on inputs made from the examples.
import { describe, expect, it } from "vitest";
import { loadFunction } from "../behavior.js";
import { reuseLead } from "./lookup.js";
import { type ModuleExample, evidenceInputs, evidenceOf, evidenceSeed } from "./modules.js";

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

describe("evidenceOf and the reuse answer", () => {
  const loaded = loadFunction(OSA, "editDistance");
  const text =
    "pkg › editDistance(a: string, b: string) → number [entry]\nThe optimal string alignment distance: Levenshtein plus the swap of two neighbouring characters, each costing one.\nno host APIs";

  it("carries the card's description line and outputs on at most three made inputs", () => {
    const e = evidenceOf(loaded, text, "editDistance", TEXTBOOK, evidenceSeed("x"));
    expect(e.line).toMatch(/^The optimal string alignment distance/);
    expect(e.outputs.length).toBeGreaterThan(0);
    expect(e.outputs.length).toBeLessThanOrEqual(3);
  });

  it("opens with the module's own words and makes the fetch conditional on its outputs", () => {
    const e = evidenceOf(loaded, text, "editDistance", TEXTBOOK, evidenceSeed("x"));
    const lead = reuseLead(
      "pkg#editDistance",
      "the only candidate that reproduces every example",
      'yakcc_get_module({ id: "pkg#editDistance" })',
      e,
      "editDistance",
    );
    const lines = lead.split("\n");
    // The id is still read the way the reuse gate and the ship gate read it.
    expect(/^Decision — reuse (\S+):/.exec(lead)?.[1]).toBe("pkg#editDistance");
    expect(lines[0]).toBe(
      "Decision — reuse pkg#editDistance: it says of itself: The optimal string alignment distance: Levenshtein plus the swap of two neighbouring characters, each costing one.",
    );
    expect(lines[1]).toBe("Why: the only candidate that reproduces every example");
    expect(lines[2]).toMatch(/^On inputs made from your examples it returns: editDistance\("/);
    expect(lines[3]).toMatch(
      /^Fetch it only if what it says of itself and those outputs are what your need says: yakcc_get_module/,
    );
  });

  it("without evidence, answers as before", () => {
    expect(reuseLead("a#f", "why", "FETCH", undefined, "f")).toBe(
      "Decision — reuse a#f: why\nFetch it: FETCH",
    );
  });
});

describe("evidence on a module with no description, returning an object (#2762's pairing, 12-28)", () => {
  // semver's coerce as B16's sessions saw it: a card whose second line is its structure, and an
  // output (a SemVer) whose JSON is longer than a key.
  const COERCE = `class SemVer { constructor(v) { this.options = {}; this.loose = false; this.includePrerelease = false; this.raw = v; this.major = 3; this.minor = 4; this.patch = 0; this.prerelease = []; this.build = []; this.version = "3.4.0"; } }
function coerce(s) { return /\\d/.test(s) ? new SemVer(s) : null; }`;
  const card =
    "semver › coerce(version, options) [entry]\ncalls SemVer, parse; closure 4 definitions, 1909 nodes; used by 1\nno host APIs";
  const examples: ModuleExample[] = [
    { args: ["v1.2"], returns: { version: "1.2.0" } },
    { args: ["3"], returns: { version: "3.0.0" } },
    { args: ["x"], returns: null },
  ];
  const ev = evidenceOf(loadFunction(COERCE, "coerce"), card, "coerce", examples, 5);

  it("says nothing of itself when the card's second line is its structure", () => {
    expect(ev.line).toBe("");
  });
  it("shows an output too large for its key by its start", () => {
    expect(ev.outputs.length).toBeGreaterThan(0);
    for (const o of ev.outputs) expect(o.returns).not.toMatch(/too large to show/);
    expect(ev.outputs.some((o) => o.returns.includes('"version":"3.4.0"'))).toBe(true);
  });
  it("renders the outputs alone, under the head the readers read", () => {
    const text = reuseLead(
      "semver@7.8.0/functions/coerce.js#coerce",
      "the only candidate",
      "F",
      ev,
      "coerce",
    );
    expect(text).toMatch(
      /^Decision — reuse semver@7\.8\.0\/functions\/coerce\.js#coerce: the only candidate\n/,
    );
    expect(text).not.toMatch(/says of itself/);
    expect(text).toMatch(/Fetch it only if those outputs are what your need says: F\./);
  });
  it("keeps a description that starts like a structure word", () => {
    const own = evidenceOf(
      loadFunction(COERCE, "coerce"),
      "semver › coerce(v)\nUses a loose parse to read a version out of any text.\nno host APIs",
      "coerce",
      examples,
      5,
    );
    expect(own.line).toBe("Uses a loose parse to read a version out of any text.");
  });
});
