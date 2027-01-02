import { test } from "node:test";
import assert from "node:assert/strict";
import { rankDevices, reconnectDelay, connectionReducer, checkFirmware, chunkPayload, mergeSettings, formatNotification } from "../src/index.ts";

const scan = { namePrefix: "fit", nowMs: 10000, maxAgeMs: 5000 };
const ad = (id: string, name: string | null, rssi: number, seenAt = 9000) => ({ id, name, rssi, seenAt });

test("rankDevices", () => {
  assert.deepEqual(
    rankDevices([ad("a", "FitBand", -60), ad("a", null, -61, 9500), ad("b", "Fit2", -80, 5000), ad("z", "Fit", -50, 4999)], scan),
    [{ id: "a", name: "FitBand", rssi: -60, bars: 3 }, { id: "b", name: "Fit2", rssi: -80, bars: 1 }]);
  assert.deepEqual(
    rankDevices([ad("a", "Fit new", -70, 9500), ad("a", "Fit old", -70), ad("c", "Fit", 127), ad("d", "Other", -50), ad("n", null, -50), ad("e", "fit", -91)], scan),
    [{ id: "a", name: "Fit new", rssi: -70, bars: 2 }, { id: "e", name: "fit", rssi: -91, bars: 0 }]);
  assert.deepEqual(
    rankDevices([ad("d", "FIT", -90), ad("c", "FIT", -75), ad("b", "FIT", -76), ad("a", "FIT", -75)], scan).map((d) => [d.id, d.bars]),
    [["a", 2], ["c", 2], ["b", 1], ["d", 1]]);
});

test("reconnectDelay", () => {
  const o = { baseMs: 1000, maxMs: 30000 };
  assert.deepEqual(
    [reconnectDelay(1, o, 0), reconnectDelay(3, o, 0.5), reconnectDelay(10, o, 0), reconnectDelay(1, o, 0.9999)],
    [500, 3000, 15000, 999]);
  assert.throws(() => reconnectDelay(0, o, 0), RangeError);
  assert.throws(() => reconnectDelay(1.5, o, 0), RangeError);
  assert.throws(() => reconnectDelay(1, o, 1), RangeError);
});

test("connectionReducer", () => {
  type S = Parameters<typeof connectionReducer>[0];
  const s = (status: S["status"], deviceId: string | null = "a", attempt = 0): S => ({ status, deviceId, attempt });
  assert.deepEqual([
    connectionReducer(s("idle", null), { type: "connect", deviceId: "a" }),
    connectionReducer(s("connecting", "a", 2), { type: "connected" }),
    connectionReducer(s("syncing", "a", 2), { type: "synced" }),
    connectionReducer(s("ready"), { type: "lost" }),
    connectionReducer(s("syncing", "a", 4), { type: "lost" }),
    connectionReducer(s("connecting", "a", 5), { type: "lost" }),
    connectionReducer(s("waiting", "a", 3), { type: "retry" }),
    connectionReducer(s("waiting", "a", 3), { type: "disconnect" }),
  ], [
    s("connecting"),
    s("syncing", "a", 2),
    s("ready"),
    s("waiting", "a", 1),
    s("waiting", "a", 5),
    s("idle", null),
    s("connecting", "a", 3),
    s("idle", null),
  ]);
  const ready = s("ready");
  assert.equal(connectionReducer(ready, { type: "connect", deviceId: "b" }), ready);
  const waiting = s("waiting", "a", 1);
  assert.equal(connectionReducer(waiting, { type: "lost" }), waiting);
});

