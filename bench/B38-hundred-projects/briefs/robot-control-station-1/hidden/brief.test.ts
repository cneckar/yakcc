import { test } from "node:test";
import assert from "node:assert/strict";
import { mapJoystick, encodeCommand, parseTelemetry, linkStatus, batteryAlarm, headingError, checkPending } from "../src/index.ts";

const opts = { deadzone: 0.1, maxLinear: 2, maxAngular: 1.5 };
const line = (body: string) => {
  let c = 0;
  for (const ch of body) c ^= ch.charCodeAt(0);
  return `$${body}*${c.toString(16).toUpperCase().padStart(2, "0")}`;
};
const errorOf = (s: string) => {
  const r = parseTelemetry(s);
  return r.ok ? "ok" : r.error;
};

test("joystick scaling", () => {
  assert.deepEqual(mapJoystick(0, 1, opts), { linear: 2, angular: 0 });
  assert.deepEqual(mapJoystick(0.55, -0.4, opts), { linear: -0.667, angular: -0.75 });
});

test("joystick dead zone, clamping, non-finite input", () => {
  assert.deepEqual(mapJoystick(0.1, -0.05, opts), { linear: 0, angular: 0 });
  assert.deepEqual(mapJoystick(-3, 5, opts), { linear: 2, angular: 1.5 });
  assert.deepEqual(mapJoystick(NaN, Infinity, opts), { linear: 0, angular: 0 });
});

test("joystick invalid options", () => {
  assert.throws(() => mapJoystick(0, 0, { ...opts, deadzone: 1 }), RangeError);
  assert.throws(() => mapJoystick(0, 0, { ...opts, maxLinear: -1 }), RangeError);
  assert.throws(() => mapJoystick(0, 0, { ...opts, maxAngular: NaN }), RangeError);
});

test("command encoding", () => {
  assert.equal(encodeCommand(1, { type: "stop" }), "$CMD,1,STOP*63");
  assert.equal(encodeCommand(7, { type: "move", linear: 0.5, angular: -1 }), "$CMD,7,MOVE,0.500,-1.000*45");
  assert.equal(encodeCommand(65535, { type: "estop" }), line("CMD,65535,ESTOP"));
  assert.equal(encodeCommand(0, { type: "move", linear: -0.0001, angular: -0 }), line("CMD,0,MOVE,0.000,0.000"));
});

test("command encoding errors", () => {
  assert.throws(() => encodeCommand(65536, { type: "stop" }), RangeError);
  assert.throws(() => encodeCommand(1.5, { type: "stop" }), RangeError);
  assert.throws(() => encodeCommand(1, { type: "move", linear: NaN, angular: 0 }), RangeError);
});

test("valid telemetry", () => {
  assert.deepEqual(parseTelemetry("$TEL,42,87.5,270,-0.25*4E\r\n"),
    { ok: true, telemetry: { seq: 42, battery: 87.5, heading: 270, speed: -0.25 } });
  assert.deepEqual(parseTelemetry(line("TEL,0,100,0,-0")),
    { ok: true, telemetry: { seq: 0, battery: 100, heading: 0, speed: 0 } });
});

test("telemetry errors", () => {
  assert.deepEqual(parseTelemetry("$TEL,42,87.5,270,-0.25*00"), { ok: false, error: "checksum" });
  assert.deepEqual(
    [" " + line("TEL,1,50,0,0"), line("TEL,1,50,0,0") + " ", line("TEL,1,50,0"), line("CMD,1,50,0,0")].map(errorOf),
    ["format", "format", "format", "format"]);
  assert.deepEqual(
    ["TEL,1,101,0,0", "TEL,1,50,360,0", "TEL,1,50,0,1e3", "TEL,65536,50,0,0", "TEL,1,,0,0"].map((b) => errorOf(line(b))),
    ["value", "value", "value", "value", "value"]);
});

test("link status", () => {
  const t = { staleAfterMs: 500, lostAfterMs: 2000 };
  assert.equal(linkStatus(1000, 1200, t), "ok");
  assert.equal(linkStatus(1000, 1500, t), "stale");
  assert.equal(linkStatus(1000, 3000, t), "lost");
  assert.equal(linkStatus(1000, 900, t), "ok");
  assert.equal(linkStatus(null, 900, t), "never");
  assert.throws(() => linkStatus(null, 0, { staleAfterMs: 500, lostAfterMs: 500 }), RangeError);
});

test("battery alarm", () => {
  const c = { low: 20, critical: 10, hysteresis: 5 };
  assert.deepEqual([batteryAlarm("normal", 20, c), batteryAlarm("normal", 21, c)], ["low", "normal"]);
  assert.deepEqual([23, 25, 26].map((p) => batteryAlarm("low", p, c)), ["low", "low", "normal"]);
  assert.deepEqual([batteryAlarm("normal", 10, c), batteryAlarm("low", 9, c)], ["critical", "critical"]);
  assert.deepEqual([15, 22, 30].map((p) => batteryAlarm("critical", p, c)), ["critical", "low", "normal"]);
  assert.equal(batteryAlarm("low", NaN, c), "low");
});

test("heading error", () => {
  assert.equal(headingError(350, 10), 20);
  assert.equal(headingError(10, 350), -20);
  assert.deepEqual([headingError(0, 180), headingError(180, 0)], [180, 180]);
  assert.deepEqual([headingError(-90, 720), headingError(360, 0)], [90, 0]);
  assert.throws(() => headingError(NaN, 0), RangeError);
});

test("pending commands", () => {
  const o = { timeoutMs: 500, maxAttempts: 3 };
  const input = [{ seq: 1, sentAtMs: 0, attempts: 1 }, { seq: 2, sentAtMs: 900, attempts: 1 }];
  const copy = structuredClone(input);
  assert.deepEqual(checkPending(input, [], 1000, o), {
    pending: [{ seq: 1, sentAtMs: 1000, attempts: 2 }, { seq: 2, sentAtMs: 900, attempts: 1 }], resend: [1], failed: [],
  });
  assert.deepEqual(input, copy);
  assert.deepEqual(
    checkPending([{ seq: 5, sentAtMs: 0, attempts: 3 }, { seq: 6, sentAtMs: 0, attempts: 1 }], [6, 99], 1000, o),
    { pending: [], resend: [], failed: [5] });
  assert.deepEqual(checkPending([{ seq: 8, sentAtMs: 500, attempts: 1 }], [], 1000, o).resend, [8]);
});
