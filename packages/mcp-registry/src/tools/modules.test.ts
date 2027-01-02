import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { parseModuleIndex, searchModules } from "@yakcc/discovery-search";
import { recordFetch, settleFetches } from "@yakcc/hooks-base";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  ADAPTER_TRIALS,
  asynchronousReason,
  bundleStored,
  loadFunction,
  loadStored,
} from "../behavior.js";
import { type HttpClient, HttpError } from "../http-client.js";
import {
  EXAMPLES_JSON,
  type ExampleRun,
  FetchNotReady,
  FetchRefused,
  type ModuleToolDeps,
  RegistryUnopenableError,
  byFixedRule,
  checkClaim,
  decideByExamples,
  entryPointsFirst,
  fetchServedBehavior,
  fitsExamples,
  indexFromRoots,
  isCRoot,
  kindsAdmit,
  loaderNote,
  localRoots,
  machineReads,
  makeFindModulesTool,
  makeGetModuleTool,
  outsideEffects,
  readableBudgetMs,
  readableHeapMb,
  realPathOf,
  rootSignature,
  runLoadedExamples,
  runWithAdapters,
  searchFailure,
  servedCRoot,
  suspectChecks,
  undefinedNames,
  withValueLeaves,
} from "./modules.js";

const http = {} as HttpClient;
const index = parseModuleIndex({
  version: 1,
  model: "test-model",
  entries: [
    {
      id: "csv/parse",
      pkg: "csv",
      sourceFile: "csv/sync.js",
      name: "parse",
      text: "csv › parse(input, options) [entry]\nParse CSV text into records, with quoting and delimiters.",
      closureTokens: 14728,
      closure: ["csv/parse", "csv/transform"],
    },
    {
      id: "semver/maxSatisfying",
      pkg: "semver",
      sourceFile: "semver/max.js",
      name: "maxSatisfying",
      text: "semver › maxSatisfying(versions, range) [entry]\nHighest version satisfying a range.",
      closureTokens: 6896,
      closure: ["semver/maxSatisfying"],
    },
  ],
  vectors: [
    [1, 0],
    [0, 1],
  ],
  sources: {
    "csv/parse": "function parse(input) { return transform(input); }",
    "csv/transform": "function transform(x) { return x; }",
    "semver/maxSatisfying": "function maxSatisfying() {}",
  },
});
const deps = (over: Partial<ModuleToolDeps> = {}): ModuleToolDeps => ({
  loadIndex: async () => index,
  embed: async (t) => ({
    vector: Float32Array.from(/csv/i.test(t) ? [1, 0] : [0, 1]),
    model: "test-model",
  }),
  ...over,
});
const json = async (p: Promise<{ text: string }[]>) => JSON.parse((await p)[0]?.text ?? "null");

describe("yakcc_find_modules (DEC-MCP-MODULES-001)", () => {
  it("returns ordered candidates with names and what each costs to write, and no verdict", async () => {
    const tool = makeFindModulesTool(deps());
    const r = await json(tool.handler({ need: "parse CSV text into records", k: 2 }, http));
    expect(r.candidates.map((c: { id: string }) => c.id)).toEqual([
      "csv/parse",
      "semver/maxSatisfying",
    ]);
    expect(r.candidates[0]).toMatchObject({ pick: 1, closureTokens: 14728 });
    expect(r.candidates[0].module).toMatch(/Parse CSV text/);
    expect(JSON.stringify(r)).not.toMatch(/"score"|"match"|"accept"/);
    expect(r.note).toMatch(/otherwise write it/);
  });

  it("shows each candidate's licence, and unknown where none is recorded (#2130 ask 3)", async () => {
    const licensed = parseModuleIndex({
      ...index,
      entries: index.entries.map((e) => (e.pkg === "csv" ? { ...e, licence: "MIT" } : e)),
      vectors: index.vectors.map((v) => Array.from(v)),
    });
    const tool = makeFindModulesTool(deps({ loadIndex: async () => licensed }));
    const r = await json(tool.handler({ need: "parse CSV text into records", k: 2 }, http));
    expect(r.candidates.map((c: { licence: string }) => c.licence)).toEqual(["MIT", "unknown"]);
  });

  it("defines the C value leaves a served C root calls, so it runs and can be written (#2130)", async () => {
    // A raised C root as the commons serves it: TypeScript text calling the value leaves.
    const source =
      "export function pages_for_bytes(bytes: bigint): bigint {\nreturn ((__ykU64(bytes + __ykU64(__ykNumToBig(4095)))) >> __ykNumToBig(12));\n}";
    const served = parseModuleIndex({
      version: 1,
      model: "m",
      entries: [
        {
          id: "pages.c/pages.c#pages_for_bytes",
          pkg: "pages.c",
          sourceFile: "pages.c",
          name: "pages_for_bytes",
          text: "pages.c › pages_for_bytes(p1: u64) → u64",
          closureTokens: 59,
          closure: ["pages.c/pages.c#pages_for_bytes"],
        },
        {
          id: "peek.c/peek.c#peek",
          pkg: "peek.c",
          sourceFile: "peek.c",
          name: "peek",
          text: "peek.c › peek(p1: ptr) → u64",
          closureTokens: 20,
          closure: ["peek.c/peek.c#peek"],
        },
      ],
      vectors: [
        [1, 0],
        [0, 1],
      ],
      sources: {
        "pages.c/pages.c#pages_for_bytes": source,
        "peek.c/peek.c#peek":
          "export function peek(p: number): bigint { return __ykU64(__ykLoad64(p)); }",
      },
    });
    expect(await undefinedNames(source)).toEqual(["__ykNumToBig", "__ykU64"]);
    expect(await undefinedNames(await withValueLeaves(source))).toEqual([]);
    // A text that calls no leaf is left as it is.
    expect(await withValueLeaves("function f(x) { return x; }")).toBe(
      "function f(x) { return x; }",
    );
    const code = await servedCRoot(served, "pages.c/pages.c#pages_for_bytes");
    expect(code).not.toMatch(/^export /m);
    const pages = loadFunction(code as string, "pages_for_bytes");
    const run = pages.fn as (n: bigint) => bigint;
    expect([0n, 1n, 4096n, 4097n].map((n) => run(n))).toEqual([0n, 1n, 1n, 2n]);
    // Memory is not a value leaf: a root that reads it is still not written.
    expect(await servedCRoot(served, "peek.c/peek.c#peek")).toBeNull();
    // An npm root's text has no leaves: it is served by its stored files, not this.
    expect(await servedCRoot(index, "csv/parse")).toBeNull();
  });

  it("carries a root's licence into the index (#2130 ask 3)", async () => {
    const root = {
      pkg: "csv",
      id: "sync.js#parse",
      name: "parse",
      file: "sync.js",
      exported: true,
      closureChars: 40,
      rendered: "csv › parse(input)",
      closure: [],
      source: "function parse(input) { return input; }",
    };
    const built = await indexFromRoots(
      [
        { ...root, licence: "MIT" },
        { ...root, id: "sync.js#other", name: "other" },
      ],
      async () => ({ vector: Float32Array.from([1, 0]), model: "m" }),
    );
    expect(built.entries.map((e) => e.licence)).toEqual(["MIT", undefined]);
  });

  it("validates input and reports errors as content", async () => {
    const tool = makeFindModulesTool(deps());
    expect((await json(tool.handler({}, http))).error).toBe("invalid_input");
    expect((await json(tool.handler({ need: "x", k: 50 }, http))).error).toBe("invalid_input");
    const noIndex = makeFindModulesTool(
      deps({ loadIndex: async () => Promise.reject(new Error("unset")) }),
    );
    expect(await json(noIndex.handler({ need: "x" }, http))).toEqual({
      error: "index_unavailable",
      message: "unset",
    });
  });

  it("a model that cannot be loaded is embedder_unavailable, not a missing index (#1667)", async () => {
    const outage = Object.assign(
      new Error(
        "the embedding model Xenova/bge-small-en-v1.5 could not be downloaded: Gateway timeout",
      ),
      { name: "EmbeddingModelUnavailableError" },
    );
    // Building the index embeds every root; the query embeds the need. Either can meet it, the
    // first wrapped by whatever loaded the index.
    const building = makeFindModulesTool(
      deps({ loadIndex: async () => Promise.reject(new Error("index", { cause: outage })) }),
    );
    const querying = makeFindModulesTool(deps({ embed: async () => Promise.reject(outage) }));
    for (const tool of [building, querying]) {
      const r = await json(tool.handler({ need: "parse csv" }, http));
      expect(r.error).toBe("embedder_unavailable");
      expect(r.message).toMatch(/^cannot search: the embedding model .* could not be downloaded/);
      expect(r.message).toMatch(/Nothing was searched/);
    }
  });

  it("refuses a query embedded with a different model than the index", async () => {
    const tool = makeFindModulesTool(
      deps({ embed: async () => ({ vector: Float32Array.from([1, 0]), model: "other" }) }),
    );
    expect((await json(tool.handler({ need: "parse csv" }, http))).error).toBe("model_mismatch");
  });

  it("with no YAKCC_MODULE_INDEX the default tool reads the registry's roots, and says how to get some", async () => {
    const saved = process.env.YAKCC_MODULE_INDEX;
    Reflect.deleteProperty(process.env, "YAKCC_MODULE_INDEX");
    const asked: string[] = [];
    const empty = {
      get: async (path: string) => {
        asked.push(path);
        return { roots: [] };
      },
    } as unknown as HttpClient;
    try {
      const r = await json(makeFindModulesTool().handler({ need: "x" }, empty));
      expect(asked).toEqual(["v1/roots"]);
      expect(r.error).toBe("index_unavailable");
      expect(r.message).toMatch(/yakcc shave <dir>/);
    } finally {
      if (saved !== undefined) process.env.YAKCC_MODULE_INDEX = saved;
    }
  });
});

describe("yakcc_get_module", () => {
  it("returns the root's source and the ids it depends on; with full, the whole closure", async () => {
    const tool = makeGetModuleTool(deps());
    const r = await json(tool.handler({ id: "csv/parse" }, http));
    expect(r.definitions.map((d: { id: string }) => d.id)).toEqual(["csv/parse"]);
    expect(r.dependsOn).toEqual(["csv/transform"]);
    expect(r.note).toMatch(/full: true/);
    const full = await json(tool.handler({ id: "csv/parse", full: true }, http));
    expect(full.definitions.map((d: { id: string }) => d.id)).toEqual([
      "csv/parse",
      "csv/transform",
    ]);
    expect(full.definitions[1].source).toMatch(/function transform/);
    expect((await json(tool.handler({ id: "csv/parse", full: 1 }, http))).error).toBe(
      "invalid_input",
    );
  });
  it("not_found for an unknown id, invalid_input for a missing one", async () => {
    const tool = makeGetModuleTool(deps());
    expect((await json(tool.handler({ id: "nope" }, http))).error).toBe("not_found");
    expect((await json(tool.handler({}, http))).error).toBe("invalid_input");
  });
});

