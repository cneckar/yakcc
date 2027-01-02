import { test } from "node:test";
import assert from "node:assert/strict";
import {
  calibrate, aggregate, applyDeadband, enqueue, buildBatches, buildTopic, backoffDelay,
} from "../src/index.ts";

const r = (timestamp: number, value: number, sensorId = "t") => ({ sensorId, timestamp, value });
const cal = { scale: 0.5, offset: -10, min: 0, max: 50 };

test("calibrate: computes, bounds inclusive, no clamping", () => {
  assert.deepEqual(calibrate(100, cal), { value: 40, quality: "ok" });
  assert.deepEqual([calibrate(20, cal), calibrate(120, cal)], [{ value: 0, quality: "ok" }, { value: 50, quality: "ok" }]);
  assert.deepEqual([calibrate(200, cal), calibrate(0, cal)], [{ value: 90, quality: "out_of_range" }, { value: -10, quality: "out_of_range" }]);
});

test("calibrate: invalid input and range check", () => {
  assert.deepEqual([calibrate(NaN, cal), calibrate(Infinity, cal)], [{ value: null, quality: "invalid" }, { value: null, quality: "invalid" }]);
  assert.throws(() => calibrate(NaN, { ...cal, min: 51 }), RangeError);
  assert.deepEqual(calibrate(20, { ...cal, max: 0 }), { value: 0, quality: "ok" });
});

test("aggregate: windows and statistics", () => {
  assert.deepEqual(aggregate([r(100, 2), r(900, 4), r(1000, 8)], 1000), [
    { sensorId: "t", start: 0, count: 2, min: 2, max: 4, mean: 3, last: 4 },
    { sensorId: "t", start: 1000, count: 1, min: 8, max: 8, mean: 8, last: 8 },
  ]);
  assert.deepEqual(aggregate([], 10), []);
});

test("aggregate: ordering, non-finite, last", () => {
  const out = aggregate([r(15, 1, "a"), r(5, 1, "a"), r(6, 2, "B"), r(25, NaN, "a"), r(7, Infinity, "a")], 10);
  assert.deepEqual(out.map((w) => [w.start, w.sensorId, w.count]), [[0, "B", 1], [0, "a", 1], [10, "a", 1]]);
  assert.equal(aggregate([r(9, 5), r(3, 1)], 10)[0].last, 5);
  assert.equal(aggregate([r(3, 5), r(3, 1)], 10)[0].last, 1);
});

test("aggregate: bad window, input untouched", () => {
  assert.throws(() => aggregate([], 0), RangeError);
  assert.throws(() => aggregate([], 1.5), RangeError);
  const input = [r(20, 1), r(1, 2)];
  aggregate(input, 10);
  assert.deepEqual(input, [r(20, 1), r(1, 2)]);
});

test("applyDeadband: threshold against last published", () => {
  assert.deepEqual(
    applyDeadband([r(0, 20), r(1, 20.5), r(2, 21), r(3, 21.5), r(4, 20)], { threshold: 1, maxSilenceMs: Infinity }),
    [r(0, 20), r(3, 21.5), r(4, 20)],
  );
});

test("applyDeadband: heartbeat, sensors, non-finite", () => {
  assert.deepEqual(
    applyDeadband([r(0, 20), r(50, 20), r(100, 20), r(150, 20), r(200, 20)], { threshold: 5, maxSilenceMs: 100 }),
    [r(0, 20), r(100, 20), r(200, 20)],
  );
  assert.deepEqual(
    applyDeadband([r(0, NaN), r(1, 1), r(2, 1, "u"), r(3, Infinity), r(4, 1), r(101, 1)], { threshold: 0, maxSilenceMs: 100 }),
    [r(1, 1), r(2, 1, "u"), r(101, 1)],
  );
});

test("applyDeadband: bad options", () => {
  for (const [threshold, maxSilenceMs] of [[-1, 1], [Infinity, 1], [NaN, 1], [0, 0], [0, NaN]]) {
    assert.throws(() => applyDeadband([], { threshold, maxSilenceMs }), RangeError);
  }
});

test("enqueue", () => {
  const buf = [1, 2, 3];
  assert.deepEqual(enqueue(buf, [4, 5], 4), { buffer: [2, 3, 4, 5], dropped: 1 });
  assert.deepEqual(buf, [1, 2, 3]);
  assert.deepEqual(enqueue(["a"], ["b"], 5), { buffer: ["a", "b"], dropped: 0 });
  assert.deepEqual(enqueue([1, 2, 3], [], 2), { buffer: [2, 3], dropped: 1 });
  assert.deepEqual(enqueue([1], [2], 0), { buffer: [], dropped: 2 });
  assert.throws(() => enqueue([], [], -1), RangeError);
});

test("buildBatches: packing and exact limit", () => {
  const two = [{ ...r(1, 2, "a"), extra: true }, r(2, 3, "a")];
  const joined = '[{"id":"a","t":1,"v":2},{"id":"a","t":2,"v":3}]';
  assert.deepEqual(buildBatches(two, joined.length), { payloads: [joined], rejected: [] });
  assert.deepEqual(buildBatches(two, joined.length - 1), {
    payloads: ['[{"id":"a","t":1,"v":2}]', '[{"id":"a","t":2,"v":3}]'], rejected: [],
  });
});

test("buildBatches: UTF-8, rejects, errors", () => {
  // this single-reading payload is 24 characters but 25 bytes
  assert.deepEqual(buildBatches([r(1, 2, "é")], 24), { payloads: [], rejected: [r(1, 2, "é")] });
  const long = r(2, 3, "x".repeat(100));
  assert.deepEqual(buildBatches([r(1, 2, "a"), long, r(3, 4, "a")], 60), {
    payloads: ['[{"id":"a","t":1,"v":2},{"id":"a","t":3,"v":4}]'], rejected: [long],
  });
  assert.deepEqual(buildBatches([], 10), { payloads: [], rejected: [] });
  assert.throws(() => buildBatches([], 0), RangeError);
});

test("buildTopic: joining", () => {
  assert.equal(buildTopic("/site//line1/", "pi-7", "temp"), "site/line1/pi-7/temp");
  assert.equal(buildTopic("//", "pi 7", "temp"), "pi 7/temp");
});

test("buildTopic: errors", () => {
  for (const [p, d, s] of [["a", "", "s"], ["a", "d", "x/y"], ["a/+", "d", "s"], ["a", "d#", "s"], ["a", "d", "s\u0000"]]) {
    assert.throws(() => buildTopic(p, d, s), Error);
  }
});

test("backoffDelay", () => {
  const o = { baseMs: 1000, maxMs: 30000, jitter: 0.5 };
  assert.equal(backoffDelay(1, o, 0), 1000);
  assert.equal(backoffDelay(10, o, 0.5), 22500);
  assert.equal(backoffDelay(5000, o, 0), 30000);
  assert.equal(backoffDelay(1, { baseMs: 999, maxMs: 999, jitter: 0.5 }, 0.5), 749);
});

test("backoffDelay: errors", () => {
  const o = { baseMs: 10, maxMs: 100, jitter: 0 };
  const bad: [number, typeof o, number][] = [
    [0, o, 0], [1.5, o, 0], [1, { ...o, baseMs: 0 }, 0], [1, { ...o, maxMs: 9 }, 0], [1, { ...o, jitter: 1.1 }, 0], [1, o, 1],
  ];
  for (const [attempt, options, random] of bad) {
    assert.throws(() => backoffDelay(attempt, options, random), RangeError);
  }
});
