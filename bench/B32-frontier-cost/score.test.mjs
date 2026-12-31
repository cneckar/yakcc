import assert from "node:assert/strict";
import { test } from "node:test";
import { rootOf, score, sizeTasks } from "./score.mjs";

const rows = (arm, task, passes, dollars) =>
  Array.from({ length: 30 }, (_, seed) => ({ task, seed, arm, pass: passes(seed), dollars }));

test("hard subset is named on seeds 0-14 and scored on 15-29", () => {
  // H fails seeds 0-14 of "hard" but passes 15-29: still hard, and scored where it passes.
  const h = [
    ...rows("plain", "hard", (s) => s >= 15, 0.01),
    ...rows("plain", "easy", () => true, 0.01),
  ];
  const y = [
    ...rows("yakcc", "hard", () => true, 0.02),
    ...rows("yakcc", "easy", () => true, 0.02),
  ];
  const f = [...rows("plain", "hard", () => true, 0.5), ...rows("plain", "easy", () => true, 0.5)];
  const out = score(y, h, f);
  assert.deepEqual(out.hard, ["hard"]);
  assert.equal(out.hardSubset.hRate, 1);
  assert.equal(out.bars.failsAlone["1a"], "too few to read");
  assert.equal(out.bars["1b"], "met");
});

test("cost per correct answer: frontier over cheap-with-yakcc", () => {
  const mk = (task) => ({
    h: rows("plain", task, () => false, 0.01),
    y: rows("yakcc", task, () => true, 0.02),
    f: rows("plain", task, () => true, 0.4),
  });
  const ts = ["a", "b", "c"].map(mk);
  const out = score(
    ts.flatMap((t) => t.y),
    ts.flatMap((t) => t.h),
    ts.flatMap((t) => t.f),
  );
  assert.deepEqual(out.hard, ["a", "b", "c"]);
  assert.ok(Math.abs(out.hardSubset.costRatio - 20) < 1e-9);
  assert.equal(out.bars.failsAlone["1c"], "met");
  assert.equal(out.bars.failsAlone["1d"], "met");
  assert.equal(out.bars.failsAlone["1a"], "met");
});

test("a frontier arm that passes more misses 1a", () => {
  const mk = (task) => ({
    h: rows("plain", task, () => false, 0.01),
    y: rows("yakcc", task, (s) => s % 2 === 0, 0.02),
    f: rows("plain", task, () => true, 0.4),
  });
  const ts = ["a", "b", "c"].map(mk);
  const out = score(
    ts.flatMap((t) => t.y),
    ts.flatMap((t) => t.h),
    ts.flatMap((t) => t.f),
  );
  assert.equal(out.bars.failsAlone["1a"], "not met");
});

test("the size subset: fit tasks whose root is at least 40 emitted code lines, all seeds", () => {
  assert.equal(
    rootOf("@chainsafe/is-ip@2.1.0/lib/parse.js#parseIP"),
    "@chainsafe/is-ip/lib/parse.js#parseIP",
  );
  assert.equal(
    rootOf("diff@8.0.2/libcjs/patch/reverse.js#reversePatch"),
    "diff/libcjs/patch/reverse.js#reversePatch",
  );
  const defs = [
    { id: "big", class: "fit", lib: { id: "p@1.0.0/a.js#f" } },
    { id: "small", class: "fit", lib: { id: "p@1.0.0/b.js#g" } },
    { id: "none-big", class: "none", lib: { id: "p@1.0.0/a.js#f" } },
  ];
  const readable = [
    { root: "p/a.js#f", lines: 40 },
    { root: "p/b.js#g", lines: 39 },
  ];
  assert.deepEqual(sizeTasks(defs, readable), ["big"]);
  const y = rows("yakcc", "big", () => true, 0.02);
  const h = rows("plain", "big", () => true, 0.01);
  const f = rows("plain", "big", () => true, 0.4);
  const out = score(y, h, f, { size: ["big"] });
  assert.deepEqual(out.size40, ["big"]);
  assert.equal(out.size40Subset.tasks, 1);
  assert.equal(out.bars.size40["1c"], "too few to read");
});

test("option C: the frontier arm on the subsets only, seeds 15-24; 1b is dropped", () => {
  const ts = ["a", "b", "c", "d"];
  const y = ts.flatMap((t) => rows("yakcc", t, () => true, 0.02));
  const h = ts.flatMap((t) => rows("plain", t, (s) => t === "d" || s >= 15, 0.01));
  const f = ["a", "b", "c"].flatMap((t) =>
    rows("plain", t, () => true, 1.2).filter((r) => r.seed >= 15 && r.seed < 25),
  );
  const out = score(y, h, f);
  assert.deepEqual(out.tasks, ["a", "b", "c", "d"]);
  assert.deepEqual(out.hard, ["a", "b", "c"]);
  assert.match(out.bars["1b"], /^dropped/);
  assert.equal(out.bars.failsAlone["1a"], "met");
  assert.equal(out.bars.failsAlone["1c"], "met");
  assert.ok(Math.abs(out.hardSubset.costRatio - 60) < 1e-9);
  assert.equal(out.wholeSet.yMinusF, null);
});
