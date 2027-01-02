import { test } from "node:test";
import assert from "node:assert/strict";
import { crc32, splitImage, compareVersions, checkEligibility, chunksToSend, retryDelay, createTransfer, transferStep } from "../src/index.ts";

const bytes = (s: string) => new TextEncoder().encode(s);

test("crc32", () => {
  assert.equal(crc32(bytes("123456789")), 0xcbf43926);
  assert.equal(crc32(new Uint8Array()), 0);
});

test("splitImage", () => {
  const image = bytes("123456789a");
  const chunks = splitImage(image, 9);
  image[0] = 0;
  assert.deepEqual(chunks, [
    { index: 0, offset: 0, data: bytes("123456789"), crc32: 0xcbf43926 },
    { index: 1, offset: 9, data: bytes("a"), crc32: 0xe8b7be43 },
  ]);
  assert.deepEqual(splitImage(new Uint8Array(), 4), []);
  for (const size of [0, -1, 1.5]) assert.throws(() => splitImage(bytes("a"), size), RangeError);
});

test("compareVersions", () => {
  assert.equal(compareVersions("1.9.0", "1.10.0"), -1);
  assert.equal(compareVersions("2.0.0", "2.0.0-rc9"), 1);
  assert.equal(compareVersions("2.0.0-rc10", "2.0.0-rc2"), 1);
  assert.equal(compareVersions("01.2.3", "1.2.3"), 0);
  assert.deepEqual(
    [compareVersions("2.0.0", "10.0.0"), compareVersions("1.0.2", "1.0.1"), compareVersions("1.0.1-rc1", "1.0.0")],
    [-1, 1, 1]);
  for (const bad of ["v1.0.0", "1.0", "1.0.0 ", "1.0.0-rc", "1.0.0-beta1"]) {
    assert.throws(() => compareVersions("1.0.0", bad), Error);
  }
});

const device = { model: "A1", hardwareRevision: 2, version: "1.0.0", batteryPercent: 50 };
const manifest = { models: ["A1"], minHardwareRevision: 2, version: "1.1.0", minBatteryPercent: 50, allowDowngrade: false };

test("checkEligibility", () => {
  assert.deepEqual(checkEligibility(device, manifest), { eligible: true, reasons: [] });
  assert.deepEqual(
    checkEligibility({ ...device, model: "a1", hardwareRevision: 1, batteryPercent: 49 }, { ...manifest, version: "0.9.0" }),
    { eligible: false, reasons: ["model", "hardware", "battery", "downgrade"] });
  assert.deepEqual(checkEligibility(device, { ...manifest, version: "1.0.0", allowDowngrade: true }), { eligible: false, reasons: ["same-version"] });
  assert.deepEqual(checkEligibility(device, { ...manifest, version: "0.9.0", allowDowngrade: true }), { eligible: true, reasons: [] });
});

test("chunksToSend", () => {
  const expected = [{ index: 2, crc32: 30 }, { index: 0, crc32: 10 }, { index: 1, crc32: 20 }];
  assert.deepEqual(chunksToSend(expected, []), [0, 1, 2]);
  assert.deepEqual(chunksToSend(expected, [
    { index: 0, crc32: 99 }, { index: 0, crc32: 10 }, { index: 1, crc32: 21 }, { index: 7, crc32: 1 },
  ]), [1, 2]);
});

test("retryDelay", () => {
  const o = { baseMs: 100, maxMs: 1000, jitter: 0.5 };
  assert.equal(retryDelay(3, o, 0), 400);
  assert.equal(retryDelay(10, o, 0.5), 750);
  assert.equal(retryDelay(1, { ...o, baseMs: 5 }, 0.5), 4);
  const invalid: [number, typeof o, number][] = [
    [0, o, 0], [1.5, o, 0], [1, o, 1], [1, o, -0.1], [1, { ...o, maxMs: 50 }, 0],
    [1, { ...o, baseMs: -1 }, 0], [1, { ...o, jitter: 1.1 }, 0], [1, { ...o, jitter: -0.1 }, 0],
  ];
  for (const args of invalid) assert.throws(() => retryDelay(...args), RangeError);
});

