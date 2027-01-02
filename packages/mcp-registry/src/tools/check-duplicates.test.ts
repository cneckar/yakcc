/**
 * Tests for yakcc_check_duplicates and the behavior module (DEC-MCP-CHECK-DUPLICATES-001,
 * DEC-MCP-BEHAVIOR-001): loading new code, verdicts, a small index with stored code, and the
 * pins that keep the codec and probes identical to the bench that measured them (B15).
 */

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openRegistry } from "@yakcc/registry";
import { describe, expect, it } from "vitest";
import {
  type BehaviorEntry,
  type BehaviorIndex,
  CODEC,
  call,
  findNeighbors,
  fitsType,
  loadFunction,
  outputKey,
  probeArgs,
  verdict,
} from "../behavior.js";
import {
  type NeighborLink,
  OBSERVED_BY,
  doesSomething,
  makeCheckDuplicatesTool,
  recordLinksIn,
} from "./check-duplicates.js";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

const REVERSE_STORED = "function reverse(s) { return String(s).split('').reverse().join(''); }";
const UPPER_STORED = "function upper(s) { return String(s).toUpperCase(); }";

/** An index entry recorded from stored source, the way the build script records it. */
function entry(id: string, source: string, name: string, text: string): BehaviorEntry {
  const f = loadFunction(source, name);
  return {
    id,
    pkg: "fixture",
    name,
    sourceFile: `fixture/${name}.js`,
    arity: 1,
    text,
    probes: probeArgs(1).map((a) => call(f, a)),
    examples: [],
  };
}

const index: BehaviorIndex = {
  version: 1,
  entries: [
    entry("rev", REVERSE_STORED, "reverse", "Reverses the characters of a string."),
    entry("up", UPPER_STORED, "upper", "Upper-cases a string."),
  ],
  files: {
    "fixture/reverse.js": {
      js: `${REVERSE_STORED}\n;module.__picked = { reverse: reverse };`,
      deps: {},
    },
    "fixture/upper.js": { js: `${UPPER_STORED}\n;module.__picked = { upper: upper };`, deps: {} },
  },
};

const tool = makeCheckDuplicatesTool({ loadIndex: async () => index });
const run = async (args: unknown) => {
  const out = await tool.handler(args, undefined as never);
  return JSON.parse(out[0]?.text ?? "null");
};

describe("loadFunction", () => {
  it("loads TypeScript with export, and picks the named or first function", () => {
    const f = loadFunction("export function twice(n: number): number { return n * 2; }");
    expect(call(f, [3])).toEqual({ ok: true, key: "6", informative: true, value: 6 });
  });
  it("refuses imports and has no host globals", () => {
    expect(() => loadFunction("import x from 'y';\nexport function f() { return x; }")).toThrow(
      /no imports/,
    );
    const f = loadFunction("function g() { return typeof process + typeof require; }");
    expect(call(f, [])).toMatchObject({ ok: true, key: '"undefinedundefined"' });
  });
  it("bounds a hang", () => {
    const f = loadFunction("function h() { for (;;) {} }");
    expect(call(f, [])).toEqual({ ok: false, error: "timeout" });
  });
});

