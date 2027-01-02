import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLine, parseLog, normalizePath, filterRecords, percentile, rollupByTime, topEndpoints } from "../src/index.ts";

const rec = (o: object = {}) => ({ timestamp: 0, ip: "1.2.3.4", method: "GET", path: "/", query: "", status: 200, bytes: 1, durationMs: 1, ...o });
const line = (o: Record<string, string> = {}) => {
  const f = { ts: "2024-03-01T12:00:00Z", ip: "10.0.0.1", method: "GET", target: "/a", status: "200", bytes: "5", dur: "1", ...o };
  return Object.values(f).join(" ");
};
const allNull = (field: string, values: string[]) => {
  assert.deepEqual(values.map(v => parseLine(line({ [field]: v }))), values.map(() => null), field);
};

test("parseLine valid", () => {
  assert.deepEqual(parseLine("2024-03-01T12:00:00Z 10.0.0.1 GET /users/42?full=1 200 512 12.5"),
    rec({ timestamp: 1709294400000, ip: "10.0.0.1", path: "/users/42", query: "full=1", bytes: 512, durationMs: 12.5 }));
  assert.deepEqual(parseLine("  1970-01-01T00:00:01.250Z\t192.168.0.255  POST /a 503 - 7  "),
    rec({ timestamp: 1250, ip: "192.168.0.255", method: "POST", path: "/a", status: 503, bytes: 0, durationMs: 7 }));
  assert.equal(parseLine(line({ target: "/a?b?c" }))?.query, "b?c");
  assert.equal(parseLine(line({ ts: "2024-02-29T00:00:00Z" }))?.timestamp, 1709164800000);
});

test("parseLine invalid", () => {
  assert.equal(parseLine("garbage"), null);
  assert.equal(parseLine(line() + " extra"), null);
  allNull("ts", ["2023-02-29T00:00:00Z", "2024-03-01T24:00:00Z", "2024-03-01T12:00:00+00:00", "2024-03-01T12:00:00.5Z", "1969-12-31T23:59:59Z"]);
  allNull("ip", ["256.0.0.1", "1.2.3", "::1"]);
  allNull("method", ["get", "TRACE"]);
  allNull("target", ["a/b"]);
  allNull("status", ["099", "600", "2000"]);
  allNull("bytes", ["-1", "1.5"]);
  allNull("dur", ["-1", "1e3", "5ms", ".5", "5."]);
});

test("parseLog", () => {
  assert.deepEqual(parseLog("# log\r\n\r\n bad line \r\n1970-01-01T00:00:00Z 1.2.3.4 GET / 200 1 1\r\n"),
    { records: [rec()], errors: [{ line: 3, text: " bad line " }] });
  assert.deepEqual(parseLog(""), { records: [], errors: [] });
  assert.deepEqual(parseLog("  # c\n   \nx\ny").errors, [{ line: 3, text: "x" }, { line: 4, text: "y" }]);
});

test("normalizePath", () => {
  assert.equal(normalizePath("/users/42/orders/7/?x=1"), "/users/:id/orders/:id");
  assert.equal(normalizePath("//files//123E4567-e89b-12d3-a456-426614174000#top"), "/files/:uuid");
  assert.equal(normalizePath("/v2/item42"), "/v2/item42");
  assert.equal(normalizePath(""), "/");
});

test("filterRecords", () => {
  const a = rec({ timestamp: 1000, path: "/api/users" });
  const b = rec({ timestamp: 2000, method: "POST", path: "/apix", status: 404 });
  assert.deepEqual(filterRecords([a, b], { pathPrefix: "/api/" }), [a]);
  assert.deepEqual(filterRecords([a, b], { from: 1000, to: 2000 }), [a]);
  assert.deepEqual(filterRecords([a, b], { method: "post", statusClass: 4 }), [b]);
  assert.deepEqual(filterRecords([b, a], { pathPrefix: "/" }), [b, a]);
  assert.deepEqual(filterRecords([a, b], { pathPrefix: "/apix" }), [b]);
});

test("percentile", () => {
  const v = [100, 9, 20, 3];
  assert.equal(percentile(v, 50), 9);
  assert.equal(percentile(v, 95), 100);
  assert.equal(percentile(v, 0), 3);
  assert.deepEqual(v, [100, 9, 20, 3]);
  assert.equal(percentile([], 50), null);
  assert.throws(() => percentile([], 101), RangeError);
  assert.throws(() => percentile([1], NaN), RangeError);
});

test("rollupByTime", () => {
  assert.deepEqual(rollupByTime([
    rec({ timestamp: 2500, status: 500, bytes: 20, durationMs: 8 }),
    rec({ timestamp: 100, bytes: 10, durationMs: 5 }),
    rec({ timestamp: 999, status: 404, bytes: 1, durationMs: 50 }),
  ], 1000), [
    { start: 0, count: 2, errorCount: 0, bytes: 11, p95Ms: 50 },
    { start: 1000, count: 0, errorCount: 0, bytes: 0, p95Ms: null },
    { start: 2000, count: 1, errorCount: 1, bytes: 20, p95Ms: 8 },
  ]);
  assert.deepEqual(rollupByTime([], 1000), []);
  assert.throws(() => rollupByTime([], 0), RangeError);
});

test("topEndpoints", () => {
  const r = [
    rec({ path: "/u/1", durationMs: 10 }),
    rec({ path: "/u/2", status: 500, durationMs: 11 }),
    rec({ path: "/u/3", durationMs: 11 }),
    rec({ method: "POST", path: "/u", status: 201, durationMs: 4 }),
  ];
  const first = { endpoint: "GET /u/:id", count: 3, errorRate: 0.3333, avgMs: 10.67 };
  assert.deepEqual(topEndpoints(r, 10), [first, { endpoint: "POST /u", count: 1, errorRate: 0, avgMs: 4 }]);
  assert.deepEqual(topEndpoints(r, 1), [first]);
  assert.deepEqual(topEndpoints(r, 0), []);
  assert.deepEqual(topEndpoints([rec({ path: "/b" }), rec({ path: "/a" }), rec({ path: "/B" })], 5).map(e => e.endpoint),
    ["GET /B", "GET /a", "GET /b"]);
  assert.throws(() => topEndpoints(r, -1), RangeError);
});
