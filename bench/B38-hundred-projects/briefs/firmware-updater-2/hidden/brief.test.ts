import { test } from "node:test";
import assert from "node:assert/strict";
import { parseImageHeader, planUpgradePath, planFlashWrites, chooseBootSlot, resumeRequests, checkEligibility } from "../src/index.ts";

function image(o: { magic?: number; format?: number; patch?: number; len?: number; payload?: number; sumOff?: number } = {}) {
  const len = o.len ?? 4, patch = o.patch ?? 3;
  const h = [o.magic ?? 70, 87, 73, 77, o.format ?? 1, 7, 1, 2, patch & 255, patch >> 8, len & 255, (len >> 8) & 255, (len >> 16) & 255, len >>> 24];
  const sum = (h.reduce((s, b) => s + b, 0) + (o.sumOff ?? 0)) % 65536;
  return Uint8Array.from([...h, sum & 255, sum >> 8, ...Array(o.payload ?? 4).fill(9)]);
}
const err = (error: string) => ({ ok: false, error });

test("header: valid, including a view and a two-byte patch", () => {
  assert.deepEqual(parseImageHeader(image()), { ok: true, hardwareId: 7, version: "1.2.3", payloadLength: 4 });
  const big = new Uint8Array(30);
  big.set(image({ patch: 300 }), 5);
  assert.deepEqual(parseImageHeader(big.subarray(5, 25)), { ok: true, hardwareId: 7, version: "1.2.300", payloadLength: 4 });
});

test("header: errors and their precedence", () => {
  const inputs = [
    new Uint8Array(15),
    image({ magic: 0, sumOff: 1 }),
    image({ sumOff: 1, format: 2 }),
    image({ format: 2, len: 0 }),
    image({ len: 0 }),
    image({ payload: 3 }),
    image({ payload: 5 }),
  ];
  const codes = ["too-short", "bad-magic", "bad-checksum", "unsupported-header", "empty-payload", "length-mismatch", "length-mismatch"];
  assert.deepEqual(inputs.map((b) => parseImageHeader(b)), codes.map(err));
});

const rel = (version: string, minFrom: string, blocked?: boolean) => ({ version, minFrom, blocked });
const releases = [rel("1.1.0", "1.0.0"), rel("1.2.0", "1.0.0"), rel("2.0.0", "1.1.0"), rel("3.0.0", "2.0.0")];

test("upgrade path: shortest, newest on ties", () => {
  assert.deepEqual(planUpgradePath("1.0.0", "3.0.0", releases), ["1.2.0", "2.0.0", "3.0.0"]);
  assert.deepEqual(planUpgradePath("1.0.0", "3.0.0", [...releases, rel("2.5.0", "1.0.0"), rel("4.0.0", "1.0.0")]), ["2.5.0", "3.0.0"]);
  assert.deepEqual(planUpgradePath("1.9.0", "1.10.0", [rel("1.10.0", "1.9.0")]), ["1.10.0"]);
});

test("upgrade path: empty and impossible", () => {
  assert.deepEqual([
    planUpgradePath("5.0.0", "5.0.0", []),
    planUpgradePath("2.0.0", "1.2.0", releases),
    planUpgradePath("1.0.0", "9.0.0", releases),
    planUpgradePath("1.0.0", "2.0.0", [rel("2.0.0", "1.0.0", true)]),
    planUpgradePath("0.9.0", "3.0.0", releases),
  ], [[], null, null, null, null]);
});

test("upgrade path: malformed versions", () => {
  assert.throws(() => planUpgradePath("1.0", "1.0.0", []), RangeError);
  assert.throws(() => planUpgradePath("1.0.0", "1.0.0", [rel("01.0.0", "1.0.0")]), RangeError);
});

const u = (...b: number[]) => Uint8Array.from(b);

test("flash plan", () => {
  assert.deepEqual(planFlashWrites(u(1, 2, 255, 255, 0, 0), u(1, 2, 3, 4, 5), 2), { erase: [2], write: [1, 2], bytesToWrite: 4 });
  assert.deepEqual(planFlashWrites(u(0, 0, 0xf0, 255), u(255, 255, 0x30), 2), { erase: [0], write: [1], bytesToWrite: 2 });
  // padding differs although image bytes match; trailing sector untouched; empty image
  assert.deepEqual(
    [planFlashWrites(u(5, 0, 7, 7), u(5), 2), planFlashWrites(u(1, 1), u(), 2)],
    [{ erase: [0], write: [0], bytesToWrite: 2 }, { erase: [], write: [], bytesToWrite: 0 }]);
});

