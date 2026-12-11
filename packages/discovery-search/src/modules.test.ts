// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  type ModuleEntry,
  bm25Rank,
  buildKey,
  denseRank,
  hostLine,
  moduleSource,
  nameWords,
  namedBy,
  parseModuleIndex,
  searchModules,
  tokenize,
} from "./modules.js";

const entry = (id: string, text: string, closure: string[] = [id]): ModuleEntry => ({
  id,
  pkg: id.split("/")[0] ?? id,
  sourceFile: `${id}.js`,
  name: id,
  text,
  closureTokens: 100,
  closure,
});

const unit = (xs: number[]) => {
  const n = Math.hypot(...xs);
  return Float32Array.from(xs.map((x) => x / n));
};

const index = parseModuleIndex({
  version: 1,
  model: "test-model",
  entries: [
    entry(
      "csv/parse",
      "csv › parse(input, options) parse CSV text into records; quotes delimiter columns",
      ["csv/parse", "csv/tokenize"],
    ),
    entry("semver/satisfies", "semver › satisfies(version, range) check a version against a range"),
    entry("lru/LRUCache", "lru › LRUCache bounded cache evicting least recently used entries ttl"),
  ],
  vectors: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  sources: { "csv/parse": "function parse() {}", "csv/tokenize": "function tokenize() {}" },
});

describe("module discovery (DEC-DISCOVERY-MODULES-001)", () => {
  it("tokenizes identifier wholes and parts, as the registry's lexical channel does", () => {
    expect(tokenize("maxSatisfying parse_iso")).toEqual([
      "maxsatisfying",
      "max",
      "satisfying",
      "parse_iso",
      "parse",
      "iso",
    ]);
    // Letters and digits split too (B21: "RFC 3339" did not reach isRFC3339, 119th of 1837).
    expect(tokenize("isRFC3339")).toEqual(["isrfc3339", "is", "rfc", "3339"]);
  });

  it("BM25 finds the entry that shares rare words with the query", () => {
    expect(
      bm25Rank(
        index.entries.map((e) => e.text),
        "least recently used cache",
      )[0],
    ).toBe(2);
    expect(
      bm25Rank(
        index.entries.map((e) => e.text),
        "nothing matches here",
      ),
    ).toEqual([]);
  });

  it("dense ranking orders by dot product", () => {
    expect(denseRank(unit([0.1, 0.9, 0.2]), index.vectors)).toEqual([1, 2, 0]);
  });

  it("fuses both channels and reports which found each hit", () => {
    const hits = searchModules(index, unit([0.9, 0.1, 0.1]), "parse CSV records with quotes", {
      k: 2,
    });
    expect(hits[0]?.entry.id).toBe("csv/parse");
    expect(hits[0]?.channels).toEqual(["dense", "lexical"]);
    expect(hits).toHaveLength(2);
  });

  it("a lexical-only hit can outrank a weak dense one", () => {
    // The vector points at semver, but the words point at the cache.
    const hits = searchModules(index, unit([0.2, 0.9, 0.3]), "bounded cache with ttl eviction", {
      k: 3,
    });
    expect(hits.map((h) => h.entry.id).slice(0, 2)).toContain("lru/LRUCache");
  });

  it("returns a module's closure sources, root first, and null for an unknown id", () => {
    expect(moduleSource(index, "csv/parse")?.map((s) => s.id)).toEqual([
      "csv/parse",
      "csv/tokenize",
    ]);
    expect(moduleSource(index, "nope")).toBeNull();
  });

  it("rejects malformed indexes", () => {
    expect(() => parseModuleIndex({ model: "m", entries: [entry("a", "a")], vectors: [] })).toThrow(
      TypeError,
    );
    expect(() => parseModuleIndex({})).toThrow(TypeError);
  });
});

