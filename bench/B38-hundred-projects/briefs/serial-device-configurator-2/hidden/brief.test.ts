import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createLineBuffer, feedLines, rankPorts, duePolls, createRequest, stepRequest, planWrites, summarizeSamples,
} from "../src/index.ts";

test("lines: chunking and terminators", () => {
  const a = feedLines(createLineBuffer(), "a=1\r", 10);
  assert.deepEqual(a.lines, ["a=1"]);
  const b = feedLines(a.buffer, "\nb=", 10);
  assert.deepEqual(feedLines(b.buffer, "2\n\n\r", 10).lines, ["b=2"]);
  assert.deepEqual(feedLines(b.buffer, "3\r", 10).lines, ["b=3"]);
});

test("lines: overflow across chunks", () => {
  const a = feedLines(createLineBuffer(), "abc\nabcd", 3);
  assert.deepEqual([a.lines, a.overflows], [["abc"], 1]);
  const b = feedLines(a.buffer, "efghij", 3);
  assert.equal(b.overflows, 0);
  const c = feedLines(b.buffer, "k\r\nok\n", 3);
  assert.deepEqual([c.lines, c.overflows], [["ok"], 0]);
  assert.throws(() => feedLines(createLineBuffer(), "a", 0), RangeError);
});

const a = { path: "/dev/ttyUSB0", vendorId: "1a86", productId: "7523", serialNumber: "A" };
const b = { path: "/dev/ttyUSB1", vendorId: "0403", productId: "6001", serialNumber: "B" };
const c = { path: "/dev/ttyS0", serialNumber: "C" };

test("ports: filters and preference", () => {
  const f = [{ vendorId: "0x403" }, { vendorId: "1A86", productId: "0X7523" }];
  assert.deepEqual(rankPorts([c, a, b], f), [b, a]);
  assert.deepEqual(rankPorts([c, a, b], f, "A"), [a, b]);
  assert.deepEqual(rankPorts([c, a, b], f, "C"), [b, a]);
  assert.throws(() => rankPorts([], [{ vendorId: "12345" }]), TypeError);
  assert.deepEqual(
    rankPorts([a, { path: "x", vendorId: "zz" }], [{ vendorId: "1a86", productId: "1" }]),
    [],
  );
});

test("ports: natural order", () => {
  const input = ["COM10", "COM1", "COM2", "COM01", "COM"].map((path) => ({ path }));
  assert.deepEqual(rankPorts(input, []).map((p) => p.path), ["COM", "COM01", "COM1", "COM2", "COM10"]);
  assert.equal(input[0].path, "COM10");
});

const item = (id: string, lastPolledMs: number | null, priority = 1, intervalMs = 100) =>
  ({ id, lastPolledMs, priority, intervalMs });

test("polls", () => {
  const items = [
    item("late1", 800), item("late5", 400), item("new", null), item("hi", 900, 2),
    item("early", 901, 9), item("off", null, 9, 0),
  ];
  assert.deepEqual(duePolls(items, 1000, 10), ["hi", "new", "late5", "late1"]);
  assert.deepEqual(duePolls(items, 1000, 2), ["hi", "new"]);
  assert.deepEqual(duePolls([item("z", 2000), item("b", 900), item("a", 900)], 1000, 9), ["a", "b", "z"]);
  assert.throws(() => duePolls(items, 1000, 1.5), RangeError);
  assert.throws(() => duePolls([item("x", 0, 1, -1)], 1000, 1), RangeError);
});

const cfg = { timeoutMs: 100, maxAttempts: 3, retryDelayMs: 50 };
type Status = "idle" | "waiting" | "backoff" | "done" | "failed";
const st = (status: Status, attempts: number, deadlineMs: number | null) => ({ status, attempts, deadlineMs });

test("request: timeouts", () => {
  assert.deepEqual(stepRequest(createRequest(), { type: "send", now: 1000 }, cfg),
    { state: st("waiting", 1, 1100), action: "transmit" });
  assert.deepEqual(stepRequest(st("waiting", 1, 1100), { type: "tick", now: 1099 }, cfg),
    { state: st("waiting", 1, 1100), action: "none" });
  assert.deepEqual(stepRequest(st("waiting", 2, 1300), { type: "tick", now: 1310 }, cfg),
    { state: st("waiting", 3, 1710), action: "transmit" });
  assert.deepEqual(stepRequest(st("waiting", 3, 1700), { type: "tick", now: 1700 }, cfg),
    { state: st("failed", 3, null), action: "give-up" });
});

