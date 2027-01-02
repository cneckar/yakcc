import { test } from "node:test";
import assert from "node:assert/strict";
import {
  decodeFrames, parseTrack2, maskPan, isExpired, decodePrinterStatus,
  kioskMode, enterAmount, sessionState,
} from "../src/index.ts";

const limits = { warnAfterMs: 30000, expireAfterMs: 45000 };

test("frames: good, empty, noise", () => {
  assert.deepEqual(decodeFrames([0x99, 0x03, 0x02, 0x41, 0x42, 0x03, 0x00, 0x55, 0x02, 0x03, 0x03]),
    { frames: [[0x41, 0x42], []], rest: [], errors: 0 });
});
test("frames: check byte may equal STX", () => {
  assert.deepEqual(decodeFrames([0x02, 0x01, 0x03, 0x02]), { frames: [[0x01]], rest: [], errors: 0 });
});
test("frames: bad check byte then recovery", () => {
  assert.deepEqual(decodeFrames([0x02, 0x41, 0x03, 0x00, 0x02, 0x41, 0x03, 0x42]),
    { frames: [[0x41]], rest: [], errors: 1 });
});
test("frames: STX restarts, partial kept", () => {
  assert.deepEqual(decodeFrames([0x02, 0x10, 0x02, 0x41, 0x03, 0x42]), { frames: [[0x41]], rest: [], errors: 1 });
  assert.deepEqual(decodeFrames([0x02, 0x41, 0x03]), { frames: [], rest: [0x02, 0x41, 0x03], errors: 0 });
});
test("track2: parses", () => {
  assert.deepEqual(parseTrack2(";5555555555554444=3101201999?"),
    { pan: "5555555555554444", expiryMonth: 1, expiryYear: 2031, serviceCode: "201", discretionary: "999" });
  assert.equal(parseTrack2(";378282246310005=3012101?").discretionary, "");
});
test("track2: errors and their order", () => {
  assert.throws(() => parseTrack2("4111111111111111=2905201?"), { message: "format" });
  assert.throws(() => parseTrack2(";4111111111111111=2905201?\n"), { message: "format" });
  assert.throws(() => parseTrack2(";41111111111=2905201?"), { message: "format" });
  assert.throws(() => parseTrack2(";4111111111111112=2913201?"), { message: "checksum" });
  assert.throws(() => parseTrack2(";4111111111111111=2913201?"), { message: "expiry" });
  assert.throws(() => parseTrack2(";4111111111111111=2900201?"), { message: "expiry" });
});
test("maskPan", () => {
  assert.equal(maskPan("123456789012"), "**** **** 9012");
  assert.equal(maskPan("1234567890123456789"), "**** **** **** ***6 789");
});
test("isExpired", () => {
  const card = { expiryMonth: 5, expiryYear: 2029 };
  assert.equal(isExpired(card, 2029, 6), true);
  assert.equal(isExpired(card, 2028, 12), false);
});
test("printer status", () => {
  assert.deepEqual(decodePrinterStatus(0), { canPrint: true, problems: [] });
  assert.deepEqual(decodePrinterStatus(0xe2), { canPrint: true, problems: ["paper-low"] });
  assert.deepEqual(decodePrinterStatus(0x1f),
    { canPrint: false, problems: ["cover-open", "paper-out", "cutter-jam", "overheated"] });
  assert.deepEqual(decodePrinterStatus(0x12), { canPrint: false, problems: ["overheated", "paper-low"] });
  assert.throws(() => decodePrinterStatus(256), RangeError);
  assert.throws(() => decodePrinterStatus(1.5), RangeError);
});
test("kiosk mode", () => {
  assert.deepEqual(kioskMode({ printerStatus: 0x04, reader: "ok" }),
    { mode: "degraded", receipt: "screen", notices: ["cover-open"] });
  assert.deepEqual(kioskMode({ printerStatus: 0, reader: "offline" }),
    { mode: "out-of-service", receipt: "print", notices: ["reader-offline"] });
  assert.throws(() => kioskMode({ printerStatus: -1, reader: "ok" }), RangeError);
});
test("amount entry", () => {
  assert.equal(enterAmount([], 500), 0);
  assert.equal(enterAmount(["9", "9", "clear", "4", "2", "back"], 500), 4);
  assert.equal(enterAmount(["5", "00"], 500), 500);
  assert.equal(enterAmount(["6", "00", "1"], 500), 61);
  assert.throws(() => enterAmount(["enter"], 500), { message: "unknown key" });
});
test("session", () => {
  assert.deepEqual(sessionState([0], 29999, limits), { state: "active", remainingMs: 15001 });
  assert.deepEqual(sessionState([0], 30000, limits), { state: "warning", remainingMs: 15000 });
  assert.deepEqual(sessionState([0], 45000, limits), { state: "expired", remainingMs: 0 });
  assert.deepEqual(sessionState([0, 45000], 45000, limits), { state: "expired", remainingMs: 0 });
  assert.throws(() => sessionState([0], 0, { warnAfterMs: 10, expireAfterMs: 10 }), RangeError);
  assert.throws(() => sessionState([], 0, limits), { message: "no activity" });
});
