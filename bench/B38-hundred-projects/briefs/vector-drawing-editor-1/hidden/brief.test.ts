import { test } from "node:test";
import assert from "node:assert/strict";
import * as m from "../src/index.ts";

// deep equality up to floating-point error
function near(actual: unknown, expected: unknown) {
  const round = (v: unknown) =>
    JSON.parse(JSON.stringify(v), (_k, x) => (typeof x === "number" ? Math.round(x * 1e5) / 1e5 || 0 : x));
  assert.deepStrictEqual(round(actual), round(expected));
}
const box = (id: string, x: number, y: number, width: number, height: number, extra = {}) =>
  ({ id, type: "rect" as "rect" | "ellipse", x, y, width, height, ...extra });
const oval = (id: string, x: number, y: number, width: number, height: number, extra = {}) =>
  ({ ...box(id, x, y, width, height, extra), type: "ellipse" as const });
const line = (id: string, x1: number, y1: number, x2: number, y2: number) =>
  ({ id, type: "line" as const, x1, y1, x2, y2 });
const layer = (shapes: any[], extra = {}) => ({ id: "L", visible: true, locked: false, shapes, ...extra });

test("bounds", () => {
  near(m.shapeBounds(box("a", 0, 0, 10, 4, { rotation: 90 })), { x: 3, y: -3, width: 4, height: 10 });
  near(m.shapeBounds(oval("e", 0, 0, 10, 10, { rotation: 45 })), { x: 0, y: 0, width: 10, height: 10 });
  near(m.shapeBounds(line("l", 5, 1, 2, 7)), { x: 2, y: 1, width: 3, height: 6 });
  assert.equal(m.selectionBounds([]), null);
  near(m.selectionBounds([box("a", 0, 0, 2, 2), line("l", 5, 5, 8, 3)]), { x: 0, y: 0, width: 8, height: 5 });
});

test("hitTest", () => {
  const ls = [layer([box("a", 0, 0, 10, 10), oval("b", 0, 0, 10, 10)])];
  assert.deepStrictEqual(
    [m.hitTest(ls, { x: 5, y: 5 }), m.hitTest(ls, { x: 0, y: 0 }), m.hitTest(ls, { x: 11, y: 11 }, 1)],
    ["b", "a", "a"]);
  const hidden = layer([box("h", 0, 0, 10, 10)], { visible: false });
  const locked = layer([box("k", 0, 0, 10, 10)], { locked: true });
  assert.equal(m.hitTest([hidden, locked], { x: 5, y: 5 }), null);
  assert.equal(m.hitTest([layer([box("r", 0, 0, 10, 2, { rotation: 90 })])], { x: 5, y: 5 }), "r");
  const other = [layer([line("l", 0, 0, 10, 0), oval("z", 50, 50, 0, 10)])];
  assert.deepStrictEqual(
    [m.hitTest(other, { x: 5, y: 2 }, 2), m.hitTest(other, { x: 13, y: 0 }, 2), m.hitTest(other, { x: 50, y: 55 })],
    ["l", null, null]);
  assert.throws(() => m.hitTest(other, { x: 0, y: 0 }, -1), RangeError);
});

test("marqueeSelect", () => {
  const ls = [
    layer([box("a", 0, 0, 10, 10)]),
    layer([box("k", 0, 0, 1, 1)], { locked: true }),
    layer([box("b", 20, 0, 10, 10)]),
  ];
  assert.deepStrictEqual(m.marqueeSelect(ls, { x: 0, y: 0, width: 25, height: 10 }, "contain"), ["a"]);
  assert.deepStrictEqual(m.marqueeSelect(ls, { x: 20, y: 10, width: -10, height: -10 }, "intersect"), ["a", "b"]);
});

test("clickSelect", () => {
  assert.deepStrictEqual(
    [m.clickSelect(["a", "b"], "a", false), m.clickSelect(["a"], "c", false), m.clickSelect(["a"], null, false)],
    [["a", "b"], ["c"], []]);
  assert.deepStrictEqual(
    [m.clickSelect(["a"], null, true), m.clickSelect(["a", "b"], "a", true), m.clickSelect(["b"], "a", true)],
    [["a"], ["b"], ["b", "a"]]);
});

