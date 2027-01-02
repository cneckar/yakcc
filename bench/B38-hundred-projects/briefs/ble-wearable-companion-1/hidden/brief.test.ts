import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseHeartRate, assembleMessage, mergeSamples, dailySteps,
  heartRateZones, connectionReducer, reconnectDelay, formatLastSync,
} from "../src/index.ts";

const u = (...b: number[]) => Uint8Array.from(b);

test("heart rate decoding", () => {
  assert.deepEqual(parseHeartRate(u(0x00, 72)), { bpm: 72, contact: null, energy: null, rrMs: [] });
  assert.deepEqual(parseHeartRate(u(0x1f, 0x2c, 0x01, 0x0a, 0, 0, 0x04)), { bpm: 300, contact: true, energy: 10, rrMs: [1000] });
  // reserved bits, unsupported contact, extra bytes
  assert.deepEqual(parseHeartRate(u(0xe2, 60, 9)), { bpm: 60, contact: null, energy: null, rrMs: [] });
  assert.deepEqual(parseHeartRate(u(0x14, 60, 0x01, 0x02)), { bpm: 60, contact: false, energy: null, rrMs: [501] });
});

test("heart rate errors", () => {
  for (const bad of [u(), u(0x01, 5), u(0x08, 60, 1), u(0x10, 60, 1)]) {
    assert.throws(() => parseHeartRate(bad), RangeError);
  }
});

test("message assembly", () => {
  assert.deepEqual(assembleMessage([u(1, 2, 30, 33), u(0, 2, 10, 20, 32)]), { complete: true, payload: u(10, 20, 30) });
  assert.deepEqual(assembleMessage([u(1, 3, 5, 9)]), { complete: false, missing: [0, 2] });
  // last valid duplicate wins; a later corrupt one is ignored
  assert.deepEqual(assembleMessage([u(0, 1, 7, 8), u(0, 1, 9, 10), u(0, 1, 4, 99)]), { complete: true, payload: u(9) });
  // short, bad checksum, zero total, index out of range
  assert.deepEqual(assembleMessage([u(0, 1), u(0, 1, 5, 99), u(0, 0, 0), u(2, 2, 4)]), { complete: false, missing: [] });
  // differing total ignored; checksum wraps modulo 256
  assert.deepEqual(assembleMessage([u(0, 2, 255, 1), u(1, 3, 4), u(0, 1, 1)]), { complete: false, missing: [1] });
});

test("sample merging", () => {
  const existing = [{ timestamp: 2, type: "hr" as const, value: 60 }];
  const incoming = [{ timestamp: 2, type: "hr" as const, value: 65 }, { timestamp: 1, type: "temp" as const, value: 36.5 }];
  const before = structuredClone([existing, incoming]);
  assert.deepEqual(mergeSamples(existing, incoming), { samples: [incoming[1], incoming[0]], added: 1, updated: 1 });
  assert.deepEqual([existing, incoming], before);
  const a = { timestamp: 5, type: "spo2" as const, value: 97 };
  const b = { timestamp: 5, type: "hr" as const, value: 70 };
  assert.deepEqual(mergeSamples([], [a, b]), { samples: [b, a], added: 2, updated: 0 });
  assert.deepEqual(mergeSamples([{ ...b, value: 1 }, b], [{ ...b, value: 2 }, b]), { samples: [b], added: 0, updated: 0 });
});

const T = Date.UTC(2026, 0, 1, 23, 0);
const r = (dt: number, counter: number) => ({ timestamp: T + dt, counter });

test("daily steps", () => {
  assert.deepEqual(dailySteps([r(7200000, 250), r(0, 100)], 0), [{ date: "2026-01-01", steps: 0 }, { date: "2026-01-02", steps: 150 }]);
  // wrap at the thresholds, negative offset
  assert.deepEqual(dailySteps([r(0, 60000), r(1000, 5000)], -60), [{ date: "2026-01-01", steps: 10536 }]);
  // restart
  assert.deepEqual(dailySteps([r(0, 1000), r(1, 30)], 0), [{ date: "2026-01-01", steps: 30 }]);
  // equal timestamps, positive offset
  assert.deepEqual(dailySteps([r(0, 100), r(1, 900), r(1, 150)], 60), [{ date: "2026-01-02", steps: 50 }]);
  assert.deepEqual(dailySteps([], 0), []);
});

const s = (timestamp: number, bpm: number) => ({ timestamp, bpm });

test("heart rate zones", () => {
  assert.deepEqual(heartRateZones([s(3000, 90), s(0, 100), s(1000, 180)], 200, 5000), [0, 1000, 0, 0, 0, 2000]);
  assert.deepEqual(heartRateZones([s(0, 120), s(60000, 0), s(61000, 80)], 200, 10000), [0, 0, 10000, 0, 0, 0]);
  assert.deepEqual(heartRateZones([s(0, 99), s(1, 140), s(3, 160), s(7, 50)], 200, 100), [1, 0, 0, 2, 4, 0]);
  assert.throws(() => heartRateZones([], 0, 100), RangeError);
});

const st = (status: any, attempt = 0, deviceId: string | null = "a1") => ({ status, deviceId, attempt });
const idle = st("idle", 0, null);
const go = (state: any, type: any) => connectionReducer(state, { type });

test("connection happy path", () => {
  assert.deepEqual(go(idle, "SCAN_START"), st("scanning", 0, null));
  assert.deepEqual(connectionReducer(st("scanning", 0, null), { type: "DEVICE_SELECTED", deviceId: "a1" }), st("connecting"));
  assert.deepEqual(go(st("reconnecting", 3), "CONNECTED"), st("syncing"));
  assert.deepEqual(
    [go(st("syncing"), "SYNC_DONE"), go(st("ready"), "SYNC_REQUEST")],
    [st("ready"), st("syncing")],
  );
});

test("connection loss and ignored events", () => {
  assert.deepEqual(
    [go(st("ready"), "LINK_LOST"), go(st("reconnecting", 4), "LINK_LOST")],
    [st("reconnecting", 1), st("reconnecting", 5)],
  );
  assert.deepEqual(go(st("reconnecting", 5), "LINK_LOST"), idle);
  assert.deepEqual(go(st("syncing"), "DISCONNECT"), idle);
  assert.equal(go(idle, "DISCONNECT"), idle);
  const scanning = st("scanning", 0, null);
  assert.equal(go(scanning, "LINK_LOST"), scanning);
});

test("reconnect delay", () => {
  assert.equal(reconnectDelay(3), 4000);
  assert.equal(reconnectDelay(10, { random: 0.5 }), 22500);
  assert.equal(reconnectDelay(3, { baseMs: 10, maxMs: 25 }), 25);
  for (const f of [() => reconnectDelay(0), () => reconnectDelay(1.5), () => reconnectDelay(1, { random: 1 })]) {
    assert.throws(f, RangeError);
  }
});

test("last sync label", () => {
  assert.equal(formatLastSync(null, 5), "Never");
  assert.deepEqual([formatLastSync(1000, 0), formatLastSync(0, 59999)], ["Just now", "Just now"]);
  assert.deepEqual([formatLastSync(0, 150000), formatLastSync(0, 7199999)], ["2 min ago", "1 h ago"]);
  assert.deepEqual([formatLastSync(0, 86400000), formatLastSync(0, 172800000)], ["1 day ago", "2 days ago"]);
});
