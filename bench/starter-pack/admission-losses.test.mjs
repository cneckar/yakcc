// SPDX-License-Identifier: Apache-2.0
// admission-losses.mjs: a pinned root is lost when emit-check does not admit it, and when it admits
// it from a graph other than its lock's (the steward, #1667 12-30 09:27).
import assert from "node:assert/strict";
import { test } from "node:test";
import { admissionLosses, lockedGraph } from "./admission-losses.mjs";
import { typesOfPackages } from "./pinned-tarball.mjs";

const entry = (root, graphRoot, pkg = "is-uuid@1.0.2") => ({
  root,
  package: pkg,
  lock: { sha256: "0".repeat(64), roots: [{ root, graphRoot }] },
});
const v4 = "is-uuid/lib/is-uuid.js#v4";

test("a root admitted from its lock's graph is not lost", () => {
  const pinned = [entry(v4, "ab02")];
  assert.deepEqual(
    admissionLosses(pinned, new Map([[v4, entry(v4, "ab02")]]), new Map(), new Set()),
    [],
  );
});

test("a root admitted from another graph is lost at stage lock, naming both graphs", () => {
  // is-uuid's v4 shaved without @types/is-uuid: `v4(str: unknown): unknown`, graph 8004…, where
  // the recipe's shave (with it) gives `v4(str: string): boolean`, graph ab02….
  const lost = admissionLosses(
    [entry(v4, "ab02")],
    new Map([[v4, entry(v4, "8004")]]),
    new Map(),
    new Set(["is-uuid@1.0.2"]),
  );
  assert.equal(lost.length, 1);
  assert.equal(lost[0].stage, "lock");
  assert.match(lost[0].why, /graph 8004, but its lock is ab02/);
});

test("a root not admitted keeps emit-check's stage and reason, or is not reached", () => {
  const nil = "is-uuid/lib/is-uuid.js#nil";
  const lost = admissionLosses(
    [entry(v4, "ab02"), entry(nil, "cd03")],
    new Map(),
    new Map([[v4, { root: v4, stage: "differential", why: "differs on 1 of 200" }]]),
    new Set(["is-uuid@1.0.2"]),
  );
  assert.deepEqual(
    lost.map((l) => l.stage),
    ["differential", "not reached"],
  );
});

test("lockedGraph reads the lock entry of the root itself", () => {
  const e = entry(v4, "ab02");
  e.lock.roots.unshift({ root: "is-uuid/lib/is-uuid.js#v1", graphRoot: "ffff" });
  assert.equal(lockedGraph(e), "ab02");
});

test("typesOfPackages: one @types tarball a package, or an error", () => {
  const t = { name: "@types/is-uuid", version: "1.0.2", integrity: "sha512-x" };
  const typed = (root, types) => ({ root, package: "is-uuid@1.0.2", surface: { types } });
  assert.deepEqual(
    [
      ...typesOfPackages([
        typed(v4, t),
        typed("is-uuid/lib/is-uuid.js#v1", t),
        { root: "x", package: "y@1" },
      ]),
    ],
    [["is-uuid@1.0.2", t]],
  );
  assert.throws(
    () =>
      typesOfPackages([
        typed(v4, t),
        typed("is-uuid/lib/is-uuid.js#v1", { ...t, version: "1.0.1" }),
      ]),
    /two @types tarballs/,
  );
});
