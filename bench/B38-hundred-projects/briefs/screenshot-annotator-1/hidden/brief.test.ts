import { test } from "node:test";
import assert from "node:assert/strict";
import { planCapture, selectionToPixels, arrowHead, hitTest, createHistory, commit, undo, redo, pixelate, buildFilename } from "../src/index.ts";

const t = (scrollX: number, scrollY: number, srcX: number, srcY: number, destX: number, destY: number, width: number, height: number) =>
  ({ scrollX, scrollY, srcX, srcY, destX, destY, width, height });

test("planCapture", () => {
  assert.deepEqual(planCapture(150, 120, 100, 100), [
    t(0, 0, 0, 0, 0, 0, 100, 100), t(50, 0, 50, 0, 100, 0, 50, 100),
    t(0, 20, 0, 80, 0, 100, 100, 20), t(50, 20, 50, 80, 100, 100, 50, 20),
  ]);
  assert.deepEqual(planCapture(80, 60, 100, 100), [t(0, 0, 0, 0, 0, 0, 80, 60)]);
  assert.throws(() => planCapture(0, 10, 10, 10), RangeError);
  assert.throws(() => planCapture(10, 10, 10.5, 10), RangeError);
});

test("selectionToPixels", () => {
  const v = { width: 100, height: 100 };
  assert.deepEqual(selectionToPixels({ x: 50, y: 40 }, { x: 10, y: 10 }, v, 2), { x: 20, y: 20, width: 80, height: 60 });
  assert.deepEqual(selectionToPixels({ x: -20, y: 90 }, { x: 11, y: 130 }, v, 1.5), { x: 0, y: 135, width: 17, height: 15 });
  assert.equal(selectionToPixels({ x: 5, y: 5 }, { x: 5, y: 50 }, v, 1), null);
  assert.throws(() => selectionToPixels({ x: 0, y: 0 }, { x: 1, y: 1 }, v, 0), RangeError);
});

test("arrowHead", () => {
  assert.deepEqual(arrowHead({ x: 0, y: 0 }, { x: 100, y: 0 }, 10), [{ x: 91.34, y: -5 }, { x: 91.34, y: 5 }]);
  assert.deepEqual(arrowHead({ x: 0, y: 0 }, { x: 0, y: 10 }, 50), [{ x: 5, y: 1.34 }, { x: -5, y: 1.34 }]);
  assert.equal(arrowHead({ x: 3, y: 3 }, { x: 3, y: 3 }, 5), null);
  assert.throws(() => arrowHead({ x: 3, y: 3 }, { x: 3, y: 3 }, 0), RangeError);
});

test("hitTest", () => {
  const a = { id: "a", type: "rect" as const, x: 0, y: 0, width: 100, height: 100, filled: true };
  const b = { id: "b", type: "line" as const, from: { x: 0, y: 50 }, to: { x: 100, y: 50 } };
  assert.equal(hitTest([a, b], { x: 50, y: 53 }, 3), "b");
  assert.equal(hitTest([b, a], { x: 50, y: 50 }, 3), "a");
  assert.equal(hitTest([b], { x: 110, y: 50 }, 3), null);
  const hollow = { ...a, filled: false };
  assert.deepEqual([hitTest([hollow], { x: 50, y: 50 }, 3), hitTest([hollow], { x: 2, y: 50 }, 3)], [null, "a"]);
  assert.equal(hitTest([a], { x: 103, y: 104 }, 4), null);
  const p = { id: "p", type: "path" as const, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] };
  assert.deepEqual([hitTest([p], { x: 11, y: 5 }, 1), hitTest([p], { x: 5, y: 5 }, 1)], ["p", null]);
  assert.equal(hitTest([{ ...p, points: [{ x: 1, y: 1 }] }], { x: 1, y: 3 }, 2), "p");
  assert.equal(hitTest([{ ...p, points: [] }], { x: 0, y: 0 }, 5), null);
});

test("history", () => {
  const h0 = createHistory("a");
  const h1 = commit(h0, "b");
  assert.deepEqual(h1, { past: ["a"], present: "b", future: [], limit: 100 });
  assert.deepEqual(h0, { past: [], present: "a", future: [], limit: 100 });
  assert.equal(commit(h1, "b"), h1);
  assert.ok(undo(h0) === h0 && redo(h1) === h1);
  const back = undo(undo(commit(h1, "c")));
  assert.deepEqual(back, { past: [], present: "a", future: ["b", "c"], limit: 100 });
  assert.deepEqual(redo(back), { past: ["a"], present: "b", future: ["c"], limit: 100 });
  assert.deepEqual(commit(back, "d"), { past: ["a"], present: "d", future: [], limit: 100 });
  assert.deepEqual(commit(commit(createHistory("a", 1), "b"), "c").past, ["b"]);
  assert.throws(() => createHistory(0, -1), RangeError);
});

test("pixelate", () => {
  const data = new Uint8ClampedArray([0, 0, 0, 255, 11, 20, 30, 255, 100, 100, 100, 255]);
  const copy = [...data];
  assert.deepEqual([...pixelate(data, 3, 1, { x: 0, y: 0, width: 3, height: 1 }, 2)], [6, 10, 15, 255, 6, 10, 15, 255, 100, 100, 100, 255]);
  assert.deepEqual([...pixelate(data, 3, 1, { x: 1, y: 0, width: 10, height: 10 }, 5)], [0, 0, 0, 255, 56, 60, 65, 255, 56, 60, 65, 255]);
  assert.deepEqual([...data], copy);
  assert.throws(() => pixelate(data, 2, 1, { x: 0, y: 0, width: 1, height: 1 }, 1), RangeError);
  assert.throws(() => pixelate(data, 3, 1, { x: 0, y: 0, width: 1, height: 1 }, 0), RangeError);
});

test("buildFilename", () => {
  const date = new Date("2026-03-05T07:08:09Z");
  const info = { title: "x", url: "https://www.example.com/a", date, format: "png" as const };
  assert.equal(buildFilename("{host} {date} {time}", info), "example.com 2026-03-05 07-08-09.png");
  assert.equal(buildFilename("{title}", { ...info, title: "  A/B: test?  ", format: "jpeg" }), "A-B- test.jpg");
  assert.equal(buildFilename("{title}_{nope}", { ...info, title: "{date}\t\n//z" }), "{date} -z_{nope}.png");
  assert.equal(buildFilename("..{host}--", { ...info, url: "nope" }), "screenshot.png");
  assert.equal(buildFilename("{title}", { ...info, title: "a".repeat(99) + " bc" }), "a".repeat(99) + ".png");
});