test("resizeBounds", () => {
  const b = { x: 0, y: 0, width: 10, height: 10 };
  near(m.resizeBounds(b, "e", -15, 99), { x: -5, y: 0, width: 5, height: 10, flipX: true, flipY: false });
  near(m.resizeBounds(b, "n", 7, 10), { x: 0, y: 10, width: 10, height: 0, flipX: false, flipY: false });
  near(m.resizeBounds({ ...b, height: 20 }, "nw", -10, -5, true),
    { x: -10, y: -20, width: 20, height: 40, flipX: false, flipY: false });
  near(m.resizeBounds(b, "se", -30, 0, true), { x: -20, y: 0, width: 20, height: 20, flipX: true, flipY: false });
  near(m.resizeBounds(b, "e", 10, 0, true), { x: 0, y: 0, width: 20, height: 10, flipX: false, flipY: false });
});

test("rotateShapes", () => {
  const input = [box("a", 0, 0, 2, 2)];
  near(m.rotateShapes(input, -90, { x: 0, y: 0 }), [box("a", 0, -2, 2, 2, { rotation: 270 })]);
  assert.deepStrictEqual(input, [box("a", 0, 0, 2, 2)]);
  near(m.rotateShapes([line("l", 0, 0, 10, 0)], 90), [line("l", 5, -5, 5, 5)]);
  assert.deepStrictEqual(m.rotateShapes([], 90), []);
});

test("reorder", () => {
  const o = ["a", "b", "c", "d"];
  assert.deepStrictEqual(m.reorder(o, ["a", "b"], "forward"), ["c", "a", "b", "d"]);
  assert.deepStrictEqual(m.reorder(o, ["d", "b"], "back"), ["b", "d", "a", "c"]);
  assert.deepStrictEqual(m.reorder(o, ["a", "x"], "front"), ["b", "c", "d", "a"]);
  assert.deepStrictEqual(m.reorder(o, ["a", "c"], "backward"), ["a", "c", "b", "d"]);
});

test("history", () => {
  const h = m.commit(m.createHistory(1), 2);
  assert.deepStrictEqual(h, { past: [1], present: 2, future: [], limit: 100 });
  assert.deepStrictEqual(m.undo(h), { past: [], present: 1, future: [2], limit: 100 });
  assert.deepStrictEqual(m.redo(m.undo(h)), h);
  assert.equal(m.commit(h, 2), h);
  assert.equal(m.redo(h), h);
  const first = m.createHistory(0);
  assert.equal(m.undo(first), first);
  assert.deepStrictEqual(m.commit(m.commit(m.createHistory(1, 1), 2), 3).past, [2]);
  assert.deepStrictEqual(m.commit(m.undo(h), 5).future, []);
  assert.throws(() => m.createHistory(1, 0), RangeError);
});

test("exportSvg", () => {
  const head = (w: number, h: number) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`;
  assert.equal(m.exportSvg([], 100, 50), `${head(100, 50)}\n</svg>`);
  const ls = [
    layer([
      box("a", 0, 0, 10, 4, { rotation: 90, fill: "red" }),
      oval('e"&', -0.0001, 0, 2 / 3, 5),
      line("l", -0.0001, 0, 1.5, 2),
    ], { locked: true }),
    layer([box("h", 0, 0, 1, 1)], { visible: false }),
    layer([], { id: "<E>" }),
  ];
  assert.equal(m.exportSvg(ls, 20, 20), [
    head(20, 20),
    '<g id="L">',
    '<rect id="a" x="0" y="0" width="10" height="4" fill="red" stroke="#000000" transform="rotate(90 5 2)"/>',
    '<ellipse id="e&quot;&amp;" cx="0.333" cy="2.5" rx="0.333" ry="2.5" fill="none" stroke="#000000"/>',
    '<line id="l" x1="0" y1="0" x2="1.5" y2="2" stroke="#000000"/>',
    "</g>",
    '<g id="&lt;E&gt;">',
    "</g>",
    "</svg>",
  ].join("\n"));
});
