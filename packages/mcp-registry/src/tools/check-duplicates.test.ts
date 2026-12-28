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
  MIN_OUTSIDE_MODAL,
  call,
  extraProbeArgs,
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

// #2793 P1 (lane:core, 12-28): number predicates linked as equivalent on too few probes.
const IS_LEAP =
  "function isLeapYear(y) { return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0; }";
const IS_ZERO = "function isZero(n) { return n === 0; }";
const UNBOUNDED = "function unbounded(n) { return n === 0; }";
const ROTL = "function rotl(x, c) { return (x << c) | (x >>> (32 - c)); }";
const BIT_ROTATE =
  "function bitRotateLeft(num, cnt) { return (num << cnt) | (num >>> (32 - cnt)); }";

function entryAt(id: string, source: string, name: string, arity: number): BehaviorEntry {
  const f = loadFunction(source, name);
  return {
    id,
    pkg: "fixture",
    name,
    sourceFile: `fixture/${name}.js`,
    arity,
    text: name,
    probes: probeArgs(arity).map((a) => call(f, a)),
    examples: [],
  };
}
const numbers: BehaviorIndex = {
  version: 1,
  entries: [
    entryAt("zero", IS_ZERO, "isZero", 1),
    entryAt("unbounded", UNBOUNDED, "unbounded", 1),
    entryAt("rotl", BIT_ROTATE, "bitRotateLeft", 2),
  ],
  files: {
    "fixture/isZero.js": { js: `${IS_ZERO}\n;module.__picked = { isZero: isZero };`, deps: {} },
    "fixture/unbounded.js": {
      js: `${UNBOUNDED}\n;module.__picked = { unbounded: unbounded };`,
      deps: {},
    },
    "fixture/bitRotateLeft.js": {
      js: `${BIT_ROTATE}\n;module.__picked = { bitRotateLeft: bitRotateLeft };`,
      deps: {},
    },
  },
};
/** The same index as recorded, without the stored code: only the fingerprints to compare. */
const numbersNoCode: BehaviorIndex = { version: 1, entries: numbers.entries };

describe("agreement on a common answer is not equivalence (#2793 P1)", () => {
  const leap = loadFunction(IS_LEAP, "isLeapYear");
  it("isLeapYear and isZero agree on every recorded probe", () => {
    const probes = probeArgs(1).filter((a) => typeof a[0] === "number");
    const z = loadFunction(IS_ZERO, "isZero");
    for (const a of probes) expect(call(leap, a)).toEqual(call(z, a));
  });
  it("on fingerprints alone they are inconclusive, not equivalent", () => {
    const { neighbors } = findNeighbors(numbersNoCode, leap, { arity: 1, paramTypes: ["number"] });
    for (const id of ["zero", "unbounded"]) {
      const n = neighbors.find((x) => x.id === id);
      expect(n?.verdict).toBe("inconclusive");
    }
  });
  it("with the stored code, the wider pool tells them apart", () => {
    const { neighbors } = findNeighbors(numbers, leap, { arity: 1, paramTypes: ["number"] });
    for (const id of ["zero", "unbounded"]) {
      const n = neighbors.find((x) => x.id === id);
      expect(n?.verdict).toBe("different");
      expect(n?.counterexamples.length).toBeGreaterThan(0);
      expect(n?.ranOnExamples).toBe(false);
    }
  });
  it("a true twin with many outputs stays equivalent, with and without the stored code", () => {
    const f = loadFunction(ROTL, "rotl");
    for (const ix of [numbers, numbersNoCode]) {
      const { neighbors } = findNeighbors(ix, f, { arity: 2, paramTypes: ["number", "number"] });
      expect(neighbors.find((x) => x.id === "rotl")?.verdict).toBe("equivalent");
    }
  });
  it("the verdict needs distinct inputs outside the most common output", () => {
    const base = { comparable: 8, agree: 8, informative: 8, distinct: 2, counterexamples: [] };
    expect(verdict({ ...base, outside: 1 })).toBe("inconclusive");
    expect(verdict({ ...base, outside: 2 })).toBe("equivalent");
    expect(verdict({ ...base, agree: 7, outside: 1 })).toBe("different");
  });
});

describe("loadFunction", () => {
  it("loads TypeScript with export, and picks the named or first function", () => {
    const f = loadFunction("export function twice(n: number): number { return n * 2; }");
    expect(call(f, [3])).toEqual({ ok: true, key: "6", informative: true });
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
  it("uses the same wider pool and verdict rule as B15's check (#2793 P1)", async () => {
    const dedup = await import(
      pathToFileURL(join(repo, "bench/B15-upsert-dedup/harness/dedup.mjs")).href
    );
    for (const arity of [0, 1, 2, 3, 4])
      expect(extraProbeArgs(arity)).toEqual(dedup.extraProbeArgs(arity));
    expect(dedup.MIN_OUTSIDE_MODAL).toBe(MIN_OUTSIDE_MODAL);
  });
});
