import { test } from "node:test";
import assert from "node:assert/strict";
import { validateEvent, deduplicate, flattenProperties, partitionEvents, batchRows, retryDelay } from "../src/index.ts";

const NOW = 1700000000000;
const base = { eventId: "e1", type: "page_view", userId: "u1", timestamp: NOW };
const errorsFor = (patch: object) => {
  const r: any = validateEvent({ ...base, ...patch }, NOW);
  return r.ok ? [] : r.errors;
};

test("validateEvent accepts and normalizes", () => {
  assert.deepStrictEqual(
    validateEvent({ eventId: " e1 ", type: " page_view ", userId: "  ", anonymousId: " a1 ", timestamp: "2023-11-14T22:13:20.000Z", extra: 1 }, NOW),
    { ok: true, event: { eventId: "e1", type: "page_view", userId: null, anonymousId: "a1", timestamp: NOW, properties: {} } });
});

test("validateEvent errors", () => {
  assert.deepStrictEqual(validateEvent([], NOW), { ok: false, errors: ["input"] });
  assert.deepStrictEqual(validateEvent({ properties: null }, NOW), { ok: false, errors: ["eventId", "type", "identity", "timestamp", "properties"] });
  assert.deepStrictEqual(errorsFor({ eventId: "x".repeat(65), type: "Click" }), ["eventId", "type"]);
  assert.deepStrictEqual(errorsFor({ eventId: "x".repeat(64), type: "a".repeat(40) }), []);
  assert.deepStrictEqual(errorsFor({ type: "1abc" }), ["type"]);
  assert.deepStrictEqual(errorsFor({ anonymousId: 5 }), ["identity"]);
});

test("validateEvent timestamps", () => {
  assert.deepStrictEqual(errorsFor({ timestamp: NOW - 604800000 }), []);
  assert.deepStrictEqual(errorsFor({ timestamp: NOW - 604800001 }), ["timestamp"]);
  assert.deepStrictEqual(errorsFor({ timestamp: NOW + 300000 }), []);
  assert.deepStrictEqual(errorsFor({ timestamp: NOW + 300001 }), ["timestamp"]);
  assert.deepStrictEqual(errorsFor({ timestamp: NOW + 0.5 }), ["timestamp"]);
  assert.deepStrictEqual(errorsFor({ timestamp: "2023-11-14T22:13:20+00:00" }), ["timestamp"]);
  const march: any = validateEvent({ ...base, timestamp: "2023-02-30T00:00:00Z" }, Date.UTC(2023, 2, 2));
  assert.deepStrictEqual(march.errors, ["timestamp"]);
});

test("deduplicate", () => {
  const seen = new Map([["b", 900], ["old", 500]]);
  const r = deduplicate([{ eventId: "a", n: 1 }, { eventId: "b", n: 2 }, { eventId: "a", n: 3 }], seen, 1000, 500);
  assert.deepStrictEqual(r.unique, [{ eventId: "a", n: 1 }]);
  assert.deepStrictEqual(r.duplicates, [{ eventId: "b", n: 2 }, { eventId: "a", n: 3 }]);
  assert.deepStrictEqual([...r.seen].sort(), [["a", 1000], ["b", 900]]);
  assert.deepStrictEqual([...seen], [["b", 900], ["old", 500]]);
  assert.deepStrictEqual([...deduplicate([{ eventId: "old" }], seen, 1000, 500).seen].sort(), [["b", 900], ["old", 1000]]);
});

test("flattenProperties", () => {
  assert.deepStrictEqual(
    flattenProperties({ " Page--URL! ": "/a", utm: { Source: "x" }, tags: [{ A: 1 }], "??": 1, e: {}, u: undefined, z: null, f: false }),
    { page_url: "/a", utm__source: "x", tags: '[{"A":1}]', z: null, f: false });
  assert.deepStrictEqual(flattenProperties({ a: { b: { c: { D: 1 } } }, n: NaN, i: Infinity }), { a__b__c: '{"D":1}', n: null, i: null });
  assert.deepStrictEqual(flattenProperties({ a: { b: 1 }, a__b: 3, A: { B: 2 }, "X y": 1, x_y: 2 }), { a__b: 1, a_b: 3, x_y: 1 });
});

test("partitionEvents", () => {
  const a = { type: "view", timestamp: 3600000 };
  const b = { type: "view", timestamp: 0 };
  const c = { type: "view", timestamp: 3600001 };
  const d = { type: "click", timestamp: NOW };
  assert.deepStrictEqual(partitionEvents([a, b, c, d]), [
    { partition: "click/2023-11-14/22", events: [d] },
    { partition: "view/1970-01-01/00", events: [b] },
    { partition: "view/1970-01-01/01", events: [a, c] },
  ]);
  assert.deepStrictEqual(partitionEvents([]), []);
});

test("batchRows", () => {
  assert.deepStrictEqual(batchRows([{ a: 1 }, { a: 2 }, { a: 3 }], { maxRows: 10, maxBytes: 16 }), { batches: [[{ a: 1 }, { a: 2 }], [{ a: 3 }]], rejected: [] });
  assert.deepStrictEqual(batchRows([1, 2, 3], { maxRows: 2, maxBytes: 100 }), { batches: [[1, 2], [3]], rejected: [] });
  assert.deepStrictEqual(batchRows(["x", "too long", "y"], { maxRows: 5, maxBytes: 8 }), { batches: [["x", "y"]], rejected: ["too long"] });
  assert.deepStrictEqual(batchRows(["é"], { maxRows: 1, maxBytes: 4 }), { batches: [], rejected: ["é"] });
  assert.throws(() => batchRows([], { maxRows: 0, maxBytes: 10 }), RangeError);
  assert.throws(() => batchRows([], { maxRows: 1, maxBytes: 1.5 }), RangeError);
});

test("retryDelay", () => {
  const p = { baseMs: 100, maxMs: 1000, maxAttempts: 6 };
  assert.equal(retryDelay(1, p, 0), 50);
  assert.equal(retryDelay(3, p, 0.5), 300);
  assert.equal(retryDelay(5, p, 0.999), 999);
  assert.equal(retryDelay(6, p, 0.5), null);
  assert.throws(() => retryDelay(0, p, 0.5), RangeError);
  assert.throws(() => retryDelay(1, p, 1), RangeError);
});
