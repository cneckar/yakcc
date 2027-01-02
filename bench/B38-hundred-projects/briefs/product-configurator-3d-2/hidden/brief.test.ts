import { test } from "node:test";
import assert from "node:assert/strict";
import { computeBounds, fitDistance, pickPart, projectPoint, interpolateView, resolveMaterials, updateHistory } from "../src/index.ts";

// Structural comparison with numeric tolerance.
function close(actual: any, expected: any, path = "value"): void {
  if (typeof expected === "number") {
    assert.ok(typeof actual === "number" && Math.abs(actual - expected) < 1e-7, `${path}: ${actual} != ${expected}`);
  } else if (expected !== null && typeof expected === "object") {
    assert.ok(actual !== null && typeof actual === "object", path);
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), path);
    for (const k of Object.keys(expected)) close(actual[k], expected[k], `${path}.${k}`);
  } else assert.equal(actual, expected, path);
}
function allRangeErrors(...calls: Array<() => unknown>): void {
  for (const [i, call] of calls.entries()) assert.throws(call, RangeError, `case ${i}`);
}
type V = [number, number, number];
const unitBox = () => ({ min: [0, 0, 0] as V, max: [1, 1, 1] as V });
const cube = { id: "cube", box: { min: [-1, -1, -1] as V, max: [1, 1, 1] as V } };

test("bounds: scale, position, hidden ignored", () => {
  close(computeBounds([
    { id: "a", box: unitBox() },
    { id: "b", box: { min: [-1, 0, 0], max: [1, 1, 1] }, position: [3, 0, 0], scale: 2 },
    { id: "c", box: unitBox(), position: [100, 0, 0], scale: -1, visible: false },
  ]), { min: [0, 0, 0], max: [5, 2, 2] });
});
test("bounds: none visible", () => {
  assert.equal(computeBounds([{ id: "a", box: unitBox(), visible: false }]), null);
});
test("bounds: bad scale", () => {
  allRangeErrors(
    () => computeBounds([{ id: "a", box: unitBox(), scale: 0 }]),
    () => computeBounds([{ id: "a", box: unitBox(), scale: Infinity }]),
  );
});

const slab = { min: [-1, -2, -2] as V, max: [1, 2, 2] as V };
test("fit distance", () => {
  close(
    [fitDistance(slab, 60, 1), fitDistance(slab, 90, 2, 1.5), fitDistance(slab, 90, 0.5), fitDistance({ min: [1, 1, 1], max: [1, 1, 1] }, 60, 1)],
    [6, 6.363961030678928, 3 / Math.sin(Math.atan(0.5)), 0],
  );
});
test("fit distance errors", () => {
  allRangeErrors(
    () => fitDistance(slab, 180, 1), () => fitDistance(slab, 0, 1),
    () => fitDistance(slab, 60, 0), () => fitDistance(slab, 60, Infinity),
    () => fitDistance(slab, 60, 1, 0.5), () => fitDistance(slab, 60, 1, NaN),
  );
});

test("pick: hit, miss, edge", () => {
  close(pickPart([cube], [0, 0, 5], [0, 0, -10]), { id: "cube", distance: 4, point: [0, 0, 1] });
  assert.equal(pickPart([cube], [0, 0, 5], [0, 0, 1]), null);
  close(pickPart([cube], [1, 0, 5], [0, 0, -1]), { id: "cube", distance: 4, point: [1, 0, 1] });
});
test("pick: nearest, hidden, ties, inside", () => {
  const front = { ...cube, id: "front", position: [0, 0, 2] as V, scale: 0.5 };
  assert.equal(pickPart([cube, front], [0, 0, 10], [0, 0, -1])?.id, "front");
  assert.equal(pickPart([{ ...front, visible: false }, cube, { ...cube, id: "twin" }], [0, 0, 10], [0, 0, -1])?.id, "cube");
  close(pickPart([cube], [0, 0.5, 0], [1, 0, 0]), { id: "cube", distance: 0, point: [0, 0.5, 0] });
});
test("pick errors", () => {
  allRangeErrors(
    () => pickPart([cube], [0, 0, 5], [0, 0, 0]),
    () => pickPart([{ ...cube, scale: -2 }], [0, 0, 5], [0, 0, -1]),
  );
});

const cam = { position: [0, 0, 10] as V, target: [0, 0, 0] as V, fovY: 90 };
const vp = { width: 800, height: 400 };
test("project: on and off screen", () => {
  close(projectPoint([10, 5, 0], cam, vp), { x: 600, y: 100, depth: 10, inView: true });
  close(projectPoint([30, 0, 0], cam, vp), { x: 1000, y: 200, depth: 10, inView: false });
  close(projectPoint([0, 0, -5], { position: [10, 0, 0], target: [0, 0, 0], fovY: 90 }, vp), { x: 500, y: 200, depth: 10, inView: true });
});
test("project: behind and errors", () => {
  assert.deepEqual([projectPoint([0, 0, 20], cam, vp), projectPoint([5, 0, 10], cam, vp)], [null, null]);
  allRangeErrors(
    () => projectPoint([0, 0, 0], { ...cam, target: [0, 0, 10] }, vp),
    () => projectPoint([0, 0, 0], { ...cam, target: [0, 5, 10] }, vp),
    () => projectPoint([0, 0, 0], { ...cam, target: [0, -5, 10] }, vp),
    () => projectPoint([0, 0, 0], cam, { width: 0, height: 1 }),
    () => projectPoint([0, 0, 0], cam, { width: 1, height: 0 }),
    () => projectPoint([0, 0, 0], { ...cam, fovY: 180 }, vp),
  );
});

