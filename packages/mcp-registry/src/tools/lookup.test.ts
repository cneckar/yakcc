// SPDX-License-Identifier: Apache-2.0
import { parseModuleIndex } from "@yakcc/discovery-search";
import { describe, expect, it } from "vitest";
import type { HttpClient } from "../http-client.js";
import {
  card,
  lookupLead,
  makeLookupTool,
  nearMissLine,
  outputsLine,
  reachLabel,
  testsLabel,
  writeIt,
} from "./lookup.js";
import { matchesNeed, ownEntryTest, recallByFit } from "./modules.js";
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
    // The budget covers the whole call (#2346 19:15), so 10 ms may run out before the first run.
    expect(r.text).toMatch(
      /^Decision — unread: .*(not run within the time budget|the time budget ran out first)/,
    );
    expect(r.text).toMatch(/not run \(time budget\)/);
    expect(r.text).not.toMatch(/Decision — none/);
  });

  it("answers within the budget though a candidate's load would overrun it (#2346 19:15)", async () => {
    const slow = deps({
      loadRunnable: async () => {
        await new Promise((r) => setTimeout(r, 2000));
        return null;
      },
    });
    const tool = makeLookupTool(slow, { YAKCC_LOOKUP_BUDGET_MS: "300" });
    const started = Date.now();
    const r = await ask(tool, { need: "read a number from text", examples, k: 2 });
    expect(Date.now() - started).toBeLessThan(300 + 250);
    expect(r.text).toMatch(/^Decision — unread: /);
    expect(r.text).toMatch(/not run \(time budget\)/);
  });

  it("pack-first (the default since 12-24) runs a pack's candidate before the project's own, whatever their rank", async () => {
    const mixed = parseModuleIndex({
      version: 1,
      model: "test-model",
      entries: [
        { ...index.entries[0], id: "lib/parseLoose", pkg: "lib" },
        {
          ...index.entries[1],
          id: "num@1.0.0/strict.js#parseStrict",
          pkg: "num@1.0.0",
          closure: ["num@1.0.0/strict.js#parseStrict"],
        },
      ],
      vectors: [
        [1, 0],
        [0.9, 0.1],
      ],
      sources: {
        "lib/parseLoose": index.sources["lib/parseLoose"] as string,
        "num@1.0.0/strict.js#parseStrict": index.sources["lib/parseStrict"] as string,
      },
    });
    const order = async (arm: string) => {
      const loaded: string[] = [];
      const tool = makeLookupTool(
        deps({
          loadIndex: async () => mixed,
          loadRunnable: async (entry) => {
            loaded.push(`${entry.pkg}#${entry.name}`);
            return null;
          },
        }),
        { ...unhurried, YAKCC_ARM: arm },
      );
      await ask(tool, { need: "read a number from text", examples, k: 2 });
      return loaded;
    };
    // The default since 12-24; own-first is the old order, its control.
    expect((await order("default"))[0]).toBe("num@1.0.0#parseStrict");
    expect((await order("pack-first"))[0]).toBe("num@1.0.0#parseStrict");
    expect((await order("own-first"))[0]).toBe("lib#parseLoose");
  });

  it("recall by fit counts the roots its budget left unchecked, and pack-first walks own roots last", async () => {
    const own = ownEntryTest("/nonexistent");
    expect(own({ pkg: "lib" })).toBe(true);
    expect(own({ pkg: "num@1.0.0" })).toBe(false);
    expect(own({ pkg: "@scope/num@1.0.0" })).toBe(false);
    const none = await recallByFit(
      index,
      [],
      examples,
      async () => ({ executable: false, reason: "x" }),
      0,
    );
    expect(none.unchecked).toBe(index.entries.length);
    expect(none.ran).toBe(0);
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
    expect(r.text).toMatch(/^Decision — none: .*Write it yourself, with no comment about yakcc/);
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

  it("without examples, says nothing was run and how to get a decision", async () => {
    const tool = makeLookupTool(deps(), {});
    const r = await ask(tool, { need: "read a number from text", k: 2 });
    expect(r.text).toMatch(/^Decision — unread: no examples, so nothing was run/);
  });

  it("with one example, runs nothing and asks for two, in the time of a search (#2346 19:15)", async () => {
    let loads = 0;
    const counting = deps({
      loadRunnable: async () => {
        loads++;
        return null;
      },
    });
    const tool = makeLookupTool(counting, unhurried);
    const r = await ask(tool, {
      need: "read a number from text",
      examples: [{ args: ["42"], returns: 42 }],
      k: 2,
    });
    expect(r.text).toMatch(/^Decision — unread: 1 example, so nothing was run/);
    expect(r.text).toMatch(/at least 2 example calls/);
    expect(r.text).not.toMatch(/passes \d\/1/);
    expect(loads).toBe(0);
    const two = await ask(tool, { need: "read a number from text", examples, k: 2 });
    expect(two.text).toMatch(/^Decision — reuse/);
    expect(loads).toBeGreaterThan(0);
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
    expect(r.text).toMatch(/Write it yourself, with no comment about yakcc in the code\./);
    expect(r.text).not.toMatch(/yakcc: NONE/);
    expect(r.text).not.toMatch(/"error"/);
    expect(r.funnel?.decision).toBe("none");
  });

  it("a search that could not load the model is an error, never Decision — none (#1667)", async () => {
    const tool = makeLookupTool(
      deps({
        loadIndex: async () => {
          throw Object.assign(new Error("the embedding model could not be downloaded: 504"), {
            name: "EmbeddingModelUnavailableError",
          });
        },
      }),
      {},
    );
    const r = await ask(tool, { need: "format a byte count", examples });
    expect(r.text).not.toMatch(/Decision/);
    expect(r.text).toMatch(/"error":\s*"embedder_unavailable"/);
    expect(r.text).toMatch(/cannot search/);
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

describe("a none asks for no comment in the code (#2346 item 2; the default since 12-24)", () => {
  it("in the default and in the no-marker arm alike", () => {
    expect(writeIt({})).toBe("Write it yourself, with no comment about yakcc in the code.");
    expect(writeIt({}, "no module index")).not.toContain("yakcc: NONE");
    expect(writeIt({ YAKCC_ARM: "no-marker" })).toBe(
      "Write it yourself, with no comment about yakcc in the code.",
    );
  });
});

describe("the no-route arm's description (#2347)", () => {
  it("drops the size route only in the no-route arm", () => {
    const off = makeLookupTool(deps(), {}).description;
    const on = makeLookupTool(deps(), { YAKCC_ARM: "no-route" }).description;
    expect(off).toMatch(/more than about 15 lines/);
    expect(off).toMatch(/not for code you can write correctly in 15 lines/);
    expect(on).not.toMatch(/15 lines/);
    expect(on).toMatch(/whatever its size/);
    expect(on).toMatch(/Not for this project's own logic\./);
    // The rest of the description (how to call, what the answers mean) is the same in both.
    expect(on.slice(on.indexOf(" Give the need"))).toBe(off.slice(off.indexOf(" Give the need")));
    expect(lookupLead(false)).toBe(off.slice(0, off.indexOf(" Give the need")));
  });
});

describe("P3, the show-outputs arm (#2347)", () => {
  const ran = (passed: number, total: number) => ({ executable: true, passed, total });
  const need =
    "Convert a version-6 UUID string (RFC 9562, canonical 8-4-4-4-12 form) to the version-1 UUID string with the same timestamp";

  it("matches a candidate to the need by name or summary: two shared words", () => {
    expect(
      matchesNeed(need, {
        pkg: "react-native-uuid",
        name: "v6ToV1",
        text: "react-native-uuid › v6ToV1(uuid)",
      }),
    ).toBe(true);
    expect(
      matchesNeed(need, {
        pkg: "rfc6902",
        name: "subtract",
        text: "rfc6902 › subtract(minuend, subtrahend)",
      }),
    ).toBe(false);
  });

  it("states what matching candidates return where they differ, at most three, and never which is right", () => {
    const line = outputsLine([
      {
        id: "react-native-uuid#v6ToV1",
        examples: ran(1, 3),
        got: [
          {
            args: '["1EC9414C-232A-6B00-B3C8-00805F9B34FB"]',
            expected: '"1ec9414c-232a-1b00-b3c8-00805f9b34fb"',
            returns: '"c232ab00-9414-11ec-b3c8-00805f9b34fb"',
          },
          { args: '["00000000-0000-6000-8000-000000000000"]', expected: '"x"', returns: '"y"' },
        ],
      },
      {
        id: "react-native-uuid#v1ToV6",
        examples: ran(1, 3),
        got: [
          { args: '["a"]', expected: '"b"', returns: '"c"' },
          { args: '["d"]', expected: '"e"', throws: "TypeError" },
        ],
      },
    ]);
    expect(line).toContain(
      'returns "c232ab00-9414-11ec-b3c8-00805f9b34fb" (your example: "1ec9414c-232a-1b00-b3c8-00805f9b34fb")',
    );
    expect(line.match(/\(your example:/g)).toHaveLength(3);
    expect(line).not.toContain('["d"]');
    expect(line).not.toMatch(/wrong|mistake|incorrect/i);
    expect(line.endsWith("Otherwise w")).toBe(true);
  });

  it("says nothing when no candidate shows outputs", () => {
    expect(outputsLine([{ id: "x", examples: ran(0, 3) }])).toBe("");
  });
});

describe("postconditions as sessions write them (held-out set 2, 12-25)", () => {
  const unhurriedEnv = { YAKCC_LOOKUP_BUDGET_MS: "120000" };
  it("reads a bare expression over out and args as (out, ...args) => expr", async () => {
    const tool = makeLookupTool(deps(), unhurriedEnv);
    for (const post of ["typeof out === 'number'", "out === Number(args[0])"]) {
      const r = await ask(tool, {
        need: "read a number from text",
        examples: [
          { args: ["42"], returns: 42 },
          { args: ["7"], returns: 7 },
        ],
        postconditions: [post],
        k: 2,
      });
      expect(r.text).not.toMatch(/invalid_input/);
      expect(r.text).toMatch(/^Decision — /);
    }
  });
  it("still refuses what is neither a function nor an expression", async () => {
    const tool = makeLookupTool(deps(), unhurriedEnv);
    const r = await ask(tool, {
      need: "read a number from text",
      examples: [
        { args: ["42"], returns: 42 },
        { args: ["7"], returns: 7 },
      ],
      postconditions: ["out.length % 8 === 0; /^[A-Z]*$/.test(out)"],
      k: 2,
    });
    expect(r.text).toMatch(/not a function expression/);
  });
});
