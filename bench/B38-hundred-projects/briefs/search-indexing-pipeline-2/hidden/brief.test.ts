import { test } from "node:test";
import assert from "node:assert/strict";
import {
  coalesceChanges, canonicalize, planSync, chunkText, buildBatches, classifyBulkResults, advanceCheckpoint,
} from "../src/index.ts";

const del = (id: string) => ({ id, op: "delete" as const });

test("coalesce: highest version, first-appearance order", () => {
  assert.deepEqual(
    coalesceChanges([
      { id: "a", op: "upsert", version: 3, doc: { t: 1 } },
      { id: "b", op: "upsert", version: 1, doc: {} },
      { id: "a", op: "delete", version: 2 },
      { id: "b", op: "delete", version: 4 },
    ]),
    [{ id: "a", op: "upsert", version: 3, doc: { t: 1 } }, { id: "b", op: "delete", version: 4 }],
  );
});

test("coalesce: ties go to the later event; empty input", () => {
  assert.deepEqual(
    coalesceChanges([{ id: "a", op: "delete", version: 2 }, { id: "a", op: "upsert", version: 2, doc: { t: 2 } }]),
    [{ id: "a", op: "upsert", version: 2, doc: { t: 2 } }],
  );
  assert.deepEqual(coalesceChanges([]), []);
});

test("canonicalize: ordering and nesting", () => {
  assert.equal(canonicalize({ b: 1, a: [2, 1, { d: "x\n", c: null }] }), '{"a":[2,1,{"c":null,"d":"x\\n"}],"b":1}');
  assert.equal(canonicalize({ a: 1, "2": 2, "10": 3, B: 4 }), '{"10":3,"2":2,"B":4,"a":1}');
});

test("canonicalize: ignored keys and undefined", () => {
  assert.equal(
    canonicalize({ ts: 1, l: [{ ts: 2, k: "ts" }, "ts", undefined], u: undefined }, ["ts"]),
    '{"l":[{"k":"ts"},"ts",null]}',
  );
  assert.equal(canonicalize({ x: NaN, y: 1 }, ["x"]), '{"y":1}');
});

test("canonicalize: errors", () => {
  assert.throws(() => canonicalize({ a: [NaN] }), TypeError);
  assert.throws(() => canonicalize(-Infinity), TypeError);
  assert.throws(() => canonicalize({ a: 1n }), TypeError);
  assert.throws(() => canonicalize({ a: () => 1 }), TypeError);
  assert.throws(() => canonicalize(undefined), TypeError);
});

test("planSync: classification, sorting, ignored keys", () => {
  assert.deepEqual(
    planSync(
      [{ id: "b", doc: { y: 2, x: 1, ts: 5 } }, { id: "a", doc: {} }, { id: "B", doc: {} }, { id: "c", doc: { x: 2 } }],
      [
        { id: "z", fingerprint: "{}" },
        { id: "b", fingerprint: '{"x":1,"y":2}' },
        { id: "c", fingerprint: '{"x":1}' },
        { id: "Z", fingerprint: "{}" },
      ],
      ["ts"],
    ),
    { create: ["B", "a"], update: ["c"], delete: ["Z", "z"], unchanged: ["b"] },
  );
});

test("planSync: duplicate ids", () => {
  assert.throws(() => planSync([{ id: "a", doc: {} }, { id: "a", doc: {} }], []), Error);
  assert.throws(() => planSync([], [{ id: "a", fingerprint: "{}" }, { id: "a", fingerprint: "{}" }]), Error);
});

test("chunkText: overlap and stop at last word", () => {
  assert.deepEqual(chunkText(" a\tb\n\nc d ", { maxWords: 3, overlap: 2 }), [
    { index: 0, text: "a b c", startWord: 0, endWord: 3 },
    { index: 1, text: "b c d", startWord: 1, endWord: 4 },
  ]);
  assert.deepEqual(chunkText("hi, there.", { maxWords: 5, overlap: 1 }), [
    { index: 0, text: "hi, there.", startWord: 0, endWord: 2 },
  ]);
  assert.deepEqual(chunkText(" \n ", { maxWords: 2, overlap: 0 }), []);
});

test("chunkText: invalid options", () => {
  assert.throws(() => chunkText("a", { maxWords: 0, overlap: 0 }), RangeError);
  assert.throws(() => chunkText("a", { maxWords: 1.5, overlap: 0 }), RangeError);
  assert.throws(() => chunkText("", { maxWords: 2, overlap: 2 }), RangeError);
  assert.throws(() => chunkText("a", { maxWords: 2, overlap: -1 }), RangeError);
});

