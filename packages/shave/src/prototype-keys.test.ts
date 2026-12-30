// SPDX-License-Identifier: Apache-2.0
// Names from the source looked up on a plain object (#1667, the steward 12-30 01:25): a name such as
// `toString` or `constructor` found `Object.prototype`'s member where the table has no such key.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { moduleImplementations } from "./names/root-graphs.js";
import { isImportBinding } from "./persist/reference-resolver.js";
import { type FillCandidate, fill } from "./retrieval/fill.js";

describe("a source name that is an Object.prototype member is not a table's key (#1667)", () => {
  it("an import of `toString` through `export *` is kept in the importer's record", () => {
    // m.js exports names of its own and `export *` of u.js; u.js exports `toString`. The import
    // was read as m's own export `toString`, the prototype's method, and dropped from the record.
    for (const name of ["toString", "valueOf", "constructor", "toStr"]) {
      const files: Record<string, string> = {
        "a.mjs": `import { ${name}, foo } from "./m.mjs";\nexport function useIt(x) { return ${name}(x) + foo(x); }\n`,
        "m.mjs": 'export function foo(x) { return x; }\nexport * from "./u.mjs";\n',
        "u.mjs": `export function ${name}(x) { return "s" + x; }\n`,
      };
      const dir = mkdtempSync(join(tmpdir(), "yakcc-prototype-keys-"));
      for (const [f, s] of Object.entries(files)) writeFileSync(join(dir, f), s);
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "p", type: "module" }));
      const sources = Object.entries(files).map(([file, source]) => ({
        file,
        path: join(dir, file),
        source,
      }));
      const a = moduleImplementations("p@1.0.0", sources, dir).find((m) => m.file === "a.mjs");
      const record = JSON.parse((a?.record as { record: string }).record) as {
        imports: { local: string }[];
      };
      expect(record.imports.map((i) => i.local)).toEqual([name, "foo"]);
    }
  });

  it("`var a = toString(require(..))` is not an interop helper's call", () => {
    for (const helper of ["toString", "constructor", "valueOf", "hasOwnProperty"])
      expect(isImportBinding(`var a = ${helper}(require("x"));`)).toBe(false);
    expect(isImportBinding('var a = __importDefault(require("x"));')).toBe(true);
  });

  it("a package named `constructor` is capped at its share like any other", () => {
    const c = (id: string, sourcePkg: string): FillCandidate => ({
      id,
      sourcePkg,
      score: 1,
      text: "x".repeat(40),
      citation: { pkg: sourcePkg } as unknown as FillCandidate["citation"],
    });
    for (const pkg of ["constructor", "toString", "__proto__", "a"]) {
      const r = fill([c("1", pkg), c("2", pkg), c("3", pkg), c("4", "other")], {
        tokenBudget: 30,
        maxPackageShare: 0.34,
      });
      expect(r.selected.map((x) => x.id)).toEqual(["1", "2", "4"]);
      expect(r.byPackage[pkg]).toBe(20);
      expect(Object.hasOwn(r.byPackage, pkg)).toBe(true);
    }
  });
});
