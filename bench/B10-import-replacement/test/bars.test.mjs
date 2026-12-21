// SPDX-License-Identifier: Apache-2.0
//
// bench/B10-import-replacement/test/bars.test.mjs
//
// B10's three bars (DEC-BENCH-B10-V2-001). The decision states their outcome on the run of
// 2026-12-14 (results-linux-2026-12-14-one-scope.json): Never worse 14 of 15, Tight 15 of 15,
// Reduction 5 of 9. These are that run's counts. Under the counting amended 2026-12-21 (Tight leaves
// the task's own functions out of shipped; Reduction passes a task that leaves out 90% of the
// package functions it does not need) the same run gives Reduction 9 of 9: rooted at the export,
// each emitted closure there was exactly its need.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  NEVER_WORSE,
  REDUCTION,
  TIGHT,
  barsText,
  leftOut,
  reachedOf,
  threeBars,
} from "../harness/bars.mjs";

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
  it("gives the 2026-12-14 run under the counting of 2026-12-21", () => {
    const b = threeBars(RUN_2026_12_14);
    assert.equal(b[NEVER_WORSE].passed, 14);
    assert.deepEqual(b[NEVER_WORSE].misses, ["validate-string-min-max"]);
    assert.equal(b[NEVER_WORSE].holds, false);
    assert.equal(b[TIGHT].passed, 15);
    assert.equal(b[TIGHT].needed, 12);
    assert.equal(b[TIGHT].holds, true);
    // Counted as before: the nine whose reached is under half their package.
    assert.equal(b[REDUCTION].of, 9);
    assert.equal(b[REDUCTION].needed, 6);
    assert.equal(b[REDUCTION].passed, 9);
    assert.equal(b.holds, false);
  });

  it("leaves the task's own functions out of shipped for Tight", () => {
    // add-business-days rooted at the task (2026-12-20): ships 4, one of them the task's own;
    // the need is 3. 4 > 3.75 however exact the emit; 4 − 1 = 3 ≤ 3.75.
    const row = { task: "add-business-days", pkg: 478, emitted: 4, reached: 3 };
    assert.deepEqual(threeBars([row], { tightNeeded: 1 })[TIGHT].misses, ["add-business-days"]);
    assert.equal(threeBars([{ ...row, own: 1 }], { tightNeeded: 1 })[TIGHT].passed, 1);
    // Never worse and Reduction compare the whole of what is shipped.
    const big = { task: "t", pkg: 10, emitted: 11, own: 1, reached: 10 };
    assert.equal(threeBars([big])[NEVER_WORSE].passed, 0);
  });

  it("passes a task on Reduction that leaves out 90% of what it does not need", () => {
    // jsonwebtoken's decode (2026-12-20): 73 of 278 against a need of 72, one function its own.
    assert.equal(leftOut({ pkg: 278, emitted: 73, own: 1, reached: 72 }), 1);
    // coerce-semver: 78 of 119 against 17: 41 of the 101 it does not need left out.
    assert.equal(leftOut({ pkg: 119, emitted: 78, own: 1, reached: 17 }), 41 / 101);
    // lodash shipped whole: none left out.
    assert.equal(leftOut({ pkg: 692, emitted: 692, own: 1, reached: 100 }), 0);
    const b = threeBars([
      { task: "decode", pkg: 278, emitted: 73, own: 1, reached: 72 },
      { task: "coerce", pkg: 119, emitted: 78, own: 1, reached: 17 },
      { task: "most", pkg: 100, emitted: 60, own: 1, reached: 55 },
    ]);
    // Counted: reached under half the package (55 of 100 is not).
    assert.deepEqual(b[REDUCTION].counted, ["decode", "coerce"]);
    assert.deepEqual(b[REDUCTION].misses, ["coerce"]);
  });

  it("marks a bar that holds only on a task under the census PROVISIONAL, and B10 not met", () => {
    const rows = [
      { task: "a", pkg: 100, emitted: 5, own: 1, reached: 4 },
      { task: "b", pkg: 100, emitted: 5, own: 1, reached: 4 },
      { task: "v", pkg: 100, emitted: 5, own: 1, reached: 4 },
    ];
    const b = threeBars(rows, { provisional: { v: [TIGHT, REDUCTION] } });
    // Never worse does not rest on v's rule: it holds.
    assert.equal(b[NEVER_WORSE].holds, true);
    // Tight needs 3 of 3: without v it is 2.
    assert.equal(b[TIGHT].provisional, true);
    assert.equal(b[TIGHT].holds, false);
    assert.equal(b[TIGHT].passedWithout, 2);
    // Reduction needs 2 of 3: it holds without v.
    assert.equal(b[REDUCTION].provisional, false);
    assert.equal(b[REDUCTION].holds, true);
    assert.equal(b.holds, false);
    assert.deepEqual(b.provisional, ["v"]);
    const text = barsText(b);
    assert.match(text, /Tight: 3 of 3 \(needs 3\) PROVISIONAL \(without v: 2, MISS\)/);
    assert.match(text, /B10: NOT MET \(provisional on v/);
    assert.doesNotMatch(text, /PASS/);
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
