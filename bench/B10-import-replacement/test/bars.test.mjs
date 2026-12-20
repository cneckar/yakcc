// SPDX-License-Identifier: Apache-2.0
//
// bench/B10-import-replacement/test/bars.test.mjs
//
// B10's three bars (DEC-BENCH-B10-V2-001). The decision states their outcome on the run of
// 2026-12-14 (results-linux-2026-12-14-one-scope.json): Never worse 14 of 15, Tight 15 of 15,
// Reduction 5 of 9. These are that run's counts.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NEVER_WORSE, REDUCTION, TIGHT, reachedOf, threeBars } from "../harness/bars.mjs";

// [task, package (arm B), emitted (arm A), reached (column (a))]
const RUN_2026_12_14 = [
  ["add-business-days", 478, 3, 3],
  ["bcrypt-verify-constant-time", 57, 56, 56],
  ["coerce-semver", 119, 18, 18],
  ["cycle-safe-deep-clone", 692, 100, 100],
  ["debounce-with-flush-cancel", 692, 20, 20],
  ["decode-jwt-header-claims", 278, 72, 72],
  ["format-iso-date", 478, 4, 4],
  ["nanoid-generate", 7, 6, 6],
  ["parse-rfc3339-datetime", 478, 18, 18],
  ["rate-limit-sliding-window", 16, 15, 15],
  ["semver-range-satisfies", 119, 76, 76],
  ["uuid-v4-generate-validate", 38, 5, 5],
  ["validate-rfc5321-email", 511, 23, 23],
  ["validate-string-min-max", 431, 443, 443],
  ["verify-jwt-hs256", 278, 206, 206],
].map(([task, pkg, emitted, reached]) => ({ task, pkg, emitted, reached }));

describe("B10 three bars (DEC-BENCH-B10-V2-001)", () => {
  it("gives the decision's outcome on the 2026-12-14 run", () => {
    const b = threeBars(RUN_2026_12_14);
    assert.equal(b[NEVER_WORSE].passed, 14);
    assert.deepEqual(b[NEVER_WORSE].misses, ["validate-string-min-max"]);
    assert.equal(b[NEVER_WORSE].holds, false);
    assert.equal(b[TIGHT].passed, 15);
    assert.equal(b[TIGHT].needed, 12);
    assert.equal(b[TIGHT].holds, true);
    assert.equal(b[REDUCTION].of, 9);
    assert.equal(b[REDUCTION].needed, 6);
    assert.equal(b[REDUCTION].passed, 5);
    assert.deepEqual(b[REDUCTION].misses.sort(), [
      "coerce-semver",
      "cycle-safe-deep-clone",
      "decode-jwt-header-claims",
      "uuid-v4-generate-validate",
    ]);
    assert.equal(b.holds, false);
  });

  it("holds when every bar does", () => {
    const rows = RUN_2026_12_14.map((r) =>
      r.task === "validate-string-min-max" ? { ...r, emitted: 400, reached: 400 } : r,
    ).map((r) =>
      r.reached < r.pkg / 2
        ? { ...r, emitted: Math.floor(r.pkg / 10), reached: Math.floor(r.pkg / 10) }
        : r,
    );
    const b = threeBars(rows);
    assert.equal(b[NEVER_WORSE].holds, true);
    assert.equal(b[TIGHT].holds, true);
    assert.equal(b[REDUCTION].holds, true);
    assert.equal(b.holds, true);
  });

  it("counts a task whose arm A was not made as a miss, and Reduction as unmeasured", () => {
    const rows = RUN_2026_12_14.map((r) =>
      r.task === "uuid-v4-generate-validate" ? { task: r.task, pkg: r.pkg } : r,
    );
    const b = threeBars(rows);
    assert.ok(b[NEVER_WORSE].misses.includes("uuid-v4-generate-validate"));
    assert.ok(b[TIGHT].misses.includes("uuid-v4-generate-validate"));
    assert.deepEqual(b[REDUCTION].unmeasured, ["uuid-v4-generate-validate"]);
    assert.equal(b[REDUCTION].of, 8);
    assert.equal(b[REDUCTION].holds, false);
  });
});

describe("reached", () => {
  const origins = new Map([
    ["a", { a: 7 }],
    ["b", { a: 9 }],
  ]);
  const taskRooted = (id, need) => ({
    task_id: id,
    arm_a: { shave_emit: { rooted_at: "task", need } },
  });

  it("is the need when arm A is rooted at the task", () => {
    const { is, reached } = reachedOf(
      [
        taskRooted("a", { check: { ok: true }, reachable_functions: 3 }),
        taskRooted("b", { check: { ok: true }, reachable_functions: 40 }),
      ],
      origins,
    );
    assert.match(is, /^need/);
    assert.equal(reached.get("a"), 3);
    assert.equal(reached.get("b"), 40);
  });

  it("is unknown for a need that was not made or fails its check", () => {
    const { reached } = reachedOf(
      [
        taskRooted("a", { check: { ok: false }, reachable_functions: 3 }),
        taskRooted("b", { error: "no root named z in the registry" }),
      ],
      origins,
    );
    assert.equal(reached.get("a"), undefined);
    assert.equal(reached.get("b"), undefined);
    const b = threeBars([
      { task: "a", pkg: 100, emitted: 4, reached: reached.get("a") },
      { task: "b", pkg: 100, emitted: 4, reached: reached.get("b") },
    ]);
    assert.deepEqual(b[TIGHT].misses, ["a", "b"]);
    assert.deepEqual(b[REDUCTION].unmeasured, ["a", "b"]);
  });

  it("is column (a) when arm A is rooted at the export", () => {
    const { is, reached } = reachedOf(
      [
        { task_id: "a", arm_a: { shave_emit: { rooted_at: "export" } } },
        { task_id: "b", arm_a: { shave_emit: { rooted_at: "export" } } },
      ],
      origins,
    );
    assert.match(is, /column \(a\)/);
    assert.equal(reached.get("a"), 7);
    assert.equal(reached.get("b"), 9);
  });
});
