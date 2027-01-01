// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bar1e, beside } from "./bar1e.mjs";

// One row per task and seed 15-29: pass for the first `passes` seeds, `min` minutes and `usd` dollars each.
const rows = (task, passes, min, usd, extra = {}) =>
  Array.from({ length: 15 }, (_, i) => ({
    task,
    seed: 15 + i,
    pass: i < passes,
    ms: min * 60000,
    dollars: usd,
    ...extra,
  }));

describe("bar 1e", () => {
  it("is met when yakcc passes as often and costs less time and money per correct answer", () => {
    const hard = ["a", "b", "c"];
    const y = hard.flatMap((t) => rows(t, 12, 1, 0.01));
    const h = hard.flatMap((t) => rows(t, 12, 3, 0.03));
    const r = bar1e(y, h, hard);
    assert.equal(r.bar, "met");
    assert.equal(r.yMinusH, 0);
    assert.ok(Math.abs(r.minutesRatio - 1 / 3) < 1e-9);
    assert.ok(Math.abs(r.dollarsRatio - 1 / 3) < 1e-9);
    assert.equal(r.ci.minutesRatio.length, 2);
  });

  it("is not met when the pass rate is lower, however cheap", () => {
    const hard = ["a", "b", "c"];
    const r = bar1e(
      hard.flatMap((t) => rows(t, 10, 1, 0.01)),
      hard.flatMap((t) => rows(t, 12, 3, 0.03)),
      hard,
    );
    assert.equal(r.bar, "not met");
    assert.deepEqual(r.parts, { pass: false, minutes: true, dollars: true });
  });

  it("counts a task an arm never passed as costing Infinity for that arm", () => {
    const hard = ["a", "b", "c"];
    const y = [...rows("a", 15, 1, 0.01), ...rows("b", 15, 1, 0.01), ...rows("c", 15, 1, 0.01)];
    const h = [...rows("a", 0, 1, 0.01), ...rows("b", 0, 1, 0.01), ...rows("c", 15, 1, 0.01)];
    const r = bar1e(y, h, hard);
    assert.equal(r.hMedianMinutes, Number.POSITIVE_INFINITY);
    assert.equal(r.minutesRatio, 0);
    assert.equal(r.bar, "met");
  });

  it("reads too few to read under three hard tasks, and ignores seeds outside 15-29", () => {
    const y = [
      ...rows("a", 15, 1, 0.01),
      { task: "a", seed: 3, pass: false, ms: 1e9, dollars: 99 },
    ];
    const r = bar1e(y, rows("a", 15, 2, 0.02), ["a"]);
    assert.equal(r.bar, "too few to read");
    assert.equal(r.yRate, 1);
  });

  it("reports time-outs and what sessions shipped beside the bar", () => {
    const rs = [
      ...rows("a", 15, 1, 0.01, { solutionBytes: 100 }),
      {
        task: "a",
        seed: 16,
        pass: false,
        ms: 9e5,
        timedOut: true,
        depsAdded: ["x"],
        extraFiles: 1,
        outsideLooks: ["Read /opt/x"],
      },
    ];
    const b = beside(rs, ["a"]);
    assert.equal(b.timedOut, 1);
    assert.equal(b.addedDependency, 1);
    assert.equal(b.leftFiles, 1);
    assert.equal(b.lookedOutside, 1);
  });
});