test("request: replies", () => {
  assert.deepEqual(stepRequest(st("waiting", 1, 100), { type: "ack", now: 500 }, cfg),
    { state: st("done", 1, null), action: "complete" });
  assert.deepEqual(stepRequest(st("waiting", 1, 100), { type: "nak", now: 20, reason: "busy" }, cfg),
    { state: st("backoff", 1, 70), action: "none" });
  assert.deepEqual(stepRequest(st("backoff", 1, 70), { type: "tick", now: 70 }, cfg),
    { state: st("waiting", 2, 270), action: "transmit" });
  assert.equal(stepRequest(st("waiting", 1, 100), { type: "nak", now: 20, reason: "invalid" }, cfg).action, "give-up");
  assert.equal(stepRequest(st("waiting", 3, 100), { type: "nak", now: 20, reason: "busy" }, cfg).state.status, "failed");
  assert.deepEqual(stepRequest(st("backoff", 1, 70), { type: "nak", now: 30, reason: "invalid" }, cfg),
    { state: st("backoff", 1, 70), action: "none" });
  assert.deepEqual(stepRequest(st("done", 1, null), { type: "send", now: 30 }, cfg),
    { state: st("done", 1, null), action: "none" });
  assert.throws(() => stepRequest(createRequest(), { type: "send", now: 0 }, { ...cfg, maxAttempts: 0 }), RangeError);
});

const defs = [
  { id: "baud", min: 1, max: 8, requiresReboot: true },
  { id: "gain", min: 0, max: 10, after: ["mode"] },
  { id: "mode", min: 0, max: 3 },
  { id: "serial", min: 0, max: 9, readOnly: true },
];

test("writes: ordering", () => {
  assert.deepEqual(
    planWrites(defs, { baud: 1, gain: 0, mode: 0, serial: 5 }, { baud: 2, gain: 10, mode: 1, serial: 5 }),
    {
      writes: [{ id: "mode", value: 1 }, { id: "gain", value: 10 }, { id: "baud", value: 2 }],
      rebootRequired: true,
      errors: [],
    },
  );
  assert.deepEqual(planWrites(defs, { mode: 1 }, { mode: 1, gain: 3 }),
    { writes: [{ id: "gain", value: 3 }], rebootRequired: false, errors: [] });
});

test("writes: errors and cycles", () => {
  assert.deepEqual(planWrites(defs, {}, { zz: 1, serial: 2, gain: NaN, mode: 1 }), {
    writes: [],
    rebootRequired: false,
    errors: [{ id: "gain", code: "out-of-range" }, { id: "serial", code: "read-only" }, { id: "zz", code: "unknown" }],
  });
  const cyc = [{ id: "a", min: 0, max: 1, after: ["b"] }, { id: "b", min: 0, max: 1, after: ["a"] }];
  assert.throws(() => planWrites(cyc, {}, { a: 1, b: 1 }), Error);
  assert.deepEqual(planWrites(cyc, { b: 0 }, { a: 1, b: 0 }).writes, [{ id: "a", value: 1 }]);
});

test("samples", () => {
  const s = [
    { t: 900, value: 4 }, { t: 500, value: 1 }, { t: 900, value: 7 },
    { t: 100, value: 50 }, { t: 1001, value: 99 }, { t: 950, value: NaN },
  ];
  assert.deepEqual(summarizeSamples(s, 1000, 500, 100),
    { count: 3, min: 1, max: 7, mean: 4, latest: 7, stale: false });
  assert.equal(summarizeSamples(s, 1000, 500, 99).stale, true);
  assert.deepEqual(summarizeSamples(s, 1000, 50, 200),
    { count: 0, min: null, max: null, mean: null, latest: null, stale: false });
  assert.throws(() => summarizeSamples(s, 1000, -1, 1), RangeError);
});
