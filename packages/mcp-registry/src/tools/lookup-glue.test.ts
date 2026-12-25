// SPDX-License-Identifier: Apache-2.0
// The glue arm (#2347, steward 12-25 05:45, ruling 5): yakcc_lookup takes the session's glue and
// runs each candidate behind it, in the candidate's own sandbox.
import { parseModuleIndex } from "@yakcc/discovery-search";
import { describe, expect, it } from "vitest";
import { noModule, readGlue, withGlue } from "../behavior.js";
import { loadFunction } from "../behavior.js";
import { call } from "../behavior.js";
import type { HttpClient } from "../http-client.js";
import { GLUE_LEAD, makeLookupTool, needsGlue } from "./lookup.js";
import type { ModuleToolDeps } from "./modules.js";

const http = {} as HttpClient;
const COUNTER =
  "function makeCounter(options) { let n = options.start; return { add(k) { n += k; return n; } }; }";
const entry = (name: string, text: string) => ({
  id: `lib/${name}`,
  pkg: "lib",
  sourceFile: `lib/${name}.js`,
  name,
  text,
  closureTokens: 100,
  closure: [`lib/${name}`],
});
// A counter that does the core behind an options object and a returned object, and a doubler.
const index = (counters = 1) =>
  parseModuleIndex({
    version: 1,
    model: "test-model",
    entries: [
      entry(
        "makeCounter",
        "lib › makeCounter(options) → Counter [entry]\nA counter from a start.\nno host APIs",
      ),
      ...(counters > 1
        ? [
            entry(
              "makeTally",
              "lib › makeTally(options) → Tally [entry]\nA tally from a start.\nno host APIs",
            ),
          ]
        : []),
      entry("double", "lib › double(x: number) → number [entry]\nTwice a number.\nno host APIs"),
    ],
    vectors:
      counters > 1
        ? [
            [1, 0],
            [0.95, 0.05],
            [0.9, 0.1],
          ]
        : [
            [1, 0],
            [0.9, 0.1],
          ],
    sources: {
      "lib/makeCounter": COUNTER,
      ...(counters > 1 ? { "lib/makeTally": COUNTER.replace("makeCounter", "makeTally") } : {}),
      "lib/double": "function double(x) { return x * 2; }",
    },
  });
const deps = (counters = 1): ModuleToolDeps => ({
  loadIndex: async () => index(counters),
  embed: async () => ({ vector: Float32Array.from([1, 0]), model: "test-model" }),
});
const examples = [
  { args: [1, 2], returns: 3 },
  { args: [5, 5], returns: 10 },
  { args: [0, 7], returns: 7 },
];
const GLUE = "(lib, start, k) => lib({ start }).add(k)";
const glueArm = { YAKCC_LOOKUP_BUDGET_MS: "120000", YAKCC_ARM: "glue" };
const ask = async (env: NodeJS.ProcessEnv, a: Record<string, unknown>, counters = 1) =>
  (await makeLookupTool(deps(counters), env).handler(a, http))[0] as {
    text: string;
    funnel?: Record<string, unknown>;
  };
const need = "add k to a counter that starts at start";

