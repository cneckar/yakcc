import { test } from "node:test";
import assert from "node:assert/strict";
import {
  encodeFrame, decodeFrames, trackSequence, linkStatus, stepCommands, evaluateAlarm, resolveControl,
} from "../src/index.ts";

test("encodeFrame", () => {
  assert.deepEqual(encodeFrame(1, 2, [10, 20]), [170, 2, 1, 2, 10, 20, 35]);
  assert.throws(() => encodeFrame(256, 0, [1.5]), RangeError);
  assert.throws(() => encodeFrame(0, 0, new Array(256).fill(0)), RangeError);
});

test("decodeFrames: noise, partial frames, bad checksum", () => {
  assert.deepEqual(decodeFrames([7, 170, 0, 1, 5, 6, 170, 1]), { frames: [{ type: 1, seq: 5, payload: [] }], rest: [170, 1], dropped: 1 });
  const stalled = [170, 50, 170, 0, 1, 5, 6];
  assert.deepEqual(decodeFrames(stalled), { frames: [], rest: stalled, dropped: 0 });
  // a false start whose frame overlaps a real one
  assert.deepEqual(decodeFrames([170, 0, 170, 0, 1, 5, 6]), { frames: [{ type: 1, seq: 5, payload: [] }], rest: [], dropped: 2 });
  assert.deepEqual(decodeFrames([170, 2, 3, 4, 170, 170, 93]), { frames: [{ type: 3, seq: 4, payload: [170, 170] }], rest: [], dropped: 0 });
});

test("trackSequence", () => {
  assert.deepEqual(trackSequence([254, 255, 2, 0, 2]), { received: 4, lost: 1, duplicates: 1, late: 1, lossRatio: 0.2 });
  assert.deepEqual(trackSequence([10, 13]), { received: 2, lost: 2, duplicates: 0, late: 0, lossRatio: 0.5 });
  assert.deepEqual(trackSequence([]), { received: 0, lost: 0, duplicates: 0, late: 0, lossRatio: 0 });
  assert.deepEqual(trackSequence([5, 4]), { received: 1, lost: 0, duplicates: 1, late: 0, lossRatio: 0 });
  assert.deepEqual(trackSequence([0, 128]), { received: 1, lost: 0, duplicates: 1, late: 0, lossRatio: 0 });
  assert.equal(trackSequence([0, 127]).lost, 126);
  assert.throws(() => trackSequence([256]), RangeError);
});

const o = { degradedAfterMs: 500, lostAfterMs: 2000, recoveryCount: 3 };
test("linkStatus", () => {
  assert.deepEqual(linkStatus([5100, 0, 5000], 5200, o), { status: "degraded", ageMs: 100 });
  assert.deepEqual(linkStatus([0, 5000, 5100, 5200], 5200, o), { status: "ok", ageMs: 0 });
  assert.deepEqual(linkStatus([900], 100, o), { status: "never", ageMs: null });
  assert.deepEqual(linkStatus([0], 2000, o), { status: "lost", ageMs: 2000 });
  assert.deepEqual(linkStatus([0], 500, o), { status: "degraded", ageMs: 500 });
  assert.throws(() => linkStatus([], 0, { ...o, degradedAfterMs: 2000 }), RangeError);
});

const c = { timeoutMs: 100, maxAttempts: 2 };
test("stepCommands", () => {
  assert.deepEqual(stepCommands([], { type: "send", id: "a", now: 0 }, c), { pending: [{ id: "a", sentAt: 0, attempts: 1 }], transmit: ["a"], failed: [] });
  const list = [{ id: "a", sentAt: 0, attempts: 2 }, { id: "b", sentAt: 100, attempts: 1 }];
  const copy = structuredClone(list);
  assert.deepEqual(stepCommands(list, { type: "tick", now: 200 }, c), { pending: [{ id: "b", sentAt: 200, attempts: 2 }], transmit: ["b"], failed: ["a"] });
  assert.deepEqual(list, copy);
  assert.deepEqual(stepCommands(list, { type: "tick", now: 199 }, c), { pending: copy, transmit: [], failed: [] });
  assert.deepEqual(stepCommands(list, { type: "ack", id: "a" }, c).pending, [copy[1]]);
  assert.deepEqual(stepCommands(list, { type: "ack", id: "z" }, c).pending, copy);
  assert.throws(() => stepCommands(list, { type: "send", id: "a", now: 1 }, c), Error);
});

test("evaluateAlarm", () => {
  const s = (...v: [number, number][]) => v.map(([t, value]) => ({ t, value }));
  const above = { direction: "above" as const, trigger: 80, clear: 70, holdMs: 100 };
  assert.deepEqual(evaluateAlarm(s([0, 80], [50, 85], [100, 82], [200, 70], [300, 69]), above), [{ t: 100, active: true }, { t: 300, active: false }]);
  assert.deepEqual(evaluateAlarm(s([0, 10], [10, 12]), { direction: "below", trigger: 10, clear: 11, holdMs: 0 }), [{ t: 0, active: true }, { t: 10, active: false }]);
  assert.deepEqual(evaluateAlarm(s([0, 90], [50, 79], [100, 90], [150, 90]), above), []);
  assert.deepEqual(evaluateAlarm(s([0, 90], [50, NaN], [100, 90], [110, -Infinity]), above), [{ t: 100, active: true }]);
  assert.deepEqual(evaluateAlarm(s([0, 90], [100, 90], [110, 0], [120, 90], [219, 90]), above), [{ t: 100, active: true }, { t: 110, active: false }]);
  assert.throws(() => evaluateAlarm([], { ...above, clear: 81 }), RangeError);
  assert.throws(() => evaluateAlarm([], { ...above, direction: "below" }), RangeError);
  assert.throws(() => evaluateAlarm([], { ...above, holdMs: -1 }), RangeError);
});

test("resolveControl", () => {
  const claim = (t: number, operator: string, priority: number) => ({ t, operator, action: "claim" as const, priority });
  const act = (t: number, operator: string, action: "input" | "release") => ({ t, operator, action });
  assert.deepEqual(resolveControl([claim(0, "ann", 1), claim(10, "bob", 1), act(20, "bob", "input")], 100, 1000), { holder: "ann", rejected: [1, 2] });
  assert.deepEqual(resolveControl([claim(0, "ann", 5), claim(1, "ann", 1), claim(2, "bob", 2)], 3, 100), { holder: "bob", rejected: [] });
  assert.deepEqual(resolveControl([claim(0, "ann", 1), act(90, "ann", "input"), act(150, "bob", "release")], 189, 100), { holder: "ann", rejected: [2] });
  assert.deepEqual(resolveControl([claim(0, "ann", 9), act(100, "ann", "input"), claim(100, "bob", 0), act(110, "bob", "release"), claim(500, "cat", 1)], 200, 100), { holder: null, rejected: [1] });
  assert.throws(() => resolveControl([], 0, 0), RangeError);
});
