import { test } from "node:test";
import assert from "node:assert/strict";
import { discoverFiles, shardFiles, selectTests, runTests, summarize, diffLines, formatReport } from "../src/index.ts";

const clock = () => { let t = 0; return () => (t += 5); };
const r = (name: string, status: "passed" | "failed" | "skipped" | "todo", attempts = 1, durationMs = 0, error?: string) =>
  ({ name, status, attempts, durationMs, ...(error === undefined ? {} : { error }) });
const boom = () => { throw new Error("boom"); };

test("discover: include, exclude, sort, dedupe", () => {
  assert.deepEqual(
    discoverFiles(["src/b.test.ts", "src/a.ts", "a.test.ts", "node_modules/x/c.test.ts", "a.test.ts"], ["**/*.test.ts"], ["node_modules/**"]),
    ["a.test.ts", "src/b.test.ts"]);
  assert.deepEqual(discoverFiles(["a"], [], []), []);
});

test("discover: wildcards and literals", () => {
  assert.deepEqual(discoverFiles(["t/a1.js", "t/a12.js", "t/a.js", "t/sub/a2.js"], ["t/a?.js"], []), ["t/a1.js"]);
  assert.deepEqual(discoverFiles(["src/a.ts", "src/x/y/a.ts", "lib/a.ts"], ["src/**/a.ts"], []), ["src/a.ts", "src/x/y/a.ts"]);
  assert.deepEqual(discoverFiles(["a+(1).[x]", "aa1.x", "A+(1).[x]"], ["a+(1).[x]"], []), ["a+(1).[x]"]);
  assert.deepEqual(discoverFiles([".h.ts", "d/e.ts", "B.ts"], ["*.ts"], []), [".h.ts", "B.ts"]);
  assert.deepEqual(discoverFiles(["ab/c", "a/b/c"], ["a**/c"], []), ["ab/c"]);
});

test("shard", () => {
  const files = ["e", "b", "a", "d", "c"];
  assert.deepEqual(shardFiles(files, 1, 2), ["a", "c", "e"]);
  assert.deepEqual(shardFiles(files, 2, 2), ["b", "d"]);
  assert.deepEqual(files, ["e", "b", "a", "d", "c"]);
  assert.deepEqual(shardFiles(["b", "a"], 3, 3), []);
  for (const [i, n] of [[0, 2], [3, 2], [1, 0], [1.5, 2], [1, 1.5]]) assert.throws(() => shardFiles(files, i!, n!), RangeError);
});

test("select", () => {
  assert.deepEqual(selectTests([{ name: "a" }, { name: "b", mode: "only" }, { name: "c", mode: "todo" }, { name: "d", mode: "skip" }]),
    [{ name: "a", action: "skip" }, { name: "b", action: "run" }, { name: "c", action: "todo" }, { name: "d", action: "skip" }]);
  assert.deepEqual(selectTests([{ name: "add one", mode: "skip" }, { name: "add two" }, { name: "sub", mode: "only" }, { name: "Add" }], "add"),
    [{ name: "add one", action: "skip" }, { name: "add two", action: "run" }]);
  assert.deepEqual(selectTests([{ name: "a" }], ""), [{ name: "a", action: "run" }]);
});

test("run: basic results", async () => {
  assert.deepEqual(
    await runTests({ tests: [{ name: "ok", fn: () => {} }, { name: "no", fn: boom }, { name: "later", fn: boom, mode: "todo" }] }, { now: clock() }),
    [r("ok", "passed", 1, 5), r("no", "failed", 1, 5, "boom"), r("later", "todo", 0)]);
});

test("run: order, awaiting and isolation", async () => {
  const log: string[] = [];
  const seen = new Set<object>();
  await runTests({
    beforeAll: async () => { await null; log.push("BA"); },
    afterAll: () => { log.push("AA"); },
    beforeEach: async (c) => { seen.add(c); log.push(`be${Object.keys(c).length}`); await new Promise((res) => setImmediate(res)); c.v = 1; },
    afterEach: (c) => { log.push(`ae${c.v}`); },
    tests: [
      { name: "a", fn: async (c) => { await null; c.v = 2; log.push("a"); } },
      { name: "s", fn: boom, mode: "skip" },
      { name: "b", fn: (c) => { log.push(`b${c.v}`); } },
    ],
  }, { now: clock() });
  assert.deepEqual(log, ["BA", "be0", "a", "ae2", "be0", "b1", "ae1", "AA"]);
  assert.equal(seen.size, 2);
});

