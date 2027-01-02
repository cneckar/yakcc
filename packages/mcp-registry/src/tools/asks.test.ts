// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { loadFunction } from "../behavior.js";
import {
  MAX_DISTINGUISH,
  MAX_GENERATED,
  MAX_SUBSTITUTIONS,
  distinguish,
  generateInputs,
  kindOfType,
  shown,
  splitParts,
  substitutions,
} from "./asks.js";

describe("generated inputs of the spec's types (#2023)", () => {
  it("replaces one argument at a time, by its kind, and leaves the examples' own out", () => {
    const xs = generateInputs([{ args: ["42", 2], returns: 1 }]);
    expect(xs).not.toContainEqual(["42", 2]);
    // The first argument varied as a string, the second kept.
    expect(xs).toContainEqual(["", 2]);
    expect(xs).toContainEqual(["01", 2]);
    expect(xs).toContainEqual(["42x", 2]);
    // The second varied as a number, the first kept.
    expect(xs).toContainEqual(["42", -1]);
    expect(xs).toContainEqual(["42", 3]);
    expect(xs).toContainEqual(["42", null]);
    expect(new Set(xs.map((x) => JSON.stringify(x))).size).toBe(xs.length);
  });

  it("takes an argument's kind from the spec's inputs when it names one", () => {
    expect(kindOfType("string")).toBe("string");
    expect(kindOfType("number[]")).toBe("array");
    expect(kindOfType("ReadonlyArray<string>")).toBe("array");
    expect(kindOfType("Record<string, number>")).toBe("object");
    expect(kindOfType("T")).toBeUndefined();
    // An example's null argument, typed as a string, is varied as a string.
    const xs = generateInputs([{ args: [null], returns: 0 }], [{ type: "string" }]);
    expect(xs).toContainEqual(["abc"]);
  });

  it("is capped", () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ args: [`v${i}`, i, [i]], returns: i }));
    const xs = generateInputs(many);
    expect(xs.length).toBeGreaterThan(MAX_GENERATED);
    expect(xs.length).toBeLessThanOrEqual(MAX_GENERATED + MAX_SUBSTITUTIONS);
  });
});

describe("validators tied on one valid example (#2960 row 1, the no-wrong-reuse rule)", () => {
  // The owner's session: one valid v1 UUID, and invalid strings. A v1-only validator and one for
  // every version agree on all of them, and on every edit that breaks the UUID.
  const V1 = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";
  const any = loadFunction(
    "function any(s) { return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(s); }",
  );
  const v1 = loadFunction(
    "function v1(s) { return /^[0-9a-f]{8}-[0-9a-f]{4}-1[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(s); }",
  );
  const examples = [
    { args: [V1], returns: true },
    { args: ["not-a-uuid"], returns: false },
  ];

  it("substitutes characters of the same class, so a v1 UUID yields a v4 one", () => {
    const subs = substitutions(V1);
    expect(subs).toContain("6ba7b810-9dad-41d1-80b4-00c04fd430c8");
    expect(subs.every((x) => x.length === V1.length)).toBe(true);
  });

  it("tells the two apart on a substituted input: a valid UUID of another version", () => {
    const loaded = new Map([
      ["p/any", any],
      ["p/v1", v1],
    ]);
    // Both accept the example and reject every edit of it: the edits alone tell them nothing.
    expect(distinguish(loaded, generateInputs(examples, [], false)).picked).toEqual([]);
    const { picked } = distinguish(loaded, generateInputs(examples));
    expect(picked.length).toBeGreaterThan(0);
    expect(picked[0]?.results).toContainEqual({ returns: true, ids: ["p/any"] });
    expect(picked[0]?.results).toContainEqual({ returns: false, ids: ["p/v1"] });
  });

  it("counts the inputs a validator accepted: none, when only rejections were tried", () => {
    const loaded = new Map([
      ["p/any", any],
      ["p/v1", v1],
    ]);
    const r = distinguish(loaded, [["x"], ["not-a-uuid-either"], [""]]);
    expect(r).toMatchObject({ picked: [], accepted: 0, booleans: true });
    expect(distinguish(loaded, [[V1]]).accepted).toBe(1);
    // Inputs on which every candidate throws say nothing: not validators, on that evidence.
    const thrower = loadFunction("function t(s) { throw new Error(s); }");
    expect(
      distinguish(
        new Map([
          ["p/t", thrower],
          ["p/u", thrower],
        ]),
        [["a"]],
      ).booleans,
    ).toBe(false);
  });
});