describe("verdicts and types", () => {
  it("a rewrite is equivalent to its stored twin; text and behavior both find it", async () => {
    const r = await run({
      code: "export function rev(s: string): string { let o = ''; for (let i = s.length - 1; i >= 0; i--) o += s[i]; return o; }",
      paramTypes: ["string"],
      description: "reverse a string",
      examples: [{ args: ["abc"], returns: "cba" }],
    });
    expect(r.passesOwnExamples).toBe(true);
    expect(r.neighbors[0]).toMatchObject({ id: "rev", verdict: "equivalent", ranOnExamples: true });
    expect(r.neighbors[0].from).toEqual(["behavior", "text"]);
    expect(r.neighbors.find((n: { id: string }) => n.id === "up").verdict).toBe("different");
    // Timed on the inputs both ran (#1342 ask 3); a different neighbor is not timed.
    const timing = r.neighbors[0].timing;
    expect(timing.inputs).toBeGreaterThan(0);
    expect(timing.ratio).toBeGreaterThan(0);
    expect(timing.newMs).toBeGreaterThanOrEqual(0);
    expect(r.neighbors.find((n: { id: string }) => n.id === "up").timing).toBeUndefined();
  });
  it("near: an edge-case difference is reported with its input", () => {
    const f = loadFunction(
      "function rev(s) { return s.length > 20 ? s : s.split('').reverse().join(''); }",
    );
    const { neighbors } = findNeighbors(index, f, { arity: 1, paramTypes: ["string"] });
    const rev = neighbors.find((n) => n.id === "rev");
    expect(rev?.verdict).toBe("near");
    expect(rev?.counterexamples[0]?.args).toEqual(["109156be-c4fb-41ea-b1b4-efe1671c5836"]);
  });
  it("functions that return nothing useful are inconclusive", () => {
    expect(
      verdict({ comparable: 5, agree: 5, informative: 0, distinct: 0, counterexamples: [] }),
    ).toBe("inconclusive");
  });
  it("keeps probes inside the declared types", () => {
    expect(fitsType([["a", "b"]], "[string, string][]")).toBe(true);
    expect(fitsType([1, 2], "[string, string][]")).toBe(false);
    expect(fitsType("x", "unknown")).toBe(true);
  });
  it("hashes long outputs", () => {
    expect(outputKey("x".repeat(200))).toMatch(/^#[0-9a-f]{16}$/);
  });
});

describe("recording equivalence links (#1342 ask 3)", () => {
  const MINE = "1".repeat(64);
  const REV_ROOT = "2".repeat(64);
  const rewrite = {
    code: "export function rev(s: string): string { return [...s].reverse().join(''); }",
    paramTypes: ["string"],
  };

  it("passes equivalent and near neighbors to the store, with their evidence", async () => {
    const seen: { root: string; links: readonly NeighborLink[] }[] = [];
    const recording = makeCheckDuplicatesTool({
      loadIndex: async () => index,
      recordLinks: async (root, links) => {
        seen.push({ root, links });
        return { recorded: links.map((l) => ({ id: l.id, root: REV_ROOT })), unrecorded: [] };
      },
    });
    const r = JSON.parse(
      (await recording.handler({ ...rewrite, root: MINE }, undefined as never))[0]?.text ?? "null",
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]?.root).toBe(MINE);
    // Only rev links; upper is different.
    expect(seen[0]?.links.map((l) => l.id)).toEqual(["rev"]);
    const link = seen[0]?.links[0] as NeighborLink;
    expect(link).toMatchObject({ pkg: "fixture", verdict: "equivalent" });
    expect(link.agreed).toBe(link.ran);
    expect(link.inputs.length).toBe(link.ran);
    expect(r.links).toEqual({ recorded: [{ id: "rev", root: REV_ROOT }], unrecorded: [] });
    // The reply carries counts, not the inputs.
    expect(r.neighbors[0].inputs).toBeUndefined();
  });

  it("runs a stored atom's property tests on the caller; a failure turns equivalent to near", async () => {
    const atomIndex: BehaviorIndex = {
      ...index,
      entries: index.entries.map((e) => (e.id === "rev" ? { ...e, root: REV_ROOT } : e)),
    };
    const calls: unknown[][] = [];
    const seen: NeighborLink[] = [];
    const t = makeCheckDuplicatesTool({
      loadIndex: async () => atomIndex,
      runAtomTests: async (...args) => {
        calls.push(args);
        return { ran: true, passed: false, detail: "tests.fast-check.ts: counterexample" };
      },
      recordLinks: async (_root, links) => {
        seen.push(...links);
        return { recorded: [], unrecorded: [] };
      },
    });
    const r = JSON.parse(
      (await t.handler({ ...rewrite, root: MINE }, undefined as never))[0]?.text ?? "null",
    );
    // Only the atom (it carries a root) is run, by the caller's function name.
    expect(calls).toEqual([[REV_ROOT, "reverse", rewrite.code, "rev"]]);
    const rev = r.neighbors.find((n: { id: string }) => n.id === "rev");
    expect(rev).toMatchObject({ verdict: "near", root: REV_ROOT, atomTests: { passed: false } });
    expect(seen[0]?.verdict).toBe("near");
    expect(seen[0]?.counterexamples.at(-1)).toMatchObject({
      input: "the atom's property tests",
      b: "passes",
    });
  });

  it("records nothing without a root, and refuses a malformed one", async () => {
    let called = false;
    const t = makeCheckDuplicatesTool({
      loadIndex: async () => index,
      recordLinks: async () => {
        called = true;
        return { recorded: [], unrecorded: [] };
      },
    });
    const r = JSON.parse((await t.handler(rewrite, undefined as never))[0]?.text ?? "null");
    expect(r.links).toBeUndefined();
    expect(called).toBe(false);
    const bad = JSON.parse(
      (await t.handler({ ...rewrite, root: "xyz" }, undefined as never))[0]?.text ?? "null",
    );
    expect(bad.error).toBe("invalid_args");
  });

  it("stores links in a registry under each neighbor's catalog root, readable from either side", async () => {
    const registry = await openRegistry(":memory:", {
      embeddings: {
        dimension: 384,
        modelId: "test/zero",
        embed: async () => new Float32Array(384),
      },
    });
    try {
      const row = (id: string, graphRoot: string | null) => ({
        pkg: "fixture",
        id,
        name: id,
        file: `${id}.js`,
        exported: true,
        graphRoot,
        closureSize: 1,
        closureChars: 10,
        version: 1,
        record: "{}",
        rendered: id,
        source: "",
      });
      await registry.replaceRootNames("fixture", [row("rev", REV_ROOT), row("loose", null)]);
      const link = (id: string, verdict: "equivalent" | "near"): NeighborLink => ({
        pkg: "fixture",
        id,
        verdict,
        agreed: verdict === "equivalent" ? 3 : 2,
        ran: 3,
        inputs: [["a"], ["ab"], ["abc"]],
        counterexamples: verdict === "near" ? [{ input: ["abc"], a: '"cba"', b: '"abc"' }] : [],
      });
      const out = await recordLinksIn(registry, MINE, [
        link("rev", "near"),
        link("loose", "equivalent"),
        link("absent", "equivalent"),
      ]);
      expect(out.recorded).toEqual([{ id: "rev", root: REV_ROOT }]);
      expect(out.unrecorded.map((u) => u.id)).toEqual(["loose", "absent"]);
      const fromRev = await registry.listEquivalents?.(REV_ROOT);
      expect(fromRev).toHaveLength(1);
      expect(fromRev?.[0]).toMatchObject({
        a: REV_ROOT,
        b: MINE,
        verdict: "near",
        agreed: 2,
        ran: 3,
        observedBy: OBSERVED_BY,
        // Seen from rev, the counterexample's sides swap with it.
        counterexamples: [{ input: ["abc"], a: '"abc"', b: '"cba"' }],
      });
      // Timing goes with the link, the caller's side as a.
      await recordLinksIn(registry, MINE, [
        { ...link("rev", "equivalent"), timing: { inputs: 3, newMs: 1, storedMs: 4 } },
      ]);
      expect((await registry.listEquivalents?.(MINE))?.[0]?.timing).toEqual({
        inputs: 3,
        aMs: 1,
        bMs: 4,
      });
      // Its own root is not a link.
      const self = await recordLinksIn(registry, REV_ROOT, [link("rev", "equivalent")]);
      expect(self.unrecorded[0]?.reason).toMatch(/own root/);
    } finally {
      await registry.close();
    }
  });
});

