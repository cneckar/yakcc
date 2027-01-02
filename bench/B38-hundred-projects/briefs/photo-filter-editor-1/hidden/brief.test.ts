import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cropImage, orientImage, adjustImage, applyFilter, convolve, fitDimensions,
  createHistory, pushEdit, undoEdit, redoEdit,
} from "../src/index.ts";

const img = (width: number, height: number, ids: number[]) => ({
  width, height, data: ids.flatMap((i) => [i, i + 100, i + 200, i + 10]),
});
const base = img(3, 2, [1, 2, 3, 4, 5, 6]);
const one = (r: number, g: number, b: number, a = 255) => ({ width: 1, height: 1, data: [r, g, b, a] });
const greys = (...v: number[]) => ({ width: v.length, height: 1, data: v.flatMap((g) => [g, g, g, 255]) });

test("crop", () => {
  assert.deepStrictEqual(cropImage(base, { x: 1, y: 0, width: 2, height: 1 }), img(2, 1, [2, 3]));
  assert.deepStrictEqual(cropImage(base, { x: -5, y: 0.5, width: 6.2, height: 1 }), img(2, 2, [1, 2, 4, 5]));
  assert.throws(() => cropImage(base, { x: 0, y: 0, width: 0, height: 1 }), RangeError);
  assert.throws(() => cropImage(base, { x: 3, y: 0, width: 1, height: 1 }), RangeError);
});

test("orient", () => {
  assert.deepStrictEqual(orientImage(base, { rotate: 90 }), img(2, 3, [4, 1, 5, 2, 6, 3]));
  assert.deepStrictEqual(orientImage(base, { rotate: -90, flipHorizontal: true }), img(2, 3, [6, 3, 5, 2, 4, 1]));
  assert.deepStrictEqual(orientImage(base, { rotate: 540 }), img(3, 2, [6, 5, 4, 3, 2, 1]));
  assert.deepStrictEqual(orientImage(base, { flipVertical: true }), img(3, 2, [4, 5, 6, 1, 2, 3]));
  assert.throws(() => orientImage(base, { rotate: 45 }), RangeError);
});

test("adjust", () => {
  const src = one(100, 150, 250, 200);
  assert.deepStrictEqual(adjustImage(src, { brightness: 10 }), one(126, 176, 255, 200));
  assert.deepStrictEqual(src, one(100, 150, 250, 200));
  assert.deepStrictEqual(adjustImage(one(100, 150, 200), { contrast: 50 }), one(86, 161, 236));
  assert.deepStrictEqual(adjustImage(one(255, 0, 0), { saturation: -100 }), one(76, 76, 76));
  // clamped to 255 before contrast: (255-128)*0.5+128 = 191.5
  assert.deepStrictEqual(adjustImage(one(250, 250, 250), { brightness: 20, contrast: -50 }), one(192, 192, 192));
  assert.throws(() => adjustImage(src, { contrast: 101 }), RangeError);
});

test("filters", () => {
  assert.deepStrictEqual(applyFilter(one(100, 150, 200, 9), "sepia"), one(192, 171, 134, 9));
  assert.deepStrictEqual(applyFilter(one(0, 100, 255), "invert", 0.5), one(128, 128, 128));
  assert.deepStrictEqual(applyFilter(one(255, 0, 0), "grayscale"), one(76, 76, 76));
  // sepia red of white clamps to 255 before blending
  assert.equal(applyFilter(one(255, 255, 255), "sepia", 0.5).data[0], 255);
  assert.throws(() => applyFilter(one(1, 2, 3), "blur"), Error);
  assert.throws(() => applyFilter(one(1, 2, 3), "invert", 1.5), RangeError);
});

test("convolve", () => {
  const src = greys(30, 60, 120);
  assert.deepStrictEqual(convolve(src, [[0, 0, 0], [1, 1, 1], [0, 0, 0]]), greys(40, 70, 100));
  assert.deepStrictEqual(convolve(src, [[0, 0, 0], [-1, 0, 1], [0, 0, 0]]), greys(30, 90, 60));
  assert.deepStrictEqual(convolve(src, [[2]], 4), greys(15, 30, 60));
  assert.throws(() => convolve(src, [[1, 1], [1, 1]]), RangeError);
  assert.throws(() => convolve(src, [[1]], 0), RangeError);
});

test("fit", () => {
  assert.deepStrictEqual(fitDimensions(4000, 3000, { maxWidth: 1000, maxHeight: 1000 }), { width: 1000, height: 750 });
  assert.deepStrictEqual(fitDimensions(1000, 333, { maxHeight: 100 }), { width: 300, height: 100 });
  assert.deepStrictEqual(fitDimensions(20, 10, { maxWidth: 100 }), { width: 20, height: 10 });
  assert.deepStrictEqual(fitDimensions(5000, 2, { maxWidth: 100 }), { width: 100, height: 1 });
  assert.throws(() => fitDimensions(10, 10, { maxWidth: 0 }), RangeError);
  assert.throws(() => fitDimensions(1.5, 10, {}), RangeError);
});

test("history", () => {
  assert.deepStrictEqual(createHistory("a"), { past: [], present: "a", future: [], limit: 50 });
  const h = [1, 2, 3].reduce((acc, v) => pushEdit(acc, v), createHistory(0, 2));
  assert.deepStrictEqual(h, { past: [1, 2], present: 3, future: [], limit: 2 });
  const u = undoEdit(h);
  assert.deepStrictEqual(u, { past: [1], present: 2, future: [3], limit: 2 });
  assert.deepStrictEqual(redoEdit(u), h);
  assert.deepStrictEqual(pushEdit(u, 2), u);
  assert.deepStrictEqual(pushEdit(u, 9), { past: [1, 2], present: 9, future: [], limit: 2 });
  assert.deepStrictEqual(undoEdit(createHistory(0)), createHistory(0));
  assert.throws(() => createHistory(0, -1), RangeError);
});
