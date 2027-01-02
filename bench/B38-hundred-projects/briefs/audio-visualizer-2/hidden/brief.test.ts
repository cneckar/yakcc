import { test } from "node:test";
import assert from "node:assert/strict";
import { waveformColumns, findTrigger, autoGain, updatePeaks, estimateTempo, sampleGradient, stepParticles } from "../src/index.ts";

// Structural comparison with the 1e-9 numeric tolerance stated in the brief.
function close(actual: any, expected: any): void {
  if (typeof expected === "number") {
    assert.ok(typeof actual === "number" && Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
  } else {
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort());
    for (const k of Object.keys(expected)) close(actual[k], expected[k]);
  }
}

test("waveform columns", () => {
  close(waveformColumns([0, 1, -1, 0.5, 0.2], 2), [{ min: 0, max: 1 }, { min: -1, max: 0.5 }]);
  const a = { min: 0.3, max: 0.3 }, b = { min: -0.3, max: -0.3 };
  close(waveformColumns([0.3, -0.3], 4), [a, a, b, b]);
  close(waveformColumns([], 2), [{ min: 0, max: 0 }, { min: 0, max: 0 }]);
  assert.throws(() => waveformColumns([1], 0), RangeError);
  assert.throws(() => waveformColumns([1], 1.5), RangeError);
});

test("trigger", () => {
  assert.deepEqual([findTrigger([0.5, -0.5, -0.1, 0.2, 0.6], 0, 0.2), findTrigger([-0.1, 0.1, -0.3, 0.1], 0, 0.2)], [3, 3]);
  assert.equal(findTrigger([-1, 0], 0, 0), 1);
  assert.deepEqual([findTrigger([-0.5, 0.5], 0, 0.5), findTrigger([1, 1], 0, 0), findTrigger([], 0, 0)], [-1, -1, -1]);
  assert.throws(() => findTrigger([0], 0, -0.1), RangeError);
});

test("auto gain", () => {
  close(autoGain([2, 1, 4], 0.5, 1), [1, 1, 1]);
  close(autoGain([4, 1, 1], 0.5, 0.5), [1, 0.5, 1]);
  close(autoGain([-3, 0.5], 1, 2), [0, 0.25]);
  assert.throws(() => autoGain([1], 0, 1), RangeError);
  assert.throws(() => autoGain([1], 1.1, 1), RangeError);
  assert.throws(() => autoGain([1], 0.5, 0), RangeError);
});

test("peaks", () => {
  close(updatePeaks([], [0.5, 0], 0.1, 1, 2), [{ value: 0.5, hold: 1 }, { value: 0, hold: 1 }]);
  const state = [{ value: 1, hold: 0.25 }];
  close(updatePeaks(state, [0.2], 0.5, 1, 2), [{ value: 0.5, hold: 0 }]);
  assert.deepEqual(state, [{ value: 1, hold: 0.25 }]);
  close(updatePeaks([{ value: 1, hold: 0.5 }, { value: 9, hold: 9 }], [0.2], 0.5, 1, 2), [{ value: 1, hold: 0 }]);
  close(updatePeaks([{ value: 1, hold: 0 }], [0.9], 1, 1, 2), [{ value: 0.9, hold: 0 }]);
  close(updatePeaks([{ value: 1, hold: 0 }], [1], 0.5, 3, 2), [{ value: 1, hold: 3 }]);
  assert.throws(() => updatePeaks([], [1], -1, 1, 1), RangeError);
});

test("tempo", () => {
  close(estimateTempo([0, 0.5, 1, 1.5], 70, 180), 120);
  close(estimateTempo([0, 2, 2.4], 70, 180), 135);
  close(estimateTempo([0, 0.25, 0.25, 0.1, 0.35], 70, 140), 120);
  close(estimateTempo([0, 0.7], 60, 120), 85.7);
  assert.deepEqual([estimateTempo([1], 70, 180), estimateTempo([2, 2, 1], 70, 180)], [null, null]);
  assert.throws(() => estimateTempo([0, 1], 100, 150), RangeError);
  assert.throws(() => estimateTempo([0, 1], 0, 150), RangeError);
});

test("gradient", () => {
  const stops = [{ at: 0, color: "#000000" }, { at: 1, color: "#FF8000" }];
  assert.equal(sampleGradient(stops, 0.5), "#804000");
  assert.equal(sampleGradient(stops, 5), "#ff8000");
  assert.equal(sampleGradient([{ at: 1, color: "#0000FF" }, { at: 0, color: "#FF0000" }], -3), "#ff0000");
  const dup = [{ at: 0, color: "#000000" }, { at: 0.5, color: "#111111" }, { at: 0.5, color: "#222222" }, { at: 1, color: "#222222" }];
  assert.equal(sampleGradient(dup, 0.5), "#222222");
  assert.throws(() => sampleGradient([], 0), RangeError);
  assert.throws(() => sampleGradient([{ at: 0, color: "#fff" }], 0), RangeError);
});

test("particles", () => {
  const input = [{ x: 0, y: 0, vx: 10, vy: 0, age: 0, life: 2 }];
  close(stepParticles(input, 0.5, { gravity: 4, drag: 0 }), [{ x: 5, y: 1, vx: 10, vy: 2, age: 0.5, life: 2 }]);
  assert.deepEqual(input, [{ x: 0, y: 0, vx: 10, vy: 0, age: 0, life: 2 }]);
  close(
    stepParticles([{ x: 0, y: 0, vx: 8, vy: 0, age: 0, life: 1 }, { x: 1, y: 1, vx: 0, vy: 0, age: 0.5, life: 1 }], 0.5, { gravity: 0, drag: 1 }),
    [{ x: 2, y: 0, vx: 4, vy: 0, age: 0.5, life: 1 }],
  );
  close(stepParticles([{ x: 3, y: 4, vx: 5, vy: 5, age: 0, life: 9 }], 1, { gravity: 1, drag: 2 }), [{ x: 3, y: 4, vx: 0, vy: 0, age: 1, life: 9 }]);
  assert.throws(() => stepParticles([], -0.1, { gravity: 0, drag: 0 }), RangeError);
});