describe("two atoms the fixed probes cannot tell apart stay two (#2793 dry run)", () => {
  // The dry run's bundle-size-checker-2: every fixed probe string is free of line breaks, so a
  // line-break normalizer and a first-line reader agreed on all of them and were each refused as
  // the other's twin. Stored as an atom, the normalizer is near to the reader, not equivalent, and
  // no equivalence link is recorded between them.
  const NORMALIZE = 'function normalizeNewlines(text) { return text.replace(/\\r\\n/g, "\\n"); }';
  const FIRST_LINE =
    'export function firstLine(body: string): string { const i = body.indexOf("\\n"); const l = i === -1 ? body : body.slice(0, i); return l.endsWith("\\r") ? l.slice(0, -1) : l; }';
  const stored: BehaviorIndex = {
    version: 1,
    entries: [
      {
        ...entry("norm", NORMALIZE, "normalizeNewlines", "Turns CRLF line breaks into LF."),
        root: "3".repeat(64),
      },
    ],
    files: {
      "fixture/normalizeNewlines.js": {
        js: `${NORMALIZE}\n;module.__picked = { normalizeNewlines: normalizeNewlines };`,
        deps: {},
      },
    },
  };

  it("agree on every fixed probe, and are near, with an input holding a line break", async () => {
    const f = loadFunction(FIRST_LINE, "firstLine");
    const n = loadFunction(NORMALIZE, "normalizeNewlines");
    // The fault itself: on the fixed probes alone they are the same.
    expect(
      probeArgs(1)
        .filter((a) => typeof a[0] === "string")
        .every((a) => JSON.stringify(call(f, a)) === JSON.stringify(call(n, a))),
    ).toBe(true);
    const seen: (readonly NeighborLink[])[] = [];
    const tool2 = makeCheckDuplicatesTool({
      loadIndex: async () => stored,
      recordLinks: async (_root, links) => {
        seen.push(links);
        return { recorded: [], unrecorded: [] };
      },
    });
    const r = JSON.parse(
      (
        await tool2.handler(
          { code: FIRST_LINE, paramTypes: ["string"], root: "4".repeat(64) },
          undefined as never,
        )
      )[0]?.text ?? "null",
    );
    const norm = r.neighbors.find((x: { id: string }) => x.id === "norm");
    expect(norm?.verdict).not.toBe("equivalent");
    // No equivalence link between them: at most a near one, whose counterexample has a line break.
    const links = seen.flat().filter((l) => l.id === "norm");
    expect(links.every((l) => l.verdict !== "equivalent")).toBe(true);
    if (links[0]) expect(JSON.stringify(links[0].counterexamples)).toMatch(/\\n/);
  });
});