const opts = { maxRetries: 1, maxVerifyAttempts: 2 };
const base = { totalChunks: 3, retries: 0, verifyFailures: 0, maxRetries: 1, maxVerifyAttempts: 2, failure: null };

test("createTransfer", () => {
  assert.deepEqual(createTransfer(3, [2, 0, 2], opts), { ...base, phase: "sending", pending: [0, 2] });
  assert.deepEqual(createTransfer(3, [], opts), { ...base, phase: "verifying", pending: [] });
  const invalid: [number, number[], typeof opts][] = [
    [3, [3], opts], [3, [-1], opts], [3, [0.5], opts], [-1, [], opts],
    [3, [], { ...opts, maxRetries: -1 }], [3, [], { ...opts, maxVerifyAttempts: 0 }],
  ];
  for (const args of invalid) assert.throws(() => createTransfer(...args), RangeError);
});

test("sending: ack, nack, timeout", () => {
  const start = createTransfer(3, [0, 1], opts);
  const once = transferStep(start, { type: "timeout" });
  assert.deepEqual(transferStep(once, { type: "ack", index: 1 }), { ...base, phase: "sending", pending: [0, 1], retries: 1 });
  assert.deepEqual(transferStep(once, { type: "ack", index: 0 }), { ...base, phase: "sending", pending: [1] });
  const failed = transferStep(once, { type: "nack", index: 0 });
  assert.deepEqual(failed, { ...base, phase: "failed", pending: [0, 1], retries: 2, failure: "retries-exhausted" });
  assert.deepEqual(transferStep(failed, { type: "ack", index: 0 }), failed);
  assert.deepEqual(start, { ...base, phase: "sending", pending: [0, 1] });
});

test("verifying", () => {
  const v = transferStep(createTransfer(3, [1], opts), { type: "ack", index: 1 });
  assert.deepEqual(v, { ...base, phase: "verifying", pending: [] });
  assert.deepEqual(transferStep(v, { type: "verify-fail", badChunks: [] }), { ...base, phase: "sending", pending: [0, 1, 2], verifyFailures: 1 });
  const w = transferStep(createTransfer(3, [], opts), { type: "verify-fail", badChunks: [2, 0, 2] });
  assert.deepEqual(w.pending, [0, 2]);
  const end = transferStep(transferStep(w, { type: "ack", index: 0 }), { type: "ack", index: 2 });
  assert.deepEqual(transferStep(end, { type: "verify-fail", badChunks: [1] }), { ...base, phase: "failed", pending: [], verifyFailures: 2, failure: "verify-failed" });
  assert.throws(() => transferStep(v, { type: "verify-fail", badChunks: [3] }), RangeError);
});

test("ignored events and remaining edges", () => {
  const s = createTransfer(3, [0], opts);
  assert.deepEqual([transferStep(s, { type: "nack", index: 2 }), transferStep(s, { type: "verify-ok" })], [s, s]);
  const v = createTransfer(3, [], opts);
  assert.deepEqual([transferStep(v, { type: "ack", index: 0 }), transferStep(v, { type: "nack", index: 0 })], [v, v]);
  const t = transferStep(v, { type: "timeout" });
  assert.deepEqual(t, { ...base, phase: "verifying", pending: [], retries: 1 });
  const done = transferStep(t, { type: "verify-ok" });
  assert.deepEqual(done, { ...base, phase: "done", pending: [] });
  assert.deepEqual(transferStep(done, { type: "timeout" }), done);
  const empty = transferStep(createTransfer(0, [], opts), { type: "verify-fail", badChunks: [] });
  assert.deepEqual([empty.phase, empty.pending, empty.verifyFailures], ["verifying", [], 1]);
});
