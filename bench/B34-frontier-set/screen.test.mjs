// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { test } from "node:test";
import { screen } from "./screen.mjs";

const rows = (task, passes, seeds = 15) =>
  Array.from({ length: seeds }, (_, seed) => ({ task, seed, pass: seed < passes }));

test("a task is hard below 13 of 15 screening seeds", () => {
  const out = screen([...rows("a", 12), ...rows("b", 13), ...rows("c", 0)], ["a", "b", "c"]);
  assert.deepEqual(out.passes, { a: 12, b: 13, c: 0 });
  assert.deepEqual(out.hard, ["a", "c"]);
});

test("the frontier arm takes the first eight hard tasks in candidate order", () => {
  const ids = Array.from({ length: 10 }, (_, i) => `t${i}`);
  const out = screen(
    ids.flatMap((id) => rows(id, 0)),
    [...ids].reverse(),
  );
  assert.equal(out.hard.length, 10);
  assert.deepEqual(out.frontier, ["t9", "t8", "t7", "t6", "t5", "t4", "t3", "t2"]);
});

test("a missing screening seed stops the screen", () => {
  assert.throws(() => screen(rows("a", 15, 14), ["a"]), /screening seeds missing: 14/);
});

test("a scoring seed in the screen's rows stops it", () => {
  assert.throws(
    () => screen([...rows("a", 15), { task: "a", seed: 15, pass: true }], ["a"]),
    /scoring seed/,
  );
});

test("a resumed run's repeated seed keeps its last row", () => {
  const out = screen([...rows("a", 15), { task: "a", seed: 0, pass: false }], ["a"]);
  assert.equal(out.passes.a, 14);
});
