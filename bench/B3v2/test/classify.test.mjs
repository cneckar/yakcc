// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { test } from "node:test";
import { Project, ScriptKind } from "ts-morph";
import { addedHelpers, addedLines, excluded, importsOf, packageOf } from "../harness/classify.mjs";

const parse = (text, path = "src/a.ts") =>
  new Project({
    useInMemoryFileSystem: true,
    compilerOptions: { allowJs: true, jsx: 1, noLib: true, noResolve: true },
  }).createSourceFile(path, text, {
    scriptKind: path.endsWith("x") ? ScriptKind.TSX : ScriptKind.TS,
  });

const all = (text) => new Set(text.split("\n").map((_, i) => i + 1));
const thirdParty = (spec) => !spec.startsWith(".") && !spec.startsWith("@/");

test("packageOf names the npm package, or null for a path or an alias", () => {
  assert.equal(packageOf("lodash/merge"), "lodash");
  assert.equal(packageOf("@scope/pkg/sub"), "@scope/pkg");
  assert.equal(packageOf("./x"), null);
  assert.equal(packageOf("@/lib/x"), null);
  assert.equal(packageOf("~/x"), null);
  assert.equal(packageOf("#internal"), null);
  assert.equal(packageOf("node:fs"), "node:fs");
});

test("excluded matches exact names and prefixes ending in *", () => {
  assert.equal(excluded("react"), true);
  assert.equal(excluded("@radix-ui/react-dialog"), true);
  assert.equal(excluded("eslint-plugin-x"), true);
  assert.equal(excluded("date-fns"), false);
  assert.equal(excluded("reactive"), false);
});

test("importsOf finds imports, re-exports, require and import(), with type-only marked", () => {
  const sf = parse(
    'import a from "x";\nimport type { T } from "y";\nimport { type U } from "z";\nexport { b } from "w";\nconst c = require("v");\nconst d = await import("u");\n',
  );
  assert.deepEqual(
    importsOf(sf).map((i) => [i.spec, i.typeOnly]),
    [
      ["x", false],
      ["y", true],
      ["z", true],
      ["w", false],
      ["v", false],
      ["u", false],
    ],
  );
});

test("addedLines reads the new side of -U0 hunks", () => {
  const patch = "@@ -1,0 +2,3 @@\n+a\n+b\n+c\n@@ -9 +12 @@\n-x\n+y\n@@ -20,2 +23,0 @@\n";
  assert.deepEqual([...addedLines(patch)], [2, 3, 4, 12]);
});

const body = (inner) =>
  Array.from({ length: 14 }, (_, i) => `  const v${i} = ${inner(i)};`).join("\n");

test("a 15-line function naming only its own locals, globals and a package is a helper", () => {
  const text = `import { clamp } from "lodash";\nexport function f(x: number) {\n${body((i) => (i === 0 ? "clamp(x, 0, 1) + Math.max(x, 1)" : `v${i - 1} + 1`))}\n  return v13;\n}\n`;
  const { found } = addedHelpers(parse(text), all(text), thirdParty);
  assert.equal(found.length, 1);
  assert.equal(found[0].name, "f");
});

test("naming a project module, a project type, an enclosing local or this rejects it", () => {
  const cases = {
    "project import": `import { g } from "./g";\nexport function f(x: number) {\n${body((i) => (i === 0 ? "g(x)" : `v${i - 1}`))}\n  return v13;\n}\n`,
    "project type": `interface P { a: number }\nexport function f(x: P) {\n${body((i) => (i === 0 ? "x.a" : `v${i - 1}`))}\n  return v13;\n}\n`,
    "enclosing local": `const K = 2;\nexport function f(x: number) {\n${body((i) => (i === 0 ? "x * K" : `v${i - 1}`))}\n  return v13;\n}\n`,
    this: `class C {\n  m(x: number) {\n${body((i) => (i === 0 ? "this.k" : `v${i - 1}`))}\n    return v13;\n  }\n}\n`,
  };
  for (const [what, text] of Object.entries(cases)) {
    const { found, rejected } = addedHelpers(parse(text), all(text), thirdParty);
    assert.equal(found.length, 0, what);
    assert.equal(rejected.length, 1, what);
  }
});

test("a function with an unchanged line, or under 15 non-blank lines, is not counted", () => {
  const text = `export function f(x: number) {\n${body((i) => (i === 0 ? "x" : `v${i - 1}`))}\n  return v13;\n}\n`;
  const added = all(text);
  added.delete(5);
  assert.equal(addedHelpers(parse(text), added, thirdParty).found.length, 0);
  const short = "export function f(x: number) {\n  return x;\n}\n";
  assert.equal(addedHelpers(parse(short), all(short), thirdParty).found.length, 0);
});

test("an arrow that calls itself through its own name is self-contained", () => {
  const text = `export const f = (x: number): number => {\n${body((i) => (i === 0 ? "x > 0 ? f(x - 1) : 0" : `v${i - 1}`))}\n  return v13;\n};\n`;
  assert.equal(addedHelpers(parse(text), all(text), thirdParty).found.length, 1);
});
