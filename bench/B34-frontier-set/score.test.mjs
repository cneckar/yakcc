// SPDX-License-Identifier: Apache-2.0
// node --test bench/B34-frontier-set/score.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { score } from "./score.mjs";

const rows = (task, arm, seeds, passes, dollars) =>
  seeds.map((seed, i) => ({ task, arm, seed, pass: i < passes, dollars }));
const range = (a, b) => Array.from({ length: b - a }, (_, i) => a + i);
// Four hard tasks (t1-t4 pass 5 of 15 alone), one easy (e); F ran t1-t3 only.
const hardTs = ["t1", "t2", "t3", "t4"];
const screen = [
  ...hardTs.flatMap((t) => rows(t, "plain", range(0, 15), 5, 0.01)),
  ...rows("e", "plain", range(0, 15), 15, 0.01),
];
const hy = hardTs.flatMap((t) => rows(t, "yakcc", range(15, 30), 14, 0.01));
const h = hardTs.flatMap((t) => rows(t, "plain", range(15, 30), 5, 0.01));
const f = ["t1", "t2", "t3"].flatMap((t) => rows(t, "plain", range(15, 25), 10, 0.5));
const readable = { t1: true, t2: false, t3: true, t4: false, e: true };

test("the screen's rows name the hard set, which must equal hard.json", () => {
  const s = score({ screen, hy, h, f }, { hard: hardTs, frontier: ["t1", "t2", "t3"] }, readable);
  assert.deepEqual(s.hard, hardTs);
  assert.throws(() => score({ screen, hy, h, f }, { hard: ["t1"], frontier: ["t1"] }, readable));
});

test("1a and 1c read on F's tasks, 1d on every hard task", () => {
  const s = score({ screen, hy, h, f }, { hard: hardTs, frontier: ["t1", "t2", "t3"] }, readable);
  assert.equal(s.frontierSubset.tasks, 3);
  assert.equal(s.hardSubset.tasks, 4);
  assert.equal(s.bars["1d"], "met");
  assert.equal(s.bars["1c"], "met"); // F $0.5 a pass against H+y's ~$0.0107
  assert.equal(s.bars["1a"], "not met"); // 14/15 against 10/10: the lower bound is below -0.05
  assert.equal(s.bars["1b"], "dropped (option C)");
});

test("machine-shaped against readable, beside the bars", () => {
  const s = score({ screen, hy, h, f }, { hard: hardTs, frontier: ["t1", "t2", "t3"] }, readable);
  assert.equal(s.beside.machineShaped, 14 / 15);
  assert.equal(s.beside.readable, 14 / 15);
});

test("fewer than 3 frontier tasks read too few", () => {
  const s = score(
    { screen, hy, h, f: f.filter((r) => r.task === "t1") },
    { hard: hardTs, frontier: ["t1", "t2"] },
    readable,
  );
  assert.equal(s.bars["1a"], "too few to read");
  assert.equal(s.bars["1d"], "met");
});
