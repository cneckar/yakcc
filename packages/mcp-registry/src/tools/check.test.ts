// The `check` answer (#2347 (ii), the steward 00:45 UTC 12-28): when no candidate reproduces the
// examples but some return values of the same shape, their outputs are shown beside the session's
// own expected values, with each one's contract line; nothing is decided or fetched.
import { parseModuleIndex } from "@yakcc/discovery-search";
import { describe, expect, it } from "vitest";
import { loadFunction, valueKey } from "../behavior.js";
import { whyCode } from "../funnel-events.js";
import type { HttpClient } from "../http-client.js";
import { checkIds } from "../server.js";
import { checkLead } from "./lookup.js";
import {
  type ExampleRun,
  checkCandidates,
  makeFindModulesTool,
  runLoadedExamples,
  shapeOf,
} from "./modules.js";

const http = {} as HttpClient;
const json = async (p: Promise<{ text?: string }[]>) => JSON.parse((await p)[0]?.text ?? "{}");

describe("shapeOf", () => {
  it("reads a string's length and character classes, a number's integer-ness, and keys", () => {
    expect(shapeOf(valueKey("1ec9414c-232a"))).toBe(shapeOf(valueKey("c232ab00-9414")));
    expect(shapeOf(valueKey("1ec9414c-232a"))).not.toBe(shapeOf(valueKey("1ec9414c232a-")));
    expect(shapeOf(valueKey("ABC-1"))).toBe(shapeOf(valueKey("abc-9")));
    expect(shapeOf(valueKey("xyz"))).not.toBe(shapeOf(valueKey("abc")));
    expect(shapeOf(valueKey(3))).toBe(shapeOf(valueKey(7)));
    expect(shapeOf(valueKey(3))).not.toBe(shapeOf(valueKey(3.5)));
    expect(shapeOf(valueKey(3))).not.toBe(shapeOf(valueKey(-3)));
    expect(shapeOf(valueKey(1994))).not.toBe(shapeOf(valueKey(3904355907)));
    expect(shapeOf(valueKey({ a: 1, b: "x" }))).toBe(shapeOf(valueKey({ b: "y", a: 2 })));
    expect(shapeOf(valueKey([1, 2]))).not.toBe(shapeOf(valueKey([1, 2, 3])));
  });
  it("says nothing of a boolean, or a value holding one", () => {
    expect(shapeOf(valueKey(true))).toBeNull();
    expect(shapeOf(valueKey({ ok: false }))).toBeNull();
  });
});

const load = (code: string, name: string) => {
  const loaded = loadFunction(code, name);
  if (loaded === undefined || "error" in (loaded as object)) throw new Error(`no ${name}`);
  return loaded as Exclude<ReturnType<typeof loadFunction>, undefined>;
};
const runOf = (
  loaded: ReturnType<typeof load>,
  examples: Parameters<typeof runLoadedExamples>[1],
) => runLoadedExamples(loaded as never, examples) as ExampleRun;

describe("checkCandidates", () => {
  const double = load("function double(n) { return n * 2; }", "double");
  const triple = load("function triple(n) { return n * 3; }", "triple");
  const same = load("function same(n) { return n; }", "same");
  const isEven = load("function isEven(n) { return n % 2 === 0; }", "isEven");
  const label = load("function label(n) { return 'n' + n; }", "label");
  const pick = (ids: string[], examples: Parameters<typeof runLoadedExamples>[1]) => {
    const loaded = new Map(
      Object.entries({ double, triple, same, isEven, label }).filter(([k]) => ids.includes(k)),
    );
    const runs = new Map([...loaded].map(([k, l]) => [k, runOf(l, examples)]));
    return checkCandidates(
      ids.map((id) => ({ id, contract: `lib › ${id}(n: number) → number` })),
      runs,
      loaded as never,
      examples,
    );
  };
  // The session expected n * 5 + 1: no candidate reproduces it, and every output has two digits.
  const wrong = [
    { args: [12], returns: 61 },
    { args: [13], returns: 66 },
  ];

  it("shows candidates that return values of the expected shape on every example they fail", () => {
    const shown = pick(["double", "triple"], wrong);
    expect(shown.map((c) => c.id)).toEqual(["double", "triple"]);
    expect(shown[0]?.outputs).toEqual([
      { args: "[12]", expected: "61", returns: "24" },
      { args: "[13]", expected: "66", returns: "26" },
    ]);
    expect(shown[0]?.contract).toBe("lib › double(n: number) → number");
  });
  it("leaves out a candidate whose output has another shape", () => {
    expect(pick(["label"], wrong)).toEqual([]);
  });
  it("leaves out a boolean result", () => {
    expect(
      pick(
        ["isEven"],
        [
          { args: [2], returns: false },
          { args: [3], returns: true },
        ],
      ),
    ).toEqual([]);
  });
  it("leaves out a candidate that returns an argument as it was given", () => {
    expect(pick(["same"], wrong)).toEqual([]);
  });
  it("leaves out a candidate that fails an example expecting a throw", () => {
    expect(
      pick(
        ["double"],
        [
          { args: [2], returns: 10 },
          { args: [3], throws: true },
        ],
      ),
    ).toEqual([]);
  });
  it("leaves out a candidate whose output is one value where the expected values differ", () => {
    const zero = load("function zero(n) { return 55; }", "zero");
    const runs = new Map([["zero", runOf(zero, wrong)]]);
    expect(
      checkCandidates(
        [{ id: "zero", contract: "zero" }],
        runs,
        new Map([["zero", zero]]) as never,
        wrong,
      ),
    ).toEqual([]);
  });
  it("leaves out a near miss: one failed example has its own line", () => {
    expect(
      pick(
        ["double"],
        [
          { args: [2], returns: 4 },
          { args: [3], returns: 7 },
        ],
      ),
    ).toEqual([]);
  });
  it("shows at most three", () => {
    const loaded = new Map([1, 2, 3, 4].map((k) => [`d${k}`, double] as const));
    const runs = new Map([...loaded].map(([k, l]) => [k, runOf(l, wrong)]));
    const shown = checkCandidates(
      [...loaded.keys()].map((id) => ({ id, contract: id })),
      runs,
      loaded as never,
      wrong,
    );
    expect(shown).toHaveLength(3);
  });
});

