import { test } from "node:test";
import assert from "node:assert/strict";
import { feedSerial, parseCommand, applyCommand, hsvToRgb, renderFrame, limitPower } from "../src/index.ts";

const c = (r: number, g: number, b: number) => ({ r, g, b });
const K = c(0, 0, 0);
const fresh = { pending: "", discarding: false };
const S = { on: true, brightness: 255, color: c(200, 100, 0), pattern: "solid" as const, periodMs: 1000 };
const ok = (command: object) => ({ ok: true, command });

test("serial: terminators, partial lines, empty lines", () => {
  assert.deepEqual(feedSerial(fresh, "ON\r\nBRI"), { serial: { pending: "BRI", discarding: false }, lines: ["ON"] });
  assert.deepEqual(feedSerial({ pending: "BRI", discarding: false }, "GHT 5\r\r\nOFF\n"), { serial: fresh, lines: ["BRIGHT 5", "OFF"] });
});

test("serial: length limit", () => {
  const a = "a".repeat(64);
  assert.deepEqual(feedSerial(fresh, a + "\n"), { serial: fresh, lines: [a] });
  const long = feedSerial({ pending: a, discarding: false }, "b");
  assert.deepEqual(long, { serial: { pending: "", discarding: true }, lines: [] });
  assert.deepEqual(feedSerial(long.serial, "ccc\rOFF\n"), { serial: fresh, lines: ["OFF"] });
});

test("parse: valid commands", () => {
  assert.deepEqual([parseCommand("\t on "), parseCommand("Off")], [ok({ type: "on" }), ok({ type: "off" })]);
  assert.deepEqual(parseCommand("bright \t 007"), ok({ type: "brightness", value: 7 }));
  assert.deepEqual(parseCommand("COLOR #Ff8000"), ok({ type: "color", color: c(255, 128, 0) }));
  assert.deepEqual(parseCommand("color 0 10 255"), ok({ type: "color", color: c(0, 10, 255) }));
  assert.deepStrictEqual(parseCommand("pattern RainBow"), ok({ type: "pattern", pattern: "rainbow" }));
  assert.deepEqual(parseCommand("PATTERN blink 50"), ok({ type: "pattern", pattern: "blink", periodMs: 50 }));
});

test("parse: errors", () => {
  assert.deepEqual(
    [parseCommand(" \t "), parseCommand("BLINK 3")],
    [{ ok: false, error: "empty" }, { ok: false, error: "unknown-command" }],
  );
  const bad = ["ON now", "BRIGHT", "BRIGHT 256", "BRIGHT +5", "BRIGHT 1.0", "COLOR #fff", "COLOR 1 2", "COLOR 1 2 300", "PATTERN disco", "PATTERN chase 49", "PATTERN chase 60001"];
  assert.deepEqual(bad.map((line) => [line, parseCommand(line)]), bad.map((line) => [line, { ok: false, error: "bad-arguments" }]));
});

test("apply commands without mutating", () => {
  const off = Object.freeze({ ...S, on: false });
  assert.deepEqual(applyCommand(off, { type: "on" }), S);
  assert.deepEqual(applyCommand(Object.freeze({ ...S }), { type: "off" }), off);
  assert.deepEqual(applyCommand(off, { type: "color", color: c(1, 2, 3) }), { ...off, color: c(1, 2, 3) });
  assert.deepEqual(applyCommand(off, { type: "brightness", value: 0 }), { ...off, brightness: 0 });
  assert.deepEqual(applyCommand(off, { type: "pattern", pattern: "chase" }), { ...off, pattern: "chase" });
  assert.deepEqual(applyCommand(off, { type: "pattern", pattern: "blink", periodMs: 200 }), { ...off, pattern: "blink", periodMs: 200 });
});

test("hsv", () => {
  assert.deepEqual(
    [hsvToRgb(210, 100, 100), hsvToRgb(-120, 100, 100), hsvToRgb(360, 100, 100), hsvToRgb(0, 0, 50)],
    [c(0, 128, 255), c(0, 0, 255), c(255, 0, 0), c(128, 128, 128)],
  );
  assert.throws(() => hsvToRgb(0, 101, 50), RangeError);
  assert.throws(() => hsvToRgb(0, 50, NaN), RangeError);
  assert.throws(() => hsvToRgb(Infinity, 50, 50), RangeError);
});

test("render: off, blink, chase", () => {
  assert.deepEqual(renderFrame({ ...S, on: false }, 2, 0), [K, K]);
  const blink = { ...S, pattern: "blink" as const };
  assert.deepEqual(renderFrame(blink, 1, 1499), [S.color]);
  assert.deepEqual(renderFrame(blink, 1, 500), [K]);
  assert.deepEqual(renderFrame({ ...S, pattern: "chase" }, 4, 1500), [K, K, S.color, K]);
});

test("render: breathe, rainbow, brightness", () => {
  const breathe = { ...S, pattern: "breathe" as const };
  assert.deepEqual(renderFrame(breathe, 1, 750), [c(100, 50, 0)]);
  assert.deepEqual(renderFrame({ ...breathe, brightness: 51 }, 1, 250), [c(20, 10, 0)]);
  assert.deepEqual(renderFrame({ ...S, pattern: "rainbow" }, 3, 0), [c(255, 0, 0), c(0, 255, 0), c(0, 0, 255)]);
  assert.deepEqual(renderFrame({ ...S, pattern: "rainbow", brightness: 51 }, 2, 500), [c(0, 51, 51), c(51, 0, 0)]);
});

test("render: count and time validation", () => {
  assert.deepEqual(renderFrame(S, 0, 10), []);
  assert.throws(() => renderFrame(S, -1, 0), RangeError);
  assert.throws(() => renderFrame(S, 1, 1.5), RangeError);
});

test("power limit", () => {
  assert.deepEqual(limitPower([c(255, 255, 255)], 30), [c(127, 127, 127)]);
  assert.deepEqual(limitPower([c(255, 0, 0), c(0, 255, 0)], 10), [c(63, 0, 0), c(0, 63, 0)]);
  assert.deepEqual(limitPower([c(255, 255, 255)], 60), [c(255, 255, 255)]);
  assert.deepEqual(limitPower([], 0), []);
  assert.throws(() => limitPower([], -1), RangeError);
  assert.throws(() => limitPower([], Infinity), RangeError);
});
