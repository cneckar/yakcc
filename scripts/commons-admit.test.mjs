// SPDX-License-Identifier: Apache-2.0
// Admission and the nightly's order, as DEC-COMMONS-BREADTH-001 (#2130) states them.
// Run: node --test scripts/commons-admit.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_REFUSED, admits, rootsOf } from "./commons-admit.mjs";
import { packagesOf } from "./commons-shave.mjs";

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
