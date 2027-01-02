import { test } from "node:test";
import assert from "node:assert/strict";
import * as m from "../src/index.ts";

const desk: any = {
  basePrice: 20000,
  options: [
    { id: "top", default: "oak", choices: [
      { id: "oak", price: 0, parts: { tabletop: { color: "#C96" } } },
      { id: "glass", price: 5000, parts: { tabletop: { color: "#aaddee" } } },
    ] },
    { id: "legs", default: "wood", choices: [
      { id: "wood", price: 0, requires: { top: ["oak"] } },
      { id: "steel", price: 3000, parts: { legs: { color: "#888888" } } },
    ] },
    { id: "drawer", default: "none", choices: [
      { id: "none", price: 0 },
      { id: "side", price: 4500, requires: { top: ["oak"], legs: ["wood"] }, parts: { drawer: { visible: true } } },
    ] },
  ],
};
// Option "b" can end up with no allowed choice.
const dead: any = { basePrice: 100, options: [
  { id: "a", default: "x", choices: [{ id: "x", price: -500 }, { id: "y", price: 0 }] },
  { id: "b", default: "p", choices: [{ id: "p", price: 0, requires: { a: ["y"] } }] },
  { id: "c", default: "r", choices: [{ id: "r", price: 0, requires: { b: ["p"] } }, { id: "s", price: 0 }, { id: "t", price: 0 }] },
] };
const base = {
  tabletop: { visible: true, color: "#FFF" },
  legs: { visible: true, color: "#000000" },
  drawer: { visible: false, color: "#123456" },
};
const lim = { minDistance: 1, maxDistance: 10 };
const close = (a: number, e: number) => assert.ok(Math.abs(a - e) < 1e-6, `${a} != ${e}`);
const vec = (a: number[], e: number[]) => e.forEach((v, i) => close(a[i], v));
const orbit = (a: any, yaw: number, pitch: number, distance: number) => {
  close(a.yaw, yaw); close(a.pitch, pitch); close(a.distance, distance);
};

test("resolveSelection: replaces disallowed choice", () => {
  assert.deepEqual(m.resolveSelection(desk, { top: "glass", legs: "wood" }),
    { selection: { top: "glass", legs: "steel", drawer: "none" }, changed: ["legs"] });
  assert.deepEqual(m.resolveSelection(desk, { drawer: "side" }),
    { selection: { top: "oak", legs: "wood", drawer: "side" }, changed: [] });
});

test("resolveSelection: unknown values and omitted options", () => {
  assert.deepEqual(m.resolveSelection(desk, { top: "marble", bogus: "x" }),
    { selection: { top: "oak", legs: "wood", drawer: "none" }, changed: ["top"] });
  assert.deepEqual(m.resolveSelection(dead, { b: "p" }), { selection: { a: "x", c: "s" }, changed: ["b"] });
});

test("getAvailability", () => {
  assert.deepEqual(m.getAvailability(desk, { top: "glass", legs: "steel" }, "drawer"),
    [{ id: "none", available: true, missing: [] }, { id: "side", available: false, missing: ["top", "legs"] }]);
  assert.deepEqual(m.getAvailability(desk, { top: "oak" }, "legs"),
    [{ id: "wood", available: true, missing: [] }, { id: "steel", available: true, missing: [] }]);
  assert.deepEqual(m.getAvailability(desk, { top: "glass", legs: "wood" }, "drawer")[1].missing, ["top"]);
  assert.throws(() => m.getAvailability(desk, {}, "nope"), RangeError);
});

test("priceSelection: sums and tiers", () => {
  assert.deepEqual(m.priceSelection(desk, { top: "glass", legs: "steel" }, 1),
    { unit: 28000, subtotal: 28000, discount: 0, total: 28000 });
  assert.deepEqual(m.priceSelection(desk, { drawer: "side" }, 10),
    { unit: 24500, subtotal: 245000, discount: 12250, total: 232750 });
  assert.deepEqual([9, 49, 50].map((q) => m.priceSelection(desk, {}, q).discount), [0, 49000, 100000]);
});

test("priceSelection: rounding, floor and errors", () => {
  assert.equal(m.priceSelection({ basePrice: 101, options: [] }, {}, 10).discount, 51);
  assert.equal(m.priceSelection(dead, {}, 2).total, 0);
  assert.throws(() => m.priceSelection(desk, {}, 0), RangeError);
  assert.throws(() => m.priceSelection(desk, {}, 1.5), RangeError);
});

