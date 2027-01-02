import { test } from "node:test";
import assert from "node:assert/strict";
import {
  detectPackageManager as det, mapTemplatePath as map, mergePackageJson as pkg,
  mergeIgnoreFile as ign, planWrites, renderTree, nextSteps,
} from "../src/index.ts";

test("detectPackageManager", () => {
  assert.deepEqual(det("  pnpm/8.6.0 npm/? node/v20.1.0"), { name: "pnpm", version: "8.6.0" });
  assert.deepEqual(det("yarn/ npm/1"), { name: "yarn", version: null });
  assert.deepEqual(det("bun"), { name: "bun", version: null });
  assert.deepEqual(det("Yarn/1.0.0"), { name: "npm", version: null });
  assert.deepEqual(det(undefined), { name: "npm", version: null });
});

test("mapTemplatePath", () => {
  assert.equal(map("_github/workflows/ci.yml.tmpl"), ".github/workflows/ci.yml");
  assert.equal(map("src/__tests__/_env.tmpl"), "src/__tests__/.env");
  assert.equal(map("a.tmpl/_/.tmpl"), "a.tmpl/_/.tmpl");
  assert.equal(map("x.tmpl.tmpl"), "x.tmpl");
  for (const p of ["", "/a", "a\\b", "a//b", "../x", "a/./b", "_./x", "..tmpl"]) {
    assert.throws(() => map(p), Error, p);
  }
});

test("mergePackageJson: merging", () => {
  const base = { name: "a", scripts: { test: "x", lint: "y" } };
  const out = pkg(base, [{ scripts: { lint: null, build: "tsc" }, private: true }]);
  assert.deepEqual(out, { name: "a", scripts: { test: "x", build: "tsc" }, private: true });
  assert.deepEqual(Object.keys(out), ["name", "scripts", "private"]);
  assert.deepEqual(base, { name: "a", scripts: { test: "x", lint: "y" } });
  assert.deepEqual(pkg({ a: "s" }, [{ a: { b: 1, c: null } }]), { a: { b: 1 } });
  assert.deepEqual(pkg({ f: [{ a: 1 }, "x", "x"] }, [{ f: [{ a: 1 }, "y"] }]), { f: [{ a: 1 }, "x", "y"] });
  assert.deepEqual(pkg({ v: "1", w: [1] }, [{ v: "2" }, { v: "3", w: "z" }]), { v: "3", w: "z" });
});

test("mergePackageJson: dependency sections", () => {
  const out = pkg({ devDependencies: { zod: "^3" } }, [
    { dependencies: { zod: "^3", chalk: "^5", B: "1" }, peerDependencies: { zod: "*" } },
  ]);
  assert.deepEqual(out, { dependencies: { B: "1", chalk: "^5", zod: "^3" }, peerDependencies: { zod: "*" } });
  assert.deepEqual(Object.keys(out.dependencies as object), ["B", "chalk", "zod"]);
  assert.deepEqual(
    pkg({ dependencies: {}, devDependencies: { b: "1", a: "1" } }, []),
    { devDependencies: { a: "1", b: "1" } },
  );
});

test("mergeIgnoreFile", () => {
  assert.equal(ign("node_modules\r\ndist\r\n\r\n  \n", ["dist", " .env ", ".env", "  "]), "node_modules\ndist\n.env\n");
  assert.equal(ign("# a\n\n x \nd\nd", ["x", "/d", "d/"]), "# a\n\n x \nd\nd\n/d\nd/\n");
  assert.equal(ign("", []), "");
  assert.equal(ign("", ["# logs", "*.log"]), "# logs\n*.log\n");
});

test("planWrites", () => {
  const files = [{ path: "b", content: "1\n" }, { path: "a", content: "2" }, { path: "constructor", content: "" }];
  assert.deepEqual(planWrites(files, { b: "1\r\n", z: "" }, "abort"), [
    { path: "a", action: "create" },
    { path: "b", action: "unchanged" },
    { path: "constructor", action: "create" },
  ]);
  const one = [{ path: "a", content: "new" }];
  assert.deepEqual(planWrites(one, { a: "old" }, "skip"), [{ path: "a", action: "skip" }]);
  assert.deepEqual(planWrites(one, { a: "old" }, "overwrite"), [{ path: "a", action: "overwrite" }]);
  const two = [{ path: "one.txt", content: "1" }, { path: "two.txt", content: "2" }];
  assert.throws(
    () => planWrites(two, { "one.txt": "", "two.txt": "" }, "abort"),
    (e: unknown) => e instanceof Error && e.message.includes("one.txt") && e.message.includes("two.txt"),
  );
  assert.throws(
    () => planWrites([two[0]!, two[0]!], {}, "overwrite"),
    (e: unknown) => e instanceof Error && e.message.includes("one.txt"),
  );
});

test("renderTree", () => {
  assert.equal(
    renderTree(["package.json", "src/index.ts", "src/lib/a.ts", "README.md", "package.json"]),
    "├── src/\n│   ├── lib/\n│   │   └── a.ts\n│   └── index.ts\n├── README.md\n└── package.json",
  );
  assert.equal(renderTree(["a/b/c"]), "└── a/\n    └── b/\n        └── c");
  assert.equal(renderTree([]), "");
  assert.throws(() => renderTree(["a", "a/b"]), Error);
  assert.throws(() => renderTree(["a/b", "a"]), Error);
});

test("nextSteps", () => {
  assert.deepEqual(
    nextSteps({ projectDir: "my app", packageManager: "npm", installed: false, scripts: { start: "n" } }),
    ["cd 'my app'", "npm install", "npm start"],
  );
  assert.deepEqual(
    nextSteps({ projectDir: ".", packageManager: "bun", installed: true, scripts: { dev: "x", start: "y" } }),
    ["bun run dev"],
  );
  assert.deepEqual(
    nextSteps({ projectDir: "a/b-c_1.0", packageManager: "yarn", installed: false, scripts: {} }),
    ["cd a/b-c_1.0", "yarn"],
  );
  assert.deepEqual(
    nextSteps({ projectDir: "bo's", packageManager: "pnpm", installed: true, scripts: { dev: "x" } }),
    ["cd 'bo'\\''s'", "pnpm dev"],
  );
  assert.deepEqual(
    nextSteps({ projectDir: ".", packageManager: "npm", installed: true, scripts: { dev: "x" } }),
    ["npm run dev"],
  );
});
