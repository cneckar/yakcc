import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeFrame, parseFrames, decodeValue, parseSetting, planWrites, stepRequest } from "../src/index.ts";

test("encodeFrame", () => {
  assert.deepEqual(encodeFrame(3, [16, 32]), [170, 2, 3, 16, 32, 49]);
  assert.equal(encodeFrame(1, new Array(64).fill(0)).length, 68);
  assert.throws(() => encodeFrame(1, new Array(65).fill(0)), RangeError);
  assert.throws(() => encodeFrame(256, []), RangeError);
  assert.throws(() => encodeFrame(1, [1.5]), RangeError);
});

test("parseFrames: noise, partial, bad checksum", () => {
  assert.deepEqual(parseFrames([5, 170, 0, 1, 1, 170, 2]), { frames: [{ command: 1, payload: [] }], rest: [170, 2], discarded: 1 });
  assert.deepEqual(parseFrames([170, 0, 1, 9]), { frames: [], rest: [], discarded: 4 });
});

test("parseFrames: resync", () => {
  assert.deepEqual(parseFrames([170, 65]), { frames: [], rest: [], discarded: 2 });
  assert.deepEqual(parseFrames([170, 10, 170, 0, 1, 1]), { frames: [], rest: [170, 10, 170, 0, 1, 1], discarded: 0 });
  assert.deepEqual(parseFrames([170, 1, 170, 0, 7, 7]), { frames: [{ command: 7, payload: [] }], rest: [], discarded: 2 });
  assert.deepEqual(parseFrames([170, 1, 2, 170, 169]), { frames: [{ command: 2, payload: [170] }], rest: [], discarded: 0 });
});

test("decodeValue", () => {
  assert.equal(decodeValue([65531], "i16", 2), "-0.05");
  assert.equal(decodeValue([65535, 65535], "i32", 1), "-0.1");
  assert.equal(decodeValue([1, 0], "u32", 0), "65536");
  assert.equal(decodeValue([32768], "u16", 4), "3.2768");
  assert.throws(() => decodeValue([1], "u32", 0), RangeError);
  assert.throws(() => decodeValue([65536], "u16", 0), RangeError);
  assert.throws(() => decodeValue([1], "u16", 5), RangeError);
});

test("parseSetting: success", () => {
  assert.deepEqual(parseSetting(" -1.5 ", { type: "i16", decimals: 1 }), { ok: true, registers: [65521] });
  assert.deepEqual(parseSetting("0.2900", { type: "u16", decimals: 2 }), { ok: true, registers: [29] });
  assert.deepEqual(parseSetting("-0", { type: "u16", decimals: 0 }), { ok: true, registers: [0] });
  assert.deepEqual(parseSetting("-2", { type: "i32", decimals: 0 }), { ok: true, registers: [65535, 65534] });
  assert.deepEqual(parseSetting("50.0", { type: "u16", decimals: 1, max: 500 }), { ok: true, registers: [500] });
});

test("parseSetting: errors", () => {
  for (const text of ["+1", ".5", "5.", "1e3", "1,000", ""]) {
    assert.deepEqual(parseSetting(text, { type: "u16", decimals: 1 }), { ok: false, error: "format" });
  }
  assert.deepEqual(parseSetting("99999.15", { type: "u16", decimals: 1 }), { ok: false, error: "precision" });
  assert.deepEqual(parseSetting("32768", { type: "i16", decimals: 0 }), { ok: false, error: "range" });
  assert.deepEqual(parseSetting("4", { type: "u16", decimals: 0, min: 5 }), { ok: false, error: "range" });
});

test("planWrites", () => {
  assert.deepEqual(
    planWrites([{ address: 1, value: 5 }, { address: 2, value: 6 }], [{ address: 2, value: 7 }, { address: 1, value: 5 }, { address: 3, value: 8 }], 10),
    [{ address: 2, values: [7, 8] }],
  );
  assert.deepEqual(
    planWrites([], [{ address: 12, value: 3 }, { address: 10, value: 1 }, { address: 11, value: 2 }], 2),
    [{ address: 10, values: [1, 2] }, { address: 12, values: [3] }],
  );
  assert.deepEqual(
    planWrites(
      [{ address: 2, value: 0 }, { address: 5, value: 1 }, { address: 5, value: 9 }, { address: 20, value: 1 }],
      [{ address: 1, value: 1 }, { address: 2, value: 0 }, { address: 3, value: 3 }, { address: 5, value: 9 }, { address: 7, value: 1 }, { address: 7, value: 2 }],
      5,
    ),
    [{ address: 1, values: [1] }, { address: 3, values: [3] }, { address: 7, values: [2] }],
  );
  assert.throws(() => planWrites([], [], 0), RangeError);
});

test("stepRequest", () => {
  const o = { timeoutMs: 100, maxRetries: 1 };
  const idle = { status: "idle" as const };
  const waiting = { status: "waiting" as const, command: 3, deadline: 1100, retries: 0 };
  assert.deepEqual(stepRequest(idle, { type: "send", command: 3, now: 1000 }, o), { state: waiting, action: "transmit" });
  assert.deepEqual(stepRequest(waiting, { type: "send", command: 4, now: 1001 }, o), { state: waiting, action: "busy" });
  assert.deepEqual(stepRequest(waiting, { type: "response", command: 4, now: 1001 }, o), { state: waiting, action: "ignore" });
  assert.deepEqual(stepRequest(waiting, { type: "response", command: 3, now: 5000 }, o), { state: idle, action: "done" });
  assert.deepEqual(stepRequest(waiting, { type: "tick", now: 1099 }, o), { state: waiting, action: "ignore" });
  assert.deepEqual(stepRequest(waiting, { type: "tick", now: 1150 }, o), { state: { ...waiting, deadline: 1250, retries: 1 }, action: "transmit" });
  assert.deepEqual(stepRequest({ ...waiting, retries: 1 }, { type: "tick", now: 1100 }, o), { state: idle, action: "fail" });
});