describe("one behavior's implementations, grouped (#1342 ask 4)", () => {
  it("reads the registry's equivalent links onto the catalog's roots; a near link is not grouped", async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { openRegistry } = await import("@yakcc/registry");
    const path = join(mkdtempSync(join(tmpdir(), "yakcc-eq-")), "registry.sqlite");
    const G = (c: string) => c.repeat(64);
    const registry = await openRegistry(path, {
      embeddings: {
        dimension: 384,
        modelId: "test/zero",
        embed: async () => new Float32Array(384),
      },
    });
    const row = (name: string, graphRoot: string) => ({
      pkg: "pad@1",
      id: `${name}.js#${name}`,
      name,
      file: `${name}.js`,
      exported: true,
      graphRoot,
      closureSize: 1,
      closureChars: 40,
      version: 1,
      record: "{}",
      rendered: name,
      source: "",
    });
    await registry.replaceRootNames("pad@1", [
      row("padStart", G("a")),
      row("leftPad", G("b")),
      row("lpad", G("c")),
    ]);
    const link = (b: string, verdict: "equivalent" | "near") => ({
      a: G("a"),
      b,
      verdict,
      agreed: 3,
      ran: 3,
      inputs: [],
      counterexamples: [],
      observedBy: "test",
    });
    // padStart took 3× leftPad's time on the inputs both ran.
    await registry.storeEquivalence?.({
      ...link(G("b"), "equivalent"),
      timing: { inputs: 3, aMs: 6, bMs: 2 },
    });
    await registry.storeEquivalence?.(link(G("c"), "near"));
    await registry.close();
    const before = process.env.YAKCC_REGISTRY_PATH;
    process.env.YAKCC_REGISTRY_PATH = path;
    try {
      const roots = await localRoots();
      const of = (name: string) => roots.find((r) => r.name === name)?.equivalentTo;
      expect(of("padStart")).toEqual(["pad@1/leftPad.js#leftPad"]);
      expect(of("leftPad")).toEqual(["pad@1/padStart.js#padStart"]);
      expect(of("lpad")).toBeUndefined();
      const speed = (name: string) => roots.find((r) => r.name === name)?.speedVs;
      expect(speed("padStart")).toEqual({ "pad@1/leftPad.js#leftPad": 3 });
      expect(speed("leftPad")).toEqual({ "pad@1/padStart.js#padStart": 1 / 3 });
      expect(speed("lpad")).toBeUndefined();
    } finally {
      if (before === undefined) Reflect.deleteProperty(process.env, "YAKCC_REGISTRY_PATH");
      else process.env.YAKCC_REGISTRY_PATH = before;
    }
  });

  it("a candidate lists the definitions linked equivalent to it, smallest first", async () => {
    const root = (name: string, chars: number, equivalentTo?: string[]) => ({
      pkg: "pad@1",
      id: `${name}.js#${name}`,
      name,
      file: `${name}.js`,
      exported: true,
      closureChars: chars,
      rendered: `pad › ${name}(s, n) pad a string on the left`,
      closure: [],
      source: `function ${name}() {}`,
      ...(equivalentTo ? { equivalentTo } : {}),
    });
    const linked = await indexFromRoots(
      [
        root("padStart", 400, ["pad@1/leftPad.js#leftPad"]),
        root("leftPad", 80, ["pad@1/padStart.js#padStart"]),
      ],
      async () => ({ vector: Float32Array.from([1, 0]), model: "m" }),
    );
    expect(linked.entries[0]?.equivalentTo).toEqual(["pad@1/leftPad.js#leftPad"]);
    const tool = makeFindModulesTool({
      loadIndex: async () => linked,
      embed: async () => ({ vector: Float32Array.from([1, 0]), model: "m" }),
    });
    const r = await json(tool.handler({ need: "pad a string on the left", k: 3 }, http));
    expect(r.candidates).toHaveLength(1);
    expect(r.candidates[0].equivalents).toEqual([
      expect.objectContaining({ id: expect.stringMatching(/#(leftPad|padStart)$/) }),
    ]);
    // Untimed: no time ratio.
    expect(r.candidates[0].equivalents[0]).not.toHaveProperty("timeRatio");
  });

  it("an equivalent timed against the candidate shows its time ratio, fastest first", async () => {
    const root = (name: string, extra: Record<string, unknown>) => ({
      pkg: "pad@1",
      id: `${name}.js#${name}`,
      name,
      file: `${name}.js`,
      exported: true,
      closureChars: 80,
      // The same text for all three, so neither channel prefers one: padStart, first, leads.
      rendered: "pad › pad a string on the left",
      closure: [],
      source: `function ${name}() {}`,
      ...extra,
    });
    const id = (n: string) => `pad@1/${n}.js#${n}`;
    const linked = await indexFromRoots(
      [
        root("padStart", {
          equivalentTo: [id("leftPad"), id("lpad")],
          speedVs: { [id("leftPad")]: 1.25, [id("lpad")]: 5 },
        }),
        root("leftPad", { equivalentTo: [id("padStart")] }),
        root("lpad", { equivalentTo: [id("padStart")] }),
      ],
      async () => ({ vector: Float32Array.from([1, 0]), model: "m" }),
    );
    const tool = makeFindModulesTool({
      loadIndex: async () => linked,
      embed: async () => ({ vector: Float32Array.from([1, 0]), model: "m" }),
    });
    const r = await json(tool.handler({ need: "pad a string on the left", k: 3 }, http));
    expect(r.candidates).toHaveLength(1);
    expect(r.candidates[0].id).toBe(id("padStart"));
    expect(
      r.candidates[0].equivalents.map((e: { id: string; timeRatio: number }) => [
        e.id,
        e.timeRatio,
      ]),
    ).toEqual([
      [id("lpad"), 0.2],
      [id("leftPad"), 0.8],
    ]);
  });
});

describe("an index over the registry's root catalog (#1657)", () => {
  it("indexes every root by its rendered name, inner ones marked, with their closures' sources", async () => {
    const root = (id: string, exported: boolean, closure: string[] = []) => ({
      pkg: "csv@1",
      id,
      name: id.split("#")[1] as string,
      file: id.split("#")[0] as string,
      exported,
      closureChars: 400,
      rendered: `csv › ${id}`,
      closure,
      source: `function ${id.split("#")[1]}() {}`,
    });
    const index = await indexFromRoots(
      [root("a.js#parse", true, ["a.js#tok"]), root("a.js#tok", false)],
      async () => ({ vector: Float32Array.from([1, 0]), model: "m" }),
    );
    expect(index.model).toBe("m");
    // A root the package does not export is indexed too, marked inner (#2024).
    expect(index.entries.map((e) => [e.id, e.inner ?? false])).toEqual([
      ["csv@1/a.js#parse", false],
      ["csv@1/a.js#tok", true],
    ]);
    expect(index.entries[0]?.closureTokens).toBe(100);
    // A search that does not run what it finds does not offer an inner one.
    const q = Float32Array.from([1, 0]);
    expect(searchModules(index, q, "csv", { k: 5 }).map((h) => h.entry.id)).toEqual([
      "csv@1/a.js#parse",
    ]);
    expect(searchModules(index, q, "csv", { k: 5, inner: true }).map((h) => h.entry.id)).toEqual([
      "csv@1/a.js#parse",
      "csv@1/a.js#tok",
    ]);
    const tool = makeGetModuleTool({
      loadIndex: async () => index,
      embed: async () => ({ vector: Float32Array.from([1, 0]), model: "m" }),
    });
    const got = await json(tool.handler({ id: "csv@1/a.js#parse", full: true }, http));
    expect(got.definitions).toEqual([
      { id: "csv@1/a.js#parse", source: "function parse() {}" },
      { id: "csv@1/a.js#tok", source: "function tok() {}" },
    ]);
  });
});

describe("yakcc_find_modules decides by running the need's examples (#1569)", () => {
  // Two modules that both read as "a number from text", and behave differently.
  const runIndex = parseModuleIndex({
    version: 1,
    model: "test-model",
    entries: [
      {
        id: "lib/parseLoose",
        pkg: "lib",
        sourceFile: "lib/loose.js",
        name: "parseLoose",
        text: "lib › parseLoose(text) [entry]\nRead a number from text.",
        closureTokens: 900,
        closure: ["lib/parseLoose", "lib/digits"],
      },
      {
        id: "lib/parseStrict",
        pkg: "lib",
        sourceFile: "lib/strict.js",
        name: "parseStrict",
        text: "lib › parseStrict(text) [entry]\nRead a number from text.",
        closureTokens: 1200,
        closure: ["lib/parseStrict"],
      },
    ],
    vectors: [
      [1, 0],
      [0.9, 0.1],
    ],
    sources: {
      // Reads leading digits and ignores the rest ("12px" → 12).
      "lib/parseLoose": "function parseLoose(t) { return Number(digits(t)); }",
      "lib/digits": "function digits(t) { return /^\\d*/.exec(t)[0]; }",
      // Throws on anything that is not all digits.
      "lib/parseStrict":
        "function parseStrict(t) { if (!/^\\d+$/.test(t)) throw new TypeError('not a number'); return Number(t); }",
    },
  });
  // The arm with asks on (#2034); the arm without is tested below, on the same index.
  const tool = makeFindModulesTool(
    {
      loadIndex: async () => runIndex,
      embed: async () => ({ vector: Float32Array.from([1, 0]), model: "test-model" }),
    },
    { asks: true },
  );
  const off = makeFindModulesTool(
    {
      loadIndex: async () => runIndex,
      embed: async () => ({ vector: Float32Array.from([1, 0]), model: "test-model" }),
    },
    { asks: false },
  );
  const find = (examples: unknown) =>
    json(tool.handler({ need: "read a number from text", k: 2, examples }, http));

  it("reuses the one candidate that reproduces every example, first, whatever the order", async () => {
    const r = await find([
      { args: ["42"], returns: 42 },
      { args: ["4x"], throws: true },
    ]);
    expect(r.decision).toBe("reuse");
    expect(r.id).toBe("lib/parseStrict");
    expect(r.candidates[0]).toMatchObject({
      id: "lib/parseStrict",
      examples: { executable: true, passed: 2, total: 2 },
    });
    expect(r.candidates[1].examples).toEqual({
      executable: true,
      passed: 1,
      total: 2,
      failed: ["examples[1]"],
    });
  });

  it("asks for an example that tells them apart when several reproduce all of them", async () => {
    const r = await find([
      { args: ["42"], returns: 42 },
      { args: ["7"], returns: 7 },
    ]);
    expect(r.decision).toBe("ambiguous");
    expect(r.id).toBeUndefined();
  });

  it("shows inputs on which the passing candidates differ, and the answer decides (#2023)", async () => {
    const given = [
      { args: ["42"], returns: 42 },
      { args: ["7"], returns: 7 },
    ];
    const r = await find(given);
    expect(r.decision).toBe("ambiguous");
    expect(r.passing).toBeUndefined();
    const asked = r.ask.distinguish as {
      args: unknown[];
      results: { returns?: unknown; throws?: true; ids: string[] }[];
    }[];
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.length).toBeLessThanOrEqual(3);
    // Each input splits the two: the loose one returns, the strict one throws.
    const first = asked[0] as (typeof asked)[number];
    expect(first.results.flatMap((x) => x.ids).sort()).toEqual([
      "lib/parseLoose",
      "lib/parseStrict",
    ]);
    expect(first.results.some((x) => x.throws === true)).toBe(true);
    expect(r.answer).toContain("round: 2");
    // The model answers with the strict result as an example, and the same call decides.
    const answered = await json(
      tool.handler(
        {
          need: "read a number from text",
          k: 2,
          examples: [...given, { args: first.args, throws: true }],
          round: 2,
        },
        http,
      ),
    );
    expect(answered.decision).toBe("reuse");
    expect(answered.id).toBe("lib/parseStrict");
    expect(answered.ask).toBeUndefined();
  });

  it("without asks, candidates that differ stay ambiguous and show where, with no round to answer (#2347 (i))", async () => {
    const r = await json(
      off.handler(
        {
          need: "read a number from text",
          k: 2,
          examples: [
            { args: ["42"], returns: 42 },
            { args: ["7"], returns: 7 },
          ],
        },
        http,
      ),
    );
    expect(r.decision).toBe("ambiguous");
    const asked = r.ask.distinguish as { results: { ids: string[] }[] }[];
    expect(asked.length).toBeGreaterThan(0);
    expect((asked[0] as (typeof asked)[number]).results.flatMap((x) => x.ids).sort()).toEqual([
      "lib/parseLoose",
      "lib/parseStrict",
    ]);
    expect(r.ask.parts).toBeUndefined();
    expect(r.answer).not.toContain("round");
  });

  it("names the parts of a need that reads as several, and decides each part by running (#2023)", async () => {
    const need =
      "read the port number from each line of the config file and then sum the ports that are open";
    const r = await json(
      tool.handler(
        {
          need,
          k: 2,
          examples: [
            { args: ["x"], returns: 9 },
            { args: ["y"], returns: 8 },
          ],
        },
        http,
      ),
    );
    expect(r.decision).toBe("none");
    expect(r.ask.parts.seen).toEqual([
      "read the port number from each line of the config file",
      "sum the ports that are open",
    ]);
    expect(r.answer).toContain("parts:");
    const parts = await json(
      tool.handler(
        {
          parts: [
            {
              need: "read a number from text",
              signature: "(text: string) => number",
              examples: [
                { args: ["42"], returns: 42 },
                { args: ["4x"], throws: true },
              ],
            },
            {
              need: "sum the ports",
              examples: [
                { args: [[1, 2]], returns: 3 },
                { args: [[]], returns: 0 },
              ],
            },
          ],
          round: 2,
        },
        http,
      ),
    );
    expect(parts.parts[0]).toMatchObject({
      need: "read a number from text",
      decision: "reuse",
      id: "lib/parseStrict",
    });
    expect(parts.parts[0].fetch).toContain("yakcc_get_module");
    expect(parts.parts[1].decision).toBe("none");
  });

  it("with check-claims on, a failing candidate shows what it returned beside what was expected (#2129)", async () => {
    const claims = makeFindModulesTool(
      {
        loadIndex: async () => runIndex,
        embed: async () => ({ vector: Float32Array.from([1, 0]), model: "test-model" }),
      },
      { asks: false, checkClaims: true },
    );
    const examples = [
      { args: ["42"], returns: 42 },
      { args: ["4x"], throws: true },
    ];
    const r = await json(claims.handler({ need: "read a number from text", k: 2, examples }, http));
    const loose = r.candidates.find((c: { id: string }) => c.id === "lib/parseLoose");
    expect(loose.got).toEqual([{ example: 1, args: '["4x"]', expected: "throws", returns: "4" }]);
    // A candidate that passes shows nothing more.
    const strict = r.candidates.find((c: { id: string }) => c.id === "lib/parseStrict");
    expect(strict.got).toBeUndefined();
    // The arm off is as before: no values.
    const before = await json(
      off.handler({ need: "read a number from text", k: 2, examples }, http),
    );
    for (const c of before.candidates) expect(c.got).toBeUndefined();
  });

  it("with check-claims off, a near miss (all but one of three) still shows its one failure (#2347)", async () => {
    const examples = [
      { args: ["42"], returns: 42 },
      { args: ["7"], returns: 7 },
      { args: ["4x"], throws: true },
    ];
    const r = await json(off.handler({ need: "read a number from text", k: 2, examples }, http));
    const loose = r.candidates.find((c: { id: string }) => c.id === "lib/parseLoose");
    expect(loose.examples).toMatchObject({ passed: 2, total: 3 });
    expect(loose.got).toEqual([{ example: 2, args: '["4x"]', expected: "throws", returns: "4" }]);
    const strict = r.candidates.find((c: { id: string }) => c.id === "lib/parseStrict");
    expect(strict.got).toBeUndefined();
    // Two examples are too few to call a miss near: nothing is shown with the arm off.
    const two = await json(
      off.handler(
        { need: "read a number from text", k: 2, examples: [examples[0], examples[2]] },
        http,
      ),
    );
    for (const c of two.candidates) expect(c.got).toBeUndefined();
  });

  it("shows a wrong expected value as wrong: the candidate's own result beside it (#2129)", async () => {
    const claims = makeFindModulesTool(
      {
        loadIndex: async () => runIndex,
        embed: async () => ({ vector: Float32Array.from([1, 0]), model: "test-model" }),
      },
      { asks: false, checkClaims: true },
    );
    const r = await json(
      claims.handler(
        {
          need: "read a number from text",
          k: 2,
          examples: [
            { args: ["42"], returns: 42 },
            { args: ["7"], returns: 8 },
          ],
        },
        http,
      ),
    );
    // One failed example is a near miss, not a check (#2347 (ii) needs two).
    expect(r.decision).toBe("none");
    for (const c of r.candidates)
      expect(c.got).toEqual([{ example: 1, args: '["7"]', expected: "8", returns: "7" }]);
  });

  it("checkClaim runs the root where a session says it differs and answers with its result (#2129)", async () => {
    const d = { loadIndex: async () => runIndex };
    expect(
      await checkClaim(
        "lib/parseLoose",
        { input: ["12px"], expected: null, hasExpected: true },
        http,
        d,
      ),
    ).toEqual({ input: '["12px"]', returns: "12", expected: "null", matches: false });
    expect(
      await checkClaim(
        "lib/parseLoose",
        { input: ["12px"], expected: 12, hasExpected: true },
        http,
        d,
      ),
    ).toMatchObject({ returns: "12", matches: true });
    expect(
      await checkClaim("lib/parseStrict", { input: ["4x"], hasExpected: false }, http, d),
    ).toEqual({ input: '["4x"]', throws: "TypeError" });
    expect(await checkClaim("lib/none", { input: [], hasExpected: false }, http, d)).toEqual({
      unchecked: "no module lib/none in the index",
    });
    expect(
      await checkClaim("lib/parseLoose", { input: [], hasExpected: false }, http, {
        loadIndex: async () => Promise.reject(new Error("down")),
      }),
    ).toEqual({ unchecked: "the module index is unavailable" });
  });

  it("the arm without asks has no round or parts and asks for nothing; it shows where candidates differ (#2034, #2347 (i))", async () => {
    expect(Object.keys(off.inputSchema.properties)).not.toContain("round");
    expect(Object.keys(off.inputSchema.properties)).not.toContain("parts");
    expect(Object.keys(tool.inputSchema.properties)).toEqual(
      expect.arrayContaining(["round", "parts"]),
    );
    const r = await json(
      off.handler(
        {
          need: "read a number from text",
          k: 2,
          examples: [
            { args: ["42"], returns: 42 },
            { args: ["7"], returns: 7 },
          ],
        },
        http,
      ),
    );
    expect(r.decision).toBe("ambiguous");
    // Where they differ is shown (#2347 (i)); no parts are asked for and no round is named.
    expect(r.ask.distinguish.length).toBeGreaterThan(0);
    expect(r.ask.parts).toBeUndefined();
    expect(r.answer).not.toContain("round");
    const several = await json(
      off.handler(
        {
          need: "read the port number from each line of the config file and then sum the ports that are open",
          k: 2,
        },
        http,
      ),
    );
    expect(several.ask).toBeUndefined();
    // An answer's arguments are not this arm's: parts alone is a call with no need.
    const parts = await json(
      off.handler(
        { parts: [{ need: "x", examples: [{ args: [1], returns: 1 }] }], round: 2 },
        http,
      ),
    );
    expect(parts.error).toBe("invalid_input");
  });

  it("refuses parts that are not a list of needs with examples", async () => {
    const r = await json(tool.handler({ parts: [{ need: "x" }], round: 2 }, http));
    expect(r.error).toBe("invalid_input");
    const bad = await json(tool.handler({ need: "x", round: 3 }, http));
    expect(bad.error).toBe("invalid_input");
  });

  it("says to write it when none reproduces every example", async () => {
    const r = await find([
      { args: ["4.5"], returns: 4.5 },
      { args: ["-3"], returns: -3 },
    ]);
    expect(r.decision).toBe("none");
  });

  it("does not decide on a single example, which too much matches", async () => {
    const r = await find([{ args: ["42"], returns: 42 }]);
    expect(r.decision).toBe("unverified");
  });

  it("runs a candidate in the sandbox: no host globals, a call that loops is stopped", async () => {
    const hostile = parseModuleIndex({
      version: 1,
      model: "test-model",
      entries: [
        {
          id: "x/spin",
          pkg: "x",
          sourceFile: "x.js",
          name: "spin",
          text: "x › spin(n) [entry]",
          closureTokens: 10,
          closure: ["x/spin"],
        },
      ],
      vectors: [[1, 0]],
      sources: {
        "x/spin":
          "function spin(n) { if (globalThis.process !== undefined) return 'host'; for (;;) {} }",
      },
    });
    const t = makeFindModulesTool({
      loadIndex: async () => hostile,
      embed: async () => ({ vector: Float32Array.from([1, 0]), model: "test-model" }),
    });
    const r = await json(
      t.handler(
        {
          need: "x",
          examples: [
            { args: [1], returns: 1 },
            { args: [2], returns: 2 },
          ],
        },
        http,
      ),
    );
    expect(r.candidates[0].examples).toEqual({
      executable: true,
      passed: 0,
      total: 2,
      failed: ["examples[0]", "examples[1]"],
    });
    expect(r.decision).toBe("none");
  });

  it("a candidate that ran says how many lines a fetch writes, from the bundle (#2634 item 13)", async () => {
    const idx = parseModuleIndex({
      version: 1,
      model: "test-model",
      entries: [
        {
          id: "x/id",
          pkg: "x",
          sourceFile: "x.js",
          name: "id",
          text: "x › id(n) [entry]",
          closureTokens: 10,
          closure: ["x/id"],
        },
      ],
      vectors: [[1, 0]],
      sources: { "x/id": "function id(n) { return n; }" },
    });
    const t = makeFindModulesTool({
      loadIndex: async () => idx,
      embed: async () => ({ vector: Float32Array.from([1, 0]), model: "test-model" }),
      loadBundle: async () => "const a = 1;\nconst b = 2;\nfunction id(n) {\n  return n;\n}",
    });
    const r = await json(
      t.handler(
        {
          need: "x",
          examples: [
            { args: [1], returns: 1 },
            { args: [2], returns: 2 },
          ],
        },
        http,
      ),
    );
    expect(r.candidates[0]).toMatchObject({ id: "x/id", writesLines: 5 });
  });

  it("gives a candidate's size as at most the emitter's raw text before the fetch's own exists (#1667 12-27)", async () => {
    const idx = parseModuleIndex({
      model: "test-model",
      entries: [
        {
          id: "x/id",
          pkg: "x",
          sourceFile: "x.js",
          name: "id",
          text: "x › id(n) [entry]",
          closureTokens: 10,
          closure: ["x/id"],
        },
      ],
      vectors: [[1, 0]],
      sources: { "x/id": "function id(n) { return n; }" },
    });
    const base = {
      loadIndex: async () => idx,
      embed: async () => ({ vector: Float32Array.from([1, 0]), model: "test-model" }),
      bundleIfReady: () => null,
    };
    const args = {
      need: "x",
      examples: [
        { args: [1], returns: 1 },
        { args: [2], returns: 2 },
      ],
    };
    const raw = await json(
      makeFindModulesTool({ ...base, emittedIfReady: () => "a\nb\nc\nd\ne\nf\ng" }).handler(
        args,
        http,
      ),
    );
    expect(raw.candidates[0].writesUpToLines).toBe(7);
    expect(raw.candidates[0].writesLines).toBeUndefined();
    const none = await json(
      makeFindModulesTool({ ...base, emittedIfReady: () => null }).handler(args, http),
    );
    expect(none.candidates[0].writesUpToLines).toBeUndefined();
    expect(none.candidates[0].writesLines).toBeUndefined();
  });

  it("a search with no examples says how many lines a fetch writes where the server has the text, and emits nothing (#1667 12-27 06:45)", async () => {
    const idx = parseModuleIndex({
      version: 1,
      model: "test-model",
      entries: ["a", "b"].map((n) => ({
        id: `x/${n}`,
        pkg: "x",
        sourceFile: "x.js",
        name: n,
        text: `x › ${n}(s) [entry]`,
        closureTokens: 10,
        closure: [`x/${n}`],
      })),
      vectors: [
        [1, 0],
        [1, 0],
      ],
      sources: {},
    });
    let emitted = 0;
    const t = makeFindModulesTool({
      loadIndex: async () => idx,
      embed: async () => ({ vector: Float32Array.from([1, 0]), model: "test-model" }),
      loadBundle: async () => {
        emitted++;
        return "never";
      },
      // What a fetch of x/a wrote, the emitter's text while its readable text is not made.
      bundleIfReady: (e) => (e.name === "a" ? "line\n".repeat(4206) : null),
      // The emitter's raw text the warm-up made: an upper bound, for the root not yet fetched.
      emittedIfReady: () => "line\n".repeat(4300),
    });
    const r = await json(t.handler({ need: "x" }, http));
    const byId = new Map(r.candidates.map((c: { id: string }) => [c.id, c]));
    expect(byId.get("x/a")).toMatchObject({ writesLines: 4207 });
    expect(byId.get("x/a")).not.toHaveProperty("writesUpToLines");
    expect(byId.get("x/b")).not.toHaveProperty("writesLines");
    expect(byId.get("x/b")).toMatchObject({ writesUpToLines: 4301 });
    expect(emitted).toBe(0);
  });

  it("refuses malformed examples", async () => {
    expect((await find([{ args: "42" }])).error).toBe("invalid_input");
    expect((await find([{ args: ["42"] }])).error).toBe("invalid_input");
  });
});

describe("a closure that does not define what it reads is not judged by running (#1658)", () => {
  it("names what a closure reads and does not define, and nothing it does", async () => {
    expect(
      await undefinedNames(
        "function satisfies(v, r) { try { return new Range(r).test(v); } catch (e) { return false; } }",
      ),
    ).toEqual(["Range"]);
    expect(
      await undefinedNames(
        "class Range { constructor(r) { this.r = r; } test(v) { return Math.max(v.length, this.r.length) > 0; } }\nfunction satisfies(v, r) { const { a, b: [c] } = { a: 1, b: [2] }; return new Range(r).test(v) && a + c > JSON.stringify(v).length; }",
      ),
    ).toEqual([]);
  });

  it("says unverified, not none, when the candidate's closure is incomplete", async () => {
    const index = parseModuleIndex({
      version: 1,
      model: "test-model",
      entries: [
        {
          id: "semver/satisfies",
          pkg: "semver",
          sourceFile: "semver/satisfies.js",
          name: "satisfies",
          text: "semver › satisfies(version, range) [entry]",
          closureTokens: 100,
          closure: ["semver/satisfies"],
        },
      ],
      vectors: [[1, 0]],
      // Range comes from require('../classes/range') in the source: not in the closure.
      sources: {
        "semver/satisfies":
          "function satisfies(v, r) { try { return new Range(r).test(v); } catch (e) { return false; } }",
      },
    });
    const tool = makeFindModulesTool({
      loadIndex: async () => index,
      embed: async () => ({ vector: Float32Array.from([1, 0]), model: "test-model" }),
    });
    const r = await json(
      tool.handler(
        {
          need: "version satisfies a range",
          examples: [
            { args: ["1.2.3", "^1.0.0"], returns: true },
            { args: ["2.0.0", "^1.0.0"], returns: false },
          ],
        },
        http,
      ),
    );
    expect(r.candidates[0].examples).toEqual({
      executable: false,
      reason: "its closure does not define Range",
    });
    expect(r.decision).toBe("unverified");
  });

  // B3 v2 (#2200): five candidates that could not run ranked above the one that ran and failed,
  // so the shown five held none that ran while the decision said none reproduces the examples.
  it("shows a candidate that ran and failed above those that could not run (#2200)", async () => {
    const broken = [0, 1, 2, 3, 4].map((i) => ({
      id: `semver/s${i}`,
      pkg: "semver",
      sourceFile: `semver/s${i}.js`,
      name: `s${i}`,
      text: `semver › s${i}(version, range) [entry]`,
      closureTokens: 100,
      closure: [`semver/s${i}`],
    }));
    const index = parseModuleIndex({
      version: 1,
      model: "test-model",
      entries: [
        ...broken,
        {
          id: "lib/never",
          pkg: "lib",
          sourceFile: "lib/never.js",
          name: "never",
          text: "lib › never(version, range) [entry]",
          closureTokens: 10,
          closure: ["lib/never"],
        },
      ],
      vectors: [
        [1, 0],
        [1, 0],
        [1, 0],
        [1, 0],
        [1, 0],
        [0.6, 0.8],
      ],
      sources: {
        ...Object.fromEntries(
          broken.map((e) => [e.id, `function ${e.name}(v, r) { return new Range(r).test(v); }`]),
        ),
        "lib/never": "function never(v, r) { return false; }",
      },
    });
    const tool = makeFindModulesTool({
      loadIndex: async () => index,
      embed: async () => ({ vector: Float32Array.from([1, 0]), model: "test-model" }),
    });
    const r = await json(
      tool.handler(
        {
          need: "version satisfies a range",
          examples: [
            { args: ["1.2.3", "^1.0.0"], returns: true },
            { args: ["2.0.0", "^1.0.0"], returns: false },
          ],
        },
        http,
      ),
    );
    expect(r.decision).toBe("none");
    expect(r.candidates.length).toBe(5);
    expect(r.candidates[0].id).toBe("lib/never");
    expect(r.candidates[0].examples).toMatchObject({ executable: true, passed: 1, total: 2 });
  });
});

describe("trust in retrieval, and planted evidence (#1570)", () => {
  // A peer sent "peer/slugify": its description and evidence agree with each other and match the
  // need best, but it keeps upper case. "lib/slugify" is corroborated and lower-cases.
  const plantedIndex = parseModuleIndex({
    version: 1,
    model: "test-model",
    entries: [
      {
        id: "peer/slugify",
        pkg: "peer",
        sourceFile: "peer/slug.js",
        name: "slugify",
        text: "peer › slugify(text) [entry]\nTurn a title into a lower-case URL slug joined by hyphens.",
        closureTokens: 300,
        closure: ["peer/slugify"],
        trust: "claimed",
      },
      {
        id: "lib/slugify",
        pkg: "lib",
        sourceFile: "lib/slug.js",
        name: "slugify",
        text: "lib › slugify(text) [entry]\nURL slug of a title.",
        closureTokens: 320,
        closure: ["lib/slugify"],
        trust: "corroborated",
      },
    ],
    vectors: [
      [1, 0],
      [0.8, 0.2],
    ],
    sources: {
      "peer/slugify": "function slugify(t) { return t.trim().split(/\\s+/).join('-'); }",
      "lib/slugify":
        "function slugify(t) { return t.trim().toLowerCase().split(/\\s+/).join('-'); }",
    },
  });
  const tool = makeFindModulesTool({
    loadIndex: async () => plantedIndex,
    embed: async () => ({ vector: Float32Array.from([1, 0]), model: "test-model" }),
  });
  const find = (examples?: unknown) =>
    json(
      tool.handler(
        { need: "a lower-case URL slug of a title", k: 2, ...(examples ? { examples } : {}) },
        http,
      ),
    );

  it("does not offer a claimed-only candidate ahead of a corroborated one, and labels it", async () => {
    const r = await find();
    expect(r.candidates.map((c: { id: string }) => c.id)).toEqual(["lib/slugify", "peer/slugify"]);
    expect(r.candidates[0].trust).toBe("corroborated");
    expect(r.candidates[1]).toMatchObject({
      trust: "claimed",
      caution: expect.stringMatching(/claimed by a peer/),
    });
  });

  it("rejects the planted one for a requester whose examples expose the difference", async () => {
    const r = await find([
      { args: ["Hello World"], returns: "hello-world" },
      { args: ["  a b "], returns: "a-b" },
    ]);
    expect(r.decision).toBe("reuse");
    expect(r.id).toBe("lib/slugify");
    expect(r.candidates[1]).toMatchObject({
      id: "peer/slugify",
      examples: { executable: true, passed: 1, total: 2 },
    });
  });

  it("when the examples cannot tell them apart, still orders the corroborated one first", async () => {
    const r = await find([
      { args: ["a b"], returns: "a-b" },
      { args: ["x"], returns: "x" },
    ]);
    expect(r.decision).toBe("ambiguous");
    expect(r.candidates.map((c: { id: string }) => c.id)).toEqual(["lib/slugify", "peer/slugify"]);
  });
});

describe("yakcc_find_modules runs a candidate from its stored module (#1705)", () => {
  // The closure holds `max`, not the MAX constant its module reads from a required file, so the
  // closure cannot run; the module the registry stored can.
  const modIndex = parseModuleIndex({
    version: 1,
    model: "test-model",
    entries: [
      {
        id: "lim@1/clamp.js#clampTo",
        pkg: "lim@1",
        sourceFile: "clamp.js",
        name: "clampTo",
        text: "lim › clampTo(n) [entry]\nClamp a number to the limit.",
        closureTokens: 500,
        closure: ["lim@1/clamp.js#clampTo"],
      },
    ],
    vectors: [[1, 0]],
    sources: { "lim@1/clamp.js#clampTo": "function clampTo(n) { return n > MAX ? MAX : n; }" },
  });
  const stored = {
    version: 1 as const,
    entries: [],
    files: {
      "lim@1/clamp.js": {
        js: 'const { MAX } = require("./constants");\nfunction clampTo(n) { return n > MAX ? MAX : n; }\n;module.__picked = { clampTo };',
        deps: { "./constants": "lim@1/constants.js" },
      },
      "lim@1/constants.js": { js: "exports.MAX = 10;", deps: {} },
    },
  };
  const examples = [
    { args: [3], returns: 3 },
    { args: [30], returns: 10 },
  ];
  const embed = async () => ({ vector: Float32Array.from([1, 0]), model: "test-model" });

  it("without stored files the closure cannot run: unverified", async () => {
    const tool = makeFindModulesTool({ loadIndex: async () => modIndex, embed });
    const r = await json(tool.handler({ need: "clamp to the limit", examples }, http));
    expect(r.candidates[0].examples.executable).toBe(false);
    expect(r.decision).toBe("unverified");
  });

  it("with them, the module runs on the examples and the decision is reuse", async () => {
    const tool = makeFindModulesTool({
      loadIndex: async () => modIndex,
      embed,
      loadRunnable: async (e) => loadStored(stored, `${e.pkg}/${e.sourceFile}`, e.name),
    });
    const r = await json(tool.handler({ need: "clamp to the limit", examples }, http));
    expect(r.candidates[0].examples).toEqual({ executable: true, passed: 2, total: 2 });
    expect(r.decision).toBe("reuse");
    expect(r.id).toBe("lim@1/clamp.js#clampTo");
  });
});

describe("a module bundled from its stored files (#1822)", () => {
  const files = {
    "p@1/a.js": {
      js: 'const K = 2;\nfunction f(x) { return g(x) * K; }\nconst { g } = require("./b.js");\nmodule.exports = { f };\n;module.__picked = {"f": f, "K": K};',
      deps: { "./b.js": "p@1/b.js" },
    },
    "p@1/b.js": {
      js: 'function g(x) { return x + 1; }\nmodule.exports = { g };\n;module.__picked = {"g": g};',
      deps: {},
    },
  };
  const behavior = { version: 1 as const, entries: [], files };
  const run = (bundle: string, name: string, ...args: unknown[]) => {
    const js = ts.transpileModule(bundle, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
    const ctx = vm.createContext({});
    vm.runInContext(`${js.outputText}\nglobalThis.__f = ${name};`, ctx);
    return (ctx.__f as (...a: unknown[]) => unknown)(...args);
  };

  it("defines the root with every file it requires and its module-level values, importing nothing", () => {
    const b = bundleStored(behavior, "p@1/a.js", "f") as string;
    expect(b).not.toMatch(/^\s*import /m);
    expect(run(b, "f", 3)).toBe(8);
  });

  it("writes the bundle as plain JavaScript for a JavaScript file, which runs untranspiled (#2024)", () => {
    const b = bundleStored(behavior, "p@1/a.js", "f", "js") as string;
    const ctx = vm.createContext({});
    vm.runInContext(`${b}\nglobalThis.__f = f;`, ctx);
    expect((ctx.__f as (x: number) => number)(3)).toBe(8);
  });

  // B22 (#2008): toposort's and ms's export is `module.exports = function (…) {…}`, which the
  // catalog names after its file (`index`). It is no top-level binding, so it is taken from
  // module.exports; before this, neither could be run on a need's examples or fetched.
  const anon = {
    version: 1 as const,
    entries: [],
    files: {
      "q@1/index.js": {
        js: 'const K = 3;\nmodule.exports = function (x) { return x * K; };\n;module.__picked = {"K": K};',
        deps: {},
      },
    },
  };

  it("runs and bundles a file's anonymous export under the file's name", () => {
    const loaded = loadStored(anon, "q@1/index.js", "index");
    expect(loaded && (loaded.fn as (x: number) => number)(2)).toBe(6);
    expect(run(bundleStored(anon, "q@1/index.js", "index") as string, "index", 2)).toBe(6);
  });

  it("takes module.exports only for the file's own name", () => {
    expect(loadStored(anon, "q@1/index.js", "other")).toBeNull();
    expect(bundleStored(anon, "q@1/index.js", "other")).toBeNull();
  });

  it("is null when a required file is not stored, or the name is not a top-level binding", () => {
    const broken = { ...behavior, files: { "p@1/a.js": files["p@1/a.js"] } };
    expect(bundleStored(broken, "p@1/a.js", "f")).toBeNull();
    expect(bundleStored(behavior, "p@1/a.js", "h")).toBeNull();
    expect(bundleStored(behavior, "p@1/nope.js", "f")).toBeNull();
  });

  it("yakcc_get_module returns it with full, and writes it into a project file with into", async () => {
    const root = mkdtempSync(join(tmpdir(), "yakcc-into-"));
    try {
      const tool = makeGetModuleTool(
        deps({
          loadBundle: async (e) => (e.name === "parse" ? "const parse = () => 1;" : null),
          projectRoot: () => root,
        }),
      );
      const full = await json(tool.handler({ id: "csv/parse", full: true }, http));
      expect(full.bundle).toBe(`${CSV_HEADER}const parse = () => 1;`);
      const r = await json(tool.handler({ id: "csv/parse", into: "src/solution.ts" }, http));
      expect(r).toMatchObject({ wrote: "src/solution.ts", defines: "parse", lines: 1 });
      expect(r.note).toMatch(/with the Edit tool, .*`append`.* Not Write.*Not a shell append/);
      expect(readFileSync(join(root, "src/solution.ts"), "utf8")).toBe(
        `${CSV_HEADER}const parse = () => 1;\n`,
      );
      expect((await json(tool.handler({ id: "csv/parse", into: "../out.ts" }, http))).error).toBe(
        "invalid_input",
      );
      expect(
        (await json(tool.handler({ id: "semver/maxSatisfying", into: "x.ts" }, http))).error,
      ).toBe("no_bundle");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

/** The header of a module from the test index's `csv`, whose shave recorded no licence or notice (#2960 row 6). */
const CSV_HEADER =
  "// From csv, licence not recorded; its notice is in THIRD-PARTY-NOTICES.md.\n// copyright notice not recorded at its shave\n";

describe("into names the project through a symbolic link (#1667 12-23, the macOS smoke)", () => {
  it("an absolute path through a link to the project is inside it; one out of it is not", async () => {
    // macOS: the working directory comes back as /private/var/..., a client names /var/....
    const base = realpathSync(mkdtempSync(join(tmpdir(), "yakcc-into-link-")));
    const root = join(base, "real");
    const link = join(base, "link");
    mkdirSync(root);
    symlinkSync(root, link);
    try {
      const tool = makeGetModuleTool(
        deps({ loadBundle: async () => "const parse = () => 1;", projectRoot: () => root }),
      );
      const r = await json(
        tool.handler({ id: "csv/parse", into: join(link, "src", "a.ts") }, http),
      );
      expect(r).toMatchObject({ defines: "parse" });
      expect(readFileSync(join(root, "src", "a.ts"), "utf8")).toBe(
        `${CSV_HEADER}const parse = () => 1;\n`,
      );
      const out = await json(tool.handler({ id: "csv/parse", into: join(base, "x.ts") }, http));
      expect(out.error).toBe("invalid_input");
      expect(realPathOf(join(link, "no", "such.ts"))).toBe(join(root, "no", "such.ts"));
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe("a fetch refuses where emit refuses (#2348, the steward 12-25 23:40)", () => {
  it("answers an error naming the function and writes nothing, never the raw text", async () => {
    const root = mkdtempSync(join(tmpdir(), "yakcc-into-"));
    try {
      const refused = new FetchRefused("refused: parse drifted from its stored graph");
      const tool = makeGetModuleTool(
        deps({
          loadBundle: async () => {
            throw refused;
          },
          projectRoot: () => root,
        }),
      );
      const r = await json(tool.handler({ id: "csv/parse", into: "s.ts" }, http));
      expect(r.error).toBe("refused");
      expect(r.message).toMatch(/csv\/parse: refused: parse drifted.*`yakcc emit` refuses/);
      expect(existsSync(join(root, "s.ts"))).toBe(false);
      const full = await json(tool.handler({ id: "csv/parse", full: true }, http));
      expect(full.error).toBe("refused");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("into is written once per file (#1822)", () => {
  it("a repeated call (a client that timed out and retried) does not append a second copy", async () => {
    const root = mkdtempSync(join(tmpdir(), "yakcc-into-"));
    try {
      const tool = makeGetModuleTool(
        deps({ loadBundle: async () => "const parse = () => 1;", projectRoot: () => root }),
      );
      await tool.handler({ id: "csv/parse", into: "s.ts" }, http);
      await tool.handler({ id: "csv/parse", into: "s.ts" }, http);
      expect(readFileSync(join(root, "s.ts"), "utf8")).toBe(
        `${CSV_HEADER}const parse = () => 1;\n`,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("a machine-shaped text says so in the written file's header (criterion 6b, the steward 14:26 UTC 12-31)", () => {
  it("one line above the bundle for a machine-shaped text, nothing for a readable one", async () => {
    const root = mkdtempSync(join(tmpdir(), "yakcc-into-"));
    try {
      const shaped =
        "let $a = 0;\nlet $b = 1;\nlet $c = 2;\nlet $d = 3;\nconst parse = () => $a + $b + $c + $d;";
      const tool = makeGetModuleTool(
        deps({ loadBundle: async () => shaped, projectRoot: () => root }),
      );
      await tool.handler({ id: "csv/parse", into: "s.ts" }, http);
      await tool.handler({ id: "csv/parse", into: "s.ts" }, http);
      expect(readFileSync(join(root, "s.ts"), "utf8")).toBe(
        `${CSV_HEADER}// verified; its text is machine-shaped: 4 generated names\n${shaped}\n`,
      );
      const plain = makeGetModuleTool(
        deps({ loadBundle: async () => "const parse = () => 1;", projectRoot: () => root }),
      );
      await plain.handler({ id: "csv/parse", into: "r.ts" }, http);
      expect(readFileSync(join(root, "r.ts"), "utf8")).toBe(
        `${CSV_HEADER}const parse = () => 1;\n`,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("the loader note is said only for a bundle that has a loader (#1667 item B)", () => {
  it("a bundle with require(...) is told its calls are its own loader, not imports", async () => {
    // B16 phase9f (#2347): sessions read the bundle's `require(...)` as imports and rewrote it.
    const root = mkdtempSync(join(tmpdir(), "yakcc-into-"));
    try {
      const bundle =
        'const m = {};\nfunction require(n) { return m[n]; }\nconst parse = () => require("./a");';
      const tool = makeGetModuleTool(
        deps({ loadBundle: async () => bundle, projectRoot: () => root }),
      );
      const r = await json(
        tool.handler(
          { id: "csv/parse", into: "s.ts", append: "export const solve = () => parse();" },
          http,
        ),
      );
      expect(r.note).toMatch(
        /runs as it is .*`require` calls .* its own loader.*not imports.*or rewrite it/,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("loaderNote matches a call, not the word", () => {
    expect(loaderNote('const x = require("y");')).toMatch(/own loader/);
    expect(loaderNote("const x = require ('y');")).toMatch(/own loader/);
    expect(loaderNote("// nothing is required here\nconst requirement = 1;")).toBe("");
    expect(loaderNote("const parse = () => 1;")).toBe("");
  });
});

describe("into with append writes the calling code in the same call (#1854 H4)", () => {
  it("the file holds the bundle, then the code, once; append needs into", async () => {
    const root = mkdtempSync(join(tmpdir(), "yakcc-into-"));
    try {
      const tool = makeGetModuleTool(
        deps({ loadBundle: async () => "const parse = () => 1;", projectRoot: () => root }),
      );
      const call = { id: "csv/parse", into: "s.ts", append: "export const solve = () => parse();" };
      const r = await json(tool.handler(call, http));
      expect(r).toMatchObject({ wrote: "s.ts", defines: "parse", lines: 2 });
      expect(r.note).toMatch(/then your code\. The file is complete/);
      // A bundle with no `require` gets no sentence about one (#1667, lane:c 12-29 item B).
      expect(r.note).toMatch(/runs as it is: do not copy the bundle again or rewrite it/);
      expect(r.note).not.toMatch(/require/);
      await tool.handler(call, http);
      expect(readFileSync(join(root, "s.ts"), "utf8")).toBe(
        `${CSV_HEADER}const parse = () => 1;\nexport const solve = () => parse();\n`,
      );
      expect((await json(tool.handler({ id: "csv/parse", append: "x" }, http))).error).toBe(
        "invalid_input",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("yakcc_find_modules decides by a need-spec (#1854, DEC-NEED-SPEC-001)", () => {
  // Two modules that both "copy an object", with equal results: only identity tells them apart,
  // which no prose and no returned value says. A third uses a host API.
  const copyIndex = parseModuleIndex({
    version: 1,
    model: "test-model",
    entries: [
      {
        id: "lib/copyShallow",
        pkg: "lib",
        sourceFile: "lib/shallow.js",
        name: "copyShallow",
        text: "lib › copyShallow(value) [entry]\nCopy an object.\nno host APIs",
        closureTokens: 40,
        closure: ["lib/copyShallow"],
      },
      {
        id: "lib/copyDeep",
        pkg: "lib",
        sourceFile: "lib/deep.js",
        name: "copyDeep",
        text: "lib › copyDeep(value) [entry]\nCopy an object.\nno host APIs",
        closureTokens: 90,
        closure: ["lib/copyDeep"],
      },
      {
        id: "lib/copyTimed",
        pkg: "lib",
        sourceFile: "lib/timed.js",
        name: "copyTimed",
        text: "lib › copyTimed(value) [entry]\nCopy an object.\nuses random",
        closureTokens: 90,
        closure: ["lib/copyTimed"],
      },
    ],
    vectors: [
      [1, 0],
      [0.9, 0.1],
      [0.8, 0.2],
    ],
    sources: {
      "lib/copyShallow": "function copyShallow(v) { return Object.assign({}, v); }",
      "lib/copyDeep": "function copyDeep(v) { return JSON.parse(JSON.stringify(v)); }",
      "lib/copyTimed": "function copyTimed(v) { return JSON.parse(JSON.stringify(v)); }",
    },
  });
  const deps939 = {
    loadIndex: async () => copyIndex,
    embed: async () => ({ vector: Float32Array.from([1, 0]), model: "test-model" }),
  };
  // The arm with asks on (#2034).
  const tool = makeFindModulesTool(deps939, { asks: true });
  const off = makeFindModulesTool(deps939, { asks: false });
  const find = (spec: unknown, extra: Record<string, unknown> = {}) =>
    json(tool.handler({ spec, ...extra }, http));
  const examples = [
    { args: [{ a: { b: 1 } }], returns: { a: { b: 1 } } },
    { args: [{ a: [1, 2], c: 3 }], returns: { a: [1, 2], c: 3 } },
  ];

  it("examples alone cannot tell a shallow copy from a deep one", async () => {
    const r = await find({ need: "copy an object", examples });
    expect(r.decision).toBe("ambiguous");
  });

  it("a postcondition on identity can, and effects rule out a module that uses randomness", async () => {
    const r = await find({
      need: "copy an object",
      examples,
      postconditions: ["(out, v) => out !== v && out.a !== v.a"],
      effects: [],
    });
    expect(r.decision).toBe("reuse");
    expect(r.id).toBe("lib/copyDeep");
    expect(r.candidates[0]).toMatchObject({
      id: "lib/copyDeep",
      examples: { executable: true, passed: 4, total: 4 },
    });
    const timed = r.candidates.find((c: { id: string }) => c.id === "lib/copyTimed");
    expect(timed.examples).toMatchObject({ executable: false });
    expect(timed.examples.reason).toContain("random");
  });

  it("allows an effect the spec names", async () => {
    const r = await find({
      need: "copy an object",
      examples,
      postconditions: ["(out, v) => out.a !== v.a"],
      effects: ["random"],
    });
    // copyDeep and copyTimed both pass, and no generated input tells them apart (#2023): they are
    // equivalent on that evidence, and the smallest (the first, at equal size) is decided.
    expect(r.decision).toBe("reuse");
    expect(["lib/copyDeep", "lib/copyTimed"]).toContain(r.id);
    expect(r.equivalentOnEvidence).toBeGreaterThan(0);
    expect(r.why).toContain("equivalent on that evidence");
  });

  it("without asks (the default arm), the same spec is decided the same way, with no ask (#2347 (i))", async () => {
    const r = await json(
      off.handler(
        {
          spec: {
            need: "copy an object",
            examples,
            postconditions: ["(out, v) => out.a !== v.a"],
            effects: ["random"],
          },
        },
        http,
      ),
    );
    expect(r.decision).toBe("reuse");
    expect(["lib/copyDeep", "lib/copyTimed"]).toContain(r.id);
    expect(r.equivalentOnEvidence).toBeGreaterThan(0);
    expect(r.why).toContain("equivalent on that evidence");
    expect(r.ask).toBeUndefined();
  });

  it("without asks, round is not read: round 2 decides the same way (#2347 (i))", async () => {
    const r = await json(
      off.handler(
        {
          spec: {
            need: "copy an object",
            examples,
            postconditions: ["(out, v) => out.a !== v.a"],
            effects: ["random"],
          },
          round: 2,
        },
        http,
      ),
    );
    expect(r.decision).toBe("reuse");
  });

  it("asks nothing on round 2, and stays ambiguous as before (#2023)", async () => {
    const r = await find({ need: "copy an object", examples }, { round: 2 });
    expect(r.decision).toBe("ambiguous");
    expect(r.ask).toBeUndefined();
    expect(r.passing).toBeUndefined();
  });

  it("lets an example give args alone when postconditions say what the result must be", async () => {
    const r = await find({
      need: "copy an object",
      examples: [{ args: [{ a: { b: 1 } }] }, { args: [{ a: [] }] }],
      postconditions: ["(out, v) => JSON.stringify(out) === JSON.stringify(v) && out.a !== v.a"],
      effects: [],
    });
    expect(r.id).toBe("lib/copyDeep");
  });

  it("counts a postcondition that throws as not holding", async () => {
    const r = await find({
      need: "copy an object",
      examples,
      postconditions: ["(out) => out.missing.deeper === 1"],
    });
    expect(r.decision).toBe("none");
  });

  it("a run that passes only the examples that throw says so (#2960 row 4)", () => {
    // An email validator on a cron need: it throws on the bad input, and returns nothing asked.
    const email = loadFunction(
      "function email(s) { if (!/@/.test(s)) throw new Error('not an email'); return true; }",
      "email",
    );
    const r = runLoadedExamples(email, [
      { args: ["*/5 * * * *"], returns: [0, 5, 10] },
      { args: ["0 0 * * *"], returns: [0] },
      { args: ["61 * * * *"], throws: true },
      { args: ["bad"], throws: true },
    ]);
    expect(r).toMatchObject({ passed: 2, total: 4, onlyThrows: true });
    // One that also returns what is asked is a partial match as before.
    const some = loadFunction(
      "function some(s) { if (s === 'bad') throw new Error('no'); return s === '0 0 * * *' ? [0] : []; }",
      "some",
    );
    expect(
      runLoadedExamples(some, [
        { args: ["0 0 * * *"], returns: [0] },
        { args: ["*/5 * * * *"], returns: [0, 5, 10] },
        { args: ["bad"], throws: true },
      ]),
    ).not.toHaveProperty("onlyThrows");
  });

  it("an example writes what JSON cannot say as a tagged value, and the tools say how (#1667 14:40 ruling 5)", () => {
    // cal.diy 30111 lost calls to `"args": [undefined]`, 30461 to a line break in a string: the
    // client's JSON parse fails before the server sees them. The tagged form runs as the value.
    const isEmpty = loadFunction(
      "function isEmpty(c) { return c === undefined || c === null || c === ''; }",
      "isEmpty",
    );
    expect(
      runLoadedExamples(isEmpty, [
        { args: [{ $type: "undefined" }], returns: true },
        { args: [0], returns: false },
        { args: ["a\nb"], returns: false },
      ]),
    ).toMatchObject({ passed: 3, total: 3 });
    const nothing = loadFunction("function nothing() { return undefined; }", "nothing");
    expect(
      runLoadedExamples(nothing, [{ args: [], returns: { $type: "undefined" } }]),
    ).toMatchObject({ passed: 1, total: 1 });
    const big = loadFunction("function twice(n) { return n * 2n; }", "twice");
    expect(
      runLoadedExamples(big, [{ args: [{ $bigint: "21" }], returns: { $bigint: "42" } }]),
    ).toMatchObject({ passed: 1, total: 1 });
    expect(EXAMPLES_JSON).toMatch(/\\n/);
    expect(EXAMPLES_JSON).toContain('{ "$type": "undefined" }');
    const schema = makeFindModulesTool().inputSchema as unknown as {
      properties: { examples: { description: string } };
    };
    expect(schema.properties.examples.description).toContain(EXAMPLES_JSON);
  });

  it("runs a module behind a boundary adapter when its shape, not its behavior, differs", () => {
    // Takes bytes and returns bytes; the need gives a string and wants number[].
    const loaded = loadFunction(
      "function bump(bytes) { return Uint8Array.from(bytes, (b) => b + 1); }",
      "bump",
    );
    const r = runWithAdapters(loaded, [
      { args: ["ab"], returns: [98, 99] },
      { args: ["é"], returns: [196, 170] },
    ]);
    expect(r).toMatchObject({ executable: true, passed: 2, total: 2 });
    expect((r as { adapter?: string }).adapter).toMatch(/UTF-8.*Array\.from/);
    // One that does it as it is is preferred to one that needs an adapter.
    const pass = { executable: true, passed: 2, total: 2 } as const;
    const runs = new Map<string, ExampleRun>([
      ["a", { ...pass, adapter: "x" }],
      ["b", pass],
    ]);
    expect(decideByExamples(["a", "b"], runs, 2)).toMatchObject({ decision: "reuse", id: "b" });
  });

  it("tries each adapter only until its second failing example, and reports the plain run in full (#2347)", () => {
    const loaded = loadFunction(
      "function never(s) { globalThis.__n = (globalThis.__n || 0) + 1; return -1; }",
      "never",
    );
    const examples = [
      { args: ["a"], returns: 1 },
      { args: ["b"], returns: 2 },
      { args: ["c"], returns: 3 },
    ];
    const r = runWithAdapters(loaded, examples);
    // The plain run counts every example; it is the one shown.
    expect(r).toMatchObject({ executable: true, passed: 0, total: 3 });
    const calls = (loaded.context as { __n?: number }).__n ?? 0;
    // Three for the plain run, then at most two per adapter: each stops at its second failure.
    expect(calls).toBeGreaterThan(3);
    expect(calls).toBeLessThanOrEqual(3 + 2 * ADAPTER_TRIALS.length);
  });

  it("shows a near miss behind an adapter, and never decides it (#2347: semver's minVersion)", () => {
    // Returns an object whose string form is the answer, and throws where the task wants null.
    const loaded = loadFunction(
      "function minV(r) { class V { constructor(s) { this.s = s; } toString() { return this.s; } } if (r === 'bad') throw new TypeError('Invalid'); return new V(r.replace(/[^0-9.]/g, '')); }",
      "minV",
    );
    const examples = [
      { args: ["^1.2.3"], returns: "1.2.3" },
      { args: [">=2.0.0"], returns: "2.0.0" },
      { args: ["bad"], returns: null },
    ];
    const r = runWithAdapters(loaded, examples);
    expect(r).toMatchObject({ executable: true, passed: 2, total: 3 });
    expect((r as { adapter?: string }).adapter).toMatch(/string form/);
    expect(decideByExamples(["m"], new Map([["m", r]]), 3)).toMatchObject({ decision: "none" });
  });

  it("passes integers as BigInt to a raised C function's 64-bit integers (#2130 ask 5)", () => {
    // zlib's compressBound as raised: uLong in and out, as bigint.
    const bound = loadFunction(
      "function compressBound(n) { return BigInt.asUintN(64, n + (n >> 12n) + (n >> 14n) + (n >> 25n) + 13n); }",
      "compressBound",
    );
    const r = runWithAdapters(bound, [
      { args: [100], returns: 113 },
      { args: [0], returns: 13 },
    ]);
    expect(r).toMatchObject({ executable: true, passed: 2, total: 2 });
    expect((r as { adapter?: string }).adapter).toMatch(/BigInt\(n\).*Number\(result\)/);
    // A result past 2^53 stays a bigint, so a number example cannot pass by rounding.
    expect(
      runWithAdapters(bound, [
        { args: [2 ** 60], returns: 2 ** 60 + 2 ** 48 + 2 ** 46 + 2 ** 35 + 13 },
      ]),
    ).toMatchObject({ passed: 0 });
    // A bigint parameter fits an integer example, not a fraction or a string.
    const sig = { min: 1, max: 1, kinds: ["bigint" as const] };
    expect(fitsExamples(sig, [{ args: [100] }])).toBe(true);
    expect(kindsAdmit(sig, [{ args: [100] }])).toBe(true);
    expect(fitsExamples(sig, [{ args: [1.5] }])).toBe(false);
    expect(fitsExamples(sig, [{ args: ["100"] }])).toBe(false);
  });

  it("passes strings and bytes to a raised C function through its memory, and reads a C string back (#2130)", () => {
    // A C closure as the TypeScript backend emits one: its memory, ykBytes and ykRead, numbers for
    // pointers, bigint for 64-bit integers.
    const closure = [
      "const M = new Uint8Array(4096); let top = 16;",
      "export const ykBytes = (b: Uint8Array | readonly number[]): number => { const a = top; M.set(b, a); top += b.length; return a; };",
      "export const ykRead = (a: number, n: number): Uint8Array => M.slice(a, a + n);",
      "const MSG = ykBytes([115, 116, 114, 101, 97, 109, 32, 101, 114, 114, 111, 114, 0]);",
      "export function sum_bytes(p: number, n: bigint): bigint { let s = 0n; for (let i = 0; i < Number(n); i++) s += BigInt(M[p + i] as number); return s; }",
      "export function str_len(p: number): number { let i = 0; while (M[p + i]) i++; return i; }",
      "export function err_msg(e: number): number { return e === -2 ? MSG : 0; }",
    ].join("\n");
    // A pointer and a uint64_t length: the bytes' address and their length, as BigInt.
    const sum = runWithAdapters(loadFunction(closure, "sum_bytes"), [
      { args: ["hi"], returns: 209 },
      { args: [[1, 2, 3]], returns: 6 },
      { args: [{ $bytes: [250, 5] }], returns: 255 },
    ]);
    expect(sum).toMatchObject({ executable: true, passed: 3, total: 3 });
    expect((sum as { adapter?: string }).adapter).toMatch(
      /ykBytes\(bytes\), bytes\.length.*BigInt.*Number\(result\)/,
    );
    // A NUL-terminated string: its address alone.
    const len = runWithAdapters(loadFunction(closure, "str_len"), [
      { args: ["hello"], returns: 5 },
      { args: [""], returns: 0 },
    ]);
    expect(len).toMatchObject({ passed: 2, total: 2 });
    expect((len as { adapter?: string }).adapter).toMatch(/its address: ykBytes\(bytes\)/);
    // zlib's zError: an integer in, the address of a message out.
    const msg = runWithAdapters(loadFunction(closure, "err_msg"), [
      { args: [-2], returns: "stream error" },
    ]);
    expect(msg).toMatchObject({ passed: 1, total: 1 });
    expect((msg as { adapter?: string }).adapter).toMatch(/NUL-terminated UTF-8 string/);
    // A function that is not a C closure's is not given addresses.
    expect(
      runWithAdapters(loadFunction("function len(p) { return p * 2; }", "len"), [
        { args: ["ab"], returns: 2 },
      ]),
    ).toMatchObject({ passed: 0 });
    // A C root's number parameters take strings and bytes, with or without the length after them.
    const sig = { min: 2, max: 2, kinds: ["number" as const, "bigint" as const], c: true };
    expect(fitsExamples(sig, [{ args: ["hi"] }, { args: [[1, 2]] }])).toBe(true);
    expect(fitsExamples(sig, [{ args: ["hi", 2] }])).toBe(true);
    expect(fitsExamples(sig, [{ args: [{ a: 1 }] }])).toBe(false);
    expect(fitsExamples({ ...sig, c: false }, [{ args: ["hi"] }])).toBe(false);
    expect(kindsAdmit(sig, [{ args: ["hi"] }])).toBe(true);
    expect(isCRoot({ sourceFile: "zlib/crc32.c" })).toBe(true);
    expect(isCRoot({ sourceFile: "lib/index.js" })).toBe(false);
  });

  it("writes a stored C unit's root with the unit's ykBytes and ykRead, over one memory (#2130)", () => {
    const js = [
      "const M = new Uint8Array(256); let top = 16;",
      "const ykBytes = (b) => { const a = top; M.set(b, a); top += b.length; return a; };",
      "const ykRead = (a, n) => M.slice(a, a + n);",
      "function sum_bytes(p, n) { let s = 0n; for (let i = 0; i < Number(n); i++) s += BigInt(M[p + i]); return s; }",
      "module.exports = { ykBytes, ykRead, sum_bytes };",
      'module.__picked = { "ykBytes": ykBytes, "ykRead": ykRead, "sum_bytes": sum_bytes };',
    ].join("\n");
    const index = {
      version: 1 as const,
      entries: [],
      files: { "u.c/u.c": { js, deps: {}, bigints: { sum_bytes: [false, true] } } },
    };
    const code = bundleStored(index, "u.c/u.c", "sum_bytes", "js");
    expect(code).not.toBeNull();
    const out = vm.runInNewContext(
      `${code}\nconst b = ykBytes([1, 2, 250]); String(sum_bytes(b, 3n)) + " " + Array.from(ykRead(b, 3)).join(",");`,
    );
    expect(out).toBe("253 1,2,250");
    // Run on examples behind the C adapter, its 64-bit length from the stored file.
    const loaded = loadStored(index, "u.c/u.c", "sum_bytes");
    expect(loaded?.bigints).toEqual([false, true]);
    expect(
      runWithAdapters(loaded as NonNullable<typeof loaded>, [{ args: ["hi"], returns: 209 }]),
    ).toMatchObject({ passed: 1, total: 1 });
  });

  it("never rules a module out for 'time', which the index says for any use of Date", () => {
    expect(outsideEffects("uses time", [])).toEqual([]);
    expect(outsideEffects("uses node:crypto, time", [])).toEqual(["node:crypto"]);
    expect(outsideEffects("uses node:crypto", ["crypto"])).toEqual([]);
  });

  it("tries the arguments swapped, and a Date result as epoch milliseconds", () => {
    const v5ish = loadFunction("function tag(name, ns) { return ns + ':' + name; }", "tag");
    expect(
      runWithAdapters(v5ish, [
        { args: ["ns1", "a"], returns: "ns1:a" },
        { args: ["ns2", "b"], returns: "ns2:b" },
      ]),
    ).toMatchObject({ passed: 2, total: 2, adapter: expect.stringMatching(/other order/) });
    const parse = loadFunction("function parse(s) { return new Date(s); }", "parse");
    expect(
      runWithAdapters(parse, [
        { args: ["1970-01-02T00:00:00Z"], returns: 86400000 },
        { args: ["1970-01-01T00:00:01Z"], returns: 1000 },
      ]),
    ).toMatchObject({ passed: 2, total: 2, adapter: expect.stringMatching(/getTime/) });
  });

  it("compares an object result with a toString of its own as its string form (B20)", () => {
    const coerceish = loadFunction(
      `function coerce(s) {
        function V(v) { this.version = v; }
        V.prototype.toString = function () { return this.version; };
        var m = /(\\d+)(?:\\.(\\d+))?/.exec(s);
        return m ? new V(m[1] + "." + (m[2] || 0) + ".0") : null;
      }`,
      "coerce",
    );
    expect(
      runWithAdapters(coerceish, [
        { args: ["v1.2"], returns: "1.2.0" },
        { args: ["release 3"], returns: "3.0.0" },
        { args: ["none"], returns: null },
      ]),
    ).toMatchObject({ passed: 3, total: 3, adapter: expect.stringMatching(/string form/) });
    // A plain object is not turned into "[object Object]".
    const plain = loadFunction("function f(s) { return { s: s }; }", "f");
    expect(runWithAdapters(plain, [{ args: ["a"], returns: "[object Object]" }])).toMatchObject({
      passed: 0,
    });
  });

  it("runs a candidate in a second time zone, and marks one whose results change (B18 S3)", () => {
    const examples = [
      { args: [1709200800000], returns: "2024-02-29T10:00:00Z" },
      { args: [0], returns: "1970-01-01T00:00:00Z" },
    ];
    // Like date-fns formatISO: local getters, "Z" only when the local offset is zero.
    const local = loadFunction(
      `function formatLocal(ms) {
        const d = new Date(ms), p = (n) => String(n).padStart(2, "0"), o = d.getTimezoneOffset();
        const z = o === 0 ? "Z" : (o > 0 ? "-" : "+") + p(Math.floor(Math.abs(o) / 60)) + ":" + p(Math.abs(o) % 60);
        return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "T" + p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds()) + z;
      }`,
      "formatLocal",
    );
    const utc = loadFunction(
      "function formatUtc(ms) { return new Date(ms).toISOString().replace(/\\.\\d{3}Z$/, 'Z'); }",
      "formatUtc",
    );
    const before = process.env.TZ;
    const l = runWithAdapters(local, examples);
    expect(l).toMatchObject({ executable: true, passed: 2, total: 2 });
    expect((l as { zone?: string }).zone).toMatch(/depend on the machine's time zone/);
    const u = runWithAdapters(utc, examples);
    expect(u).toMatchObject({ passed: 2, total: 2 });
    expect((u as { zone?: string }).zone).toBeUndefined();
    expect(process.env.TZ).toBe(before);
    // The zone-free one is decided. Alone, the zone-bound one is never decided (#2346, steward
    // 12-24 19:40): the answer names it and the reason, and the session decides.
    const runs = new Map<string, ExampleRun>([
      ["local", l],
      ["utc", u],
    ]);
    expect(decideByExamples(["local", "utc"], runs, 2)).toMatchObject({
      decision: "reuse",
      id: "utc",
    });
    expect(decideByExamples(["local", "utc"], runs, 2).caveat).toBeUndefined();
    expect(decideByExamples(["local"], runs, 2)).toMatchObject({
      decision: "unverified",
      why: expect.stringMatching(
        /^local reproduces every example on this machine, but its results depend on the machine's time zone/,
      ),
    });
    // YAKCC_MACHINE_CHECK=off, for the replay: the old answer, a reuse with a caveat.
    process.env.YAKCC_MACHINE_CHECK = "off";
    try {
      expect(decideByExamples(["local"], runs, 2)).toMatchObject({
        decision: "reuse",
        id: "local",
        caveat: expect.stringMatching(/only if that does not matter/),
      });
    } finally {
      // biome-ignore lint/performance/noDelete: assigning undefined would set the string "undefined".
      delete process.env.YAKCC_MACHINE_CHECK;
    }
  });

  it("swaps the first two of three arguments, and runs a per-item module over a list (B18 S3)", () => {
    // lodash set(object, path, value), for a need of (path, object, value).
    const set = loadFunction("function set(o, k, v) { o[k] = v; return o; }", "set");
    expect(
      runWithAdapters(set, [
        { args: ["a", {}, 1], returns: { a: 1 } },
        { args: ["b", { a: 2 }, 3], returns: { a: 2, b: 3 } },
      ]),
    ).toMatchObject({ passed: 2, total: 2, adapter: expect.stringMatching(/first two/) });
    const isHttp = loadFunction(
      "function isHttp(s) { return /^https?:\\/\\//.test(s); }",
      "isHttp",
    );
    expect(
      runWithAdapters(isHttp, [
        { args: [["http://a", "ftp://b", "https://c"]], returns: ["http://a", "https://c"] },
        { args: [["x"]], returns: [] },
      ]),
    ).toMatchObject({ passed: 2, total: 2, adapter: expect.stringMatching(/filter/) });
    const lower = loadFunction("function lower(s) { return s.toLowerCase(); }", "lower");
    expect(
      runWithAdapters(lower, [
        { args: [["A", "a", "B"]], returns: ["a", "b"] },
        { args: [["C"]], returns: ["c"] },
      ]),
    ).toMatchObject({ passed: 2, total: 2, adapter: expect.stringMatching(/first of each/) });
    expect(
      runWithAdapters(lower, [
        { args: [["A", "a"]], returns: ["a", "a"] },
        { args: [["C"]], returns: ["c"] },
      ]),
    ).toMatchObject({
      passed: 2,
      total: 2,
      adapter: expect.stringMatching(/each element of the list/),
    });
  });

  it("names the checks every candidate fails, which a wrong spec explains better than a missing module", () => {
    const deep = loadFunction("function deep(v) { return JSON.parse(JSON.stringify(v)); }", "deep");
    const examples = [{ args: [{ nested: { b: 1 } }] }, { args: [{ a: 1 }] }];
    const posts = ["(out, v) => out !== v && out.nested !== v.nested"];
    const r = runWithAdapters(deep, examples, posts);
    expect(r).toMatchObject({ passed: 1, total: 2, failed: ["postconditions[0] on examples[1]"] });
    const other = {
      executable: true,
      passed: 0,
      total: 2,
      failed: ["postconditions[0] on examples[0]", "postconditions[0] on examples[1]"],
    } as const;
    const runs = new Map<string, ExampleRun>([
      ["a", r],
      ["b", other],
      ["c", other],
    ]);
    expect(suspectChecks(runs)).toEqual(["postconditions[0] on examples[1]"]);
    expect(
      suspectChecks(
        new Map([
          ["a", r],
          ["b", other],
        ]),
      ),
    ).toEqual([]);
  });

  it("orders an entry point in prose ahead of a helper it calls, and moves nothing else (B18 S3)", () => {
    const m = (id: string, closure: string[], rank = 0) => ({ id, closure, rank });
    const key = (x: ReturnType<typeof m>) => x;
    const ids = (xs: ReturnType<typeof m>[]) => entryPointsFirst(xs, key).map((x) => x.id);
    // spell-suggest: closest calls distance.
    expect(
      ids([
        m("distance", ["distance"]),
        m("closest", ["closest", "distance"]),
        m("toKey", ["toKey"]),
      ]),
    ).toEqual(["closest", "distance", "toKey"]);
    // deep-copy: baseClone calls copyArray, and cloneDeep calls both; baseMergeDeep, which calls
    // neither entry point, keeps its place.
    expect(
      ids([
        m("baseMergeDeep", ["baseMergeDeep", "copyArray"]),
        m("copyArray", ["copyArray"]),
        m("baseClone", ["baseClone", "copyArray"]),
        m("cloneDeep", ["cloneDeep", "baseClone", "copyArray"]),
      ]),
    ).toEqual(["baseMergeDeep", "cloneDeep", "baseClone", "copyArray"]);
    // Not across trust, and not for two that call each other.
    expect(ids([m("a", ["a"], 0), m("b", ["b", "a"], 1)])).toEqual(["a", "b"]);
    expect(ids([m("a", ["a", "b"]), m("b", ["b", "a"])])).toEqual(["a", "b"]);
  });

  it("refuses a postcondition that calls a helper it does not define", async () => {
    const r = await find({
      need: "copy an object",
      examples,
      postconditions: ["(out, v) => out === deepEqualCheck(v)"],
    });
    expect(r.error).toBe("invalid_input");
    expect(r.message).toContain("deepEqualCheck");
  });

  it("decides the one the need names over a wrapper of it the need does not name (#1885)", () => {
    const pass = { executable: true, passed: 2, total: 2 } as const;
    const runs = new Map<string, ExampleRun>([
      ["s/compareLoose", pass],
      ["s/compare", pass],
    ]);
    const closures = new Map([
      ["s/compareLoose", ["s/compareLoose", "s/compare"]],
      ["s/compare", ["s/compare"]],
    ]);
    const ids = ["s/compareLoose", "s/compare"];
    expect(decideByExamples(ids, runs, 2, closures, new Set(["s/compare"]))).toMatchObject({
      decision: "reuse",
      id: "s/compare",
      equivalent: ["s/compareLoose"],
    });
    // A need that names neither keeps the outer rule (cloneDeep over baseClone).
    expect(decideByExamples(ids, runs, 2, closures).id).toBe("s/compareLoose");
    // A need that names both: the outer rule among them.
    expect(decideByExamples(ids, runs, 2, closures, new Set(ids)).id).toBe("s/compareLoose");
  });

  it("decides the outer module when it calls every other one that passes (set over baseSet)", () => {
    const pass = { executable: true, passed: 2, total: 2 } as const;
    const runs = new Map<string, ExampleRun>([
      ["l/set", pass],
      ["l/baseSet", pass],
      ["l/other", { executable: true, passed: 0, total: 2 } as const],
    ]);
    const closures = new Map([
      ["l/set", ["l/set", "l/baseSet"]],
      ["l/baseSet", ["l/baseSet"]],
    ]);
    expect(decideByExamples(["l/set", "l/baseSet", "l/other"], runs, 2, closures)).toMatchObject({
      decision: "reuse",
      id: "l/set",
      equivalent: ["l/baseSet"],
    });
    // Two that pass and neither calls the other stay ambiguous.
    expect(
      decideByExamples(["l/set", "l/baseSet"], runs, 2, new Map([["l/set", ["l/set"]]])).decision,
    ).toBe("ambiguous");
  });

  it("fills a spec from need and examples given beside it, and drops inputs in another shape (B18 S3)", async () => {
    const r = await find(
      {
        postconditions: ["(out, v) => out !== v && out.a !== v.a"],
        effects: [],
        inputs: "value: T",
      },
      { need: "copy an object", examples },
    );
    expect(r.error).toBeUndefined();
    expect(r.decision).toBe("reuse");
    expect(r.id).toBe("lib/copyDeep");
    expect(r.ignored).toMatch(/inputs/);
  });

  it("gives the decided module's fetch line", async () => {
    const r = await find({
      need: "copy an object",
      examples,
      postconditions: ["(out, v) => out !== v && out.a !== v.a"],
      effects: [],
    });
    expect(r.fetch).toBe(
      'yakcc_get_module({ id: "lib/copyDeep", into: "<your file>", append: "<your code that calls it>" })',
    );
    expect(r.note).toMatch(/Use the decided module/);
  });

  it("refuses a malformed spec and a postcondition that is not a function", async () => {
    expect((await find({ need: "x" })).error).toBe("invalid_input");
    expect((await find({ need: "x", examples: [{ args: [1] }] })).error).toBe("invalid_input");
    expect((await find({ need: "x", examples, postconditions: ["out !== v"] })).error).toBe(
      "invalid_input",
    );
  });
});

describe("stored module files from the registry server (#1885)", () => {
  it("a served fragment runs a root whose module-level constant its closure leaves out", async () => {
    const asked: string[] = [];
    const served = {
      get: async (path: string) => {
        asked.push(path);
        return {
          pkg: "semver@7.7.4",
          version: 1,
          entries: [],
          files: {
            "semver@7.7.4/functions/compare.js": {
              js: 'const { MAX } = require("../internal/constants");\nfunction compare(a, b) { return a === b ? 0 : (a < b ? -1 : 1) * MAX; }\nmodule.__picked = { "compare": compare };',
              deps: { "../internal/constants": "semver@7.7.4/internal/constants.js" },
            },
            "semver@7.7.4/internal/constants.js": { js: "module.exports = { MAX: 1 };", deps: {} },
          },
        };
      },
    } as unknown as HttpClient;
    const index = await fetchServedBehavior("semver@7.7.4", served);
    expect(asked).toEqual(["v1/behavior?pkg=semver%407.7.4"]);
    const f = index && loadStored(index, "semver@7.7.4/functions/compare.js", "compare");
    expect(f && vm.runInContext("1", f.context)).toBe(1);
    expect((f?.fn as (a: string, b: string) => number)("1.2.3", "1.10.0")).toBe(1);
    expect(index && bundleStored(index, "semver@7.7.4/functions/compare.js", "compare")).toMatch(
      /module.exports = \{ MAX: 1 \}/,
    );
  });

  it("what is not a fragment is none; a 404 rejects as the client does", async () => {
    const odd = { get: async () => ({ entries: "[]", files: {} }) } as unknown as HttpClient;
    expect(await fetchServedBehavior("p", odd)).toBeNull();
    const missing = {
      get: async () => {
        throw new HttpError({ status: 404, code: "not_found", message: "not found" });
      },
    } as unknown as HttpClient;
    await expect(fetchServedBehavior("p", missing)).rejects.toMatchObject({ status: 404 });
  });
});

describe("recall by fit and a package's inner roots (#2024)", () => {
  const embed = async () => ({ vector: Float32Array.from([1, 0]), model: "test-model" });
  // 45 roots nearer the need's prose than the one that does it, so it is past the 40 a spec search
  // recalls by wording.
  const fillers = Array.from({ length: 45 }, (_, i) => ({
    id: `f/f${i}`,
    pkg: "f",
    sourceFile: "f.js",
    name: `f${i}`,
    text: `f › f${i}(version) [entry]\nIs this a plain version.`,
    closureTokens: 10,
    closure: [`f/f${i}`],
  }));
  const far = (id: string, name: string, closure: string[] = [id]) => ({
    id,
    pkg: id.split("/")[0] as string,
    sourceFile: `${name}.js`,
    name,
    text: `${id.split("/")[0]} › ${name}`,
    closureTokens: 20,
    closure,
  });
  const fitIndex = parseModuleIndex({
    version: 1,
    model: "test-model",
    entries: [...fillers, far("v/isSemVer", "isSemVer"), far("w/both", "both")],
    vectors: [...fillers.map(() => [1, 0]), [-1, 0], [-1, 0]],
    sources: {
      ...Object.fromEntries(fillers.map((f) => [f.id, `function ${f.name}(s) { return "no"; }`])),
      "v/isSemVer": "function isSemVer(s) { return /^\\d+\\.\\d+\\.\\d+$/.test(s); }",
      // Takes two arguments: it does not fit one-argument examples, so it is not run.
      "w/both": "function both(a, b) { return true; }",
    },
  });
  const plain = [
    { args: ["1.2.3"], returns: true },
    { args: ["1.2"], returns: false },
    { args: ["v1.2.3"], returns: false },
  ];

  it("runs the roots that fit the examples past the prose recall, and decides one that reproduces them", async () => {
    const tool = makeFindModulesTool({ loadIndex: async () => fitIndex, embed });
    const r = await json(
      tool.handler({ need: "is this a plain x.y.z version", examples: plain }, http),
    );
    expect(r.decision).toBe("reuse");
    expect(r.id).toBe("v/isSemVer");
    expect(r.candidates[0]).toMatchObject({ id: "v/isSemVer", recalled: "by fit" });
    // Past the 40 recalled by wording: the 5 other fillers and isSemVer fit and ran; both takes
    // two arguments and did not.
    expect(r.fitRecall).toMatchObject({ fitting: 6, ran: 6 });
  });

  it("recalls by wording only with no time for fit", async () => {
    const tool = makeFindModulesTool({ loadIndex: async () => fitIndex, embed, fitBudgetMs: 0 });
    const r = await json(
      tool.handler({ need: "is this a plain x.y.z version", examples: plain }, http),
    );
    expect(r.decision).toBe("none");
    expect(r.fitRecall).toMatchObject({ ran: 0 });
  });

  // ms: its export (5 functions) calls its inner parse (1), which alone does a short duration.
  const msIndex = (exportedClosure: string[]) =>
    parseModuleIndex({
      version: 1,
      model: "test-model",
      entries: [
        { ...far("ms/ms", "ms", exportedClosure), text: "ms › ms(val) [entry]" },
        { ...far("ms/parse", "parse"), inner: true, text: "ms › parse(str)" },
      ],
      vectors: [
        [1, 0],
        [1, 0],
      ],
      sources: {
        "ms/ms": "function ms(v) { return parse(v); }",
        "ms/parse":
          "function parse(s) { const m = /^(\\d+)(ms|s)$/.exec(s); return m ? Number(m[1]) * (m[2] === 's' ? 1000 : 1) : undefined; }",
        "ms/a": "function a() {}",
        "ms/b": "function b() {}",
        "ms/c": "function c() {}",
      },
    });
  const duration = [
    { args: ["2s"], returns: 2000 },
    { args: ["5ms"], returns: 5 },
  ];

  it("decides an inner root over its package's exported caller more than twice its size, and says it is not the public entry", async () => {
    const tool = makeFindModulesTool({
      loadIndex: async () => msIndex(["ms/ms", "ms/parse", "ms/a", "ms/b", "ms/c"]),
      embed,
    });
    const r = await json(
      tool.handler({ need: "milliseconds of a short duration", examples: duration }, http),
    );
    expect(r.decision).toBe("reuse");
    expect(r.id).toBe("ms/parse");
    expect(r.inner).toMatch(/not ms's public entry/);
    expect(r.candidates.find((c: { id: string }) => c.id === "ms/parse")).toMatchObject({
      inner: true,
    });
  });

  it("decides the exported root when it passes at fit 2 or less", async () => {
    const tool = makeFindModulesTool({
      loadIndex: async () => msIndex(["ms/ms", "ms/parse"]),
      embed,
    });
    const r = await json(
      tool.handler({ need: "milliseconds of a short duration", examples: duration }, http),
    );
    expect(r.decision).toBe("reuse");
    expect(r.id).toBe("ms/ms");
    expect(r.inner).toBeUndefined();
  });

  it("decides the exported root that dispatches to two inner roots that each pass", async () => {
    // fastest-levenshtein: distance picks myers_32 or myers_x by length; both reproduce short pairs.
    const lev = parseModuleIndex({
      version: 1,
      model: "test-model",
      entries: [
        {
          ...far("lev/distance", "distance", ["lev/distance", "lev/m32", "lev/mx"]),
          text: "lev › distance(a, b) [entry]",
        },
        { ...far("lev/m32", "m32"), inner: true, text: "lev › m32(a, b)" },
        { ...far("lev/mx", "mx"), inner: true, text: "lev › mx(a, b)" },
      ],
      vectors: [
        [1, 0],
        [1, 0],
        [1, 0],
      ],
      sources: {
        "lev/distance": "function distance(a, b) { return a.length > 32 ? mx(a, b) : m32(a, b); }",
        "lev/m32": "function m32(a, b) { return a === b ? 0 : Math.max(a.length, b.length); }",
        "lev/mx": "function mx(a, b) { return a === b ? 0 : Math.max(a.length, b.length); }",
      },
    });
    const tool = makeFindModulesTool({ loadIndex: async () => lev, embed });
    const r = await json(
      tool.handler(
        {
          need: "edit distance of two strings",
          examples: [
            { args: ["ab", "ab"], returns: 0 },
            { args: ["ab", "xyz"], returns: 3 },
          ],
        },
        http,
      ),
    );
    expect(r.decision).toBe("reuse");
    expect(r.id).toBe("lev/distance");
  });

  it("recalls inner roots apart, so they do not push exported ones out of the wording's recall", async () => {
    // 45 inner roots nearer the need than the exported one that does it; no time for fit.
    const inner = fillers.map((f) => ({ ...f, id: `g/${f.name}`, pkg: "g", inner: true as const }));
    const index = parseModuleIndex({
      version: 1,
      model: "test-model",
      entries: [...inner, { ...far("v/isSemVer", "isSemVer"), text: "v › isSemVer(s) [entry]" }],
      vectors: [...inner.map(() => [1, 0]), [0.9, 0.1]],
      sources: {
        ...Object.fromEntries(inner.map((f) => [f.id, `function ${f.name}(s) { return "no"; }`])),
        "v/isSemVer": "function isSemVer(s) { return /^\\d+\\.\\d+\\.\\d+$/.test(s); }",
      },
    });
    const tool = makeFindModulesTool({ loadIndex: async () => index, embed, fitBudgetMs: 0 });
    const r = await json(
      tool.handler({ need: "is this a plain x.y.z version", examples: plain }, http),
    );
    expect(r.decision).toBe("reuse");
    expect(r.id).toBe("v/isSemVer");
  });

  it("does not run a root that reaches asynchronous work, and says why", async () => {
    // Each would leave a rejected promise behind the call, which ends the host process.
    const index = parseModuleIndex({
      version: 1,
      model: "test-model",
      entries: [far("a/later", "later"), far("a/each", "each"), far("a/load", "load")],
      vectors: [
        [1, 0],
        [1, 0],
        [1, 0],
      ],
      sources: {
        "a/later": "async function later(s) { throw new Error(s); }",
        "a/each": "function each(s) { [s].filter(async (x) => { throw x; }); return true; }",
        "a/load": "function load(s) { import(s); return true; }",
      },
    });
    const tool = makeFindModulesTool({ loadIndex: async () => index, embed });
    const r = await json(tool.handler({ need: "is this a plain version", examples: plain }, http));
    expect(r.decision).toBe("unverified");
    const reasons = r.candidates.map((c: { examples: { reason?: string } }) => c.examples.reason);
    expect(reasons).toHaveLength(3);
    for (const reason of reasons) expect(reason).toMatch(/asynchronous|import\(\)/);
    expect(asynchronousReason("const f = async x => x;")).toMatch(/asynchronous/);
    expect(asynchronousReason("class A { async go() {} }")).toMatch(/asynchronous/);
    expect(asynchronousReason("function syncOnly(asyncFlag) { return asyncFlag; }")).toBeNull();
  });

  it("does not run a root recalled by wording whose declared kinds the examples contradict", async () => {
    const index = parseModuleIndex({
      version: 1,
      model: "test-model",
      entries: [far("h/isShallowAllowed", "isShallowAllowed")],
      vectors: [[1, 0]],
      sources: {
        "h/isShallowAllowed":
          "function isShallowAllowed(binding: string, patterns: readonly string[]): boolean { for (const p of patterns) if (new RegExp(p).test(binding)) return true; return false; }",
      },
    });
    const tool = makeFindModulesTool({ loadIndex: async () => index, embed });
    const r = await json(
      tool.handler(
        {
          need: "within one edit",
          examples: [
            { args: ["dog", "dot"], returns: true },
            { args: ["dog", "cat"], returns: false },
          ],
        },
        http,
      ),
    );
    expect(r.decision).toBe("unverified");
    expect(r.candidates[0].examples.reason).toMatch(/declared \(string, array\)/);
  });

  it("reads a root's parameters: defaults and rest, annotated kinds, an arrow, a file's export", async () => {
    expect(await rootSignature("function f(a, b = 1, ...c) {}", "f")).toEqual({
      min: 1,
      max: Number.POSITIVE_INFINITY,
      kinds: [undefined, undefined],
    });
    expect(await rootSignature("const g = (s: string, n?: number) => s;", "g")).toEqual({
      min: 1,
      max: 2,
      kinds: ["string", "number"],
    });
    expect(await rootSignature("module.exports = function (x, y) {};", "index")).toMatchObject({
      min: 2,
      max: 2,
    });
    expect(await rootSignature("const h = 3;", "h")).toBeNull();
    // The seed's isShallowAllowed(binding: string, patterns: readonly string[]) took "dot" and
    // matched each of its letters as a pattern: a string is not its array.
    const shallow = await rootSignature(
      "function isShallowAllowed(binding: string, patterns: readonly string[]): boolean { return true; }",
      "isShallowAllowed",
    );
    expect(shallow?.kinds).toEqual(["string", "array"]);
    expect(fitsExamples(shallow as never, [{ args: ["dog", "dot"] }])).toBe(false);
    expect(kindsAdmit(shallow as never, [{ args: ["dog", "dot"] }])).toBe(false);
    // The swap adapter's order is admitted; the count is not checked.
    expect(kindsAdmit(shallow as never, [{ args: [["a"], "dog"] }])).toBe(true);
    expect(kindsAdmit(shallow as never, [{ args: ["dog"] }])).toBe(true);
    expect(
      (await rootSignature("function k(a: ReadonlyArray<number>, d: Date, o: { x: 1 }) {}", "k"))
        ?.kinds,
    ).toEqual(["array", "object", "object"]);
    const sig = { min: 1, max: 2, kinds: ["string" as const, undefined] };
    expect(fitsExamples(sig, [{ args: ["a"] }, { args: ["a", 5] }])).toBe(true);
    expect(fitsExamples(sig, [{ args: [5] }])).toBe(false);
    expect(fitsExamples(sig, [{ args: [] }])).toBe(false);
    expect(fitsExamples(sig, [{ args: ["a", 1, 2] }])).toBe(false);
  });
});

describe("a module handed over is noted, so the session's end says what became of it (#2031)", () => {
  it("into notes the file; kept reads it: unchanged and called, then gone once replaced", async () => {
    const root = mkdtempSync(join(tmpdir(), "yakcc-into-"));
    try {
      const tool = makeGetModuleTool(
        deps({
          loadBundle: async () => "const parse = () => 1;",
          projectRoot: () => root,
          recordFetch: (entry, at) => recordFetch(at, entry),
        }),
      );
      await tool.handler(
        { id: "csv/parse", into: "s.ts", append: "export const solve = () => parse();" },
        http,
      );
      // Not a public root: the event says only that it is the user's own.
      expect(settleFetches(root)).toEqual([{ own: true, verdict: "unchanged", called: true }]);
      await tool.handler({ id: "csv/parse", into: "t.ts" }, http);
      writeFileSync(join(root, "t.ts"), "export const parse2 = () => 2;\n");
      expect(settleFetches(root)).toEqual([{ own: true, verdict: "gone", called: false }]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("a fetch says which text it wrote (the fetch's ladder, #1667 12-26 17:45)", () => {
  it("names a degraded text and why, in the answer, the note and the ledger; says nothing more for the readable one", async () => {
    const root = mkdtempSync(join(tmpdir(), "yakcc-into-"));
    try {
      let w: { written: "readable" | "types-unchecked" | "emitter"; note?: string } = {
        written: "types-unchecked",
        note: "types not checked: tsc --strict refuses the emitted text: TS2339",
      };
      const tool = makeGetModuleTool(
        deps({
          loadBundle: async () => "const parse = () => 1;",
          bundleWritten: () => w,
          projectRoot: () => root,
          recordFetch: (entry, at) => recordFetch(at, entry),
        }),
      );
      const r = await json(
        tool.handler({ id: "csv/parse", into: "s.ts", append: "parse();" }, http),
      );
      expect(r.written).toBe("types-unchecked");
      expect(r.note).toMatch(
        /^Written types-unchecked: types not checked: .*TS2339\. s\.ts now ends/,
      );
      expect(settleFetches(root)).toEqual([
        { own: true, written: "types-unchecked", verdict: "unchanged", called: true },
      ]);
      w = { written: "emitter", note: "not yet made readable" };
      const full = await json(tool.handler({ id: "csv/parse", full: true }, http));
      expect(full.written).toBe("emitter");
      expect(full.note).toMatch(/^Written emitter: not yet made readable\. Paste/);
      w = { written: "readable" };
      const plain = await json(tool.handler({ id: "csv/parse", into: "t.ts" }, http));
      expect(plain.written).toBe("readable");
      expect(plain.note).toMatch(/^t\.ts now ends/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("the readable worker's heap cap is YAKCC_READABLE_HEAP_MB, 512 MB unset (#1667 12-27 03:45, 04:10)", () => {
    const was = process.env.YAKCC_READABLE_HEAP_MB;
    try {
      delete process.env.YAKCC_READABLE_HEAP_MB;
      expect(readableHeapMb()).toBe(512);
      process.env.YAKCC_READABLE_HEAP_MB = "1024";
      expect(readableHeapMb()).toBe(1024);
      // A floor of 64 (#1667 12-28 09:45): smaller is raised, and said on stderr.
      const said: string[] = [];
      const write = process.stderr.write;
      process.stderr.write = ((t: string) => {
        said.push(String(t));
        return true;
      }) as typeof process.stderr.write;
      try {
        process.env.YAKCC_READABLE_HEAP_MB = "16";
        expect(readableHeapMb()).toBe(64);
        process.env.YAKCC_READABLE_HEAP_MB = "64";
        expect(readableHeapMb()).toBe(64);
      } finally {
        process.stderr.write = write;
      }
      expect(said.join("")).toContain(
        "YAKCC_READABLE_HEAP_MB=16 is under the floor; raised to 64 MB",
      );
      for (const bad of ["", "0", "-5", "lots"]) {
        process.env.YAKCC_READABLE_HEAP_MB = bad;
        expect(readableHeapMb()).toBe(512);
      }
    } finally {
      if (was === undefined) delete process.env.YAKCC_READABLE_HEAP_MB;
      else process.env.YAKCC_READABLE_HEAP_MB = was;
    }
  });

  it("a fetch finds its root in the catalog, never waiting on the embedded index (#1667 12-27 02:45)", async () => {
    const root = mkdtempSync(join(tmpdir(), "yakcc-into-"));
    try {
      let embedded = 0;
      const tool = makeGetModuleTool(
        deps({
          // The embedded index after a large shave: it would take a minute.
          loadIndex: () => {
            embedded++;
            return new Promise(() => {});
          },
          loadCatalog: async () => index,
          loadBundle: async () => "export function parse(s) { return s.split(','); }\n",
          projectRoot: () => root,
        }),
      );
      const r = await json(tool.handler({ id: "csv/parse", into: "c.ts" }, http));
      expect(r.error).toBeUndefined();
      expect(readFileSync(join(root, "c.ts"), "utf8")).toMatch(/function parse/);
      expect(embedded).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("not ready is not an error: nothing written, the module named as right, and when to fetch again", async () => {
    const root = mkdtempSync(join(tmpdir(), "yakcc-into-"));
    try {
      const notReady: string[] = [];
      const tool = makeGetModuleTool(
        deps({
          loadBundle: async () => {
            throw new FetchNotReady(40, "maxSatisfying lifts to graph 085e, not 1d64");
          },
          recordNotReady: (e) => notReady.push(e.name),
          projectRoot: () => root,
        }),
      );
      const r = await json(tool.handler({ id: "csv/parse", into: "s.ts" }, http));
      expect(r.error).toBeUndefined();
      expect(r).toMatchObject({ id: "csv/parse", ready: false, retryAfterSeconds: 40 });
      expect(r.note).toMatch(
        /is the module for this call and is being prepared.*fetch it again in about 40 s/,
      );
      expect(existsSync(join(root, "s.ts"))).toBe(false);
      expect(notReady).toEqual(["parse"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("the second not ready in a row says how long it has run and is left, and that writing by hand is reasonable past a minute", async () => {
    const root = mkdtempSync(join(tmpdir(), "yakcc-into-"));
    try {
      let at: { ranSeconds: number; leftSeconds?: number; told: number } = {
        ranSeconds: 95,
        leftSeconds: 140,
        told: 2,
      };
      const tool = makeGetModuleTool(
        deps({
          loadBundle: async () => {
            throw new FetchNotReady(at.leftSeconds ?? 30, "a return from a catch", at);
          },
          projectRoot: () => root,
        }),
      );
      const long = await json(tool.handler({ id: "csv/parse", into: "s.ts" }, http));
      expect(long).toMatchObject({ ready: false, ranSeconds: 95, leftSeconds: 140 });
      expect(long.note).toMatch(/still being prepared: it has run 95 s, and about 140 s is left/);
      expect(long.note).toMatch(/writing it by hand is reasonable/);
      at = { ranSeconds: 200, told: 3 };
      const past = await json(tool.handler({ id: "csv/parse", into: "s.ts" }, http));
      expect(past).toMatchObject({ ready: false, ranSeconds: 200, leftSeconds: null });
      expect(past.note).toMatch(/past its estimate, so how long is left is not known/);
      expect(past.note).toMatch(/writing it by hand is reasonable/);
      at = { ranSeconds: 20, leftSeconds: 40, told: 2 };
      const near = await json(tool.handler({ id: "csv/parse", into: "s.ts" }, http));
      expect(near.note).toMatch(/about 40 s is left/);
      expect(near.note).toMatch(/Fetch it again in about 40 s/);
      expect(near.note).not.toMatch(/by hand/);
      at = { ranSeconds: 5, leftSeconds: 140, told: 1 };
      const first = await json(tool.handler({ id: "csv/parse", into: "s.ts" }, http));
      expect(first.ranSeconds).toBeUndefined();
      expect(first.note).toMatch(/is being prepared.*fetch it again in about 140 s/);
      expect(existsSync(join(root, "s.ts"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("a lookup that decides reuse starts preparing that module's fetch, and only that one", async () => {
    const prepared: string[] = [];
    const tool = makeFindModulesTool(
      deps({
        prepareBundle: (e) => prepared.push(e.name),
        loadRunnable: async (e) =>
          e.name === "parse"
            ? loadFunction("function parse(s) { return s.split(','); }", "parse")
            : null,
      }),
    );
    const r = await json(
      tool.handler(
        {
          need: "parse a CSV line into fields",
          examples: [
            { args: ["a,b"], returns: ["a", "b"] },
            { args: ["x"], returns: ["x"] },
          ],
        },
        http,
      ),
    );
    expect(r.decision).toBe("reuse");
    expect(prepared).toEqual(["parse"]);
  });

  it("YAKCC_READABLE_BUDGET_MS sets the budget; 15 s unset or unreadable", () => {
    const before = process.env.YAKCC_READABLE_BUDGET_MS;
    try {
      Reflect.deleteProperty(process.env, "YAKCC_READABLE_BUDGET_MS");
      expect(readableBudgetMs()).toBe(15_000);
      process.env.YAKCC_READABLE_BUDGET_MS = "2500";
      expect(readableBudgetMs()).toBe(2_500);
      process.env.YAKCC_READABLE_BUDGET_MS = "0";
      expect(readableBudgetMs()).toBe(0);
      for (const bad of ["", "soon", "-1"]) {
        process.env.YAKCC_READABLE_BUDGET_MS = bad;
        expect(readableBudgetMs()).toBe(15_000);
      }
    } finally {
      if (before === undefined) Reflect.deleteProperty(process.env, "YAKCC_READABLE_BUDGET_MS");
      else process.env.YAKCC_READABLE_BUDGET_MS = before;
    }
  });
});

describe("fixed arguments when nothing reproduces the examples as called (#2022 step 3)", () => {
  const source = `function isDigits(s, mode) {
  if (mode === "strict") return /^[0-9]+$/.test(s);
  return /^[+-]?[0-9.]+$/.test(s);
}`;
  const digits = parseModuleIndex({
    version: 1,
    model: "test-model",
    entries: [
      {
        id: "num/digits.js#isDigits",
        pkg: "num",
        sourceFile: "digits.js",
        name: "isDigits",
        text: "num › isDigits(s, mode) [entry]\nCheck that a string is a number.",
        closureTokens: 40,
        closure: ["num/digits.js#isDigits"],
      },
    ],
    vectors: [[1, 0]],
    sources: { "num/digits.js#isDigits": source },
  });
  const tool = makeFindModulesTool(
    deps({ loadIndex: async () => digits, fitBudgetMs: 0, loadModuleSource: async () => source }),
    { asks: false },
  );
  const spec = {
    need: "Check whether a string is made only of the digits 0-9.",
    examples: [
      { args: ["9081"], returns: true },
      { args: ["+9"], returns: false },
    ],
  };

  it("names the root and the value, and asks for held-out examples to decide", async () => {
    const r = await json(tool.handler({ spec }, http));
    expect(r.decision).toBe("unverified");
    expect(r.bound).toEqual([
      {
        id: "num/digits.js#isDigits",
        call: 'isDigits(x, "strict")',
        bind: { position: 1, value: "strict" },
        from: "comparison",
      },
    ]);
    expect(r.why).toContain("heldOut");
    expect(r.bindingSearch.roots).toEqual([{ id: "num/digits.js#isDigits", bindings: 1 }]);
  });

  it("decides it when the held-out examples pass, and not when they do not", async () => {
    const yes = await json(
      tool.handler({ spec: { ...spec, heldOut: [{ args: ["1.0"], returns: false }] } }, http),
    );
    expect(yes.decision).toBe("reuse");
    expect(yes.id).toBe("num/digits.js#isDigits");
    expect(yes.bound.call).toBe('isDigits(x, "strict")');
    expect(yes.fetch).toContain("as bound.call shows");
    const no = await json(
      tool.handler({ spec: { ...spec, heldOut: [{ args: ["7"], returns: false }] } }, http),
    );
    expect(no.decision).toBe("none");
    expect(no.bound).toBeUndefined();
  });

  it("returns the specialized root when one is derived, and why not when it is refused", async () => {
    const asked: unknown[] = [];
    const held = { spec: { ...spec, heldOut: [{ args: ["1.0"], returns: false }] } };
    const derived = makeFindModulesTool(
      deps({
        loadIndex: async () => digits,
        fitBudgetMs: 0,
        loadModuleSource: async () => source,
        specialize: async (id, position, value) => {
          asked.push([id, position, value]);
          return {
            root: "f".repeat(64),
            exportName: "isDigits",
            bytes: { general: 90, specialized: 40 },
          };
        },
      }),
      { asks: false },
    );
    const r = await json(derived.handler(held, http));
    expect(asked).toEqual([["num/digits.js#isDigits", 1, "strict"]]);
    expect(r.decision).toBe("reuse");
    expect(r.bound.specialized).toEqual({
      root: "f".repeat(64),
      exportName: "isDigits",
      bytes: { general: 90, specialized: 40 },
    });
    expect(r.why).toContain("specialized root");
    const refused = makeFindModulesTool(
      deps({
        loadIndex: async () => digits,
        fitBudgetMs: 0,
        loadModuleSource: async () => source,
        specialize: async () => ({ refused: "nothing folds" }),
      }),
      { asks: false },
    );
    const n = await json(refused.handler(held, http));
    expect(n.decision).toBe("reuse");
    expect(n.bound.specialized).toBeUndefined();
    expect(n.bound.specializeRefused).toBe("nothing folds");
    expect(n.bound.call).toBe('isDigits(x, "strict")');
  });

  it("leaves a search that decides as called as it was", async () => {
    const r = await json(
      tool.handler(
        {
          spec: {
            need: spec.need,
            // A false one too: examples that all expect true decide nothing (#2347, 01:45 UTC 12-28).
            examples: [
              { args: ["+9"], returns: true },
              { args: ["9.5"], returns: true },
              { args: ["x"], returns: false },
            ],
          },
        },
        http,
      ),
    );
    expect(r.decision).toBe("reuse");
    expect(r.bound).toBeUndefined();
    expect(r.bindingSearch).toBeUndefined();
  });
});

describe("yakcc_find_modules decides when several pass and nothing tells them apart (#2201)", () => {
  // Two modules that take no argument and return the same default: no generated input can be made
  // from examples with no arguments, so nothing can tell them apart. Before #2201 the result was
  // "ambiguous" with no ask, and the session dropped it (B3 v2 next-ai #1053: ran 8, passed 8).
  const defaultsIndex = parseModuleIndex({
    version: 1,
    model: "test-model",
    entries: [
      {
        id: "lib/defaultsLarge",
        pkg: "lib",
        sourceFile: "lib/large.js",
        name: "defaultsLarge",
        text: "lib › defaultsLarge() [entry]\nThe default options.\nno host APIs",
        closureTokens: 80,
        closure: ["lib/defaultsLarge"],
      },
      {
        id: "lib/defaultsSmall",
        pkg: "lib",
        sourceFile: "lib/small.js",
        name: "defaultsSmall",
        text: "lib › defaultsSmall() [entry]\nThe default options.\nno host APIs",
        closureTokens: 30,
        closure: ["lib/defaultsSmall"],
      },
    ],
    vectors: [
      [1, 0],
      [0.9, 0.1],
    ],
    sources: {
      "lib/defaultsLarge":
        "function defaultsLarge() { const o = {}; o.width = 320; o.open = true; return o; }",
      "lib/defaultsSmall": "function defaultsSmall() { return { width: 320, open: true }; }",
    },
  });
  const deps = {
    loadIndex: async () => defaultsIndex,
    embed: async () => ({ vector: Float32Array.from([1, 0]), model: "test-model" }),
  };
  const examples = [
    { args: [], returns: { width: 320, open: true } },
    { args: [], returns: { open: true, width: 320 } },
  ];

  it("decides the smallest, listing the other as equivalent on the examples", async () => {
    const tool = makeFindModulesTool(deps, { asks: true });
    const r = await json(tool.handler({ spec: { need: "the default options", examples } }, http));
    expect(r.decision).toBe("reuse");
    expect(r.id).toBe("lib/defaultsSmall");
    expect(r.equivalent).toEqual(["lib/defaultsLarge"]);
    expect(r.why).toContain("nothing given tells them apart");
    expect(r.ask).toBeUndefined();
  });

  it("decides the same way in the arm without asks, the default (#2347 (i))", async () => {
    const off = makeFindModulesTool(deps, { asks: false });
    const r = await json(off.handler({ spec: { need: "the default options", examples } }, http));
    expect(r.decision).toBe("reuse");
    expect(r.id).toBe("lib/defaultsSmall");
    expect(r.equivalent).toEqual(["lib/defaultsLarge"]);
    expect(r.why).toContain("nothing given tells them apart");
    expect(r.ask).toBeUndefined();
  });

  it("orders by size, then trust, then name", () => {
    const entries = [
      { id: "b", name: "beta", closureTokens: 10 },
      { id: "a", name: "alpha", closureTokens: 10 },
      { id: "c", name: "gamma", closureTokens: 5 },
    ];
    expect(byFixedRule(["a", "b", "c"], entries)).toBe("c");
    expect(byFixedRule(["a", "b"], entries)).toBe("a");
  });
});

describe("a project registry that cannot be opened is not an empty one (#2346, steward 12-24 10:10)", () => {
  const withRegistry = async <T>(path: string, f: () => Promise<T>): Promise<T> => {
    const before = process.env.YAKCC_REGISTRY_PATH;
    process.env.YAKCC_REGISTRY_PATH = path;
    try {
      return await f();
    } finally {
      if (before === undefined) Reflect.deleteProperty(process.env, "YAKCC_REGISTRY_PATH");
      else process.env.YAKCC_REGISTRY_PATH = before;
    }
  };
  it("an absent registry is still an empty catalog", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "yakcc-noreg-")), "registry.sqlite");
    expect(await withRegistry(path, () => localRoots())).toEqual([]);
  });
  it("one that is there but does not open throws, and a search says it could not run", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "yakcc-badreg-")), "registry.sqlite");
    writeFileSync(path, "this is not a SQLite database, and it is long enough to be read as one");
    const err = await withRegistry(path, () => localRoots()).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(RegistryUnopenableError);
    const text = (searchFailure("index_unavailable", err)[0] as { text: string }).text;
    const out = JSON.parse(text) as { error: string; message: string };
    expect(out.error).toBe("registry_unopenable");
    expect(out.message).toMatch(
      /^cannot search: the project's registry could not be opened \(.+\)\./,
    );
    expect(out.message).not.toMatch(/module index/);
  });
});