describe("equivalence is not decided on inputs that touch neither function (the steward's 11:35 rule, #2793)", () => {
  // No probe, edge input or literal of either source holds U+2028, so the caller returns its
  // argument on every input tried, as the stored one does: they agree, and neither did anything.
  const KEEP = "function keep(s) { return String(s); }";
  const ODD =
    "export function odd(s: string): string { return s.indexOf(String.fromCharCode(8232)) >= 0 ? s.toUpperCase() : s; }";
  const stored: BehaviorIndex = {
    version: 1,
    entries: [entry("keep", KEEP, "keep", "Returns the string.")],
    files: { "fixture/keep.js": { js: `${KEEP}\n;module.__picked = { keep: keep };`, deps: {} } },
  };

  it("doesSomething: an argument, a constant or a throw is nothing; two other answers are something", () => {
    const ins = [["abc"], ["kitten"], [""]];
    expect(doesSomething(loadFunction(KEEP, "keep"), ins)).toBe(false);
    expect(doesSomething(loadFunction("function k(s) { return 7; }", "k"), ins)).toBe(false);
    expect(doesSomething(loadFunction("function t(s) { throw new Error(s); }", "t"), ins)).toBe(
      false,
    );
    expect(doesSomething(loadFunction("function u(s) { return s.toUpperCase(); }", "u"), ins)).toBe(
      true,
    );
    expect(doesSomething(loadFunction("function e(s) { return s.length > 3; }", "e"), ins)).toBe(
      true,
    );
  });

  it("a pair that only returned their argument is near, with the reason, not equivalent", async () => {
    const tool2 = makeCheckDuplicatesTool({ loadIndex: async () => stored });
    const r = JSON.parse(
      (await tool2.handler({ code: ODD, paramTypes: ["string"] }, undefined as never))[0]?.text ??
        "null",
    );
    const keep = r.neighbors.find((x: { id: string }) => x.id === "keep");
    expect(keep?.verdict).toBe("near");
    expect(keep?.undecided).toMatch(/not decided/);
  });

  it("a real rewrite is still equivalent", async () => {
    const r = await run({
      code: "export function rev(s: string): string { return [...s].reverse().join(''); }",
      paramTypes: ["string"],
    });
    expect(r.neighbors.find((x: { id: string }) => x.id === "rev")?.verdict).toBe("equivalent");
  });
});

describe("errors come back as content", () => {
  it("bad arguments, unloadable code, a missing index", async () => {
    expect((await run({ code: "", paramTypes: [] })).error).toBe("invalid_args");
    expect((await run({ code: "not code (", paramTypes: [] })).error).toBe("code_not_loadable");
    const noIndex = makeCheckDuplicatesTool({
      loadIndex: () => Promise.reject(new Error("YAKCC_BEHAVIOR_INDEX is not set")),
    });
    const out = JSON.parse(
      (await noIndex.handler({ code: "function f() {}", paramTypes: [] }, undefined as never))[0]
        ?.text ?? "null",
    );
    expect(out.error).toBe("index_unavailable");
  });
});

describe("pinned to the bench that measured it (B12 probes and codec, B15)", () => {
  it("uses the same codec as B12's sandbox", () => {
    const sandbox = readFileSync(join(repo, "bench/B12-need-to-code/harness/sandbox.mjs"), "utf8");
    expect(sandbox.includes(CODEC)).toBe(true);
  });
  it("uses the same probe inputs as B12's cards", async () => {
    const cards = await import(
      pathToFileURL(join(repo, "bench/B12-need-to-code/harness/cards.mjs")).href
    );
    for (const arity of [0, 1, 2, 3, 4]) expect(probeArgs(arity)).toEqual(cards.probeArgs(arity));
  });
});
