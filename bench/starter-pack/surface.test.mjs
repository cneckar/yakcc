// The surface stage on an overloaded declaration (the steward's ruling of 20:40 UTC 12-23 on
// #1667): the body checks against the overloads' union, as TypeScript checks an overloaded
// function's body against its implementation signature, not against each overload.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkAgainstDeclaration, importOf, surfaceSource } from "./surface.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = join(here, "fixtures", "surface", "overloaded");

const check = (body, overloads = "") => {
  const work = mkdtempSync(join(tmpdir(), "surface-"));
  const surface = surfaceSource({
    pkgRoot,
    pkgName: "overloaded",
    version: "1.0.0",
    file: join(pkgRoot, "index.js"),
    name: "convert",
    contractTyped: false,
    work,
  });
  assert.equal(surface.signature?.overloads?.length, 2, JSON.stringify(surface));
  return checkAgainstDeclaration(
    `${overloads}export function convert(x: string | Uint8Array): string | Uint8Array {\n${body}\n}\n`,
    "convert",
    surface.signature,
    join(work, "check.ts"),
  );
};

test("a body returning the overloads' union checks, as TypeScript checks the implementation", () => {
  const r = check(
    '  if (typeof x === "string") return x.toUpperCase();\n  return Uint8Array.from(x).reverse();',
  );
  assert.equal(r.error, undefined, r.error);
});

test("a body returning what no overload returns is refused", () => {
  const r = check("  return 1;");
  assert.match(r.error ?? "", /the union of its 2 overloads/);
});

test("a body written after its overload signatures is the one checked (react-native-uuid's v6ToV1)", () => {
  const r = check(
    '  if (typeof x === "string") return x.toUpperCase();\n  return Uint8Array.from(x).reverse();',
    "export function convert(x: string): string;\nexport function convert(x: Uint8Array): Uint8Array;\n",
  );
  assert.equal(r.error, undefined, r.error);
});

test("an import in a declaration's comment is not an import; an import statement is (fnv1a's Options)", () => {
  const commented =
    "type Options = {\n  /**\n  @example\n  ```\n  import fnv1a from '@sindresorhus/fnv1a';\n  ```\n  */\n  readonly size?: 32;\n};\nexport function f() { return 1; }\n";
  assert.equal(importOf(commented), undefined);
  assert.equal(importOf(`import x from "y";\n${commented}`), 'import x from "y";');
  assert.equal(importOf('import fs = require("fs");\n'), 'import fs = require("fs");');
});
