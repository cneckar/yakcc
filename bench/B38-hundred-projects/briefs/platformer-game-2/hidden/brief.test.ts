import { test } from "node:test";
import assert from "node:assert/strict";
import {
  followCamera, platformPosition, patrol, resolveContact, applyEvents, jumpFrames, animationFrame,
} from "../src/index.ts";

const cam = { viewWidth: 320, levelWidth: 1000, deadZoneLeft: 100, deadZoneRight: 200 };

test("camera follows outside the dead zone only", () => {
  assert.equal(followCamera(0, 250, cam), 50);
  assert.equal(followCamera(300, 350, cam), 250);
  assert.deepEqual([followCamera(300, 400, cam), followCamera(300, 500, cam)], [300, 300]);
});

test("camera clamps and validates", () => {
  assert.equal(followCamera(0, 10, cam), 0);
  assert.equal(followCamera(900, 1050, cam), 680);
  assert.equal(followCamera(50, 150, { ...cam, levelWidth: 200 }), 0);
  assert.throws(() => followCamera(0, 0, { ...cam, deadZoneLeft: 250 }), RangeError);
  assert.throws(() => followCamera(0, 0, { ...cam, deadZoneRight: 321 }), RangeError);
});

const plat = { from: { x: 0, y: 100 }, to: { x: 80, y: 60 }, travel: 4, pause: 1 };

test("platform cycle", () => {
  assert.deepEqual(platformPosition(plat, 0.5), { x: 0, y: 100 });
  assert.deepEqual(platformPosition(plat, 5.5), { x: 80, y: 60 });
  assert.deepEqual(platformPosition(plat, 22), { x: 20, y: 90 });
  assert.deepEqual(platformPosition({ ...plat, pause: 0 }, 5), { x: 60, y: 70 });
  assert.throws(() => platformPosition({ ...plat, travel: 0 }, 1), RangeError);
  assert.throws(() => platformPosition(plat, -1), RangeError);
});

test("patrol turns at walls, ledges and grid edges", () => {
  const g = ["......", "....#.", "######"];
  assert.deepEqual(patrol(g, { col: 2, row: 1, dir: 1 }, 2), { col: 3, row: 1, dir: -1 });
  assert.deepEqual(patrol(["....", "##.#"], { col: 1, row: 0, dir: 1 }, 1), { col: 1, row: 0, dir: -1 });
  assert.deepEqual(patrol(["#.#", "###"], { col: 1, row: 0, dir: 1 }, 3), { col: 1, row: 0, dir: -1 });
  assert.deepEqual(patrol(["..."], { col: 1, row: 0, dir: 1 }, 1), { col: 1, row: 0, dir: -1 });
});

test("patrol is pure and validates", () => {
  const e = { col: 0, row: 0, dir: 1 as const };
  patrol(["..", "##"], e, 1);
  assert.deepEqual(e, { col: 0, row: 0, dir: 1 });
  assert.throws(() => patrol(["..", "##"], e, 1.5), RangeError);
});

test("contacts", () => {
  const e = { x: 0, y: 50, w: 20, h: 20 };
  const p = { x: 5, y: 35, w: 10, h: 20, vy: 3 };
  assert.equal(resolveContact(p, 50, e), "stomp");
  assert.equal(resolveContact(p, 51, e), "hurt");
  assert.equal(resolveContact({ ...p, vy: 0 }, 50, e), "hurt");
  assert.equal(resolveContact({ ...p, x: 20, y: 50 }, 70, e), "none");
});

test("score, combo, coins and lives", () => {
  const s = { score: 0, coins: 99, lives: 3, combo: 0, over: false };
  assert.deepEqual(applyEvents(s, ["coin", "stomp", "stomp"]), { score: 310, coins: 0, lives: 4, combo: 2, over: false });
  assert.equal(s.coins, 99);
  assert.deepEqual(applyEvents(s, ["stomp", "stomp", "stomp", "stomp", "stomp"]), { ...s, score: 2300, combo: 5 });
  assert.deepEqual(applyEvents(s, ["stomp", "land", "stomp"]), { ...s, score: 200, combo: 1 });
  assert.deepEqual(
    applyEvents({ score: 50, coins: 5, lives: 1, combo: 2, over: false }, ["death", "coin"]),
    { score: 50, coins: 5, lives: 0, combo: 0, over: true },
  );
});

const frames = (s: string) =>
  [...s].map((c) => ({ grounded: c === "G" || c === "B", jumpPressed: c === "P" || c === "B" }));
const jc = { coyoteFrames: 2, bufferFrames: 2 };

test("jump coyote time and buffering", () => {
  assert.deepEqual(jumpFrames(frames("G-P-P"), jc), [2]);
  assert.deepEqual(jumpFrames(frames("G--P"), jc), []);
  assert.deepEqual(jumpFrames(frames("P--G"), jc), []);
  assert.deepEqual(jumpFrames(frames("BP-G"), jc), [0, 3]);
  assert.deepEqual(jumpFrames(frames("PG-B"), { coyoteFrames: 0, bufferFrames: 0 }), [3]);
  assert.throws(() => jumpFrames([], { coyoteFrames: -1, bufferFrames: 0 }), RangeError);
});

test("animation frames", () => {
  const d = [100, 50, 100];
  assert.equal(animationFrame(d, 100, false), 1);
  assert.deepEqual([animationFrame(d, 260, true), animationFrame(d, 250, true)], [0, 0]);
  assert.equal(animationFrame(d, 9999, false), 2);
  assert.throws(() => animationFrame([], 0, true), RangeError);
  assert.throws(() => animationFrame([10, 0], 0, true), RangeError);
});
