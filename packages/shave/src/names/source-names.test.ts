// SPDX-License-Identifier: Apache-2.0
//
// A root's contract carries the source's names for its values (DEC-CONTRACT-SOURCE-NAMES-001),
// keyed by the emitter's names in the graph it is stored with.

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateSpecYak } from "@yakcc/contracts";
import { sourceNamesOf, unpackGraph } from "@yakcc/duc";
import { describe, expect, it } from "vitest";
import { rootImplementations } from "./root-graphs.js";
import { namePackage } from "./root-names.js";

const SOURCE = [
  "export function countVowels(text, limit) {",
  "  let total = 0;",
  "  for (const ch of text) {",
  "    const lower = ch.toLowerCase();",
  "    if (isVowel(lower)) total = total + 1;",
  "  }",
  "  const scaled = total * 2;",
  "  const capped = (q) => (q > limit ? limit : q);",
  "  return capped(scaled) + capped(scaled + 1);",
  "}",
  'export function isVowel(c) { return "aeiou".includes(c); }',
  "",
].join("\n");

function roots() {
  const dir = mkdtempSync(join(tmpdir(), "yakcc-source-names-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "p", version: "1.0.0" }));
  writeFileSync(join(dir, "index.js"), SOURCE);
  const names = namePackage(dir, [join(dir, "index.js")], "p@1.0.0");
  const text = (n: string) =>
    n === "countVowels"
      ? (SOURCE.split("export function isVowel")[0] as string).slice(7)
      : SOURCE.slice(SOURCE.indexOf("function isVowel"));
  return rootImplementations(names.map((n) => ({ name: n, source: text(n.name) })));
}

describe("source names in a root's contract", () => {
  it("names the parameters, declared values and closure values the source names", () => {
    const root = roots().find((r) => r.id.endsWith("#countVowels"));
    const spec = validateSpecYak(
      JSON.parse(new TextDecoder().decode(root?.row.specCanonicalBytes)),
    );
    const names = Object.values(spec.names ?? {});
    for (const n of ["text", "limit", "total", "ch", "scaled", "q"]) expect(names).toContain(n);
    // A function's own name is the graph's already (#1825): not a value's here.
    expect(names).not.toContain("capped");
    // Never a name the source did not give. A variable the source reassigns names each value it
    // takes (#2348 12-24 19:10): `total`'s declaration, its loop carry and `total + 1`.
    expect(names.every((n) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n))).toBe(true);
    const own = Object.entries(spec.names ?? {}).filter(([k]) => /^\$v\d+$/.test(k));
    expect(own.filter(([, n]) => n === "total").length).toBeGreaterThanOrEqual(3);
    for (const n of ["text", "limit", "scaled"])
      expect(own.filter(([, m]) => m === n).length).toBe(1);
    // The keys are the emitter's names in the graph stored: read off it, the map is the same.
    const stored = unpackGraph({
      formatVersion: root?.row.formatVersion as number,
      structure: root?.row.structure as Uint8Array,
      links: root?.row.links ?? [],
      annotations: root?.row.annotations ?? undefined,
    });
    expect(sourceNamesOf(stored)).toEqual(spec.names);
  });

  it("the caller links to the callee's contract with its names", () => {
    const all = roots();
    const callee = all.find((r) => r.id.endsWith("#isVowel"));
    const caller = all.find((r) => r.id.endsWith("#countVowels"));
    const spec = JSON.parse(new TextDecoder().decode(callee?.row.specCanonicalBytes));
    expect(spec.names).toBeDefined();
    expect(caller?.row.links?.map((l) => l.spec)).toContain(callee?.row.specHash);
  });

  it("a contract whose names are not plain identifiers is refused", () => {
    const base = {
      name: "f",
      inputs: [],
      outputs: [],
      preconditions: [],
      postconditions: [],
      invariants: [],
      effects: [],
      level: "L0",
    };
    expect(() => validateSpecYak({ ...base, names: { $v1: "x; evil()" } })).toThrow(/identifier/);
    expect(() => validateSpecYak({ ...base, names: { foo: "x" } })).toThrow(/value name/);
    expect(validateSpecYak({ ...base, names: { $n2_v1: "x" } }).names).toEqual({ $n2_v1: "x" });
  });
});
