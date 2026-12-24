// SPDX-License-Identifier: Apache-2.0
//
// catalog-names.mjs (#2348): a definition in a package's build is given the root catalog's name
// for it only where that is certain: by the build file's source map, or with no map, by one root
// of its name in a file of the same path less build directories and extension. Else none.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { catalogName, catalogOf } from "./catalog-names.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const ts = createRequire(join(here, "..", "..", "packages", "cli", "package.json"))("typescript");

/** A package directory with the given files. */
function pkg(files) {
  const root = mkdtempSync(join(tmpdir(), "catalog-names-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/** One VLQ field. */
function vlq(n) {
  let v = n < 0 ? (-n << 1) | 1 : n << 1;
  let out = "";
  do {
    let digit = v & 31;
    v >>>= 5;
    if (v > 0) digit |= 32;
    out += B64[digit];
  } while (v > 0);
  return out;
}

test("a bundle's definitions are named by the source file its map puts each in", () => {
  // Two functions on two generated lines, mapped to two source files.
  const js = "function alpha() { return 1; }\nfunction beta() { return 2; }\n";
  const mappings = `${vlq(0)}${vlq(0)}${vlq(0)}${vlq(0)};${vlq(0)}${vlq(1)}${vlq(0)}${vlq(0)}`;
  const root = pkg({
    "dist/bundle.js": `${js}//# sourceMappingURL=bundle.js.map\n`,
    "dist/bundle.js.map": JSON.stringify({
      version: 3,
      sources: ["../src/a.ts", "../src/b.ts"],
      mappings,
    }),
  });
  const catalog = catalogOf([
    { id: "src/a.ts#alpha", name: "alpha" },
    { id: "src/b.ts#beta", name: "beta" },
    // The same name in another file: the map, not the name, decides.
    { id: "src/c.ts#beta", name: "beta" },
  ]);
  const at = (name) => catalogName({ ts, catalog, pkgRoot: root, file: "dist/bundle.js", name });
  assert.equal(at("alpha"), "src/a.ts#alpha");
  assert.equal(at("beta"), "src/b.ts#beta");
  // A helper of the build the catalog has no root for.
  assert.equal(at("__assign"), undefined);
});

test("a map that puts a definition where the catalog has no root of its name names none", () => {
  const root = pkg({
    "dist/x.js": "function alpha() {}\n//# sourceMappingURL=x.js.map\n",
    "dist/x.js.map": JSON.stringify({
      version: 3,
      sources: ["../src/other.ts"],
      mappings: `${vlq(0)}${vlq(0)}${vlq(0)}${vlq(0)}`,
    }),
  });
  const catalog = catalogOf([{ id: "src/a.ts#alpha", name: "alpha" }]);
  assert.equal(
    catalogName({ ts, catalog, pkgRoot: root, file: "dist/x.js", name: "alpha" }),
    undefined,
  );
});

test("with no map, one root of the name in a file of the same path names it, else none", () => {
  const root = pkg({ "dist/lib/specificity.js": "function lessThan() {}\n" });
  const one = catalogOf([
    { id: "src/lib/specificity.ts#lessThan", name: "lessThan" },
    { id: "src/lib/other.ts#lessThan", name: "lessThan" },
  ]);
  assert.equal(
    catalogName({
      ts,
      catalog: one,
      pkgRoot: root,
      file: "dist/lib/specificity.js",
      name: "lessThan",
    }),
    "src/lib/specificity.ts#lessThan",
  );
  // Two of the same path (a `.ts` and a `.mts` source): not certain, so none.
  const two = catalogOf([
    { id: "src/lib/specificity.ts#lessThan", name: "lessThan" },
    { id: "lib/specificity.mts#lessThan", name: "lessThan" },
  ]);
  assert.equal(
    catalogName({
      ts,
      catalog: two,
      pkgRoot: root,
      file: "dist/lib/specificity.js",
      name: "lessThan",
    }),
    undefined,
  );
  // A root of the name only in another file: none.
  const other = catalogOf([{ id: "src/lib/other.ts#lessThan", name: "lessThan" }]);
  assert.equal(
    catalogName({
      ts,
      catalog: other,
      pkgRoot: root,
      file: "dist/lib/specificity.js",
      name: "lessThan",
    }),
    undefined,
  );
});
