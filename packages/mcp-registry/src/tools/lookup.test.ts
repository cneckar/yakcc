// SPDX-License-Identifier: Apache-2.0
import { parseModuleIndex } from "@yakcc/discovery-search";
import { describe, expect, it } from "vitest";
import type { HttpClient } from "../http-client.js";
import {
  ASCII_ONLY_LINE,
  asciiOnly,
  card,
  lookupLead,
  makeLookupTool,
  namesEncoding,
  nearMissLine,
  postconditionOnlyLine,
  reachLabel,
  testsLabel,
  writeIt,
} from "./lookup.js";
import { ownEntryTest, recallByFit } from "./modules.js";
import type { ModuleToolDeps } from "./modules.js";

type ModuleIndex = ReturnType<typeof parseModuleIndex>;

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

  it("while the index is being built, says so at once with when to ask again, and decides nothing (#1667 12-28 13:40)", async () => {
    let built: (i: ModuleIndex) => void = () => {};
    const pending = new Promise<ModuleIndex>((res) => {
      built = res;
    });
    let embedded = 40;
    const tool = makeLookupTool(
      deps({
        loadIndex: () => pending,
        indexBuilding: () => ({ done: embedded, total: 200, secondsLeft: 8 }),
      }),
      unhurried,
    );
    const t = Date.now();
    const r = await ask(tool, { need: "read a number from text", examples, k: 2 });
    expect(Date.now() - t).toBeLessThan(5_000);
    expect(JSON.parse(r.text)).toMatchObject({
      index: "building",
      retryAfterSeconds: 8,
      progress: { done: 40, total: 200 },
    });
    expect(r.text).not.toMatch(/Decision/);
    expect(r.funnel).toMatchObject({ decision: "building", why: "index-building", candidates: [] });
    // Once it is built, the same lookup decides as usual.
    embedded = 200;
    built(index);
    const again = await ask(makeLookupTool(deps({ indexBuilding: () => null }), unhurried), {
      need: "read a number from text",
      examples,
      k: 2,
    });
    expect(again.text).toMatch(/^Decision — reuse lib\/parseStrict: /);
  });

  it("an index that loads within the wait is searched, not reported as building", async () => {
    const tool = makeLookupTool(
      deps({
        loadIndex: () => new Promise((res) => setTimeout(() => res(index), 300)),
        indexBuilding: () => ({ done: 199, total: 200, secondsLeft: 1 }),
      }),
      unhurried,
    );
    const r = await ask(tool, { need: "read a number from text", examples, k: 2 });
    expect(r.text).toMatch(/^Decision — reuse lib\/parseStrict: /);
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

  it("when every card shown ran and failed, says how many ran and how many did not, and not to decide by reading (#2793)", async () => {
    const slow = deps({
      // parseStrict ranks first and runs; parseLoose's load outlasts the budget.
      embed: async () => ({ vector: Float32Array.from([0, 1]), model: "test-model" }),
      loadRunnable: async (e) => {
        if (e.name !== "parseStrict") await new Promise((r) => setTimeout(r, 3000));
        return null;
      },
    });
    const tool = makeLookupTool(slow, { YAKCC_LOOKUP_BUDGET_MS: "1500" });
    const off = [
      { args: ["42"], returns: 43 },
      { args: ["7"], returns: 8 },
    ];
    // k 1: the one card shown ran and failed.
    const one = await ask(tool, { need: "read a number from text", examples: off, k: 1 });
    expect(one.text).toMatch(
      /^Decision — unread: none of the 1 candidate that ran reproduces your examples; 1 more was not run within the time budget\. Write it yourself/,
    );
    expect(one.text).not.toMatch(/Decide by reading/);
    expect(one.funnel?.decision).not.toBe("reuse");
    // k 2: a card not run is shown, so reading it is still the way to decide.
    const two = await ask(tool, { need: "read a number from text", examples: off, k: 2 });
    expect(two.text).toMatch(/Decide by reading/);
    expect(two.text).toMatch(/not run \(time budget\)/);
  });

  it("a reuse with candidates left unrun says it is the only one of those run (#2347, 01:45 UTC 12-28)", async () => {
    const slow = deps({
      // parseStrict ranks first; parseLoose's load outlasts the budget.
      embed: async () => ({ vector: Float32Array.from([0, 1]), model: "test-model" }),
      loadRunnable: async (e) => {
        if (e.name !== "parseStrict") await new Promise((r) => setTimeout(r, 3000));
        return null;
      },
    });
    const tool = makeLookupTool(slow, { YAKCC_LOOKUP_BUDGET_MS: "1500" });
    const r = await ask(tool, { need: "read a number from text", examples, k: 2 });
    expect(r.funnel?.decision).toBe("reuse");
    expect(r.text).toMatch(
      /the only one of the 1 candidates run that reproduces every example; 1 were not run within the time budget/,
    );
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
      // Not integers: no candidate's output has their shape, so this is none and not check (#2347 (ii)).
      examples: [
        { args: ["42"], returns: 43.5 },
        { args: ["7"], returns: 8.5 },
      ],
      k: 2,
    });
    expect(r.text).toMatch(/^Decision — none: .*Write it yourself, with no comment about yakcc/);
  });

  it("answers check when the expected values look wrong: integers off by one (#2347 (ii))", async () => {
    const tool = makeLookupTool(deps(), unhurried);
    const r = await ask(tool, {
      need: "read a number from text",
      examples: [
        { args: ["42"], returns: 43 },
        { args: ["7"], returns: 8 },
      ],
      k: 2,
    });
    expect(r.text).toMatch(/^Decision — check: /);
    expect(r.text).toContain('on ["42"] it returns 42 (you expected 43)');
    expect(r.funnel?.decision).toBe("check");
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

  it("names YAKCC_AIRGAP as the cause when it is set, and the command that seeds otherwise (#1667 01-02 05:30)", async () => {
    const failing = deps({
      loadIndex: async () => {
        throw new Error("offline");
      },
    });
    const airgapped = await ask(makeLookupTool(failing, { YAKCC_AIRGAP: "1" }), {
      need: "format a byte count",
      examples,
    });
    expect(airgapped.text).toMatch(
      /Why: YAKCC_AIRGAP=1 is set in the environment yakcc's MCP server runs in, so nothing was fetched and the commons was not asked;/,
    );
    expect(airgapped.text).toMatch(/Unset YAKCC_AIRGAP where the agent is started/);
    const local = await ask(makeLookupTool(failing, { YAKCC_LOCAL: "1" }), {
      need: "format a byte count",
      examples,
    });
    expect(local.text).toMatch(/Why: (YAKCC_LOCAL=1 is set|this project is)/);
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

  it("gives the lines a fetch writes, else at most the emitter's, else says the size is not made: never an estimate (#1667 12-27)", () => {
    const base = {
      id: "lib/parseLoose",
      module: (index.entries[0] as { text: string }).text,
      closureTokens: 70,
    };
    const first = (c: Parameters<typeof card>[1]) => card(1, c, index.entries[0]).split("\n")[0];
    expect(first(base)).toMatch(/ size not made yet$/);
    expect(first(base)).not.toMatch(/lines/);
    expect(first({ ...base, writesUpToLines: 4207 })).toMatch(/ up to 4207 lines$/);
    expect(first({ ...base, writesLines: 155, writesUpToLines: 400 })).toMatch(/ 155 lines$/);
    expect(first({ ...base, writesLines: 155 })).not.toMatch(/~/);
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
    // Set 1 on the pin (12-27): the example's value matches and a postcondition fails there.
    const post = nearMissLine(
      {
        id: "iso8601-duration#parse",
        examples: run(6, 7),
        got: [
          {
            args: '["PT0.5S"]',
            expected: '{"seconds":0.5}',
            returns: '{"seconds":0.5}',
            postconditions: [0],
          },
        ],
      },
      ["out.years === 1"],
    );
    expect(post).toContain(
      'On ["PT0.5S"] it returns {"seconds":0.5}, as you expected, but your postcondition `out.years === 1` fails there.',
    );
    expect(post).not.toMatch(/you expected \{/);
    // A postcondition failing beside a wrong value still shows the value.
    expect(
      nearMissLine({
        id: "a",
        examples: run(2, 3),
        got: [{ args: "[1]", expected: "2", returns: "3", postconditions: [0] }],
      }),
    ).toContain("On [1] you expected 2; it returns 3.");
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

describe("examples that are ASCII only (#2634 item 9, steward 12-25 18:45; the ascii-ask arm)", () => {
  const unhurried = { YAKCC_LOOKUP_BUDGET_MS: "120000", YAKCC_ARM: "ascii-ask" };

  it("knows ASCII-only examples and needs that name an encoding", () => {
    expect(asciiOnly([{ args: ["hello"] }, { args: [["a", { k: "b" }]] }])).toBe(true);
    expect(asciiOnly([{ args: ["hello"] }, { args: ["héllo"] }])).toBe(false);
    // No strings at all: nothing to say about text.
    expect(asciiOnly([{ args: [1, 2] }])).toBe(false);
    expect(namesEncoding("the CRC-32 of a string's UTF-8 bytes")).toBe(true);
    expect(namesEncoding("count the Unicode code points in a string")).toBe(true);
    // Percent-encoding non-ASCII text is UTF-8 work, so it counts.
    expect(namesEncoding("percent-encode a URL component")).toBe(true);
    expect(namesEncoding("encode a string as base64")).toBe(true);
    expect(namesEncoding("pad a string on the left to a width")).toBe(false);
    expect(namesEncoding("read a number from text")).toBe(false);
  });

  it("off the arm, a reuse says nothing about ASCII", async () => {
    const tool = makeLookupTool(deps(), { YAKCC_LOOKUP_BUDGET_MS: "120000" });
    const r = await ask(tool, { need: "read a number from UTF-8 text", examples, k: 2 });
    expect(r.text).toMatch(/^Decision — reuse lib\/parseStrict: /);
    expect(r.text).not.toContain(ASCII_ONLY_LINE);
  });

  it("a reuse decided on ASCII examples says so", async () => {
    const tool = makeLookupTool(deps(), unhurried);
    const r = await ask(tool, { need: "read a number from text", examples, k: 2 });
    expect(r.text).toMatch(/^Decision — reuse lib\/parseStrict: /);
    expect(r.text).toContain(ASCII_ONLY_LINE);
  });

  it("where the need names an encoding, asks for one example outside ASCII instead of reuse", async () => {
    const tool = makeLookupTool(deps(), unhurried);
    const r = await ask(tool, { need: "read a number from UTF-8 text", examples, k: 2 });
    expect(r.text).toMatch(/^Decision — ambiguous: lib\/parseStrict reproduces every example/);
    expect(r.text).toMatch(/one more example whose text is not ASCII/);
    expect(r.text).not.toMatch(/Fetch it:/);
  });

  it("with an example outside ASCII, decides as before and says nothing about ASCII", async () => {
    const tool = makeLookupTool(deps(), unhurried);
    const r = await ask(tool, {
      need: "read a number from UTF-8 text",
      examples: [...examples, { args: ["4é"], throws: true }],
      k: 2,
    });
    expect(r.text).toMatch(/^Decision — reuse lib\/parseStrict: /);
    expect(r.text).not.toContain(ASCII_ONLY_LINE);
  });
});

describe("a candidate that fails only the session's postconditions (#2634, steward 12-26 13:20; info-lines)", () => {
  it("names the postcondition and the example, and nothing when an example's own value fails", () => {
    const ex = [{ args: ["a/b"] }, { args: ["~1"] }];
    const posts = ["out === out.replace(/~/g, '~0')"];
    expect(
      postconditionOnlyLine(
        {
          id: "p/escapeToken",
          examples: {
            executable: true,
            passed: 3,
            total: 4,
            failed: ["postconditions[0] on examples[1]"],
          },
        },
        ex,
        posts,
      ),
    ).toBe(
      "p/escapeToken passes every example; it fails your postcondition `out === out.replace(/~/g, '~0')` on [\"~1\"]: check the postcondition.",
    );
    expect(
      postconditionOnlyLine(
        {
          id: "p/x",
          examples: {
            executable: true,
            passed: 2,
            total: 4,
            failed: ["examples[0]", "postconditions[0] on examples[1]"],
          },
        },
        ex,
        posts,
      ),
    ).toBeUndefined();
    expect(
      postconditionOnlyLine(
        { id: "p/y", examples: { executable: true, passed: 4, total: 4 } },
        ex,
        posts,
      ),
    ).toBeUndefined();
  });

  it("under info-lines the none says so, decision unchanged; off the arm it does not", async () => {
    const a = { need: "read a number from text", examples, postconditions: ["out > 100"], k: 2 };
    const on = await ask(
      makeLookupTool(deps(), { YAKCC_LOOKUP_BUDGET_MS: "120000", YAKCC_ARM: "info-lines" }),
      a,
    );
    expect(on.text).toMatch(/^Decision — none: /);
    expect(on.text).toMatch(
      /lib\/parseStrict passes every example; it fails your postcondition `out > 100` on \["42"\]: check the postcondition\./,
    );
    const off = await ask(makeLookupTool(deps(), { YAKCC_LOOKUP_BUDGET_MS: "120000" }), a);
    expect(off.text).toMatch(/^Decision — none: /);
    expect(off.text).not.toMatch(/fails your postcondition/);
  });
});

describe("yakcc_lookup: bytes in examples (#2347, the steward 12-29 18:45)", () => {
  const unhurried = { YAKCC_LOOKUP_BUDGET_MS: "120000" };
  // One module that takes bytes and returns bytes, as sha1-digest's did.
  const bytesIndex = parseModuleIndex({
    version: 1,
    model: "test-model",
    entries: [
      {
        id: "lib/reverseBytes",
        pkg: "lib",
        sourceFile: "lib/bytes.ts",
        name: "reverseBytes",
        text: "lib › reverseBytes(b: Uint8Array) → Uint8Array [entry]\nThe bytes in reverse order.\nno host APIs",
        closureTokens: 300,
        closure: ["lib/reverseBytes"],
      },
    ],
    vectors: [[1, 0]],
    sources: {
      "lib/reverseBytes":
        "function reverseBytes(b: Uint8Array): Uint8Array { return Uint8Array.from(b).reverse(); }",
    },
  });
  let loads = 0;
  const bytesDeps = (): ModuleToolDeps => ({
    loadIndex: async () => {
      loads++;
      return bytesIndex;
    },
    embed: async () => ({ vector: Float32Array.from([1, 0]), model: "test-model" }),
  });

  it("names $bytes in its example text", () => {
    const tool = makeLookupTool(bytesDeps(), unhurried);
    const schema = tool.inputSchema as unknown as {
      properties: { examples: { description: string } };
    };
    expect(schema.properties.examples.description).toContain('{ "$bytes": [97, 98, 99] }');
  });

  it("runs a module that takes bytes on examples written as $bytes, and reuses it", async () => {
    const r = await ask(makeLookupTool(bytesDeps(), unhurried), {
      need: "reverse a byte array",
      examples: [
        { args: [{ $bytes: [1, 2, 3] }], returns: { $bytes: [3, 2, 1] } },
        { args: [{ $bytes: [] }], returns: { $bytes: [] } },
      ],
    });
    expect(r.text).toMatch(/^Decision — reuse lib\/reverseBytes: /);
    expect(r.text).toMatch(/passes 2\/2 of your examples/);
  });

  it("refuses bytes written in a form the runner does not read, by name, before searching", async () => {
    loads = 0;
    const r = await ask(makeLookupTool(bytesDeps(), unhurried), {
      need: "reverse a byte array",
      examples: [
        { args: [{ $type: "Uint8Array", "0": 1, "1": 2 }], returns: [2, 1] },
        { args: [{ $type: "Uint8Array" }], returns: [] },
      ],
    });
    const body = JSON.parse(r.text) as { error: string; message: string };
    expect(body.error).toBe("invalid_input");
    expect(body.message).toMatch(/^examples\[0\]\.args\[0\] is /);
    expect(body.message).toMatch(/this is not a form the runner reads/);
    expect(body.message).toContain('{ "$bytes": [97, 98, 99] }');
    expect(loads).toBe(0);
  });

  it("refuses even one such example, which would otherwise decide nothing", async () => {
    const r = await ask(makeLookupTool(bytesDeps(), unhurried), {
      need: "reverse a byte array",
      examples: [{ args: [{ $type: "Buffer", data: [1, 2] }], returns: [2, 1] }],
    });
    expect(JSON.parse(r.text).error).toBe("invalid_input");
  });
});
