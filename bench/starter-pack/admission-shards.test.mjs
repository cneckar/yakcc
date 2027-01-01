// SPDX-License-Identifier: Apache-2.0
/**
 * Tests for admission-shards.mjs: the nightly admission job's split by time (#1667, steward 01-01
 * 04:25). Run: node --test bench/starter-pack/admission-shards.test.mjs
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { UNMEASURED_SECONDS, admissionTimes, shardPackages } from "./admission-shards.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const pinned = [
  ...new Set(
    JSON.parse(readFileSync(join(HERE, "admitted.json"), "utf8")).roots.map((r) => r.package),
  ),
];

test("every package is in exactly one shard, in admitted.json's order", () => {
  const times = admissionTimes();
  const seen = [];
  for (let k = 1; k <= 4; k++) {
    const { packages } = shardPackages(pinned, times, k, 4);
    assert.deepEqual(
      packages,
      pinned.filter((p) => packages.includes(p)),
    );
    seen.push(...packages);
  }
  assert.deepEqual([...seen].sort(), [...pinned].sort());
});

test("the pinned pack's four shards are within the longest package of each other", () => {
  const times = admissionTimes();
  const { load } = shardPackages(pinned, times, 1, 4);
  const longest = Math.max(...pinned.map((p) => times[p] ?? UNMEASURED_SECONDS));
  assert.ok(Math.max(...load) - Math.min(...load) <= longest, JSON.stringify(load));
  // The bar set before the split (#1667 01-01): each shard's packages under 40 minutes.
  for (const s of load) assert.ok(s < 40 * 60, JSON.stringify(load));
});

test("the longest first, each to the least-loaded shard; ties to the lowest shard, then by name", () => {
  const times = { a: 10, b: 7, c: 5, d: 3, e: 3 };
  const at = (k) => shardPackages(Object.keys(times), times, k, 2).packages;
  // a→1 (10); b→2 (7); c→2 (12); d→1 (13); e→2 (15).
  assert.deepEqual(at(1), ["a", "d"]);
  assert.deepEqual(at(2), ["b", "c", "e"]);
  assert.deepEqual(shardPackages(Object.keys(times), times, 1, 2).load, [13, 15]);
});

test("a package with no measured time counts as UNMEASURED_SECONDS", () => {
  const { load } = shardPackages(["new@1.0.0", "a"], { a: 5 }, 1, 2);
  assert.deepEqual(load, [UNMEASURED_SECONDS, 5]);
});

test("every measured package is in admitted.json", () => {
  for (const p of Object.keys(admissionTimes())) assert.ok(pinned.includes(p), p);
});