test("flash plan errors", () => {
  assert.throws(() => planFlashWrites(u(1, 2), u(), 0), RangeError);
  assert.throws(() => planFlashWrites(u(1, 2, 3), u(), 2), RangeError);
  assert.throws(() => planFlashWrites(u(1, 2), u(1, 2, 3), 2), RangeError);
});

const slot = (version: string, valid: boolean, confirmed: boolean, attempts: number, bad = false) => ({ version, valid, confirmed, attempts, bad });

test("boot: trial, then rollback, without mutating input", () => {
  const a = slot("1.0.0", true, true, 0);
  assert.deepEqual(chooseBootSlot({ a, b: slot("1.1.0", true, false, 0) }, 3), { boot: "b", slots: { a, b: slot("1.1.0", true, false, 1) } });
  const input = { a, b: slot("1.1.0", true, false, 3) };
  assert.deepEqual(chooseBootSlot(input, 3), { boot: "a", slots: { a, b: slot("1.1.0", true, false, 3, true) } });
  assert.deepEqual(input.b, slot("1.1.0", true, false, 3));
});

test("boot: ties, confirmed over limit, nothing bootable", () => {
  assert.equal(chooseBootSlot({ a: slot("1.0.0", true, false, 0), b: slot("1.0.0", true, true, 9) }, 3).boot, "b");
  assert.equal(chooseBootSlot({ a: slot("1.0.0", true, true, 0), b: slot("1.0.0", true, true, 0) }, 3).boot, "a");
  const none = { a: slot("2.0.0", false, false, 5), b: slot("1.0.0", true, true, 0, true) };
  assert.deepEqual(chooseBootSlot(none, 3), { boot: null, slots: none });
  assert.throws(() => chooseBootSlot(none, 0), RangeError);
  assert.throws(() => chooseBootSlot({ a: slot("x", false, false, 0), b: none.b }, 3), RangeError);
});

test("resume requests", () => {
  assert.deepEqual(resumeRequests(10, [[6, 8], [0, 2]], 3), [[2, 5], [5, 6], [8, 10]]);
  assert.deepEqual(resumeRequests(4, [[0, 3], [1, 4]], 8), []);
  assert.deepEqual(resumeRequests(10, [[2, 8], [3, 4], [8, 9], [2, 8], [1, 1]], 100), [[0, 2], [9, 10]]);
  assert.deepEqual(resumeRequests(0, [], 1), []);
});

test("resume errors", () => {
  assert.throws(() => resumeRequests(-1, [], 1), RangeError);
  assert.throws(() => resumeRequests(4, [], 0), RangeError);
  for (const r of [[-1, 2], [3, 2], [0, 5], [0.5, 2]] as [number, number][]) {
    assert.throws(() => resumeRequests(4, [r], 1), RangeError);
  }
});

const device = { hardwareId: 7, version: "1.0.0", batteryPercent: 80, externalPower: false, freeBytes: 1000, rolloutBucket: 10 };
const offer = { version: "1.1.0", hardwareIds: [7], minBatteryPercent: 50, sizeBytes: 1000, rolloutPercent: 25, mandatory: false };

test("eligibility", () => {
  assert.deepEqual(checkEligibility(device, offer), []);
  assert.deepEqual(checkEligibility({ ...device, batteryPercent: 20, rolloutBucket: 25 }, offer), ["low-battery", "not-in-rollout"]);
  assert.deepEqual(
    checkEligibility({ ...device, hardwareId: 8, version: "1.1.0", batteryPercent: 49, freeBytes: 999, rolloutBucket: 99 }, offer),
    ["wrong-hardware", "not-newer", "low-battery", "insufficient-space", "not-in-rollout"]);
  assert.deepEqual(checkEligibility({ ...device, batteryPercent: 1, externalPower: true, rolloutBucket: 99 }, { ...offer, mandatory: true }), []);
});

test("eligibility errors", () => {
  assert.throws(() => checkEligibility({ ...device, rolloutBucket: 100 }, offer), RangeError);
  assert.throws(() => checkEligibility(device, { ...offer, rolloutPercent: 101 }), RangeError);
  assert.throws(() => checkEligibility(device, { ...offer, version: "1.1" }), RangeError);
});
