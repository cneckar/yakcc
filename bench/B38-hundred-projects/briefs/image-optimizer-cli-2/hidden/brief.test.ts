import { test } from "node:test";
import assert from "node:assert/strict";
import { sniffImage, selectFiles, planVariants, findQuality, planIncremental, scheduleBatch } from "../src/index.ts";

const u = (...b: number[]) => new Uint8Array(b);
const png = [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 1, 0, 0, 0, 0, 2, 0];
const j = (id: string, memoryMb: number, durationMs: number) => ({ id, memoryMb, durationMs });
const t = (id: string, worker: number, start: number, end: number) => ({ id, worker, start, end });
const e = (hash: string, configKey: string, ...outputs: string[]) => ({ hash, configKey, outputs });

test("sniff png and gif, including a subarray", () => {
  assert.deepEqual(sniffImage(u(...png)), { format: "png", width: 65536, height: 512 });
  assert.deepEqual(sniffImage(u(9, 9, 0x47, 0x49, 0x46, 0x38, 0x37, 0x61, 0x40, 1, 0xf0, 0).subarray(2)),
    { format: "gif", width: 320, height: 240 });
});

test("sniff jpeg skips segments, fill bytes and standalone markers", () => {
  const b = u(0xff, 0xd8, 0xff, 0xd0, 0xff, 0xc4, 0, 4, 1, 2, 0xff, 0xff, 0xff, 0xc2, 0, 17, 8, 0, 100, 0, 200);
  assert.deepEqual(sniffImage(b), { format: "jpeg", width: 200, height: 100 });
});

test("sniff rejects malformed input", () => {
  const frame = [0xff, 0xc0, 0, 17, 8, 0, 100, 0, 200];
  const bad = [
    png.slice(0, 23),
    [0xff, 0xd8, 0xff, 0xda, 0, 2, ...frame],
    [0xff, 0xd8, 0xff, 0xe0, 0, 1, ...frame],
    [0xff, 0xd8, 0x00, ...frame],
    [0xff, 0xd8, ...frame.slice(0, 8)],
    [0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 1, 0],
    [],
  ];
  assert.deepEqual(bad.map((b) => sniffImage(u(...b))), bad.map(() => null));
});

test("globs: wildcards, globstar, braces, literals", () => {
  assert.deepEqual(selectFiles(["a/b", "a/x/y/b", "ab", "a/xb", "a/b"], ["a/**/b"], []), ["a/b", "a/x/y/b"]);
  assert.deepEqual(selectFiles(["a", "a/x/y", "b"], ["a/**"], []), ["a", "a/x/y"]);
  assert.deepEqual(selectFiles(["p.jpg", "p.jpeg", "p.JPG", "d/p.jpg"], ["*.{jpg,jp?g}"], []), ["p.jpg", "p.jpeg"]);
  assert.deepEqual(selectFiles(["x(1)+[a].png", "x1a.png", "a,b", "p", "p-2"], ["x(1)+[a].png", "a,b", "p{,-?}"], []),
    ["x(1)+[a].png", "a,b", "p", "p-2"]);
});

test("globs: hidden segments", () => {
  const paths = [".a.png", "d/.h/b.png", "c.png"];
  assert.deepEqual(selectFiles(paths, ["**/*.png", "{.a,z}.png", "?a.png"], []), ["c.png"]);
  assert.deepEqual(selectFiles(paths, [".*.png", "d/.h/*"], []), [".a.png", "d/.h/b.png"]);
});

test("globs: empty include and invalid patterns", () => {
  assert.deepEqual(selectFiles(["a"], [], []), []);
  for (const p of ["a**", "{a", "a}", "{a,{b}}", "{a/b,c}"]) assert.throws(() => selectFiles([], [p], []), Error);
  assert.throws(() => selectFiles([], [], ["**.png"]), Error);
});

test("variants", () => {
  assert.deepEqual(planVariants({ width: 1000, height: 500 }, [800, 1600, 400, 400]),
    [{ width: 400, height: 200 }, { width: 800, height: 400 }, { width: 1000, height: 500 }]);
  assert.deepEqual(planVariants({ width: 1000, height: 1 }, [100]), [{ width: 100, height: 1 }]);
  assert.deepEqual(planVariants({ width: 400, height: 301 }, [200]), [{ width: 200, height: 151 }]);
  assert.deepEqual(planVariants({ width: 400, height: 300 }, []), []);
  assert.throws(() => planVariants({ width: 400, height: 300 }, [1.5]), RangeError);
  assert.throws(() => planVariants({ width: 0, height: 300 }, [10]), RangeError);
});

