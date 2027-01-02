import { test } from "node:test";
import assert from "node:assert/strict";
import { applyUpdates, diffFlags, readFlag, contextKey, loadCache, nextPollDelay, summarizeExposures } from "../src/index.ts";

test("applyUpdates versions and tombstones", () => {
  const store = { a: { version: 2, value: true } };
  assert.deepStrictEqual(applyUpdates(store, [{ key: "a", version: 2, value: false }, { key: "a", version: 1, deleted: true }]), { a: { version: 2, value: true } });
  assert.deepStrictEqual(applyUpdates(store, [{ key: "a", version: 3, deleted: true }, { key: "z", version: 1, deleted: true }]),
    { a: { version: 3, deleted: true }, z: { version: 1, deleted: true } });
  assert.deepStrictEqual(store, { a: { version: 2, value: true } });
  assert.deepStrictEqual(applyUpdates({ a: { version: 3, deleted: true } }, [{ key: "a", version: 4, value: 0 }]), { a: { version: 4, value: 0 } });
  assert.deepStrictEqual(applyUpdates({}, [{ key: "toString", version: 1, value: "y" }, { key: "toString", version: 1, value: "n" }]),
    { toString: { version: 1, value: "y" } });
});

test("diffFlags", () => {
  assert.deepStrictEqual(
    diffFlags(
      { a: { version: 1, value: 1 }, same: { version: 1, value: "s" }, gone: { version: 1, value: false }, d: { version: 1, deleted: true } },
      { a: { version: 1, value: "1" }, same: { version: 9, value: "s" }, B: { version: 1, value: false } },
    ),
    [{ key: "B", type: "added" }, { key: "a", type: "changed" }, { key: "gone", type: "removed" }],
  );
  assert.deepStrictEqual(diffFlags({ a: { version: 1, deleted: true } }, { a: { version: 2, value: true } }), [{ key: "a", type: "added" }]);
});

test("readFlag", () => {
  assert.deepStrictEqual(readFlag({ a: { version: 1, value: 0 } }, "a", 5), { value: 0, reason: "ok" });
  assert.deepStrictEqual(readFlag({ a: { version: 1, value: "true" } }, "a", false), { value: false, reason: "wrong_type" });
  assert.deepStrictEqual(readFlag({ a: { version: 1, deleted: true } }, "a", "d"), { value: "d", reason: "not_found" });
  assert.deepStrictEqual(readFlag({}, "toString", "d"), { value: "d", reason: "not_found" });
});

test("contextKey", () => {
  assert.equal(contextKey({ b: false, a: 0, c: "", d: [], e: undefined, f: null, B: "x" }),
    '[["B","x"],["a",0],["b",false],["c",""],["d",[]]]');
  assert.equal(contextKey({ id: "u", t: 1, g: ["z", "a"] }, ["t"]), '[["g",["z","a"]],["id","u"]]');
});

const policy = { freshMs: 100, maxStaleMs: 200 };
const cache = (o: object = {}) => JSON.stringify({ contextKey: "k", savedAt: 1000, flags: {}, ...o });

test("loadCache age", () => {
  assert.deepStrictEqual(loadCache(cache(), "k", 1100, policy), { store: {}, status: "fresh" });
  assert.deepStrictEqual(loadCache(cache(), "k", 500, policy), { store: {}, status: "fresh" });
  assert.deepStrictEqual(loadCache(cache(), "k", 1101, policy), { store: {}, status: "stale" });
  assert.deepStrictEqual(loadCache(cache(), "k", 1300, policy), { store: {}, status: "stale" });
  assert.equal(loadCache(cache(), "k", 1301, policy), null);
});

test("loadCache rejects bad input", () => {
  for (const raw of ["{oops", "null", "[]", "3", cache({ contextKey: "j" }), cache({ savedAt: "1000" }), cache({ flags: [] }), cache({ flags: null })]) {
    assert.equal(loadCache(raw, "k", 1000, policy), null, raw);
  }
});

test("loadCache filters entries", () => {
  const flags = {
    ok: { version: 0, value: "", deleted: false, extra: 1 },
    tomb: { version: 2, deleted: true, value: 5 },
    n: null, arr: [1], frac: { version: 1.5, value: 1 }, neg: { version: -1, value: 1 },
    obj: { version: 1, value: {} }, nul: { version: 1, value: null }, odd: { version: 1, value: 1, deleted: "yes" },
  };
  assert.deepStrictEqual(loadCache(cache({ flags }), "k", 1000, policy),
    { store: { ok: { version: 0, value: "" }, tomb: { version: 2, deleted: true } }, status: "fresh" });
});

const o = { baseIntervalMs: 1000, maxIntervalMs: 5000, jitterRatio: 0.5 };

test("nextPollDelay", () => {
  assert.equal(nextPollDelay(0, o, 0), 1000);
  assert.equal(nextPollDelay(0, o, 0.5), 750);
  assert.equal(nextPollDelay(1, o, 0), 2000);
  assert.equal(nextPollDelay(5000, o, 0), 5000);
  assert.equal(nextPollDelay(0, { ...o, baseIntervalMs: 999 }, 0.5), 749);
  assert.equal(nextPollDelay(0, o, 0, 500), 1000);
  assert.equal(nextPollDelay(3, o, 0, 9000), 9000);
  assert.throws(() => nextPollDelay(-1, o, 0), RangeError);
  assert.throws(() => nextPollDelay(1.5, o, 0), RangeError);
});

test("summarizeExposures", () => {
  const e = (flagKey: string, value: boolean | string, timestamp: number) => ({ flagKey, value, timestamp });
  assert.deepStrictEqual(
    summarizeExposures([e("b", true, 100), e("a", "true", 5), e("a", true, 99), e("a", "true", 0), e("B", true, 1)], 100),
    [
      { flagKey: "B", value: true, windowStart: 0, count: 1 },
      { flagKey: "a", value: "true", windowStart: 0, count: 2 },
      { flagKey: "a", value: true, windowStart: 0, count: 1 },
      { flagKey: "b", value: true, windowStart: 100, count: 1 },
    ],
  );
  assert.deepStrictEqual(summarizeExposures([], 10), []);
  assert.throws(() => summarizeExposures([], 0), RangeError);
  assert.throws(() => summarizeExposures([], 2.5), RangeError);
});
