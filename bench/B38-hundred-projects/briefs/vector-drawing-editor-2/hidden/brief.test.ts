import { test } from "node:test";
import assert from "node:assert/strict";
import { alignBoxes, distributeBoxes, snapMove, resizeBox, reorder, marqueeSelect } from "../src/index.ts";

// JSON round trip so that -0 and 0 compare equal
const same = (a: unknown, e: unknown) => assert.deepEqual(JSON.parse(JSON.stringify(a)), e);
const B = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const I = (id: string, x: number, y: number, w: number, h: number) => ({ id, box: B(x, y, w, h) });

test("align", () => {
  const items = [I("a", 0, 0, 10, 10), I("b", 30, 20, 20, 10)];
  same(alignBoxes(items, "right"), [I("a", 40, 0, 10, 10), I("b", 30, 20, 20, 10)]);
  same(alignBoxes(items, "vcenter"), [I("a", 0, 10, 10, 10), I("b", 30, 10, 20, 10)]);
  same(alignBoxes(items, "hcenter"), [I("a", 20, 0, 10, 10), I("b", 15, 20, 20, 10)]);
  same(alignBoxes(items, "bottom"), [I("a", 0, 20, 10, 10), I("b", 30, 20, 20, 10)]);
  same(items, [I("a", 0, 0, 10, 10), I("b", 30, 20, 20, 10)]);
  same(alignBoxes([I("a", 3, 4, 5, 6)], "left"), [I("a", 3, 4, 5, 6)]);
});

test("distribute", () => {
  same(distributeBoxes([I("a", 0, 0, 10, 5), I("b", 12, 0, 10, 5), I("c", 50, 0, 10, 5)], "x"),
    [I("a", 0, 0, 10, 5), I("b", 25, 0, 10, 5), I("c", 50, 0, 10, 5)]);
  same(distributeBoxes([I("c", 0, 20, 5, 10), I("a", 0, 0, 5, 10), I("b", 0, 2, 5, 10)], "y"),
    [I("c", 0, 20, 5, 10), I("a", 0, 0, 5, 10), I("b", 0, 10, 5, 10)]);
  // the first item reaches further than the last one; the gap is negative
  same(distributeBoxes([I("a", 0, 0, 100, 5), I("b", 1, 0, 10, 5), I("c", 20, 0, 10, 5)], "x"),
    [I("a", 0, 0, 100, 5), I("b", 55, 0, 10, 5), I("c", 20, 0, 10, 5)]);
  same(distributeBoxes([I("a", 0, 0, 1, 1), I("b", 9, 0, 1, 1)], "x"), [I("a", 0, 0, 1, 1), I("b", 9, 0, 1, 1)]);
});

test("snap", () => {
  same(snapMove(B(48, 100, 20, 20), [B(0, 0, 50, 10)], 5), { x: 50, y: 100, guidesX: [50], guidesY: [] });
  same(snapMove(B(2, 31, 10, 10), [B(0, 0, 10, 30)], 3), { x: 0, y: 30, guidesX: [0, 5, 10], guidesY: [30] });
  same(snapMove(B(12, 500, 0, 0), [B(14, 0, 0, 0), B(10, 0, 0, 0)], 2), { x: 10, y: 500, guidesX: [10], guidesY: [] });
  same(snapMove(B(10, 500, 4, 4), [B(10, 0, 4, 4)], 0), { x: 10, y: 500, guidesX: [10, 12, 14], guidesY: [] });
  assert.throws(() => snapMove(B(0, 0, 1, 1), [], -1), RangeError);
});

test("resize", () => {
  const box = B(10, 10, 40, 20);
  same(resizeBox(box, "se", 10, 5), B(10, 10, 50, 25));
  same(resizeBox(box, "w", 60, 99), B(50, 10, 20, 20));
  same(resizeBox(box, "n", 99, -5), B(10, 5, 40, 25));
  same(resizeBox(box, "e", 5, 0, { fromCenter: true }), B(5, 10, 50, 20));
  same(resizeBox(box, "w", 5, 0, { fromCenter: true }), B(15, 10, 30, 20));
  same(resizeBox(box, "se", 40, 0, { keepAspect: true }), B(10, 10, 80, 40));
  same(resizeBox(box, "e", 40, 0, { keepAspect: true }), B(10, 0, 80, 40));
  same(resizeBox(box, "nw", -40, 0, { keepAspect: true }), B(-30, -10, 80, 40));
  same(resizeBox(box, "se", -80, 0, { keepAspect: true }), B(-30, 10, 40, 20));
  same(resizeBox(box, "se", 20, 0, { keepAspect: true, fromCenter: true }), B(-10, 0, 80, 40));
  same(resizeBox(box, "s", 0, -30, { keepAspect: true }), B(20, 0, 20, 10));
  assert.throws(() => resizeBox(B(0, 0, 0, 5), "se", 1, 1, { keepAspect: true }), RangeError);
  same(box, B(10, 10, 40, 20));
});

test("reorder", () => {
  const o = ["a", "b", "c", "d"];
  same(reorder(o, ["b", "a"], "forward"), ["c", "a", "b", "d"]);
  same(reorder(o, ["a", "c"], "forward"), ["b", "a", "d", "c"]);
  same(reorder(o, ["c", "a"], "front"), ["b", "d", "a", "c"]);
  same(reorder(o, ["d", "b", "zz", "b"], "back"), ["b", "d", "a", "c"]);
  same(reorder(o, ["b", "d"], "backward"), ["b", "a", "d", "c"]);
  same(reorder(o, ["d", "a"], "forward"), ["b", "a", "c", "d"]);
  same(o, ["a", "b", "c", "d"]);
});

test("marquee", () => {
  const layers = [
    { id: "L", visible: true, locked: false },
    { id: "H", visible: false, locked: false },
    { id: "K", visible: true, locked: true },
  ];
  const S = (id: string, layerId: string, x: number) => ({ id, layerId, box: B(x, 0, 10, 10) });
  const shapes = [S("a", "L", 0), S("b", "L", 20), S("h", "H", 0), S("k", "K", 0), S("n", "none", 0)];
  same(marqueeSelect(shapes, layers, { x: -1, y: -1 }, { x: 25, y: 15 }), ["a"]);
  same(marqueeSelect(shapes, layers, { x: 25, y: 15 }, { x: -1, y: -1 }, ["a"]), ["b"]);
  same(marqueeSelect(shapes, layers, { x: 0, y: 10 }, { x: 30, y: 0 }), ["a", "b"]);
  same(marqueeSelect(shapes, layers, { x: 20, y: 20 }, { x: 10, y: 10 }), ["a", "b"]);
  same(marqueeSelect(shapes, layers, { x: -1, y: -1 }, { x: 15, y: 15 }, ["k", "b", "gone"]), ["a", "b"]);
});
