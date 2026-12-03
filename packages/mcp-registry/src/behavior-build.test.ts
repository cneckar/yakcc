/**
 * Tests for the shave-time behavior build (DEC-MCP-BEHAVIOR-BUILD-001, #1658): fingerprints from a
 * package's own sources, in-package requires, what is left out, and that a merged index from the
 * registry finds the stored function as check_duplicates does.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildPackageBehavior, mergeBehavior } from "./behavior-build.js";
import { findNeighbors, loadFunction } from "./behavior.js";

const root = mkdtempSync(join(tmpdir(), "yakcc-behavior-build-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function pkg(name: string, files: Record<string, string>): string {
  const dir = join(root, name);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

const strs = pkg("strs", {
  "src/util.ts": "export const SEP = '';\n",
  "src/rev.ts": [
    "import { SEP } from './util.js';",
    "/** Reverse a string. */",
    "export function reverse(s: string): string { return String(s).split(SEP).reverse().join(SEP); }",
    "export class Box { constructor(public v: number) {} }",
  ].join("\n"),
  "src/ext.ts": "import _ from 'lodash';\nexport function up(s: string) { return _.toUpper(s); }\n",
});

describe("buildPackageBehavior", () => {
  const built = buildPackageBehavior(strs, "strs", [
    { file: "src/rev.ts", name: "reverse", text: "reverse a string" },
    { file: "src/rev.ts", name: "Box" },
    { file: "src/ext.ts", name: "up" },
    { file: "src/missing.ts", name: "gone" },
  ]);

  it("fingerprints a function whose file requires a sibling, with the sibling stored", () => {
    expect(built.entries.map((e) => e.id)).toEqual(["src/rev.ts#reverse"]);
    const e = built.entries[0];
    expect(e?.sourceFile).toBe("strs/src/rev.ts");
    expect(e?.arity).toBe(1);
    expect(e?.probes.some((r) => r.ok && r.informative)).toBe(true);
    expect(Object.keys(built.files).sort()).toEqual(["strs/src/rev.ts", "strs/src/util.ts"]);
    expect(built.files["strs/src/rev.ts"]?.deps).toEqual({ "./util.js": "strs/src/util.ts" });
  });

  it("leaves out classes, files with outside requires and missing files, saying why", () => {
    expect(built.skipped).toEqual([
      { id: "src/rev.ts#Box", reason: "class" },
      { id: "src/ext.ts#up", reason: "not a loadable function" },
      { id: "src/missing.ts#gone", reason: "no source" },
    ]);
  });

  it("merged from stored fragments, finds the stored function as equivalent to new code", () => {
    const index = mergeBehavior([
      { entries: JSON.stringify(built.entries), files: JSON.stringify(built.files) },
    ]);
    const f = loadFunction("function rev(t: string): string { return [...t].reverse().join(''); }");
    const { neighbors } = findNeighbors(index, f, {
      arity: 1,
      paramTypes: ["string"],
      exampleArgs: [["abc"], ["hello"]],
    });
    expect(neighbors[0]).toMatchObject({
      id: "src/rev.ts#reverse",
      verdict: "equivalent",
      ranOnExamples: true,
    });
  });
});
