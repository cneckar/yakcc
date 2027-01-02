import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveRange, counterRates, niceTicks, topSeries, findBreaches, drillInto } from "../src/index.ts";

const T = (s: string) => Date.parse(s);
const now = T("2024-03-13T15:30:45.500Z");
const R = (from: string, to: string, at = now) => resolveRange({ from, to }, at);
const r = (from: string, to: string) => ({ from: T(from), to: T(to) });

test("resolveRange relative and rounding", () => {
  assert.deepEqual(R("now-2h", "now"), r("2024-03-13T13:30:45.500Z", "2024-03-13T15:30:45.500Z"));
  assert.deepEqual(R("now-1w/w", "now-1w/w"), r("2024-03-04T00:00:00Z", "2024-03-11T00:00:00Z"));
  assert.deepEqual(R("now-90s/m", "now-0d/h"), r("2024-03-13T15:29:00Z", "2024-03-13T16:00:00Z"));
  assert.deepEqual(R("now/d", "now/d", T("2024-03-11T00:00:00Z")), r("2024-03-11T00:00:00Z", "2024-03-12T00:00:00Z"));
});

test("resolveRange dates and errors", () => {
  assert.deepEqual(R("2024-02-28", "2024-02-29"), r("2024-02-28T00:00:00Z", "2024-03-01T00:00:00Z"));
  for (const bad of ["2023-02-29", "now - 1d", "now-1y", "NOW", "now+1d", "now-d"]) {
    assert.throws(() => R(bad, "now"), RangeError, bad);
  }
  assert.throws(() => R("now", "now"), RangeError);
});

test("counterRates", () => {
  assert.deepEqual(
    counterRates([{ t: 0, v: 100 }, { t: 10000, v: 150 }, { t: 20000, v: 30 }], 10000),
    [{ t: 10000, rate: 5 }, { t: 20000, rate: 3 }],
  );
  assert.deepEqual(
    counterRates([{ t: 0, v: 9 }, { t: 2000, v: 10 }, { t: 9000, v: 1 }], 5000),
    [{ t: 2000, rate: 0.5 }, { t: 9000, rate: null }],
  );
  assert.deepEqual(counterRates([{ t: 0, v: 1 }], 5), []);
  assert.throws(() => counterRates([], 0), RangeError);
  assert.throws(() => counterRates([{ t: 1, v: 1 }, { t: 1, v: 2 }], 5), RangeError);
  assert.throws(() => counterRates([{ t: 1, v: -1 }], 5), RangeError);
});

test("niceTicks", () => {
  assert.deepEqual(niceTicks(3, 97, 6), [0, 20, 40, 60, 80, 100]);
  assert.deepEqual(niceTicks(0, 0.3, 4), [0, 0.1, 0.2, 0.3]);
  assert.deepEqual(niceTicks(7, 7, 5), [6, 6.5, 7, 7.5, 8]);
  assert.deepEqual(niceTicks(-0.5, 9, 3), [-10, 0, 10]);
  assert.deepEqual(niceTicks(-4, -0, 3), [-4, -2, 0]);
});

test("niceTicks errors", () => {
  assert.throws(() => niceTicks(2, 1, 5), RangeError);
  assert.throws(() => niceTicks(0, Infinity, 5), RangeError);
  assert.throws(() => niceTicks(0, 1, 2), RangeError);
});

const s = (name: string, ...p: [number, number | null][]) => ({ name, points: p.map(([t, v]) => ({ t, v })) });

test("topSeries merges the rest", () => {
  const input = [s("a", [3, 1], [1, null]), s("big", [1, 100]), s("c", [2, null], [3, 4], [1, null])];
  const copy = structuredClone(input);
  assert.deepEqual(topSeries(input, 1), [s("big", [1, 100]), s("Other", [1, null], [2, null], [3, 5])]);
  assert.deepEqual(input, copy);
  assert.deepEqual(topSeries([s("a", [1, 5]), s("b", [1, 4])], 0, "rest"), [s("rest", [1, 9])]);
});

test("topSeries order and errors", () => {
  const names = topSeries([s("a", [1, 2]), s("B", [1, 2]), s("n", [1, null])], 3).map((x) => x.name);
  assert.deepEqual(names, ["B", "a", "n"]);
  assert.deepEqual(topSeries([s("x", [1, 2]), s("y", [1, 1])], 1), [s("x", [1, 2]), s("Other", [1, 1])]);
  assert.throws(() => topSeries([], -1), RangeError);
  assert.throws(() => topSeries([s("a"), s("a")], 5), RangeError);
});

const pts = s("", [0, 5], [10, 12], [20, 15], [30, 10], [40, 11]).points;
const o = { threshold: 10, direction: "above" as const, minDurationMs: 0, maxGapMs: 10 };

test("findBreaches", () => {
  assert.deepEqual(findBreaches(pts, o), [
    { start: 10, end: 20, peak: 15, count: 2 },
    { start: 40, end: 40, peak: 11, count: 1 },
  ]);
  assert.deepEqual(findBreaches(pts, { ...o, minDurationMs: 10 }), [{ start: 10, end: 20, peak: 15, count: 2 }]);
  assert.deepEqual(findBreaches(pts, { ...o, threshold: 12, direction: "below", minDurationMs: 5 }), [
    { start: 30, end: 40, peak: 10, count: 2 },
  ]);
  assert.deepEqual(findBreaches(s("", [0, 20], [5, null], [10, 20], [30, 25]).points, o), [
    { start: 0, end: 0, peak: 20, count: 1 },
    { start: 10, end: 10, peak: 20, count: 1 },
    { start: 30, end: 30, peak: 25, count: 1 },
  ]);
});

const D = (a: string, b: string, at: string) => drillInto(r(a, b), T(at));
const u = (a: string, b: string, unit: string) => ({ ...r(a, b), unit });

test("drillInto", () => {
  assert.deepEqual(
    D("2024-01-01T00:00:00Z", "2025-01-01T00:00:00Z", "2024-02-10T12:00:00Z"),
    u("2024-02-01T00:00:00Z", "2024-03-01T00:00:00Z", "month"),
  );
  assert.deepEqual(
    D("2024-03-05T22:00:00Z", "2024-03-07T00:00:00Z", "2024-03-05T23:00:00Z"),
    u("2024-03-05T22:00:00Z", "2024-03-06T00:00:00Z", "day"),
  );
  assert.deepEqual(
    D("2024-02-01T00:00:00Z", "2024-03-01T00:00:00Z", "2024-02-29T08:00:00Z"),
    u("2024-02-29T00:00:00Z", "2024-03-01T00:00:00Z", "day"),
  );
  assert.deepEqual(
    D("2023-01-01T00:00:00Z", "2025-06-01T00:00:00Z", "2023-07-01T00:00:00Z"),
    u("2023-01-01T00:00:00Z", "2024-01-01T00:00:00Z", "year"),
  );
  assert.deepEqual(
    D("2024-01-01T10:00:00Z", "2024-01-01T10:02:00Z", "2024-01-01T10:01:30Z"),
    u("2024-01-01T10:01:00Z", "2024-01-01T10:02:00Z", "minute"),
  );
  assert.equal(D("2024-01-01T10:00:00Z", "2024-01-01T10:01:00Z", "2024-01-01T10:00:30Z"), null);
});

test("drillInto errors", () => {
  assert.throws(() => drillInto({ from: 0, to: 100 }, 100), RangeError);
  assert.throws(() => drillInto({ from: 10, to: 100 }, 9), RangeError);
});