describe("builds of one definition fold into one hit (#1806)", () => {
  const build = (dir: string, host: string): ModuleEntry => ({
    id: `uuid@11.1.1/dist/${dir}/md5.js#md5`,
    pkg: "uuid@11.1.1",
    sourceFile: `dist/${dir}/md5.js`,
    name: "md5",
    text: `uuid@11.1.1 › md5(bytes) [entry]\n${host}\nabout: md5 digest hash bytes`,
    closureTokens: 100,
    closure: [`uuid@11.1.1/dist/${dir}/md5.js#md5`],
  });
  const idx = parseModuleIndex({
    version: 1,
    model: "test-model",
    entries: [
      build("cjs", "uses node:buffer, node:crypto"),
      build("esm", "uses node:buffer, node:crypto"),
      build("cjs-browser", "no host APIs"),
      entry("sha/sha1", "sha › sha1(bytes) sha1 digest hash bytes"),
    ],
    vectors: [
      [1, 0],
      [1, 0],
      [0.9, 0.1],
      [0.5, 0.5],
    ],
    sources: {},
  });

  it("returns one md5 with its other builds, so a different module takes the next place", () => {
    const hits = searchModules(idx, unit([1, 0]), "md5 digest", { k: 2 });
    expect(hits.map((h) => h.entry.name)).toEqual(["md5", "sha/sha1"]);
    // The build with no host APIs is shown first (#1811); the Node builds are its other builds.
    expect(hits[0]?.entry.sourceFile).toBe("dist/cjs-browser/md5.js");
    expect(hits[0]?.otherBuilds.map((e) => e.sourceFile)).toEqual([
      "dist/cjs/md5.js",
      "dist/esm/md5.js",
    ]);
    expect(hits[1]?.otherBuilds).toEqual([]);
  });

  it("folds definitions linked equivalent into the best-ranked, smallest first (#1342 ask 4)", () => {
    const e = (id: string, text: string, tokens: number, eq: string[] = []): ModuleEntry => ({
      ...entry(id, text),
      closureTokens: tokens,
      ...(eq.length > 0 ? { equivalentTo: eq } : {}),
    });
    const linked = parseModuleIndex({
      version: 1,
      model: "test-model",
      entries: [
        e("a/pad", "a › padStart(s, n) pad a string on the left", 300, ["b/pad", "c/pad"]),
        e("b/pad", "b › leftPad(s, n) pad a string on the left", 200, ["a/pad"]),
        e("c/pad", "c › lpad(s, n) pad a string left", 50, ["a/pad"]),
        e("d/trim", "d › trim(s) trim a string", 10),
      ],
      vectors: [
        [1, 0],
        [0.95, 0.05],
        [0.9, 0.1],
        [0.5, 0.5],
      ],
      sources: {},
    });
    const hits = searchModules(linked, unit([1, 0]), "pad a string", { k: 2 });
    // One place for padding; the next goes to a different behavior.
    expect(hits.map((h) => h.entry.id)).toEqual(["a/pad", "d/trim"]);
    expect(hits[0]?.equivalents?.map((x) => x.id)).toEqual(["c/pad", "b/pad"]);
    expect(hits[1]?.equivalents).toBeUndefined();
  });

  it("ranks equivalents by measured speed against the hit, then the untimed by size (#1342 ask 4)", () => {
    const e = (id: string, text: string, tokens: number, extra: Partial<ModuleEntry> = {}) => ({
      ...entry(id, text),
      closureTokens: tokens,
      ...extra,
    });
    const linked = parseModuleIndex({
      version: 1,
      model: "test-model",
      entries: [
        e("a/pad", "a › padStart(s, n) pad a string on the left", 300, {
          equivalentTo: ["b/pad", "c/pad", "d/pad"],
          // a takes 4× b's time: measured from a's side.
          speedVs: { "b/pad": 4 },
        }),
        e("b/pad", "b › leftPad(s, n) pad a string on the left", 200, { equivalentTo: ["a/pad"] }),
        e("c/pad", "c › lpad(s, n) pad a string left", 50, { equivalentTo: ["a/pad"] }),
        // d takes half a's time: measured from d's side.
        e("d/pad", "d › padLeft(s, n) pad left", 80, {
          equivalentTo: ["a/pad"],
          speedVs: { "a/pad": 0.5 },
        }),
      ],
      vectors: [
        [1, 0],
        [0.95, 0.05],
        [0.9, 0.1],
        [0.85, 0.15],
      ],
      sources: {},
    });
    const [hit] = searchModules(linked, unit([1, 0]), "pad a string", { k: 2 });
    expect(hit?.entry.id).toBe("a/pad");
    // b (0.25 of a's time), then d (0.5), then c, untimed despite being smallest.
    expect(hit?.equivalents?.map((x) => x.id)).toEqual(["b/pad", "d/pad", "c/pad"]);
    expect(hit?.equivalentSpeed).toEqual({ "b/pad": 0.25, "d/pad": 0.5 });
  });

  it("reads an entry's host-API line", () => {
    expect(hostLine(build("cjs", "uses node:buffer, node:crypto"))).toBe(
      "uses node:buffer, node:crypto",
    );
    expect(hostLine(build("cjs-browser", "no host APIs"))).toBe("no host APIs");
    expect(hostLine(entry("a/b", "a › b()"))).toBeNull();
    expect(hostLine(build("cjs-browser", "no host APIs; throws"))).toBe("no host APIs");
    expect(hostLine(build("cjs", "uses node:crypto; throws"))).toBe("uses node:crypto");
    expect(buildKey(build("cjs", ""))).toBe(buildKey(build("esm-browser", "")));
  });

  it("folds builds that differ only by extension (#1811)", () => {
    const at = (sourceFile: string): ModuleEntry => ({ ...build("cjs", ""), sourceFile });
    const key = buildKey(at("v4/core/errors.js"));
    expect(buildKey(at("v4/core/errors.cjs"))).toBe(key);
    expect(buildKey(at("src/v4/core/errors.ts"))).toBe(key);
    expect(buildKey(at("v4/core/errors.d.mts"))).toBe(key);
    expect(buildKey(at("v4/core/util.js"))).not.toBe(key);
  });
});

describe("names the query says (#1885)", () => {
  it("a definition whose every name word, of three letters or more, the query has", () => {
    expect(nameWords("compareLoose")).toEqual(["compare", "loose"]);
    expect(nameWords("compare")).toEqual(["compare"]);
    const entries = ["neq", "compareLoose", "compare", "SemVer", "parseVersions", "eq"].map(
      (name) => ({ name }),
    );
    // neq and eq are too short to say; compareLoose's "loose" is not said.
    expect(namedBy(entries, "Compare two semantic version strings")).toEqual([2]);
    // More name words first; a plural says its singular.
    expect(namedBy(entries, "parse the versions and compare them")).toEqual([4, 2]);
    expect(namedBy(entries, "")).toEqual([]);
  });
});