test("quality search is correct and frugal", () => {
  for (const limit of [100, 150, 3700, 9999, 10000, 20000]) {
    const calls: number[] = [];
    const r = findQuality((q) => (calls.push(q), q * 100), { maxBytes: limit, minQuality: 1, maxQuality: 100 });
    const q = Math.min(100, Math.floor(limit / 100));
    assert.deepEqual(r, { quality: q, bytes: q * 100, withinBudget: true });
    assert.ok(calls.length <= 8 && new Set(calls).size === calls.length && calls.every((c) => c >= 1 && c <= 100));
  }
});

test("quality search: nothing fits and bad options", () => {
  assert.deepEqual(findQuality((q) => q * 100, { maxBytes: 10, minQuality: 40, maxQuality: 90 }),
    { quality: 40, bytes: 4000, withinBudget: false });
  let calls = 0;
  const spy = () => ++calls;
  assert.throws(() => findQuality(spy, { maxBytes: 1, minQuality: 5, maxQuality: 4 }), RangeError);
  assert.throws(() => findQuality(spy, { maxBytes: -1, minQuality: 1, maxQuality: 4 }), RangeError);
  assert.throws(() => findQuality(spy, { maxBytes: 1, minQuality: 1, maxQuality: 101 }), RangeError);
  assert.equal(calls, 0);
});

test("incremental reasons and order", () => {
  const sources = ["n", "constructor", "h", "c", "m", "s"].map((path) => ({ path, hash: "1" }));
  const r = planIncremental(sources,
    { h: e("0", "old", "gone"), c: e("1", "old", "gone"), m: e("1", "k", "s.o", "gone"), s: e("1", "k", "s.o") },
    "k", ["s.o"]);
  assert.deepEqual(r, {
    process: [{ path: "n", reason: "new" }, { path: "constructor", reason: "new" }, { path: "h", reason: "changed" },
      { path: "c", reason: "config" }, { path: "m", reason: "missing-output" }],
    skip: ["s"],
    remove: [],
  });
});

test("incremental removals and duplicates", () => {
  const r = planIncremental([{ path: "a", hash: "1" }],
    { a: e("1", "k", "shared"), x: e("1", "k", "z", "shared", "B"), y: e("1", "k", "z", "a2", "absent") },
    "k", ["shared", "z", "B", "a2"]);
  assert.deepEqual(r.remove, ["B", "a2", "z"]);
  assert.throws(() => planIncremental([{ path: "a", hash: "1" }, { path: "a", hash: "2" }], {}, "k", []), Error);
});

test("schedule backfills under the memory limit", () => {
  assert.deepEqual(scheduleBatch([j("a", 60, 10), j("b", 60, 5), j("c", 40, 4)], { workers: 2, memoryLimitMb: 100 }),
    { timeline: [t("a", 0, 0, 10), t("c", 1, 0, 4), t("b", 0, 10, 15)], makespanMs: 15 });
});

test("schedule releases all simultaneous finishes first", () => {
  assert.deepEqual(scheduleBatch([j("a", 50, 5), j("b", 50, 5), j("c", 100, 2), j("d", 0, 1)],
    { workers: 2, memoryLimitMb: 100 }).timeline,
    [t("a", 0, 0, 5), t("b", 1, 0, 5), t("c", 0, 5, 7), t("d", 1, 5, 6)]);
});

test("schedule oversized jobs run alone", () => {
  assert.deepEqual(scheduleBatch([j("a", 10, 4), j("big", 500, 3), j("b", 10, 6), j("c", 0, 1)],
    { workers: 2, memoryLimitMb: 100 }).timeline,
    [t("a", 0, 0, 4), t("b", 1, 0, 6), t("c", 0, 4, 5), t("big", 0, 6, 9)]);
});

test("schedule empty and errors", () => {
  assert.deepEqual(scheduleBatch([], { workers: 1, memoryLimitMb: 1 }), { timeline: [], makespanMs: 0 });
  assert.throws(() => scheduleBatch([], { workers: 0, memoryLimitMb: 1 }), RangeError);
  assert.throws(() => scheduleBatch([j("a", 1, 0)], { workers: 1, memoryLimitMb: 1 }), RangeError);
  assert.throws(() => scheduleBatch([j("a", 1, 1), j("a", 1, 1)], { workers: 1, memoryLimitMb: 1 }), Error);
});
