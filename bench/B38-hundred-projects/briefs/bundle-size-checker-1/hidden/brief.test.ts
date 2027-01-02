import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseSize, formatSize, stripHash, measureBundles,
  compareSizes, checkLimits, renderComment, planComment,
} from "../src/index.ts";

const M = "<!-- bundle-size-report -->";

test("parseSize units and rounding", () => {
  assert.deepEqual(["7", " 2KiB ", "1.5 kb", "2 MB", "1MiB", "3 b"].map((s) => parseSize(s)), [7, 2048, 1500, 2000000, 1048576, 3]);
  assert.deepEqual(["2.5", "1.0004 kB"].map((s) => parseSize(s)), [3, 1000]);
});

test("parseSize rejects bad input", () => {
  for (const s of ["", ".5", "5.", "-1", "+1", "1e3", "1,000", "2 GB", "kB"]) {
    assert.throws(() => parseSize(s), Error, s);
  }
});

test("formatSize", () => {
  assert.deepEqual([0, 999, -5].map((n) => formatSize(n)), ["0 B", "999 B", "-5 B"]);
  assert.deepEqual([1000, 1005, -1005, 999999].map((n) => formatSize(n)), ["1.00 kB", "1.01 kB", "-1.01 kB", "1000.00 kB"]);
  assert.deepEqual([1000000, 1005000].map((n) => formatSize(n)), ["1.00 MB", "1.01 MB"]);
  assert.throws(() => formatSize(1.5), RangeError);
  assert.throws(() => formatSize(NaN), RangeError);
  assert.throws(() => formatSize(Infinity), RangeError);
});

test("stripHash", () => {
  assert.equal(stripHash("dist/main.3f2a9c1b.js"), "dist/main.js");
  assert.equal(stripHash("app-0a1b2c3d4e.chunk.css"), "app.chunk.css");
  assert.equal(stripHash("a.12345678-abcdef12.js"), "a.js");
  assert.equal(stripHash("d.12345678.e/x.js"), "d.12345678.e/x.js");
  for (const s of ["a.deadbeef.js", "a.1234567.js", "a.3F2A9C1B.js", "12345678.js", "a.12345678"]) {
    assert.equal(stripHash(s), s);
  }
});

const files = [
  { path: "dist/a.js", size: 10 },
  { path: "dist/x/y/b.js", size: 5 },
  { path: "dist/.c.js", size: 1 },
  { path: "dist/aXjs", size: 100 },
];

test("measureBundles patterns", () => {
  assert.deepEqual(
    measureBundles(files, [
      { name: "all", include: ["dist/**/*.js", "dist/*.js"] },
      { name: "top", include: ["dist/*.js"] },
      { name: "ex", include: ["**"], exclude: ["**/x/**"] },
      { name: "none", include: ["*.js", "dist/?.js", "dist"] },
    ]),
    [
      { name: "all", size: 16, fileCount: 3 },
      { name: "top", size: 11, fileCount: 2 },
      { name: "ex", size: 111, fileCount: 3 },
      { name: "none", size: 0, fileCount: 0 },
    ],
  );
});

test("measureBundles duplicate names", () => {
  assert.throws(() => measureBundles([], [{ name: "a", include: [] }, { name: "a", include: [] }]), Error);
});

test("compareSizes statuses and order", () => {
  assert.deepEqual(compareSizes({ old: 20, same: 5 }, { same: 5, fresh: 30 }), [
    { name: "fresh", status: "added", before: null, after: 30, delta: 30, percent: null },
    { name: "old", status: "removed", before: 20, after: null, delta: -20, percent: null },
    { name: "same", status: "unchanged", before: 5, after: 5, delta: 0, percent: 0 },
  ]);
  assert.deepEqual(compareSizes({ b: 200, a: 100, B: 100 }, { b: 150, a: 150, B: 150 }).map((c) => c.name), ["B", "a", "b"]);
});

test("compareSizes zero cases", () => {
  assert.deepEqual(compareSizes({ z: 0, y: 0 }, { z: 4, y: 0, n: 0 }), [
    { name: "z", status: "changed", before: 0, after: 4, delta: 4, percent: null },
    { name: "n", status: "added", before: null, after: 0, delta: 0, percent: null },
    { name: "y", status: "unchanged", before: 0, after: 0, delta: 0, percent: 0 },
  ]);
});

test("checkLimits", () => {
  const ch = compareSizes({ a: 1000, gone: 10 }, { a: 1500, n: 300 });
  assert.deepEqual(checkLimits(ch, [{ name: "*", maxSize: 0, maxIncrease: -100, maxIncreasePercent: 10 }]), [
    { name: "a", kind: "maxSize", limit: 0, actual: 1500 },
    { name: "a", kind: "maxIncrease", limit: -100, actual: 500 },
    { name: "a", kind: "maxIncreasePercent", limit: 10, actual: 50 },
    { name: "n", kind: "maxSize", limit: 0, actual: 300 },
    { name: "n", kind: "maxIncrease", limit: -100, actual: 300 },
  ]);
  assert.deepEqual(checkLimits(ch, [{ name: "a", maxSize: 1500, maxIncrease: 500, maxIncreasePercent: 50 }]), []);
  assert.deepEqual(
    checkLimits(ch, [{ name: "*", maxSize: 0 }, { name: "a", maxIncrease: 499 }, { name: "zz", maxSize: 0 }]),
    [
      { name: "a", kind: "maxIncrease", limit: 499, actual: 500 },
      { name: "n", kind: "maxSize", limit: 0, actual: 300 },
    ],
  );
});

test("renderComment full table", () => {
  const ch = compareSizes(
    { "a|b": 3000, gone: 1000, z: 0, s: 1, t: 2 },
    { "a|b": 2000, n: 2000000, z: 4, s: 1, t: 2 },
  );
  const v = { name: "a|b", kind: "maxSize" as const, limit: 1, actual: 2000 };
  assert.equal(
    renderComment(ch, [v, { ...v, kind: "maxIncrease" as const }]),
    [
      M, "## Bundle size report", "",
      "❌ 2 limit violations", "",
      "| Bundle | Before | After | Change |",
      "| --- | --- | --- | --- |",
      "| n | — | 2.00 MB | new |",
      "| a\\|b ⚠️ | 3.00 kB | 2.00 kB | -1.00 kB (-33.33%) |",
      "| gone | 1.00 kB | — | removed |",
      "| z | 0 B | 4 B | +4 B |", "",
      "2 unchanged bundles hidden.",
    ].join("\n"),
  );
});

test("renderComment without changes", () => {
  assert.equal(renderComment([], []), `${M}\n## Bundle size report\n\n✅ All bundles within limits\n\nNo size changes.`);
  assert.equal(
    renderComment(compareSizes({ a: 1 }, { a: 1 }), [{ name: "a", kind: "maxSize", limit: 0, actual: 1 }]),
    `${M}\n## Bundle size report\n\n❌ 1 limit violation\n\nNo size changes.\n\n1 unchanged bundle hidden.`,
  );
});

test("planComment", () => {
  const body = `${M}\nhi`;
  assert.deepEqual(planComment([{ id: 1, body: `> ${M}\nhi` }], body), { action: "create", body });
  assert.deepEqual(planComment([{ id: 7, body: `${M}\r\nhi\r\n` }], body), { action: "none", id: 7 });
  assert.deepEqual(
    planComment([{ id: 9, body: `${M}\nold` }, { id: 3, body }, { id: 12, body: "lgtm" }], body),
    { action: "update", id: 9, body },
  );
  assert.throws(() => planComment([], "hi"), Error);
});