describe("the check answer", () => {
  const index = parseModuleIndex({
    version: 1,
    model: "test-model",
    entries: [
      {
        id: "lib/double",
        pkg: "lib",
        sourceFile: "lib/double.js",
        name: "double",
        text: "lib › double(n: number) → number [entry]\nTwice a number.",
        closureTokens: 50,
        closure: ["lib/double"],
      },
      {
        id: "lib/triple",
        pkg: "lib",
        sourceFile: "lib/triple.js",
        name: "triple",
        text: "lib › triple(n: number) → number [entry]\nThree times a number.",
        closureTokens: 50,
        closure: ["lib/triple"],
      },
    ],
    vectors: [
      [1, 0],
      [0.9, 0.1],
    ],
    sources: {
      "lib/double": "function double(n) { return n * 2; }",
      "lib/triple": "function triple(n) { return n * 3; }",
    },
  });
  const tool = makeFindModulesTool(
    {
      loadIndex: async () => index,
      embed: async () => ({ vector: Float32Array.from([1, 0]), model: "test-model" }),
    },
    { asks: false },
  );

  it("answers check, not none, with each one's outputs and contract, saying where they differ", async () => {
    const r = await json(
      tool.handler(
        {
          need: "scale a number",
          k: 2,
          examples: [
            { args: [12], returns: 61 },
            { args: [13], returns: 66 },
          ],
        },
        http,
      ),
    );
    expect(r.decision).toBe("check");
    expect(r.id).toBeUndefined();
    expect(r.check.map((c: { id: string }) => c.id).sort()).toEqual(["lib/double", "lib/triple"]);
    expect(r.checkDiffer).toBe(true);
    expect(whyCode(r.why)).toBe("check");
    expect([...checkIds(r)].sort()).toEqual(["lib/double", "lib/triple"]);
    const text = checkLead(r.check, r.checkDiffer === true, {});
    expect(text).toContain("Decision — check:");
    expect(text).toContain("lib › double(n: number) → number");
    expect(text).toContain("lib › triple(n: number) → number");
    expect(text).toContain("they do different things");
    expect(text).toContain("on [12] it returns 24 (you expected 61)");
  });
  it("decides reuse as before when one reproduces every example", async () => {
    const r = await json(
      tool.handler(
        {
          need: "scale a number",
          k: 2,
          examples: [
            { args: [2], returns: 4 },
            { args: [3], returns: 6 },
          ],
        },
        http,
      ),
    );
    expect(r.decision).toBe("reuse");
    expect(r.check).toBeUndefined();
    expect(checkIds(r).size).toBe(0);
  });
  it("answers none as before when no output has the expected shape", async () => {
    const r = await json(
      tool.handler(
        {
          need: "scale a number",
          k: 2,
          examples: [
            { args: [2], returns: "ten" },
            { args: [3], returns: "fifteen" },
          ],
        },
        http,
      ),
    );
    expect(r.decision).toBe("none");
    expect(r.check).toBeUndefined();
  });
});
