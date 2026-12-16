// SPDX-License-Identifier: Apache-2.0
// Admission and the nightly's order, as DEC-COMMONS-BREADTH-001 (#2130) states them.
// Run: node --test scripts/commons-admit.test.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MAX_REFUSED, admits, rootsOf } from "./commons-admit.mjs";
import { cUnitOf, packagesOf, storedOf } from "./commons-shave.mjs";

test("a shave's report gives the roots it named and those with a graph", () => {
  assert.deepEqual(
    rootsOf("  roots: 32 named (14 exported, 30 with a graph) as chalk@6.0.1; 5 of 5 modules"),
    { named: 32, withGraph: 30 },
  );
  assert.equal(rootsOf("refused: 3"), null);
});

test("a package goes in when at most a fifth of its roots have no graph, and not with none named", () => {
  assert.equal(MAX_REFUSED, 0.2);
  assert.equal(admits({ named: 10, withGraph: 8 }), true);
  assert.equal(admits({ named: 10, withGraph: 7 }), false);
  assert.equal(admits({ named: 0, withGraph: 0 }), false);
  assert.equal(admits(null), false);
});

test("the nightly shaves the admitted packages first, then their dependencies, and no dev ones", () => {
  const lock = {
    packages: {
      "": {},
      "node_modules/ansi-regex": { version: "6.1.0" },
      "node_modules/strip-ansi": { version: "7.2.0" },
      "node_modules/typescript": { version: "5.7.2", dev: true },
    },
  };
  assert.deepEqual(packagesOf(lock, ["strip-ansi"]), [
    { path: "node_modules/strip-ansi", version: "7.2.0" },
    { path: "node_modules/ansi-regex", version: "6.1.0" },
  ]);
});

test("the summary reads what a shave stored: roots with a graph, or a C unit's functions", () => {
  assert.equal(
    storedOf("  roots: 18 named (18 exported, 18 with a graph) as commander@15.1.0"),
    "18/18 roots with a graph",
  );
  assert.equal(
    storedOf("  functions: 101 seen, 101 raised, 101 stored, 0 refused; 5 external names"),
    "101/101 functions stored",
  );
  assert.equal(storedOf("error: shave failed"), "none");
});

test("a C library with include directories is shaved through a compile database of its .c files", () => {
  const repo = mkdtempSync(join(tmpdir(), "yakcc-commons-c-test-"));
  mkdirSync(join(repo, "lib", "src"), { recursive: true });
  mkdirSync(join(repo, "lib", "include"), { recursive: true });
  writeFileSync(join(repo, "lib", "src", "b.c"), "");
  writeFileSync(join(repo, "lib", "src", "a.c"), "");
  writeFileSync(join(repo, "lib", "src", "a.h"), "");
  // No include directories: the directory itself.
  assert.equal(cUnitOf({ name: "z", path: "lib/src" }, repo), join(repo, "lib", "src"));
  const work = join(repo, "work");
  const db = cUnitOf({ name: "llhttp", path: "lib/src", include: ["lib/include"] }, repo, work);
  // In a directory named after the library: the package name its shave takes.
  assert.equal(db, join(work, "llhttp", "compile_commands.json"));
  const entries = JSON.parse(readFileSync(db, "utf8"));
  assert.deepEqual(
    entries.map((e) => [e.file, e.directory, e.arguments]),
    ["a.c", "b.c"].map((f) => [
      join(repo, "lib", "src", f),
      join(repo, "lib", "src"),
      ["clang", "-c", `-I${join(repo, "lib", "include")}`, f],
    ]),
  );
});