test("run: hook failures and error precedence", async () => {
  let called = 0, after = 0;
  assert.deepEqual(
    await runTests({ beforeEach: () => { throw "db down"; }, afterEach: () => { after++; throw new Error("x"); }, tests: [{ name: "q", fn: () => { called++; } }] }, { now: clock(), retries: 2 }),
    [r("q", "failed", 3, 5, "beforeEach: db down")]);
  assert.deepEqual([called, after], [0, 3]);
  assert.deepEqual(
    await runTests({ afterEach: async () => { throw 7; }, tests: [{ name: "a", fn: () => {} }, { name: "b", fn: boom }] }, { now: clock() }),
    [r("a", "failed", 1, 5, "afterEach: 7"), r("b", "failed", 1, 5, "boom")]);
});

test("run: retries", async () => {
  let n = 0, m = 0;
  assert.deepEqual(
    await runTests({ tests: [{ name: "f", fn: async () => { if (++n < 2) throw new Error("once"); } }] }, { now: clock(), retries: 3 }),
    [r("f", "passed", 2, 5)]);
  assert.deepEqual(
    await runTests({ tests: [{ name: "g", fn: () => { throw new Error(`e${++m}`); } }] }, { now: clock(), retries: 1 }),
    [r("g", "failed", 2, 5, "e2")]);
});

test("run: beforeAll and afterAll", async () => {
  let afterAll = 0, each = 0;
  assert.deepEqual(
    await runTests({ beforeAll: boom, afterAll: () => { afterAll++; }, beforeEach: () => { each++; }, tests: [{ name: "a", fn: () => {} }, { name: "s", fn: () => {}, mode: "skip" }] }, { now: () => assert.fail("now called") }),
    [r("a", "failed", 0, 0, "beforeAll: boom"), r("s", "skipped", 0)]);
  assert.deepEqual([afterAll, each], [1, 0]);
  assert.deepEqual(
    await runTests({ afterAll: boom, tests: [{ name: "a", fn: () => {} }] }, { now: clock() }),
    [r("a", "passed", 1, 5), r("afterAll", "failed", 0, 0, "afterAll: boom")]);
  assert.deepEqual(
    await runTests({ beforeAll: boom, afterAll: boom, tests: [{ name: "s", fn: () => {}, mode: "skip" }] }, { now: clock() }),
    [r("s", "skipped", 0)]);
});

test("summarize", () => {
  assert.deepEqual(summarize([{ file: "a", results: [r("x", "passed", 2, 3)] }, { file: "b", results: [r("y", "failed", 2, 4, "e")] }]),
    { files: { total: 2, passed: 1, failed: 1 }, tests: { total: 2, passed: 1, failed: 1, skipped: 0, todo: 0 }, flaky: 1, durationMs: 7, exitCode: 1 });
  assert.deepEqual(summarize([]),
    { files: { total: 0, passed: 0, failed: 0 }, tests: { total: 0, passed: 0, failed: 0, skipped: 0, todo: 0 }, flaky: 0, durationMs: 0, exitCode: 1 });
  assert.deepEqual(summarize([{ file: "a", results: [r("x", "skipped", 0), r("y", "todo", 0)] }, { file: "b", results: [] }]),
    { files: { total: 2, passed: 2, failed: 0 }, tests: { total: 2, passed: 0, failed: 0, skipped: 1, todo: 1 }, flaky: 0, durationMs: 0, exitCode: 0 });
});

test("diff", () => {
  assert.deepEqual(diffLines("a\nb\nc", "a\nx\nc"), ["  a", "- b", "+ x", "  c"]);
  assert.deepEqual(diffLines("a\nb", "b\na"), ["- a", "  b", "+ a"]);
  assert.deepEqual(diffLines("x\na\nb\nc", "a\nb\nc"), ["- x", "  a", "  b", "  c"]);
  assert.deepEqual(diffLines("", "a"), ["+ a"]);
  assert.deepEqual(diffLines("a\n", "a"), ["  a", "- "]);
  assert.deepEqual(diffLines("", ""), []);
});

test("report", () => {
  assert.equal(
    formatReport([{ file: "a.test.ts", results: [r("adds", "passed", 1, 2)] }, { file: "b.test.ts", results: [r("subs", "failed", 1, 3, "expected 1\ngot 2"), r("muls", "skipped", 0)] }]),
    "PASS a.test.ts\nFAIL b.test.ts\n  ✗ subs\n    expected 1\n    got 2\n\nTests: 1 failed, 1 skipped, 1 passed, 3 total\nFiles: 1 failed, 1 passed, 2 total\nTime: 5ms");
  assert.equal(formatReport([]), "Tests: 0 total\nFiles: 0 total\nTime: 0ms");
  assert.equal(
    formatReport([{ file: "z", results: [r("t", "todo", 0), r("n", "failed", 1, 1500), r("e", "failed", 1, 0, "")] }]),
    "FAIL z\n  ✗ n\n  ✗ e\n\nTests: 2 failed, 1 todo, 3 total\nFiles: 1 failed, 1 total\nTime: 1.50s");
});
