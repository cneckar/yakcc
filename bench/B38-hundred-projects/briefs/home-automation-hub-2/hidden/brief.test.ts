import { test } from "node:test";
import assert from "node:assert/strict";
import { topicMatches, debounce, hysteresis, arbitrate, rampSteps, energyUsage } from "../src/index.ts";

const H = 3600000;
const ev = (at: number, value: string) => ({ at, value });

test("topic wildcards", () => {
  assert.equal(topicMatches("home/+/temp", "home/kitchen/temp"), true);
  assert.equal(topicMatches("home/+", "home/kitchen/temp"), false);
  assert.equal(topicMatches("a/#", "a"), true);
  assert.equal(topicMatches("a/+/b", "a//b"), true);
  assert.equal(topicMatches("a/+", "a"), false);
  assert.equal(topicMatches("Home/x", "home/x"), false);
});

test("topic errors", () => {
  assert.throws(() => topicMatches("a/#/b", "x"), Error);
  assert.throws(() => topicMatches("z/a+", "x"), Error);
  assert.throws(() => topicMatches("#", "a/+"), Error);
  assert.throws(() => topicMatches("#", ""), Error);
});

test("debounce", () => {
  assert.deepEqual(
    debounce([ev(5000, "on"), ev(0, "off"), ev(1000, "on"), ev(1200, "off")], 500, 6000),
    [ev(500, "off"), ev(5500, "on")],
  );
  assert.deepEqual(debounce([ev(0, "open"), ev(100, "open")], 300, 300), [ev(300, "open")]);
  assert.deepEqual(debounce([ev(0, "a"), ev(300, "b")], 300, 599), [ev(300, "a")]);
  assert.deepEqual(debounce([ev(0, "a"), ev(0, "b"), ev(900, "c")], 0, 500), [ev(0, "b")]);
  assert.throws(() => debounce([], -1, 0), RangeError);
});

test("hysteresis", () => {
  const heat = { low: 19, high: 22, mode: "heat" as const, initial: false };
  assert.deepEqual(hysteresis([20, 18, 20, 23, 20], heat), [false, true, true, false, false]);
  assert.deepEqual(
    hysteresis([25, 27, 25, 23], { low: 24, high: 26, mode: "cool", initial: false }),
    [false, true, true, false],
  );
  assert.deepEqual(
    hysteresis([19, 22, NaN, -Infinity, Infinity], { ...heat, initial: true }),
    [true, true, true, true, true],
  );
  assert.throws(() => hysteresis([], { ...heat, low: 23 }), RangeError);
});

const r = (value: string | number | boolean | null, priority: number, at: number, extra: { expiresAt?: number } = {}) =>
  ({ device: "lamp", attribute: "on", value, priority, at, ...extra });
const win = (value: string | number | boolean) => [{ device: "lamp", attribute: "on", value }];

test("arbitration priority and expiry", () => {
  const reqs = [r(true, 1, 10), r(false, 5, 5, { expiresAt: 100 })];
  assert.deepEqual(arbitrate(reqs, 50), win(false));
  assert.deepEqual(arbitrate(reqs, 100), win(true));
  assert.deepEqual(arbitrate([r(1, 1, 5), r(2, 1, 5), r(3, 1, 4), r(4, 9, 60)], 50), win(2));
});

test("arbitration release", () => {
  assert.deepEqual(arbitrate([r("low", 1, 1), r("x", 5, 2), r(null, 5, 3, { expiresAt: 4 })], 50), win("low"));
  assert.deepEqual(arbitrate([r("x", 5, 3), r(null, 5, 3), r("y", 5, 3)], 50), win("y"));
  assert.deepEqual(arbitrate([r(0, 5, 3), r(null, 5, 60)], 50), win(0));
  assert.deepEqual(arbitrate([r("x", 5, 3), r(null, 5, 4)], 50), []);
});

test("arbitration sorting", () => {
  const q = (device: string, attribute: string) => ({ device, attribute, value: 1, priority: 0, at: 0 });
  const res = (device: string, attribute: string) => ({ device, attribute, value: 1 });
  assert.deepEqual(
    arbitrate([q("a", "y"), q("a", "x"), q("Z", "x")], 0),
    [res("Z", "x"), res("a", "x"), res("a", "y")],
  );
});

const s = (offsetMs: number, value: number) => ({ offsetMs, value });

test("ramp", () => {
  assert.deepEqual(rampSteps(0, 100, 1000, 300), [s(300, 30), s(600, 60), s(900, 90), s(1000, 100)]);
  assert.deepEqual(rampSteps(0, 2, 400, 100), [s(100, 1), s(300, 2)]);
  assert.deepEqual(rampSteps(1, -2, 200, 100), [s(100, 0), s(200, -2)]);
  assert.deepEqual(rampSteps(1, 5, 0, 10), [s(0, 5)]);
  assert.deepEqual(rampSteps(5, 5, 100, 10), []);
  assert.throws(() => rampSteps(0.5, 1, 100, 10), RangeError);
  assert.throws(() => rampSteps(0, 1, 100, 0), RangeError);
});

test("energy", () => {
  assert.equal(energyUsage([{ at: H, watts: 200 }, { at: 0, watts: 100 }], 0, 2 * H), 300);
  assert.equal(energyUsage([{ at: 0, watts: 100 }], H / 2, 2 * H, H), 50);
  assert.equal(energyUsage([{ at: H, watts: 100 }], 0, 2 * H), 100);
  assert.equal(
    energyUsage([{ at: 0, watts: 999 }, { at: 0, watts: 100 }, { at: H, watts: -40 }], 0, 2 * H),
    60,
  );
  assert.equal(energyUsage([{ at: 0, watts: 100 }], H, H), 0);
  assert.throws(() => energyUsage([], 1, 0), RangeError);
});
