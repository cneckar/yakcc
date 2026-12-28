// SPDX-License-Identifier: Apache-2.0
// A `reuse` answer's evidence, rendered on real pinned roots (#2347, the steward 06:45 UTC 12-28):
// the render tests written for the feature all carried a description, while 57 of 58 answers in
// #2762's first pairing quoted the card's call list as "what it says of itself". These run the
// whole lookup on three roots as the starter pack ships them: one with a description (luhnCheck),
// two without (coerce, toposort), and one that returns an object (coerce's SemVer).
import { readFileSync } from "node:fs";
import { parseModuleIndex } from "@yakcc/discovery-search";
import { describe, expect, it } from "vitest";
import { loadFunction } from "../behavior.js";
import type { HttpClient } from "../http-client.js";
import { makeLookupTool } from "./lookup.js";
import type { ModuleToolDeps } from "./modules.js";

interface PinnedRoot {
  readonly id: string;
  readonly pkg: string;
  readonly sourceFile: string;
  readonly name: string;
  readonly text: string;
  readonly source: string;
}
const { roots } = JSON.parse(
  readFileSync(new URL("../../test/fixtures/pinned-roots.json", import.meta.url), "utf8"),
) as { roots: PinnedRoot[] };
const root = (name: string): PinnedRoot => {
  const r = roots.find((x) => x.name === name);
  if (r === undefined) throw new Error(`no pinned root ${name}`);
  return r;
};

/** An index holding the one root, so the lookup's answer is about it alone. */
const depsFor = (r: PinnedRoot): ModuleToolDeps => {
  const index = parseModuleIndex({
    version: 1,
    model: "test-model",
    entries: [
      {
        id: r.id,
        pkg: r.pkg,
        sourceFile: r.sourceFile,
        name: r.name,
        text: r.text,
        closureTokens: 1000,
        closure: [r.id],
      },
    ],
    vectors: [[1, 0]],
    sources: { [r.id]: r.source },
  });
  return {
    loadIndex: async () => index,
    embed: async () => ({ vector: Float32Array.from([1, 0]), model: "test-model" }),
    // As the server runs a pinned root: loaded whole, the way a fetch writes it (semver's bundle
    // reads `process`, which the closure path refuses).
    loadRunnable: async () => loadFunction(r.source, r.name),
  };
};
const http = {} as HttpClient;
const unhurried = { YAKCC_LOOKUP_BUDGET_MS: "120000" };
const lookup = async (r: PinnedRoot, need: string, examples: unknown[]): Promise<string> => {
  const tool = makeLookupTool(depsFor(r), unhurried);
  const text = ((await tool.handler({ need, examples, k: 1 }, http))[0] as { text: string }).text;
  // The decision's lines, not the candidate list under them (which shows each card as it is).
  return text.split("\n1. ")[0] as string;
};
const semver = (major: number, minor: number, patch: number) => {
  const version = `${major}.${minor}.${patch}`;
  return {
    options: {},
    loose: false,
    includePrerelease: false,
    raw: version,
    major,
    minor,
    patch,
    prerelease: [],
    build: [],
    version,
  };
};

describe("a reuse answer's evidence on real pinned roots (#2347)", () => {
  it("quotes a description as what the module says of itself (validator's luhnCheck)", async () => {
    const r = root("luhnCheck");
    const text = await lookup(r, "check a card number's Luhn digit", [
      { args: ["79927398713"], returns: true },
      { args: ["79927398710"], returns: false },
    ]);
    expect(text).toMatch(
      new RegExp(
        `^Decision — reuse ${r.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: it says of itself: Luhn \\(mod 10\\) validation function`,
      ),
    );
    expect(text).toMatch(/\nFetch it only if what it says of itself and those outputs are /);
  }, 180_000);

  it("says nothing of itself for a card with no description (toposort)", async () => {
    const r = root("toposort");
    const text = await lookup(r, "order nodes so each comes before the nodes it points to", [
      {
        args: [
          ["a", "b", "c"],
          [
            ["a", "b"],
            ["b", "c"],
          ],
        ],
        returns: ["a", "b", "c"],
      },
      {
        args: [["x", "y"], [["y", "x"]]],
        returns: ["y", "x"],
      },
    ]);
    expect(text.split("\n")[0]).toMatch(/^Decision — reuse toposort@2\.0\.2\/index\.js#toposort: /);
    expect(text).not.toMatch(/says of itself|calls makeNodesHash/);
    expect(text).toMatch(/\nFetch it only if those outputs are what your need says: /);
  }, 180_000);

  it("shows an object it returns by its class name and start, not as too large (semver's coerce)", async () => {
    const r = root("coerce");
    const text = await lookup(r, "read a version number out of any text", [
      { args: ["v1.2"], returns: semver(1, 2, 0) },
      { args: ["release 3"], returns: semver(3, 0, 0) },
      { args: ["none"], returns: null },
    ]);
    expect(text.split("\n")[0]).toMatch(
      /^Decision — reuse semver@7\.8\.0\/functions\/coerce\.js#coerce: /,
    );
    expect(text).not.toMatch(/says of itself|calls SemVer/);
    expect(text).not.toMatch(/too large to show/);
    expect(text).toMatch(/→ SemVer \{"build":\[\],/);
    expect(text).toMatch(/"version":"\d+\.\d+\.\d+"/);
  }, 180_000);
});
