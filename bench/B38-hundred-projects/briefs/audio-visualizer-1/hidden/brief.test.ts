import { test } from "node:test";
import assert from "node:assert/strict";
import {
  magnitudeSpectrum, bandLevels, normalizeLevel, smoothLevels,
  detectBeats, estimateTempo, stepParticles, sampleGradient,
} from "../src/index.ts";

function close(actual: readonly number[], expected: number[]) {
  assert.equal(actual.length, expected.length);
  expected.forEach((e, i) => assert.ok(Math.abs(actual[i] - e) < 1e-9, `[${i}] ${actual[i]} != ${e}`));
}

function rejects(...calls: (() => unknown)[]) {
  for (const call of calls) assert.throws(call, RangeError);
}

test("magnitudeSpectrum", () => {
  close(magnitudeSpectrum([1, 1, 1, 1, 1, 1, 1, 1]), [1, 1, 0, 0, 0]);
  close(magnitudeSpectrum([1, 0, -1, 0, 1, 0, -1, 0]), [0, 0.5, 1, 0.5, 0]);
  close(magnitudeSpectrum([0, 1]), [1, 1]);
  rejects(() => magnitudeSpectrum([1, 2, 3]), () => magnitudeSpectrum([1]));
});

test("bandLevels", () => {
  close(bandLevels([1, 3, 4, 2, 2], 8000, [0, 1000, 3000, 4000]), [1, Math.sqrt(12.5), 2]);
  close(bandLevels([1, 3, 4, 2, 2], 8000, [100, 200, 1000]), [0, 3]);
  rejects(
    () => bandLevels([1, 2], 8000, [0, 100, 100]),
    () => bandLevels([1, 2], 8000, [-1, 100]),
    () => bandLevels([1, 2], 0, [0, 100]),
    () => bandLevels([1], 8000, [0, 100]),
    () => bandLevels([1, 2], 8000, [0]),
  );
});

test("normalizeLevel", () => {
  close([normalizeLevel(0.1, -40), normalizeLevel(2, -60), normalizeLevel(0.001, -40)], [0.5, 1, 0]);
  close([normalizeLevel(0, -60), normalizeLevel(-1, -60), normalizeLevel(NaN, -60)], [0, 0, 0]);
  rejects(() => normalizeLevel(1, 0), () => normalizeLevel(1, -Infinity));
});

test("smoothLevels", () => {
  close(smoothLevels([0, 1], [1, 0], 0.1, 0, 0.1), [1, Math.exp(-1)]);
  close(smoothLevels([0], [1], 0.2, 0.1, 5), [1 - Math.exp(-2)]);
  close(smoothLevels([], [0.2, 0.4], 0.1, 1, 1), [0.2, 0.4]);
  close(smoothLevels([0.3], [0.9], 0, 0, 0), [0.3]);
  rejects(
    () => smoothLevels([1], [1, 2], 0.1, 1, 1),
    () => smoothLevels([], [1], -1, 1, 1),
    () => smoothLevels([1], [1], 1, -1, 1),
    () => smoothLevels([1], [1], 1, 1, -1),
  );
});

test("detectBeats", () => {
  const o = { historySize: 2, sensitivity: 1.5, minEnergy: 0, refractory: 0 };
  assert.deepEqual(detectBeats([1, 1, 5, 1, 1, 6], o), [2, 5]);
  // with and without a refractory gap
  assert.deepEqual([detectBeats([1, 1, 5, 20, 1], { ...o, refractory: 1 }), detectBeats([1, 1, 5, 20, 1], o)], [[2], [2, 3]]);
  // short history, and equality with the threshold
  assert.deepEqual([detectBeats([9, 1, 1], o), detectBeats([2, 2, 3], o)], [[], []]);
  assert.deepEqual([detectBeats([1, 1, 5], { ...o, minEnergy: 5 }), detectBeats([1, 1, 5], { ...o, minEnergy: 6 })], [[2], []]);
  rejects(() => detectBeats([], { ...o, historySize: 0 }), () => detectBeats([], { ...o, refractory: 0.5 }));
});

test("estimateTempo", () => {
  assert.equal(estimateTempo([0, 0.5, 1, 1.5, 3.5], 70, 180), 120);
  assert.equal(estimateTempo([0, 1.3], 70, 180), 92.3);
  assert.equal(estimateTempo([0, 0.25], 70, 180), 120);
  assert.equal(estimateTempo([0, 0.4, 1], 60, 180), 120);
  assert.equal(estimateTempo([0, 1], 60, 120), 60);
  assert.equal(estimateTempo([1], 60, 180), null);
  rejects(
    () => estimateTempo([], 100, 150),
    () => estimateTempo([], 0, 150),
    () => estimateTempo([0, 1, 1], 60, 180),
  );
});

const o = { gravity: { x: 0, y: 10 }, drag: 0, width: 100, height: 100, restitution: 0.5 };

test("stepParticles", () => {
  const input = [{ x: 10, y: 10, vx: 4, vy: 0, life: 2 }, { x: 0, y: 0, vx: 0, vy: 0, life: 0.5 }];
  const copy = structuredClone(input);
  assert.deepEqual(stepParticles(input, 0.5, o), [{ x: 12, y: 12.5, vx: 4, vy: 5, life: 1.5 }]);
  assert.deepEqual(input, copy);
  assert.deepEqual(stepParticles([{ x: 98, y: 50, vx: 10, vy: -5, life: 3 }], 0.5, o), [{ x: 97, y: 50, vx: -5, vy: 0, life: 2.5 }]);
  const still = { ...o, gravity: { x: 0, y: 0 } };
  // mirrored once, then clamped
  assert.deepEqual(stepParticles([{ x: 5, y: 50, vx: -500, vy: 0, life: 3 }], 1, still), [{ x: 100, y: 50, vx: 250, vy: 0, life: 2 }]);
  const [d] = stepParticles([{ x: 50, y: 50, vx: 8, vy: 8, life: 3 }], 0.5, { ...still, drag: 4 });
  close([d.x, d.y, d.vx, d.vy], [50, 50, 0, 0]);
  rejects(() => stepParticles([], -0.1, o));
});

test("sampleGradient", () => {
  const bw = [{ at: 0, color: "#000000" }, { at: 1, color: "#FFFFFF" }];
  assert.equal(sampleGradient(bw, 0.5), "#808080");
  assert.equal(sampleGradient(bw, 2), "#ffffff");
  assert.equal(sampleGradient([{ at: 1, color: "#0000ff" }, { at: 0, color: "#FF0000" }], -2), "#ff0000");
  const edge = [{ at: 0, color: "#000000" }, { at: 0.5, color: "#111111" }, { at: 0.5, color: "#222222" }, { at: 1, color: "#333333" }];
  assert.deepEqual([sampleGradient(edge, 0.5), sampleGradient(edge, 0.25)], ["#222222", "#090909"]);
  rejects(() => sampleGradient([], 0), () => sampleGradient([{ at: 0, color: "#fff" }], 0));
});
