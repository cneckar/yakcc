import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseLevel, stepVelocity, updateJump, moveBody, updateWalker, checkContact, followCamera,
} from "../src/index.ts";

const flags = { hitLeft: false, hitRight: false, hitUp: false, hitDown: false };

test("parseLevel reads tiles and entities", () => {
  assert.deepEqual(parseLevel(["E.P", "C#E"]), {
    width: 3, height: 2, solid: [[false, false, false], [false, true, false]],
    playerStart: { col: 2, row: 0 }, enemies: [{ col: 0, row: 0 }, { col: 2, row: 1 }],
    coins: [{ col: 0, row: 1 }],
  });
});

test("parseLevel rejects bad maps", () => {
  for (const rows of [[], [""], ["P.", "#"], ["P?"], [".."], ["PP"]]) {
    assert.throws(() => parseLevel(rows), Error);
  }
});

const cfg = { accel: 100, friction: 200, gravity: 400, maxRunSpeed: 120, maxFallSpeed: 300 };
const none = { left: false, right: false };

test("stepVelocity horizontal", () => {
  const vx = (v: number, input: typeof none, ground: boolean) =>
    stepVelocity({ vx: v, vy: 0 }, input, ground, 0.5, cfg).vx;
  assert.deepEqual([
    vx(-100, { left: true, right: false }, false),
    vx(100, { left: false, right: true }, true),
    vx(-150, none, true),
    vx(40, none, true),
    vx(80, none, false),
    vx(110, { left: true, right: true }, true),
  ], [-120, 120, -50, 0, 80, 10]);
});

test("stepVelocity vertical and purity", () => {
  const v = { vx: 0, vy: 250 };
  assert.equal(stepVelocity(v, none, false, 0.5, cfg).vy, 300);
  assert.deepEqual(v, { vx: 0, vy: 250 });
  assert.equal(stepVelocity({ vx: 0, vy: -900 }, none, true, 0.5, cfg).vy, -700);
});

const jc = { coyoteTime: 0.5, bufferTime: 0.5 };
const jump = (coyote: number, buffer: number, onGround: boolean, jumpPressed: boolean, c = jc) =>
  updateJump({ coyote, buffer }, { onGround, jumpPressed }, 0.25, c);

test("updateJump windows", () => {
  assert.deepEqual(jump(0.5, 0, false, true), { state: { coyote: 0, buffer: 0 }, jumped: true });
  assert.deepEqual(jump(0.25, 0, false, true), { state: { coyote: 0, buffer: 0.5 }, jumped: false });
  assert.deepEqual(jump(0, 0.5, true, false), { state: { coyote: 0, buffer: 0 }, jumped: true });
  assert.deepEqual(jump(0, 0.25, true, false), { state: { coyote: 0.5, buffer: 0 }, jumped: false });
  assert.deepEqual(jump(0, 0, true, true, { coyoteTime: 0, bufferTime: 0 }),
    { state: { coyote: 0, buffer: 0 }, jumped: true });
});

const grid = [
  [false, false, false, false],
  [false, false, false, true],
  [true, true, true, true],
];

test("moveBody stops at tiles without tunnelling", () => {
  assert.deepEqual(moveBody({ x: 10, y: 10, w: 10, h: 10 }, 500, 0, grid, 16),
    { ...flags, x: 38, y: 10, hitRight: true });
  assert.deepEqual(moveBody({ x: 0, y: 0, w: 10, h: 10 }, -5, 500, grid, 16),
    { ...flags, x: 0, y: 22, hitLeft: true, hitDown: true });
});

test("moveBody flush contact", () => {
  assert.deepEqual(moveBody({ x: 28, y: 16, w: 10, h: 16 }, 10, 0, grid, 16),
    { ...flags, x: 38, y: 16 });
  assert.deepEqual(moveBody({ x: 38, y: 22, w: 10, h: 10 }, 1, 1, grid, 16),
    { ...flags, x: 38, y: 22, hitRight: true, hitDown: true });
  assert.deepEqual(moveBody({ x: 38, y: 22, w: 10, h: 10 }, 0, 0, grid, 16),
    { ...flags, x: 38, y: 22 });
});

test("moveBody order, large boxes and outside the grid", () => {
  // horizontal first: clears the block's top-left before falling onto it
  assert.deepEqual(moveBody({ x: 36, y: 0, w: 10, h: 10 }, 12, 20, grid, 16),
    { ...flags, x: 48, y: 6, hitDown: true });
  assert.deepEqual(moveBody({ x: 0, y: 0, w: 10, h: 30 }, 100, 0, grid, 16),
    { ...flags, x: 38, y: 0, hitRight: true });
  assert.deepEqual(moveBody({ x: 10, y: -40, w: 10, h: 10 }, 100, -100, grid, 16),
    { ...flags, x: 54, y: -140, hitRight: true });
});

const floor = [
  [false, false, false, false, false],
  [false, true, true, true, false],
];
const walker = (x: number, dir: 1 | -1, g = floor) =>
  updateWalker({ x, y: 6, w: 10, h: 10, dir, speed: 20 }, 0.5, g, 16);
const out = (x: number, dir: 1 | -1) => ({ x, y: 6, w: 10, h: 10, dir, speed: 20 });

test("updateWalker ledges", () => {
  assert.deepEqual(walker(30, 1), out(40, 1));
  assert.deepEqual(walker(44, 1), out(54, 1));
  assert.deepEqual(walker(50, 1), out(50, -1));
  assert.deepEqual(walker(20, -1), out(20, 1));
  assert.deepEqual(walker(26, -1), out(16, -1));
});

test("updateWalker walls", () => {
  const walled = [[false, false, true], [true, true, true]];
  assert.deepEqual(walker(18, 1, walled), out(22, -1));
  assert.deepEqual(walker(12, 1, walled), out(22, 1));
  assert.deepEqual(walker(3, -1, walled), out(0, 1));
});

test("checkContact", () => {
  const enemy = { x: 0, y: 12, w: 10, h: 10 };
  const p = (x: number, y: number, vy: number, prev: number) =>
    checkContact({ x, y, w: 10, h: 10, vy }, prev, enemy);
  assert.deepEqual(
    [p(0, 5, 50, 12), p(0, 5, 50, 13), p(0, 5, 0, 10), p(0, 2, 50, 2), p(10, 12, 0, 22)],
    ["stomp", "hurt", "hurt", "none", "none"],
  );
});

const view = { w: 100, h: 80 }, dead = { w: 20, h: 20 }, world = { w: 500, h: 300 };
const cam = (x: number, y: number, cx: number, cy: number, w = world) =>
  followCamera({ x, y }, { x: cx - 5, y: cy - 5, w: 10, h: 10 }, view, dead, w);

test("followCamera", () => {
  assert.deepEqual(cam(100, 100, 155, 145), { x: 100, y: 100 });
  assert.deepEqual(cam(100, 100, 200, 180), { x: 140, y: 130 });
  assert.deepEqual(cam(100, 100, 120, 110), { x: 80, y: 80 });
  assert.deepEqual(cam(0, 0, 495, 295), { x: 400, y: 220 });
  assert.deepEqual(cam(100, 100, 5, 5), { x: 0, y: 0 });
  assert.deepEqual(cam(50, 50, 90, 80, { w: 80, h: 80 }), { x: 0, y: 0 });
  assert.deepEqual(cam(450, 0, 500, 40), { x: 400, y: 0 });
});