test("buildBatches: limits are inclusive", () => {
  const ops = [del("a"), del("b"), del("c")];
  assert.deepEqual(buildBatches(ops, { maxOps: 10, maxBytes: 50 }), {
    batches: [[del("a"), del("b")], [del("c")]],
    rejected: [],
  });
  assert.deepEqual(buildBatches(ops, { maxOps: 10, maxBytes: 49 }).batches, [[del("a")], [del("b")], [del("c")]]);
  assert.deepEqual(buildBatches([], { maxOps: 1, maxBytes: 1 }), { batches: [], rejected: [] });
});

test("buildBatches: oversize and UTF-8", () => {
  const accented = { id: "b", op: "upsert" as const, doc: { t: "é" } };
  assert.deepEqual(buildBatches([del("a"), accented], { maxOps: 5, maxBytes: 66 }).batches, [[del("a")], [accented]]);
  assert.deepEqual(buildBatches([del("a"), accented, del("c")], { maxOps: 5, maxBytes: 41 }), {
    batches: [[del("a")], [del("c")]],
    rejected: ["b"],
  });
  const huge = { id: "h", op: "upsert" as const, doc: { t: "x".repeat(100) } };
  assert.deepEqual(buildBatches([del("a"), huge, del("c")], { maxOps: 5, maxBytes: 50 }), {
    batches: [[del("a"), del("c")]],
    rejected: ["h"],
  });
  assert.throws(() => buildBatches([], { maxOps: 0, maxBytes: 10 }), RangeError);
  assert.throws(() => buildBatches([], { maxOps: 1, maxBytes: 2.5 }), RangeError);
});

test("classify: statuses", () => {
  const u = (id: string, status: number) => ({ id, op: "upsert" as const, status });
  assert.deepEqual(
    classifyBulkResults(
      [u("a", 200), u("b", 299), { ...del("c"), status: 404 }, u("d", 404), { ...del("e"), status: 409 }, u("f", 300), u("g", 599)],
      {},
      { maxAttempts: 2, baseDelayMs: 10, maxDelayMs: 100 },
    ),
    {
      succeeded: ["a", "b", "c"],
      superseded: ["e"],
      retry: [{ id: "g", attempt: 2, delayMs: 10 }],
      failed: [{ id: "d", status: 404, reason: "rejected" }, { id: "f", status: 300, reason: "rejected" }],
    },
  );
});

test("classify: backoff, cap and exhaustion", () => {
  const r = classifyBulkResults(
    ["a", "b", "c", "d"].map((id) => ({ id, op: "upsert" as const, status: 429 })),
    { a: 1, b: 2, c: 5, d: 9 },
    { maxAttempts: 7, baseDelayMs: 100, maxDelayMs: 1000 },
  );
  assert.deepEqual(r.retry, [
    { id: "a", attempt: 3, delayMs: 200 },
    { id: "b", attempt: 4, delayMs: 400 },
    { id: "c", attempt: 7, delayMs: 1000 },
  ]);
  assert.deepEqual(r.failed, [{ id: "d", status: 429, reason: "exhausted" }]);
  assert.deepEqual(
    classifyBulkResults([{ id: "x", op: "upsert", status: 500 }], {}, { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1 }).failed,
    [{ id: "x", status: 500, reason: "exhausted" }],
  );
});

test("checkpoint: advance, gaps, duplicates", () => {
  const state = { committed: 1, done: [4, 10] };
  const acked = [9, 2, 2, 0, 4];
  assert.deepEqual(advanceCheckpoint(state, acked), { committed: 2, done: [4, 9, 10] });
  assert.deepEqual([state, acked], [{ committed: 1, done: [4, 10] }, [9, 2, 2, 0, 4]]);
  assert.deepEqual(advanceCheckpoint({ committed: 2, done: [4, 5] }, [3]), { committed: 5, done: [] });
  assert.deepEqual(advanceCheckpoint({ committed: -1, done: [] }, []), { committed: -1, done: [] });
});

test("checkpoint: invalid offsets", () => {
  assert.throws(() => advanceCheckpoint({ committed: -1, done: [] }, [-1]), RangeError);
  assert.throws(() => advanceCheckpoint({ committed: -1, done: [] }, [0, 1.5]), RangeError);
});
