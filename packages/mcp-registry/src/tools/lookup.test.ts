// SPDX-License-Identifier: Apache-2.0
import { parseModuleIndex } from "@yakcc/discovery-search";
import { describe, expect, it } from "vitest";
import type { HttpClient } from "../http-client.js";
import {
  card,
  makeLookupTool,
  nearMissLine,
  nearModuleLine,
  reachLabel,
  testsLabel,
} from "./lookup.js";
import type { ModuleToolDeps } from "./modules.js";

const http = {} as HttpClient;
// Two readers of a number from text (as modules.test.ts's), typed, so the fast arm's static fit
// can read their parameters.
const index = parseModuleIndex({
  version: 1,
  model: "test-model",
  entries: [
    {
      id: "lib/parseLoose",
      pkg: "lib",
      sourceFile: "lib/loose.ts",
      name: "parseLoose",
      text: "lib › parseLoose(t: string) → number [entry]\nRead a number from text, ignoring what follows. More words here.\nno host APIs",
      closureTokens: 900,
      closure: ["lib/parseLoose"],
    },
    {
      id: "lib/parseStrict",
      pkg: "lib",
      sourceFile: "lib/strict.ts",
      name: "parseStrict",
      text: "lib › parseStrict(t: string) → number [entry]\nRead a number from text; throws on anything else.\nno host APIs; throws",
      closureTokens: 1200,
      closure: ["lib/parseStrict"],
    },
  ],
  vectors: [
    [1, 0],
    [0.9, 0.1],
  ],
  sources: {
    "lib/parseLoose":
      "function parseLoose(t: string): number { return Number(/^\\d*/.exec(t)[0]); }",
    "lib/parseStrict":
      "function parseStrict(t: string): number { if (!/^\\d+$/.test(t)) throw new TypeError('not a number'); return Number(t); }",
  },
});
const deps = (over: Partial<ModuleToolDeps> = {}): ModuleToolDeps => ({
  loadIndex: async () => index,
  embed: async () => ({ vector: Float32Array.from([1, 0]), model: "test-model" }),
  ...over,
});
const examples = [
  { args: ["42"], returns: 42 },
  { args: ["4x"], throws: true },
];
const ask = async (tool: ReturnType<typeof makeLookupTool>, a: Record<string, unknown>) =>
  (await tool.handler(a, http))[0] as { text: string; funnel?: Record<string, unknown> };

