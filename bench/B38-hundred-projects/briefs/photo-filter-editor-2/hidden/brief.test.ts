import { test } from "node:test";
import assert from "node:assert/strict";
import * as m from "../src/index.ts";

const img = { width: 100, height: 80 };
const p = (x: number, y: number) => ({ x, y });

test("crop: drag in any direction, clamped and rounded", () => {
  assert.deepEqual(m.cropFromDrag(p(50, 30), p(10, 10), img, null), { x: 10, y: 10, width: 40, height: 20 });
  assert.deepEqual(m.cropFromDrag(p(-5, 2.5), p(10.4, 90), img, null), { x: 0, y: 3, width: 10, height: 77 });
});

test("crop: ratio", () => {
  assert.deepEqual(m.cropFromDrag(p(50, 50), p(20, 40), img, { w: 1, h: 1 }), { x: 40, y: 40, width: 10, height: 10 });
  assert.deepEqual(m.cropFromDrag(p(0, 0), p(200, 45), img, { w: 16, h: 9 }), { x: 0, y: 0, width: 80, height: 45 });
  assert.deepEqual(m.cropFromDrag(p(0, 0), p(10, 50), img, { w: 3, h: 2 }), { x: 0, y: 0, width: 10, height: 6 });
});

test("crop: empty and invalid", () => {
  assert.equal(m.cropFromDrag(p(0, 0), p(1, 1), img, { w: 2, h: 1 }), null);
  assert.throws(() => m.cropFromDrag(p(0, 0), p(1, 1), img, { w: 0, h: 1 }), RangeError);
});

test("orientation", () => {
  assert.deepEqual(m.combineOrientation([]), { rotation: 0, flipped: false });
  assert.deepEqual(m.combineOrientation(["rotateCW", "flipV"]), { rotation: 90, flipped: true });
  assert.deepEqual(m.combineOrientation(["flipH", "flipV", "rotateCCW"]), { rotation: 90, flipped: false });
  assert.throws(() => m.combineOrientation(["spin"]), RangeError);
});

test("export size", () => {
  assert.deepEqual(m.exportSize({ width: 3000, height: 4000 }, { maxWidth: 1000 }), { width: 1000, height: 1333 });
  assert.deepEqual(m.exportSize({ width: 100, height: 50 }, { maxWidth: 400 }), { width: 100, height: 50 });
  assert.deepEqual(m.exportSize({ width: 100, height: 50 }, { maxWidth: 400, maxHeight: 400, allowUpscale: true }), { width: 400, height: 200 });
  assert.deepEqual(m.exportSize({ width: 5000, height: 2 }, { maxWidth: 100 }), { width: 100, height: 1 });
  assert.deepEqual(m.exportSize({ width: 100, height: 50 }, { allowUpscale: true }), { width: 100, height: 50 });
  assert.throws(() => m.exportSize({ width: 10, height: 10 }, { maxHeight: 0 }), RangeError);
});

test("file name", () => {
  assert.equal(m.exportFileName("cat-EDITED (7).jpg", "png", ["Cat-Edited.PNG"]), "cat-edited (2).png");
  assert.equal(m.exportFileName("C:\\x\\a<>b.gif", "webp", []), "a_b-edited.webp");
  assert.equal(m.exportFileName(".hidden", "jpeg", []), "hidden-edited.jpg");
  assert.equal(m.exportFileName(" -edited.png", "png", ["image-edited.png", "image-edited (2).png"]), "image-edited (3).png");
  assert.throws(() => m.exportFileName("a.png", "gif" as any, []), RangeError);
});

test("history: no-ops return the same object", () => {
  const h0 = m.createHistory(2);
  assert.equal(m.setValue(h0, "blur", 0), h0);
  assert.equal(m.undo(h0), h0);
  assert.equal(m.redo(h0), h0);
});

test("history: merging, limit, undo and redo", () => {
  const h0 = m.createHistory(2);
  const h2 = m.setValue(m.setValue(h0, "a", 5), "a", 0);
  assert.deepEqual([h2.present, h2.past, h2.mergeKey, h0.present], [{ a: 0 }, [{}], "a", {}]);
  const h4 = m.setValue(m.setValue(m.commit(h2), "a", 3), "b", 1);
  assert.deepEqual(h4.past, [{ a: 0 }, { a: 3 }]);
  const u = m.undo(h4);
  assert.deepEqual([u.present, u.future, u.mergeKey], [{ a: 3 }, [{ a: 3, b: 1 }], null]);
  const r = m.redo(m.undo(u));
  assert.deepEqual([r.present, r.past, r.future], [{ a: 3 }, [{ a: 0 }], [{ a: 3, b: 1 }]]);
  assert.deepEqual(m.setValue(u, "c", 2).future, []);
  assert.throws(() => m.createHistory(0), RangeError);
});

test("preset", () => {
  assert.deepEqual(m.parsePreset('{"name":" Warm ","adjustments":{"sepia":30.5,"blur":-4,"contrast":-2.5}}'),
    { name: "Warm", adjustments: { brightness: 0, contrast: -2, saturation: 0, blur: 0, sepia: 31 }, ignored: [] });
  assert.deepEqual(m.parsePreset('{"name":"  ","adjustments":{"saturation":250,"hue":10,"brightness":"5","Blur":1,"blur":1e999}}'),
    { name: "Untitled", adjustments: { brightness: 0, contrast: 0, saturation: 100, blur: 0, sepia: 0 }, ignored: ["Blur", "blur", "brightness", "hue"] });
  assert.throws(() => m.parsePreset("{"), SyntaxError);
  assert.throws(() => m.parsePreset('{"adjustments":[]}'), TypeError);
});

test("auto levels", () => {
  const input = [200, 10, 30, 20, 40];
  const a = m.autoLevels(input, 0);
  assert.deepEqual([a.black, a.white, a.table.length, a.table[0], a.table[105], a.table[255], input], [10, 200, 256, 0, 128, 255, [200, 10, 30, 20, 40]]);
  const b = m.autoLevels([0, 50, 60, 70, 80, 90, 100, 110, 150, 255], 10);
  assert.deepEqual([b.black, b.white, b.table[100]], [50, 150, 128]);
  const c = m.autoLevels([7, 7], 0);
  assert.deepEqual([c.black, c.white, c.table[7]], [0, 255, 7]);
  assert.throws(() => m.autoLevels([], 0), RangeError);
  assert.throws(() => m.autoLevels([1], 50), RangeError);
});