describe("the glue arm's lookup (#2347, ruling 5)", () => {
  it("decides reuse-with-glue for the one candidate that passes behind the glue, with a fetch that writes both", async () => {
    const r = await ask(glueArm, { need, examples, glue: GLUE });
    expect(r.text).toMatch(/^Decision — reuse lib\/makeCounter with your glue: /);
    expect(r.funnel).toMatchObject({ decision: "reuse-with-glue", id: "lib/makeCounter" });
    expect(r.text).toContain(
      'append: "const makeCounterGlued = (...args) => ((lib, start, k) => lib({ start }).add(k))(makeCounter, ...args);"',
    );
  });

  it("decides none for glue that passes with no module at all", async () => {
    const r = await ask(glueArm, { need, examples, glue: "(lib, start, k) => start + k" });
    expect(r.text).toMatch(
      /^Decision — none: your glue reproduces every example without any module/,
    );
  });

  it("decides nothing for glue that passes with more than one candidate", async () => {
    const r = await ask(glueArm, { need, examples, glue: GLUE }, 2);
    expect(r.text).toMatch(
      /^Decision — ambiguous: your glue reproduces every example with 2 candidates/,
    );
    expect(r.funnel?.decision).toBe("ambiguous");
  });

  it("decides none for glue longer than every candidate's own code", async () => {
    const long = `(lib, start, k) => lib({ start }).add(k) /* ${"x".repeat(200)} */`;
    const r = await ask(glueArm, { need, examples, glue: long });
    expect(r.text).toMatch(/^Decision — none: your glue is longer than every candidate's own code/);
  });

  it("refuses glue that is not a function expression, or reaches past the sandbox", async () => {
    for (const glue of ["lib(1)", "(lib) => require('fs')", "(lib) => import('fs')"]) {
      const r = await ask(glueArm, { need, examples, glue });
      expect(r.text).toMatch(/glue must be a function expression/);
    }
    const r = await ask(glueArm, { need, examples, glue: "(lib, s, k) => helper(lib, s, k)" });
    expect(r.text).toMatch(/glue reads helper/);
  });

  it("says when a candidate that ran needs glue, if nothing passed without it", async () => {
    const r = await ask(glueArm, { need, examples });
    expect(r.text).toMatch(/^Decision — none/);
    expect(r.text).toMatch(
      /Needs glue: lib\/makeCounter returns an object or a function, or takes options/,
    );
    expect(r.text).not.toMatch(/Needs glue:.*lib\/double/);
  });

  it("changes nothing without the arm: no glue in the schema or the description, and glue is not read", async () => {
    const env = { YAKCC_LOOKUP_BUDGET_MS: "120000" };
    const tool = makeLookupTool(deps(), env);
    expect(JSON.stringify(tool.inputSchema)).not.toMatch(/glue/);
    expect(tool.description).not.toContain(GLUE_LEAD);
    const r = await ask(env, { need, examples, glue: GLUE });
    expect(r.text).not.toMatch(/with your glue|Needs glue/);
    expect(r.text).toMatch(/^Decision — none/);
    const arm = makeLookupTool(deps(), glueArm);
    expect(JSON.stringify(arm.inputSchema)).toMatch(/"glue"/);
    expect(arm.description).toContain(GLUE_LEAD);
  });
});

describe("glue in the sandbox (#2347, ruling 5)", () => {
  it("reads a function expression, with TypeScript types, and refuses anything else", () => {
    expect(readGlue(GLUE)).toBe(GLUE);
    expect(readGlue("(lib: any, s: number, k: number) => lib({ start: s }).add(k)")).toBeDefined();
    expect(readGlue("lib(1)")).toBeUndefined();
    expect(readGlue("(lib) => require('fs')")).toBeUndefined();
    expect(readGlue("(lib) => import('fs')")).toBeUndefined();
  });

  it("runs the glue in the candidate's own context, with its reach and its time limit", () => {
    const loaded = loadFunction(COUNTER, "makeCounter");
    const glued = withGlue(loaded, GLUE);
    expect(glued.context).toBe(loaded.context);
    expect(call(glued, [1, 2])).toMatchObject({ ok: true });
    const reach = withGlue(
      loaded,
      "(lib) => [typeof process, typeof require, typeof fetch].join()",
    );
    expect(call(reach, [])).toMatchObject({
      ok: true,
      key: JSON.stringify("undefined,undefined,undefined"),
    });
    expect(call(withGlue(loaded, "(lib) => { for (;;) {} }"), [])).toEqual({
      ok: false,
      error: "timeout",
    });
  });

  it("gives glue that uses the module nothing to use when there is no module", () => {
    expect(call(withGlue(noModule(), GLUE), [1, 2])).toMatchObject({ ok: false });
    expect(call(withGlue(noModule(), "(lib, s, k) => s + k"), [1, 2])).toMatchObject({ ok: true });
  });
});

describe("needsGlue: what a card says about calling it as it is", () => {
  it("flags an options parameter or a returned object or function, and nothing else", () => {
    for (const card of [
      "lru.min@1.1.5 › createLRU(options) [entry]",
      "path-to-regexp@9.0.1 › parse(str: string, options: { encodePath?: ((value: string) => string); }) → TokenData [entry]",
      "@pnpm/deps.graph-sequencer@1101.0.1 › computeStronglyConnectedComponents(adjacency: number[][], removed: boolean[]) → { componentOf: number[]; componentSize: number[]; } [entry]",
    ])
      expect(needsGlue(card)).toBe(true);
    for (const card of [
      "cookie-es@3.1.1 › splitSetCookieString(cookiesString: string | string[]) → string[] [entry]",
      "compare-versions@6.1.1 › validateStrict(version: string) → boolean [entry]",
      "glob-to-regex.js@1.3.1 › expandBraces(pattern: string, max: number) → string[] [entry]",
    ])
      expect(needsGlue(card)).toBe(false);
  });
});
