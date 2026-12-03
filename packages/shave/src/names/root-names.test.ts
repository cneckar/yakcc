// SPDX-License-Identifier: MIT
// Descriptive root names (#1309, DEC-SHAVE-ROOT-NAMES-001) on a real package of the fixture corpus.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { graphIdentity, liftAtom } from "@yakcc/duc";
import { describe, expect, it } from "vitest";
import { NAMES_VERSION, namePackage, renderName, words } from "./root-names.js";

const here = dirname(fileURLToPath(import.meta.url));
const CSV = join(here, "..", "__fixtures__", "module-graph", "csv-parse-6.2.1");

function sources(root: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(c?m?js|ts)$/.test(e) && !e.endsWith(".d.ts")) out.push(p);
    }
  };
  walk(root);
  return out;
}

describe("root names (#1309)", () => {
  const files = sources(CSV);
  const records = namePackage(CSV, files, "csv-parse-6.2.1");

  it("names every top-level definition, stamped with the rules' version", () => {
    expect(records.length).toBeGreaterThan(5);
    for (const r of records) expect(r.version).toBe(NAMES_VERSION);
    const parse = records.find((r) => r.name === "parse" && r.exported);
    expect(parse).toBeDefined();
    expect(parse?.callees).toContain("Parser");
    expect(parse?.closureSize).toBeGreaterThan(3);
    expect(renderName(parse as never)).toMatch(/^csv-parse › parse\(.*\) \[entry\]/);
  });

  it("is deterministic: two runs, in any file order, give the same records", () => {
    const again = namePackage(CSV, [...files].reverse(), "csv-parse-6.2.1");
    expect(JSON.stringify(again)).toBe(JSON.stringify(records));
  });

  it("an internal definition carries the path from its nearest exported caller", () => {
    const internal = records.find((r) => !r.exported && r.entryPath.length > 1);
    if (internal !== undefined) expect(internal.entryPath.at(-1)).toBe(internal.name);
  });

  it("does not enter a graph's identity: the atom's text is unchanged by naming", () => {
    const src = "export function add(a: number, b: number) { return a + b; }";
    const before = graphIdentity(liftAtom(src));
    namePackage(CSV, files, "csv-parse-6.2.1");
    expect(graphIdentity(liftAtom(src))).toBe(before);
    expect(readFileSync(files[0] as string, "utf8").length).toBeGreaterThan(0);
  });

  it("splits identifiers into words", () => {
    expect(words("parseCSVRecord_fast2")).toEqual(["parse", "csv", "record", "fast2"]);
  });
});
