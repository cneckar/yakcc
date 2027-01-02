import { test } from "node:test";
import assert from "node:assert/strict";
import { planSync, dedupeTexts, expandVectors, packBatches, retryDelay, prepareVector, flattenMetadata } from "../src/index.ts";

const rec = (s: string) => {
  const [id, documentId, contentHash, metadataHash] = s.split("/");
  return { id, documentId, contentHash, metadataHash };
};
const close = (a: number[], b: number[]) => {
  assert.ok(a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) < 1e-9), `${a} vs ${b}`);
};
const items = (...n: number[]) => n.map((tokens) => ({ tokens }));

test("planSync classifies and removes stale chunks", () => {
  const existing = ["a/d1/h1/m1", "b/d1/h2/m1", "c/d1/h3/m1", "z/d2/h9/m1"].map(rec);
  assert.deepEqual(planSync(existing, ["a/d1/h1/m1", "b/d1/h2/m2", "n/d1/h4/m1"].map(rec)),
    { embed: ["n"], updateMetadata: ["b"], remove: ["c"], unchanged: ["a"] });
});

test("planSync order, content precedence, removed documents", () => {
  const existing = ["c/d1/h/m", "a/d1/h/m", "b/d1/h/m", "z/d2/h/m"].map(rec);
  assert.deepEqual(planSync(existing, ["b/d1/new/new", "n/d3/h/m"].map(rec), ["d2"]),
    { embed: ["b", "n"], updateMetadata: [], remove: ["c", "a", "z"], unchanged: [] });
  assert.deepEqual(planSync([rec("z/d2/h/m")], []).remove, []);
});

test("planSync rejects duplicate incoming ids", () => {
  assert.throws(() => planSync([], ["a/d/h/m", "a/d/h/m"].map(rec)), Error);
});

test("dedupeTexts", () => {
  assert.deepEqual(dedupeTexts(["a", "b", "a"]), { unique: ["a", "b"], positions: [0, 1, 0] });
  assert.deepEqual(dedupeTexts(["x", "X", "x ", "\u00e9", "e\u0301"]).positions, [0, 1, 2, 3, 4]);
});

test("expandVectors", () => {
  assert.deepEqual(expandVectors([[1, 2], [3, 4]], [1, 0, 1]), [[3, 4], [1, 2], [3, 4]]);
  const input = [[5]];
  const out = expandVectors(input, [0, 0]);
  out[0][0] = 9;
  assert.deepEqual(out[1], [5]);
  assert.deepEqual(input, [[5]]);
  assert.throws(() => expandVectors([[1]], [1]), RangeError);
  assert.throws(() => expandVectors([[1]], [0.5]), RangeError);
});

test("packBatches", () => {
  assert.deepEqual(packBatches(items(4, 5, 3, 8), { maxItems: 10, maxTokens: 10 }), [items(4, 5), items(3), items(8)]);
  assert.deepEqual(packBatches(items(1, 1, 1), { maxItems: 2, maxTokens: 100 }), [items(1, 1), items(1)]);
  assert.deepEqual(packBatches(items(10, 0, 6, 4), { maxItems: 5, maxTokens: 10 }), [items(10, 0), items(6, 4)]);
  assert.deepEqual(packBatches([], { maxItems: 1, maxTokens: 1 }), []);
});

test("packBatches errors", () => {
  assert.throws(() => packBatches([], { maxItems: 0, maxTokens: 10 }), RangeError);
  assert.throws(() => packBatches([], { maxItems: 1, maxTokens: 1.5 }), RangeError);
  assert.throws(() => packBatches(items(11), { maxItems: 5, maxTokens: 10 }), RangeError);
  assert.throws(() => packBatches(items(-1), { maxItems: 5, maxTokens: 10 }), RangeError);
});

test("retryDelay", () => {
  const p = { baseMs: 100, maxMs: 1000, maxAttempts: 8 };
  assert.equal(retryDelay(3, p, { random: 0.5 }), 300);
  assert.equal(retryDelay(6, p, { random: 0 }), 500);
  assert.equal(retryDelay(1, p, { random: 0.999 }), 99);
  assert.equal(retryDelay(1, p, { random: 0, retryAfterMs: 2000 }), 2000);
  assert.equal(retryDelay(3, p, { random: 0.5, retryAfterMs: 10 }), 300);
  assert.equal(retryDelay(8, p, { random: 0, retryAfterMs: 5 }), null);
  assert.throws(() => retryDelay(0, p, { random: 0 }), RangeError);
});

test("prepareVector", () => {
  const v = [3, 4];
  close(prepareVector(v, 2), [0.6, 0.8]);
  assert.deepEqual(v, [3, 4]);
  close(prepareVector([0, -2, 0], 3), [0, -1, 0]);
  assert.throws(() => prepareVector([1], 2), RangeError);
  assert.throws(() => prepareVector([1, NaN], 2), RangeError);
  assert.throws(() => prepareVector([0, 0], 2), RangeError);
});

test("flattenMetadata keeps, flattens and omits", () => {
  assert.deepEqual(flattenMetadata({ title: "A", page: { from: 1, to: 2 }, note: null }),
    { title: "A", "page.from": 1, "page.to": 2 });
  assert.deepEqual(flattenMetadata({ tags: ["x"], at: new Date(0), extra: {} }),
    { tags: ["x"], at: "1970-01-01T00:00:00.000Z" });
  assert.deepEqual(flattenMetadata({ a: { b: { c: false } }, e: "", l: [], u: undefined, n: NaN, i: Infinity, d: new Date("no") }),
    { "a.b.c": false, e: "", l: [] });
  assert.deepEqual(flattenMetadata({ "a.b": null, a: { b: 2 } }), { "a.b": 2 });
});

test("flattenMetadata errors", () => {
  assert.throws(() => flattenMetadata({ a: [1] }), TypeError);
  assert.throws(() => flattenMetadata({ a: new Map() }), TypeError);
  assert.throws(() => flattenMetadata({ "a.b": 1, a: { b: 2 } }), Error);
});
