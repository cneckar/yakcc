import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resolveRange, previousPeriod, bucketSeries, filterPoints, breakdown, drillDown, formatMetric,
} from "../src/index.ts";

const T = (s: string) => Date.parse((s.length === 10 ? s + "T00:00" : s) + "Z");
const R = (a: string, b: string) => ({ from: T(a), to: T(b) });
const p = (t: string, value: number) => ({ timestamp: T(t), value, dimensions: {} });
const q = (c: string, value: number) => ({ timestamp: 1, value, dimensions: { country: c } });

test("resolveRange", () => {
  const now = T("2024-03-15T10:30");
  assert.deepEqual(resolveRange("last24h", now), { from: T("2024-03-14T10:30"), to: now });
  assert.deepEqual(resolveRange("last7d", now), R("2024-03-09", "2024-03-16"));
  assert.deepEqual(resolveRange("last30d", now), R("2024-02-15", "2024-03-16"));
  assert.deepEqual(resolveRange("monthToDate", now), R("2024-03-01", "2024-03-16"));
  assert.deepEqual(resolveRange("previousMonth", T("2024-01-31T23:00")), R("2023-12-01", "2024-01-01"));
  assert.throws(() => resolveRange("lastYear", 0), RangeError);
});

test("previousPeriod", () => {
  assert.deepEqual(previousPeriod(R("2024-03-01", "2024-04-01")), R("2024-01-30", "2024-03-01"));
});

test("bucketSeries: gaps, boundaries, order", () => {
  const pts = [p("2024-03-03T00:00", 7), p("2024-03-01T20:00", 3), p("2024-03-04", 50), p("2024-03-01T05:00", 2)];
  assert.deepEqual(bucketSeries(pts, R("2024-03-01", "2024-03-04"), "day", "sum"), [
    { start: T("2024-03-01"), value: 5 },
    { start: T("2024-03-02"), value: 0 },
    { start: T("2024-03-03"), value: 7 },
  ]);
});

test("bucketSeries: weeks start Monday, points outside range excluded", () => {
  const pts = [p("2024-03-12", 100), p("2024-03-15", 4), p("2024-03-17T23:00", 8)];
  assert.deepEqual(bucketSeries(pts, R("2024-03-13", "2024-03-19"), "week", "avg"), [
    { start: T("2024-03-11"), value: 6 },
    { start: T("2024-03-18"), value: null },
  ]);
});

test("bucketSeries: months, aggregations, non-finite ignored", () => {
  const pts = [p("2024-01-20", 4), p("2024-01-25", NaN), p("2024-01-26", Infinity), p("2024-01-30", -2)];
  const r = R("2024-01-15", "2024-03-01");
  const values = (a: "min" | "max" | "avg") => bucketSeries(pts, r, "month", a).map((b) => b.value);
  assert.deepEqual(bucketSeries(pts, r, "month", "count"), [
    { start: T("2024-01-01"), value: 2 },
    { start: T("2024-02-01"), value: 0 },
  ]);
  assert.deepEqual([values("min"), values("max"), values("avg")], [[-2, null], [4, null], [1, null]]);
});

test("bucketSeries: hours and degenerate ranges", () => {
  const hours = bucketSeries([], R("2024-03-01T01:30", "2024-03-01T03:00"), "hour", "sum");
  assert.deepEqual(hours.map((b) => b.start), [T("2024-03-01T01:00"), T("2024-03-01T02:00")]);
  assert.deepEqual(bucketSeries([], { from: 10, to: 10 }, "day", "sum"), []);
  assert.throws(() => bucketSeries([], { from: 11, to: 10 }, "day", "sum"), RangeError);
});

test("filterPoints", () => {
  const a = { timestamp: 1, value: 1, dimensions: { country: "CZ", device: "mobile" } };
  const b = { timestamp: 2, value: 2, dimensions: { country: "DE" } };
  const input = [a, b];
  assert.deepEqual(filterPoints(input, { country: ["CZ", "DE"], device: ["mobile"] }), [a]);
  assert.deepEqual(filterPoints(input, { device: [] }), [a, b]);
  assert.deepEqual(filterPoints(input, { country: ["cz"] }), []);
  assert.deepEqual(filterPoints([b, a], { country: ["CZ", "DE"] }), [b, a]);
  assert.notEqual(filterPoints(input, {}), input);
});

test("breakdown: top groups and Other", () => {
  assert.deepEqual(breakdown([q("PL", 1), q("DE", 3), q("AT", 1), q("CZ", 2), q("CZ", 3)], "country", 2), [
    { key: "CZ", total: 5, share: 0.5, isOther: false },
    { key: "DE", total: 3, share: 0.3, isOther: false },
    { key: "Other", total: 2, share: 0.2, isOther: true },
  ]);
  const rows = breakdown([q("Other", 2), q("x", 3), q("y", 3), q("z", 3)], "country", 2);
  assert.deepEqual(rows.map((r) => [r.key, r.total, r.isOther]),
    [["x", 3, false], ["y", 3, false], ["Other", 5, true]]);
});

test("breakdown: ties, missing dimension, zero sum, errors", () => {
  assert.deepEqual(breakdown([q("a", 1), q("Z", 1)], "country", 5).map((r) => r.key), ["Z", "a"]);
  assert.deepEqual(breakdown([q("a", 1), q("b", NaN)], "device", 1),
    [{ key: "(none)", total: 1, share: 1, isOther: false }]);
  assert.deepEqual(breakdown([q("a", 2), q("b", -2)], "country", 5).map((r) => r.share), [0, 0]);
  assert.deepEqual(breakdown([q("a", NaN)], "country", 3), []);
  assert.throws(() => breakdown([], "country", 0), RangeError);
  assert.throws(() => breakdown([], "country", 1.5), RangeError);
});

test("drillDown", () => {
  const year = R("2024-01-01", "2025-01-01");
  assert.deepEqual(drillDown(T("2024-02-01"), "month", year),
    { range: R("2024-02-01", "2024-03-01"), granularity: "day" });
  assert.deepEqual(drillDown(T("2024-03-11"), "week", R("2024-03-13", "2024-03-16")),
    { range: R("2024-03-13", "2024-03-16"), granularity: "day" });
  assert.deepEqual(drillDown(T("2024-03-11"), "day", year),
    { range: R("2024-03-11", "2024-03-12"), granularity: "hour" });
  assert.equal(drillDown(T("2024-03-11T05:00"), "hour", year), null);
  assert.equal(drillDown(T("2024-03-11"), "day", R("2024-03-12", "2024-03-20")), null);
  assert.throws(() => drillDown(T("2024-03-12"), "week", year), RangeError);
  assert.throws(() => drillDown(T("2024-03-11T05:30"), "hour", year), RangeError);
});

test("formatMetric: abbreviation and units", () => {
  assert.deepEqual(
    [1250, -1250, 999.96, 1.5e12].map((v) => formatMetric(v, "number")),
    ["1.3K", "-1.3K", "1K", "1500B"]);
  assert.deepEqual(
    [999960, -2000000].map((v) => formatMetric(v, "currency")),
    ["$1M", "-$2M"]);
});

test("formatMetric: percent, zero and missing", () => {
  assert.equal(formatMetric(1500, "percent"), "1500%");
  assert.equal(formatMetric(-0.04, "currency"), "$0");
  assert.equal(formatMetric(null, "number"), "—");
  assert.equal(formatMetric(Infinity, "percent"), "—");
});
