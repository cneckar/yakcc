import { test } from "node:test";
import assert from "node:assert/strict";
import { extractFrames, advanceTimer, debounce, limitPower, fadeColor, encodeSettings, decodeSettings } from "../src/index.ts";

type C = [number, number, number];
const bad = { ok: false, settings: { brightness: 128, pattern: 0, speed: 100, on: true } };
const rec = (b: number[]) => [...b, b.reduce((s, v) => s + v, 0) % 256];

test("frames: valid, noise, partial", () => {
  assert.deepEqual(extractFrames([0, 0xaa, 0, 7, 7, 0xaa, 2]), { frames: [{ command: 7, payload: [] }], rest: [0xaa, 2], errors: 0 });
  assert.deepEqual(extractFrames([0xaa, 1, 0xaa, 0xaa, 1]), { frames: [{ command: 0xaa, payload: [0xaa] }], rest: [], errors: 0 });
  const sixteen = Array.from({ length: 16 }, () => 1);
  assert.deepEqual(extractFrames([0xaa, 16, 4, ...sixteen, 20]).frames, [{ command: 4, payload: sixteen }]);
});

test("frames: errors and resync", () => {
  assert.deepEqual(extractFrames([0xaa, 17]), { frames: [], rest: [], errors: 1 });
  assert.deepEqual(extractFrames([0xaa, 2, 9, 0xaa, 0, 3, 3]), { frames: [{ command: 3, payload: [] }], rest: [], errors: 1 });
  const partial = [0xaa, 10, 1, 0xaa, 0, 3, 3];
  assert.deepEqual(extractFrames(partial), { frames: [], rest: partial, errors: 0 });
});

test("timer", () => {
  assert.deepEqual(advanceTimer(1000, 1250, 100, 5), { steps: 2, lastMs: 1200 });
  assert.deepEqual(advanceTimer(0, 1050, 100, 3), { steps: 3, lastMs: 1050 });
  assert.deepEqual(advanceTimer(0, 350, 100, 3), { steps: 3, lastMs: 300 });
  assert.deepEqual(advanceTimer(4294967290, 20, 10, 5), { steps: 2, lastMs: 14 });
  assert.throws(() => advanceTimer(0, 1, 0, 1), RangeError);
  assert.throws(() => advanceTimer(0, 1, 10, 1.5), RangeError);
});

test("debounce", () => {
  const idle = { stable: false, candidate: false, sinceMs: 0 };
  assert.deepEqual(debounce(idle, true, 100, 20), { state: { stable: false, candidate: true, sinceMs: 100 }, edge: null });
  assert.deepEqual(idle, { stable: false, candidate: false, sinceMs: 0 });
  assert.deepEqual(debounce({ stable: false, candidate: true, sinceMs: 100 }, true, 120, 20), { state: { stable: true, candidate: true, sinceMs: 100 }, edge: "press" });
  assert.deepEqual(debounce({ stable: false, candidate: true, sinceMs: 100 }, false, 130, 20), { state: { stable: false, candidate: false, sinceMs: 130 }, edge: null });
  assert.deepEqual(debounce({ stable: true, candidate: false, sinceMs: 4294967286 }, false, 10, 20), { state: { stable: false, candidate: false, sinceMs: 4294967286 }, edge: "release" });
  assert.equal(debounce(idle, true, 5, 0).edge, "press");
  assert.throws(() => debounce(idle, true, 5, -1), RangeError);
});

test("power limit", () => {
  assert.deepEqual(limitPower([[255, 255, 255]], 500), { pixels: [[255, 255, 255]], estimatedMa: 61 });
  assert.deepEqual(limitPower([[255, 255, 255]], 31), { pixels: [[127, 127, 127]], estimatedMa: 31 });
  const frame: C[] = [[255, 0, 0], [0, 255, 0]];
  assert.deepEqual(limitPower(frame, 22), { pixels: [[127, 0, 0], [0, 127, 0]], estimatedMa: 22 });
  assert.deepEqual(frame, [[255, 0, 0], [0, 255, 0]]);
  assert.deepEqual(limitPower([[9, 9, 9], [9, 9, 9]], 1), { pixels: [[0, 0, 0], [0, 0, 0]], estimatedMa: 2 });
  assert.deepEqual(limitPower([], 0), { pixels: [], estimatedMa: 0 });
  assert.throws(() => limitPower([], -1), RangeError);
});

test("fade", () => {
  assert.deepEqual(fadeColor([0, 100, 200], [255, 0, 200], 1000, 1000, 1500), [127, 50, 200]);
  assert.deepEqual(fadeColor([10, 20, 30], [20, 30, 40], 5000, 100, 4999), [10, 20, 30]);
  assert.deepEqual(fadeColor([10, 10, 10], [0, 0, 0], 0, 3, 1), [7, 7, 7]);
  assert.deepEqual(fadeColor([0, 0, 0], [100, 100, 100], 4294967096, 400, 0), [50, 50, 50]);
  assert.deepEqual(fadeColor([1, 2, 3], [4, 5, 6], 50, 0, 50), [4, 5, 6]);
  assert.throws(() => fadeColor([0, 0, 0], [0, 0, 0], 0, -5, 0), RangeError);
});

test("settings", () => {
  const s = { brightness: 200, pattern: 3, speed: 500, on: true };
  assert.deepEqual(encodeSettings(s), [76, 1, 200, 131, 244, 1, 141]);
  assert.deepEqual(encodeSettings({ brightness: 0, pattern: 15, speed: 1000, on: false }), [76, 1, 0, 15, 232, 3, 71]);
  assert.throws(() => encodeSettings({ ...s, speed: 0 }), RangeError);
  assert.deepEqual(decodeSettings([76, 1, 200, 131, 244, 1, 141, 255]), { ok: true, settings: s });
  assert.deepEqual(decodeSettings([255, 255, 255, 255, 255, 255, 255]), bad);
  assert.deepEqual(decodeSettings([76, 1, 200, 131, 244, 1, 140]), bad);
  assert.deepEqual(decodeSettings(rec([76, 1, 200, 147, 244, 1])), bad);
  assert.deepEqual(decodeSettings(rec([76, 1, 200, 131, 233, 3])), bad);
});