describe("inputs that tell candidates apart (#2023)", () => {
  const loose = loadFunction("function loose(t) { return Number(/^\\d*/.exec(t)[0]); }");
  const strict = loadFunction(
    "function strict(t) { if (!/^\\d+$/.test(t)) throw new TypeError('no'); return Number(t); }",
  );
  const same = loadFunction("function same(t) { return Number(/^\\d*/.exec(t)[0]); }");

  it("picks inputs whose results differ, and says which candidate gives which", () => {
    const { picked } = distinguish(
      new Map([
        ["a/loose", loose],
        ["a/strict", strict],
      ]),
      [["12"], ["12px"], [""]],
    );
    // "12" splits nothing; one input is enough to split two candidates.
    expect(picked).toHaveLength(1);
    expect(picked[0]?.args).toEqual(["12px"]);
    expect(picked[0]?.results).toEqual([
      { returns: 12, ids: ["a/loose"] },
      { throws: true, ids: ["a/strict"] },
    ]);
  });

  it("picks greedily, each input splitting groups not yet told apart, at most MAX_DISTINGUISH", () => {
    const fns = ["0", "1", "2", "3", "4", "5"].map((k) =>
      loadFunction(`function f${k}(n) { return n % ${Number(k) + 2}; }`),
    );
    const { picked } = distinguish(
      new Map(fns.map((f, i) => [`m/f${i}`, f])),
      Array.from({ length: 20 }, (_, i) => [i]),
    );
    expect(picked.length).toBeGreaterThan(0);
    expect(picked.length).toBeLessThanOrEqual(MAX_DISTINGUISH);
  });

  it("finds none for candidates that behave the same", () => {
    const { picked, tried } = distinguish(
      new Map([
        ["a/loose", loose],
        ["a/same", same],
      ]),
      [["12"], ["12px"], [""]],
    );
    expect(picked).toEqual([]);
    expect(tried).toBe(3);
  });

  it("shows NaN and undefined by name", () => {
    expect(shown([{ $type: "NaN" }, { a: { $type: "undefined" } }])).toEqual([
      "NaN",
      { a: "undefined" },
    ]);
  });
});

describe("the parts a need reads as (#2023)", () => {
  it("splits at sentence ends, semicolons, then, and ', and'", () => {
    expect(
      splitParts("Parse each line of the file. Keep the newest version of each plugin."),
    ).toEqual(["Parse each line of the file", "Keep the newest version of each plugin"]);
    expect(splitParts("split each csv row into fields; then sum the third column")).toEqual([
      "split each csv row into fields",
      "sum the third column",
    ]);
    expect(splitParts("read the list of urls, and drop the ones that are not https")).toEqual([
      "read the list of urls",
      "drop the ones that are not https",
    ]);
  });

  it("splits at 'and' only between clauses of at least 4 words", () => {
    // Under 4 words on a side: one part.
    expect(splitParts("trim and lower-case a string")).toEqual(["trim and lower-case a string"]);
    // 4 words on each side: two parts, though a person may read it as one need. The rule is fixed
    // as posted on #2023 before measuring; B22 says whether it asks too often.
    expect(splitParts("compare two version strings and return the larger one")).toEqual([
      "compare two version strings",
      "return the larger one",
    ]);
    expect(
      splitParts("read the port from each config line and sum all the open ports together"),
    ).toEqual(["read the port from each config line", "sum all the open ports together"]);
  });

  it("is one part when the need is one", () => {
    expect(splitParts("check whether a string is a valid https url")).toHaveLength(1);
    expect(splitParts("Deep copy an object.")).toEqual(["Deep copy an object"]);
  });

  it("joins a piece under 3 words to its neighbor", () => {
    expect(splitParts("Trim it. Then lower-case the whole string")).toHaveLength(1);
  });
});