const v = (yaw: number, pitch = 0, distance = 1) => ({ yaw, pitch, distance });
test("interpolate: path and easing", () => {
  close(interpolateView(v(350, 0, 2), v(10, 40, 8), 0.5), v(0, 20, 4));
  close(interpolateView(v(0), v(90, 32), 0.25), v(14.0625, 5));
  close([interpolateView(v(0), v(180), 0.5).yaw, interpolateView(v(270), v(90), 0.5).yaw], [90, 0]);
  close([interpolateView(v(10), v(350), 0.5).yaw, interpolateView(v(-90), v(630), 0).yaw], [0, 270]);
});
test("interpolate: clamping and errors", () => {
  close([interpolateView(v(0, 0, 2), v(90, 10, 5), 7), interpolateView(v(0, 0, 2), v(90, 10, 5), -1)], [v(90, 10, 5), v(0, 0, 2)]);
  allRangeErrors(
    () => interpolateView(v(0), v(1), NaN),
    () => interpolateView(v(0, 0, 0), v(1), 0.5),
    () => interpolateView(v(0), v(1, 0, -1), 0.5),
  );
});

const mat = (color = "#000", roughness = 0.5, metalness = 0) => ({ color, roughness, metalness });
test("materials: conversion and clamping", () => {
  close(resolveMaterials({ seat: mat("#0A0000", -1, 0.2) }, []), { seat: { color: [0.003035269835488375, 0, 0], roughness: 0, metalness: 0.2 } });
  close(resolveMaterials({ a: mat("#f80") }, []).a.color, [1, Math.pow((136 / 255 + 0.055) / 1.055, 2.4), 0]);
});
test("materials: specificity", () => {
  const out = resolveMaterials(
    { "leg-front": mat(), "leg-back": mat(), top: mat() },
    [
      { target: "leg-front", roughness: 0.1 },
      { target: "leg-*", roughness: 0.2, metalness: 0.3 },
      { target: "*", roughness: 0.9, metalness: 2, color: "#fff" },
      { target: "l*", metalness: 0.7 },
      { target: "top", metalness: 0.4 },
      { target: "top", metalness: 0.6 },
      { target: "Top", metalness: 1 },
    ]);
  const white: V = [1, 1, 1];
  close(out, {
    "leg-front": { color: white, roughness: 0.1, metalness: 0.3 },
    "leg-back": { color: white, roughness: 0.2, metalness: 0.3 },
    top: { color: white, roughness: 0.9, metalness: 0.6 },
  });
});
test("materials: bad colours", () => {
  allRangeErrors(
    () => resolveMaterials({ a: mat("red") }, []),
    () => resolveMaterials({ a: mat() }, [{ target: "nothing", color: "#ffff" }]),
  );
});

const start = () => ({ past: [], present: { color: "red" }, future: [] });
test("history: set, undo, redo", () => {
  const h0 = start();
  const h1 = updateHistory(h0, { type: "set", option: "color", value: "blue" });
  assert.deepEqual([h1, h0], [{ past: [{ color: "red" }], present: { color: "blue" }, future: [] }, start()]);
  const h2 = updateHistory(h1, { type: "undo" });
  assert.deepEqual(h2, { past: [], present: { color: "red" }, future: [{ color: "blue" }] });
  assert.deepEqual(updateHistory(h2, { type: "redo" }), h1);
  assert.deepEqual(updateHistory(h2, { type: "set", option: "size", value: "L" }),
    { past: [{ color: "red" }], present: { color: "red", size: "L" }, future: [] });
});
test("history: no-ops", () => {
  const h = start();
  const results = [
    updateHistory(h, { type: "set", option: "color", value: "red" }),
    updateHistory(h, { type: "undo" }),
    updateHistory(h, { type: "redo" }),
  ];
  assert.ok(results.every((r) => r === h));
});
test("history: limit", () => {
  const full = { past: [{ c: "1" }, { c: "2" }], present: { c: "3" }, future: [{ c: "4" }] };
  const set = { type: "set", option: "c", value: "9" } as const;
  assert.deepEqual(updateHistory(full, set, 2).past, [{ c: "2" }, { c: "3" }]);
  assert.deepEqual([updateHistory(full, { type: "redo" }, 2).past, updateHistory(full, set, 0).past], [[{ c: "2" }, { c: "3" }], []]);
  allRangeErrors(() => updateHistory(full, set, -1), () => updateHistory(full, set, 1.5));
});