test("checkFirmware", () => {
  const r = (version: string, mandatory = false, minFrom?: string) => ({ version, mandatory, ...(minFrom ? { minFrom } : {}) });
  assert.deepEqual(checkFirmware("1.2.0", [r("1.4.0"), r("1.3", true)], 80, false), { action: "update", version: "1.4.0", mandatory: true });
  assert.deepEqual(checkFirmware("1.0.0", [r("2.0.0", true, "1.5")], 90, true), { action: "none", version: null, mandatory: false });
  assert.deepEqual(checkFirmware("1.9", [r("1.10")], 39, false), { action: "blocked", version: "1.10", mandatory: false });
  assert.deepEqual(checkFirmware("2", [r("2.0.0", true)], 90, false), { action: "none", version: null, mandatory: false });
  assert.deepEqual(checkFirmware("1.5", [r("2", false, "1.5.0"), r("3", true, "2")], 40, false), { action: "update", version: "2", mandatory: false });
  assert.deepEqual(checkFirmware("1.0", [r("1.2", true, "1.1"), r("1.3")], 10, true), { action: "update", version: "1.3", mandatory: true });
  assert.throws(() => checkFirmware("1.x", [], 90, false), Error);
  assert.throws(() => checkFirmware("1.0", [r("0.5", false, "1.2.3.4")], 90, false), Error);
});

test("chunkPayload", () => {
  assert.deepEqual(chunkPayload(Uint8Array.of(9, 8, 7), 23), [Uint8Array.of(0, 3, 9, 8, 7)]);
  assert.deepEqual(chunkPayload(new Uint8Array(0), 23), [Uint8Array.of(0, 3)]);
  const p = Uint8Array.from({ length: 40 }, (_, i) => i);
  assert.deepEqual(chunkPayload(p, 23), [
    Uint8Array.of(0, 1, ...p.slice(0, 18)),
    Uint8Array.of(1, 0, ...p.slice(18, 36)),
    Uint8Array.of(2, 2, ...p.slice(36)),
  ]);
  assert.equal(chunkPayload(new Uint8Array(256 * 18), 23).length, 256);
  assert.throws(() => chunkPayload(new Uint8Array(256 * 18 + 1), 23), RangeError);
  assert.throws(() => chunkPayload(p, 22), RangeError);
});

test("mergeSettings", () => {
  assert.deepEqual(mergeSettings({ a: 1, b: 2 }, { a: 1, b: 3 }, { a: 5, b: 2 }),
    { merged: { a: 5, b: 3 }, conflicts: [], toPhone: ["a"], toWatch: ["b"] });
  assert.deepEqual(mergeSettings({ a: 1 }, { a: 2 }, {}), { merged: { a: 2 }, conflicts: ["a"], toPhone: [], toWatch: ["a"] });
  assert.deepEqual(mergeSettings({ z: 1, y: true }, { y: true }, { z: 1, n: "x", m: "w" }),
    { merged: { n: "x", m: "w" }, conflicts: [], toPhone: ["m", "n", "y"], toWatch: ["z"] });
});

const prefs = { mutedApps: ["ads"], priorityApps: ["phone", "ads"], quietStart: 1320, quietEnd: 420, maxBytes: 10 };
const n = (app: string, title: string, body: string) => ({ app, title, body });

test("formatNotification: muting and quiet hours", () => {
  assert.equal(formatNotification(n("chat", "Al", "yo"), prefs, 0), null);
  assert.equal(formatNotification(n("phone", "", "Mum"), prefs, 0), "Mum");
  assert.equal(formatNotification(n("ads", "a", "b"), prefs, 600), null);
  assert.deepEqual([1319, 1320, 419, 420].map((m) => formatNotification(n("chat", "Al", ""), prefs, m)), ["Al", null, null, "Al"]);
  assert.equal(formatNotification(n("chat", "Al", ""), { ...prefs, quietStart: 60, quietEnd: 60 }, 60), "Al");
});

test("formatNotification: text", () => {
  assert.equal(formatNotification(n("chat", " Al ", "hi\n there"), prefs, 600), "Al: hi …");
  assert.equal(formatNotification(n("chat", " ", "\t"), prefs, 600), null);
  assert.equal(formatNotification(n("chat", "abcdefghij", ""), prefs, 600), "abcdefghij");
  assert.equal(formatNotification(n("chat", "abcdef😀x", ""), prefs, 600), "abcdef…");
  assert.equal(formatNotification(n("chat", "abcd", ""), { ...prefs, maxBytes: 3 }, 600), "…");
  assert.throws(() => formatNotification(n("ads", "a", ""), { ...prefs, maxBytes: 2 }, 600), RangeError);
});
