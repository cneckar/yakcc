import { test } from "node:test";
import assert from "node:assert/strict";
import { affectedTests, shardFiles, resolveRun, findFailureLocation, codeFrame, diffLines } from "../src/index.ts";

test("affectedTests: transitive, cycles, deleted files, sorted unique", () => {
  const g = { "t/a": ["s/b"], "s/b": ["s/c"], "s/c": ["s/b", "s/gone"], "t/z": ["s/z"] };
  assert.deepEqual(affectedTests(["s/gone"], g, ["t/z", "t/a", "t/a"]), ["t/a"]);
  assert.deepEqual(affectedTests(["s/other"], g, ["t/a", "t/z"]), []);
  assert.deepEqual(affectedTests(["t/z", "s/c"], g, ["t/z", "t/a"]), ["t/a", "t/z"]);
});

test("shardFiles: balancing and ties", () => {
  const files = [{ path: "a", durationMs: 10 }, { path: "b", durationMs: 70 }, { path: "d", durationMs: 30 }, { path: "c", durationMs: 30 }];
  assert.deepEqual(shardFiles(files, 2), [["b"], ["c", "d", "a"]]);
  assert.deepEqual(shardFiles([{ path: "y" }, { path: "x" }], 3), [["x"], ["y"], []]);
  assert.deepEqual(shardFiles([{ path: "a" }, { path: "B" }], 1), [["B", "a"]]);
});

test("shardFiles: median for unknown durations, zero is known", () => {
  // known 0, 10, 20, 100: the median is 15, so "u" is placed between 20 and 10
  const files = [{ path: "a", durationMs: 0 }, { path: "b", durationMs: 10 }, { path: "c", durationMs: 100 }, { path: "d", durationMs: 20 }, { path: "u" }];
  assert.deepEqual(shardFiles(files, 5), [["c"], ["d"], ["u"], ["b"], ["a"]]);
});

test("shardFiles: errors", () => {
  assert.throws(() => shardFiles([], 0), RangeError);
  assert.throws(() => shardFiles([], 1.5), RangeError);
  assert.throws(() => shardFiles([{ path: "a" }, { path: "a" }], 2), Error);
});

test("resolveRun: outcomes and counts", () => {
  const r = resolveRun([
    { id: "f", status: "pass" }, { id: "s", status: "skip" }, { id: "p", status: "pass" },
    { id: "f", status: "fail" }, { id: "x", status: "fail" }, { id: "x", status: "fail" }, { id: "p", status: "skip" },
  ]);
  assert.deepEqual(r.tests, [
    { id: "f", outcome: "flaky", attempts: 2 }, { id: "s", outcome: "skipped", attempts: 0 },
    { id: "p", outcome: "passed", attempts: 1 }, { id: "x", outcome: "failed", attempts: 2 },
  ]);
  assert.deepEqual(r.counts, { passed: 1, failed: 1, flaky: 1, skipped: 1 });
  assert.equal(r.exitCode, 1);
});

test("resolveRun: exit codes", () => {
  const flaky = [{ id: "a", status: "fail" as const }, { id: "a", status: "pass" as const }];
  assert.equal(resolveRun(flaky).exitCode, 0);
  assert.equal(resolveRun(flaky, { failOnFlaky: true }).exitCode, 1);
  assert.equal(resolveRun([]).exitCode, 1);
  assert.equal(resolveRun([], { allowEmpty: true }).exitCode, 0);
  assert.equal(resolveRun([{ id: "a", status: "skip" }]).exitCode, 0);
});

test("findFailureLocation", () => {
  const s = "at /app/msg.ts\nError: x\n    at f (node:internal/a:1:2)\n    at g (/app/node_modules/x/i.js:1:2)\n    at h (/apple/a.ts:1:1)\n    at Array.map (<anonymous>)\n    at run (/app/my dir/(g)/a:b.ts:12:5)\n    at /app/later.ts:1:1";
  assert.deepEqual(findFailureLocation(s, "/app"), { file: "my dir/(g)/a:b.ts", line: 12, column: 5 });
  assert.deepEqual(findFailureLocation("Error\n    at async file:///app/b%20c.ts:3:9", "/app/"), { file: "b%20c.ts", line: 3, column: 9 });
  assert.deepEqual(findFailureLocation("  at t (file:///app/q.ts:4:1)", "/app"), { file: "q.ts", line: 4, column: 1 });
  assert.equal(findFailureLocation("Error: /app/a.ts:1:1\n    at f (/other/a.ts:1:1)", "/app"), null);
});

test("codeFrame: rendering", () => {
  assert.equal(codeFrame("const a = 1;\nfail(a);\n", 2, 1, 1), "  1 | const a = 1;\n> 2 | fail(a);\n    | ^");
  assert.equal(codeFrame("a\nb\nc\nd\ne\nf\ng\nh\n\n\tx()", 10, 2, 1), "   9 |\n> 10 | \tx()\n     | \t^");
  assert.equal(codeFrame("one\r\ntwo\r\nthree", 1, 6, 1), "> 1 | one\n    |      ^\n  2 | two");
  assert.equal(codeFrame("a\nb\nc", 2, 1, 0), "> 2 | b\n    | ^");
});

test("codeFrame: errors", () => {
  assert.throws(() => codeFrame("a\n", 2, 1, 0), RangeError);
  assert.throws(() => codeFrame("a", 0, 1, 0), RangeError);
  assert.throws(() => codeFrame("a", 1, 0, 0), RangeError);
  assert.throws(() => codeFrame("a", 1, 1, -1), RangeError);
});

test("diffLines", () => {
  assert.deepEqual(diffLines("a\nb\nc\nd", "a\nb\nX\nd", 1), ["@@ 1 unchanged @@", "  b", "- c", "+ X", "  d"]);
  assert.deepEqual(diffLines("a\nb", "b\na", 0), ["- a", "@@ 1 unchanged @@", "+ a"]);
  assert.deepEqual(diffLines("same\ntext", "same\ntext", 3), []);
  assert.deepEqual(diffLines("", "a\n", 0), ["+ a", "+ "]);
  assert.deepEqual(diffLines("a", "", 2), ["- a"]);
  assert.deepEqual(diffLines("x\n1\n2\n3\n4\n5\ny", "X\n1\n2\n3\n4\n5\nY", 1),
    ["- x", "+ X", "  1", "@@ 3 unchanged @@", "  5", "- y", "+ Y"]);
  assert.deepEqual(diffLines("k\na\nm\nn", "k\nb\nm\nn", 0), ["@@ 1 unchanged @@", "- a", "+ b", "@@ 2 unchanged @@"]);
});