describe("yakcc_lookup (DEC-MCP-LOOKUP-001, #2347)", () => {
  // A long budget where the test is not about the budget: the first run in a process loads the
  // TypeScript parser, seconds on a cold machine.
  const unhurried = { YAKCC_LOOKUP_BUDGET_MS: "120000" };

  it("runs the candidates and answers reuse with the fetch line, in a few short lines", async () => {
    const tool = makeLookupTool(deps(), unhurried);
    const r = await ask(tool, { need: "read a number from text", examples, k: 2 });
    expect(r.text).toMatch(/^Decision — reuse lib\/parseStrict: /);
    expect(r.text).toMatch(/Fetch it: yakcc_get_module\(\{ id: "lib\/parseStrict"/);
    expect(r.text).toMatch(/passes 2\/2 of your examples/);
    expect(r.text).toMatch(/\[pure\]/);
    expect(r.text).toMatch(/property tests: none/);
    // Text, not JSON, and well under the find_modules answer's size.
    expect(() => JSON.parse(r.text)).toThrow();
    expect(r.text.length).toBeLessThan(1200);
  });

  it("carries the search's own result for the funnel, out of what is sent to the model", async () => {
    const tool = makeLookupTool(deps(), unhurried);
    const r = await ask(tool, { need: "read a number from text", examples, k: 2 });
    expect(r.funnel).toMatchObject({ decision: "reuse", id: "lib/parseStrict" });
    expect(JSON.stringify(r)).not.toMatch(/funnel/);
  });

  it("lists candidates the budget left unrun as not run, and then decides nothing", async () => {
    const slow = deps({
      loadRunnable: async () => {
        await new Promise((r) => setTimeout(r, 40));
        return null;
      },
    });
    const tool = makeLookupTool(slow, { YAKCC_LOOKUP_BUDGET_MS: "10" });
    const r = await ask(tool, {
      need: "read a number from text",
      examples: [
        { args: ["42"], returns: 43 },
        { args: ["7"], returns: 8 },
      ],
      k: 2,
    });
    expect(r.text).toMatch(/^Decision — unread: .*not run within the time budget/);
    expect(r.text).toMatch(/not run \(time budget\)/);
    expect(r.text).not.toMatch(/Decision — none/);
  });

  it("answers none when every candidate runs and none reproduces the examples", async () => {
    const tool = makeLookupTool(deps(), unhurried);
    const r = await ask(tool, {
      need: "read a number from text",
      examples: [
        { args: ["42"], returns: 43 },
        { args: ["7"], returns: 8 },
      ],
      k: 2,
    });
    expect(r.text).toMatch(/^Decision — none: .*Write it yourself, starting with \/\/ yakcc: NONE/);
  });

  describe("the fast arm (YAKCC_LOOKUP_MODE=fast)", () => {
    const fast = makeLookupTool(deps(), { YAKCC_LOOKUP_MODE: "fast" });

    it("runs nothing, and leaves fitting candidates to be read", async () => {
      const r = await ask(fast, { need: "read a number from text", examples, k: 2 });
      expect(r.text).toMatch(
        /^Decision — unread: 2 candidates fit your examples' types; nothing was run/,
      );
      expect(r.text).not.toMatch(/passes \d/);
      expect(r.funnel?.decision).toBe("unverified");
    });

    it("answers none when no candidate's parameters admit the examples, with the nearest", async () => {
      const r = await ask(fast, {
        need: "read a number from text",
        examples: [
          { args: [42], returns: 42 },
          { args: [7], returns: 7 },
        ],
        k: 2,
      });
      expect(r.text).toMatch(/^Decision — none: no candidate's declared parameters admit/);
      expect(r.text).toMatch(/does not fit your examples' types/);
      expect(r.funnel?.decision).toBe("none");
    });
  });

  it("near-module: a none names the near modules with size and what they returned (#2347 P1)", async () => {
    // Neither reads "42abc" as 4200: a none, with candidates that ran.
    const missing = [
      { args: ["42abc"], returns: 4200 },
      { args: ["7"], returns: 70 },
    ];
    const on = makeLookupTool(deps(), unhurried, { nearModule: true });
    const r = await ask(on, { need: "read a number from text", examples: missing, k: 2 });
    expect(r.text).toMatch(/^Decision — none: /);
    expect(r.text).toMatch(
      /Nearest: parseLoose\(t: string\) → number \(~103 lines, lib\/parseLoose\) reproduces 0 of 2; on \["42abc"\] it returns 42 where you expected 4200/,
    );
    expect(r.text).toMatch(/you may fetch it and wrap it/);
    expect(r.text).not.toMatch(/: write it yourself\. Nearest/);
    expect(r.text).toMatch(/Otherwise write it yourself, starting with \/\/ yakcc: NONE/);
    expect(r.text).not.toMatch(/Decision — reuse/);
    expect(r.funnel?.decision).toBe("none");
    // Off (the default): the none as it was.
    const off = makeLookupTool(deps(), unhurried);
    const r0 = await ask(off, { need: "read a number from text", examples: missing, k: 2 });
    expect(r0.text).toMatch(/^Decision — none: /);
    expect(r0.text).not.toMatch(/Nearest:/);
  });

  it("without examples, says nothing was run and how to get a decision", async () => {
    const tool = makeLookupTool(deps(), {});
    const r = await ask(tool, { need: "read a number from text", k: 2 });
    expect(r.text).toMatch(/^Decision — unread: no examples, so nothing was run/);
  });

  it("decides none, not an error, when the registry has no module index (lane:c 12-22)", async () => {
    const msg =
      "This project is in local mode, so the commons is not contacted. The local registry is still searched.";
    const tool = makeLookupTool(
      deps({
        loadIndex: async () => {
          throw new Error(msg);
        },
      }),
      {},
    );
    const r = await ask(tool, { need: "format a byte count", examples });
    expect(r.text).toMatch(/^Decision — none: this project's registry has no module index/);
    expect(r.text).toMatch(/\/\/ yakcc: NONE no module index/);
    expect(r.text).not.toMatch(/"error"/);
    expect(r.funnel?.decision).toBe("none");
  });
});

describe("cards", () => {
  it("shows pure for no host APIs, the host line otherwise, and ? when unknown", () => {
    expect(reachLabel(index.entries[0])).toBe("pure");
    expect(reachLabel(undefined)).toBe("?");
  });

  it("shows the property-test status the index carries, none when it carries none", () => {
    expect(testsLabel(undefined)).toBe("property tests: none");
    expect(
      testsLabel({ ...index.entries[0], propertyTests: { count: 6, passed: true } } as never),
    ).toBe("property tests: 6 pass");
  });

  it("keeps the description to its first sentence", () => {
    const c = card(
      1,
      {
        id: "lib/parseLoose",
        module: (index.entries[0] as { text: string }).text,
        closureTokens: 900,
      },
      index.entries[0],
    );
    expect(c).toMatch(/Read a number from text, ignoring what follows\./);
    expect(c).not.toMatch(/More words here/);
    expect(c.split("\n").length).toBeLessThanOrEqual(4);
  });
});

describe("nearMissLine (#2347)", () => {
  it("names a first candidate that misses one check of three or more, and nothing else", () => {
    const run = (passed: number, total: number) => ({ executable: true as const, passed, total });
    expect(nearMissLine({ id: "semver#minVersion", examples: run(3, 4) })).toMatch(
      /^The closest, semver#minVersion, reproduces 3 of 4\. If the one it misses .*fetch it and do that\. Otherwise w$/,
    );
    expect(
      nearMissLine({
        id: "semver#minVersion",
        examples: run(3, 4),
        got: [{ args: '["junk"]', expected: "null", throws: "TypeError: Invalid" }],
      }),
    ).toContain(
      'On ["junk"] you expected null; it throws TypeError: Invalid. If your expected value is the wrong one, fetch it.',
    );
    expect(nearMissLine({ id: "a", examples: run(1, 2) })).toBe("");
    expect(nearMissLine({ id: "a", examples: run(2, 4) })).toBe("");
    expect(nearMissLine(undefined)).toBe("");
  });
});

describe("nearModuleLine (#2347 P1)", () => {
  const c = (id: string, passed: number, total: number, executable = true) => ({
    id,
    module: `pkg › ${id}(x)\nDoes a thing.`,
    closureTokens: 350,
    examples: { executable, passed, total } as never,
  });
  it("names at most two that ran, most passed first, with size; nothing when none ran", () => {
    const line = nearModuleLine([c("a", 0, 3), c("b", 2, 3), c("x", 0, 0, false), c("d", 1, 3)]);
    expect(line).toMatch(
      /^Nearest: b\(x\) \(~40 lines, b\) reproduces 2 of 3\. d\(x\) \(~40 lines, d\) reproduces 1 of 3\. None does the whole job\./,
    );
    expect(line).not.toMatch(/\ba\(x\)/);
    expect(line).toMatch(/Otherwise w$/);
    expect(nearModuleLine([c("x", 0, 0, false)])).toBe("");
    expect(nearModuleLine([])).toBe("");
  });
});
