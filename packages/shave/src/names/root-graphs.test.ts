// SPDX-License-Identifier: MIT
// A root's own graph (#1657, DEC-SHAVE-ROOT-GRAPHS-001): a named definition lifted whole, under its
// own contract, its calls to the package's other named definitions linked to their contracts.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { graphRoot } from "@yakcc/duc";
import { describe, expect, it } from "vitest";
import { rootImplementations } from "./root-graphs.js";
import { namePackage } from "./root-names.js";

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(here, "..", "__fixtures__", "module-graph");

function named(pkg: string) {
  const root = join(FIXTURES, pkg);
  const files: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(c?m?js|ts)$/.test(e) && !e.endsWith(".d.ts")) files.push(p);
    }
  };
  walk(root);
  return namePackage(root, files, pkg).map((name) => ({
    name,
    source: readFileSync(join(root, name.file), "utf8").slice(name.offset, name.end),
  }));
}

describe("root graphs (#1657)", () => {
  it("lifts named definitions whole, each under its own contract, calls linked to callees' contracts", () => {
    const defs = named("csv-parse-6.2.1");
    const impls = rootImplementations(defs);
    if (process.env.YAKCC_ROOT_GRAPHS_REPORT === "1")
      console.log(
        `${defs.length} named, ${impls.length} lifted whole:`,
        impls.map((i) => `${i.id} links=${i.row.links.map((l) => l.symbol).join(",")}`),
      );
    // On csv-parse every named definition lifts whole (12 of 12), and calls across files link.
    expect(impls.length).toBe(defs.length);
    const parse = impls.find((i) => i.id === "lib/index.js#parse");
    expect(parse?.row.links.map((l) => l.symbol).sort()).toEqual([
      "CsvError",
      "Parser",
      "is_object",
    ]);
    const parser = impls.find((i) => i.id === "lib/index.js#Parser");
    expect(parse?.row.links.find((l) => l.symbol === "Parser")?.spec).toBe(parser?.row.specHash);
    const ids = new Set(impls.map((i) => i.id));
    for (const i of impls) {
      expect(graphRoot(i.row.graphIdentity, i.row.links, i.row.formatVersion)).toBe(
        i.row.graphRoot,
      );
      expect(i.row.specCanonicalBytes?.length ?? 0).toBeGreaterThan(0);
      // Every link targets the contract of another lifted-or-named definition, never its own.
      for (const l of i.row.links) expect(l.spec).not.toBe(i.row.specHash);
    }
    expect(ids.size).toBe(impls.length);
  }, 300_000);

  it("is deterministic", () => {
    const defs = named("csv-parse-6.2.1");
    const a = rootImplementations(defs).map((i) => [i.id, i.row.graphRoot, i.row.specHash]);
    const b = rootImplementations(defs).map((i) => [i.id, i.row.graphRoot, i.row.specHash]);
    expect(b).toEqual(a);
  }, 300_000);
});