test("applyOrbit", () => {
  orbit(m.applyOrbit({ yaw: 10, pitch: 0, distance: 5 }, { dx: 40, dy: 20 }, lim), 350, 10, 5);
  orbit(m.applyOrbit({ yaw: 0, pitch: 80, distance: 5 }, { dy: 100, wheel: 2 }, { minDistance: 1, maxDistance: 6 }), 0, 85, 6);
  orbit(m.applyOrbit({ yaw: 350, pitch: -80, distance: 5 }, { dx: -40, dy: -40, wheel: -1 }, lim), 10, -85, 5 / 1.1);
  orbit(m.applyOrbit({ yaw: 0, pitch: 0, distance: 50 }, {}, lim), 0, 0, 10);
  for (const bad of [{ minDistance: 0, maxDistance: 5 }, { minDistance: 6, maxDistance: 5 }]) {
    assert.throws(() => m.applyOrbit({ yaw: 0, pitch: 0, distance: 5 }, {}, bad), RangeError);
  }
});

test("orbitToPosition", () => {
  vec(m.orbitToPosition({ yaw: 90, pitch: 0, distance: 2 }, [1, 1, 1]), [3, 1, 1]);
  vec(m.orbitToPosition({ yaw: 0, pitch: 30, distance: 10 }, [0, 0, 0]), [0, 5, 8.660254037844386]);
});

test("fitCameraDistance", () => {
  const box: any = { min: [-1, -2, -2], max: [1, 2, 2] };
  close(m.fitCameraDistance(box, 60, 1), 6);
  close(m.fitCameraDistance({ min: [0, 0, 0], max: [2, 4, 4] }, 90, 2, 1.5), 6.363961030678928);
  close(m.fitCameraDistance(box, 90, 0.5), 3 * Math.sqrt(5));
  close(m.fitCameraDistance({ min: [1, 1, 1], max: [1, 1, 1] }, 60, 1), 0);
});

test("fitCameraDistance: errors", () => {
  const box: any = { min: [-1, -2, -2], max: [1, 2, 2] };
  const bad: [any, number, number, number?][] = [
    [{ min: [0, 0, 0], max: [1, -1, 1] }, 60, 1],
    [box, 180, 1],
    [box, 60, 0],
    [box, 60, 1, 0],
  ];
  for (const args of bad) assert.throws(() => m.fitCameraDistance(...args), RangeError);
});

test("encodeSelection", () => {
  assert.equal(m.encodeSelection(desk, { legs: "steel", top: "glass", drawer: "none" }), "top:glass;legs:steel");
  assert.equal(m.encodeSelection(desk, { top: "oak", legs: "wood" }), "");
  assert.equal(m.encodeSelection(desk, { top: "marble", drawer: "side", x: "y" }), "drawer:side");
});

test("decodeSelection", () => {
  assert.deepEqual(m.decodeSelection(desk, "#top:glass"), { top: "glass", legs: "steel", drawer: "none" });
  assert.deepEqual(m.decodeSelection(desk, "drawer:side;junk;top:marble"), { top: "oak", legs: "wood", drawer: "side" });
  assert.deepEqual(m.decodeSelection(desk, "legs:wood;legs:steel;legs:gold;legs:wood:x"),
    { top: "oak", legs: "steel", drawer: "none" });
});

test("buildScene", () => {
  const copy = structuredClone(base);
  assert.deepEqual(m.buildScene(desk, base, {}), {
    tabletop: { visible: true, color: "#cc9966" },
    legs: { visible: true, color: "#000000" },
    drawer: { visible: false, color: "#123456" },
  });
  assert.deepEqual(m.buildScene(desk, base, { top: "glass" }), {
    tabletop: { visible: true, color: "#aaddee" },
    legs: { visible: true, color: "#888888" },
    drawer: { visible: false, color: "#123456" },
  });
  assert.deepEqual(m.buildScene(desk, base, { drawer: "side" }).drawer, { visible: true, color: "#123456" });
  assert.deepEqual(Object.keys(m.buildScene(desk, { legs: base.legs }, {})), ["legs"]);
  assert.deepEqual(base, copy);
  assert.throws(() => m.buildScene(desk, { a: { visible: true, color: "red" } }, {}), RangeError);
});
