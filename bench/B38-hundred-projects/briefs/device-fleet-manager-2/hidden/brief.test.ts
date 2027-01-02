import { test } from "node:test";
import assert from "node:assert/strict";
import {
  compareVersions, matchesSelector, planRollout, diffConfig, isInMaintenanceWindow, evaluateAlert,
} from "../src/index.ts";

const throwsAll = (cases: unknown[], run: (c: any) => unknown) => {
  const accepted = cases.filter((c) => {
    try { run(c); return true; } catch (e) { return !(e instanceof Error); }
  });
  assert.deepEqual(accepted, []);
};

test("versions: numeric ordering and v prefix", () => {
  assert.equal(compareVersions("1.9.0", "1.10.0"), -1);
  assert.equal(compareVersions("v3.0.0", "3.0.0"), 0);
  assert.equal(compareVersions("2.0.0", "2.0.0-rc.1"), 1);
});

test("versions: pre-release ordering", () => {
  const ordered = ["1.0.0-2", "1.0.0-10", "1.0.0-Beta", "1.0.0-alpha", "1.0.0-alpha.1", "1.0.0"];
  assert.deepEqual([...ordered].reverse().sort(compareVersions), ordered);
});

test("versions: invalid input throws", () => {
  throwsAll(["1.0", "01.0.0", "1.0.0+5", " 1.0.0", "V1.0.0", "1.0.0-01", "1.0.0-a..b"],
    (v) => compareVersions("1.0.0", v));
  assert.throws(() => compareVersions("x", "1.0.0"), Error);
});

test("selector: operators", () => {
  const l = { site: "berlin", "hw/rev": "" };
  assert.equal(matchesSelector(l, "  "), true);
  assert.equal(matchesSelector(l, " site = berlin , role != gateway, ! role, hw/rev "), true);
  assert.equal(matchesSelector(l, "site=Berlin"), false);
  assert.equal(matchesSelector(l, "site!=berlin"), false);
  assert.equal(matchesSelector(l, "role=gateway"), false);
  assert.equal(matchesSelector({}, "constructor"), false);
});

test("selector: malformed throws", () => {
  throwsAll(["site=berlin,", "site==berlin", "site=", "a b", "role=x,???"], (s) => matchesSelector({}, s));
});

test("rollout: rounding up, duplicates, empty stages", () => {
  assert.deepEqual(planRollout(["a", "b", "c", "d", "e"], [10, 50, 100]), [["a"], ["b", "c"], ["d", "e"]]);
  assert.deepEqual(planRollout(["b", "a", "b"], [50, 60, 100]), [["b"], ["a"], []]);
  assert.deepEqual(planRollout([], [25, 100]), [[], []]);
  const ids = Array.from({ length: 100 }, (_, i) => `d${i}`);
  assert.deepEqual(planRollout(ids, [7, 100]).map((s) => s.length), [7, 93]);
});

test("rollout: invalid percentages throw", () => {
  throwsAll([[], [50], [0, 100], [50, 50, 100], [60, 40, 100], [12.5, 100], [100, 101]],
    (p) => planRollout([], p));
});

test("diff: nested add, change and remove", () => {
  assert.deepEqual(
    diffConfig({ net: { ssid: "a", mtu: 1500 }, led: null }, { net: { ssid: "b", mtu: 1500 }, debug: {} }),
    [
      { path: "debug", op: "add", after: {} },
      { path: "led", op: "remove", before: null },
      { path: "net.ssid", op: "change", before: "a", after: "b" },
    ],
  );
});

test("diff: arrays, key order and type changes", () => {
  assert.deepEqual(diffConfig({ a: [{ x: 1, y: 2 }], o: { p: 1, q: 2 } }, { o: { q: 2, p: 1 }, a: [{ y: 2, x: 1 }] }), []);
  assert.deepEqual(diffConfig({ n: ["x", "y"], t: { k: 1 }, z: null }, { n: ["y", "x"], t: 5, z: {} }), [
    { path: "n", op: "change", before: ["x", "y"], after: ["y", "x"] },
    { path: "t", op: "change", before: { k: 1 }, after: 5 },
    { path: "z", op: "change", before: null, after: {} },
  ]);
});

test("diff: plain string sort of full paths", () => {
  assert.deepEqual(diffConfig({}, { b: 1, a: 1, B: 1 }).map((c) => c.path), ["B", "a", "b"]);
  assert.deepEqual(diffConfig({ a: {} }, { a: { z: 1 }, "a-b": 1 }).map((c) => c.path), ["a-b", "a.z"]);
});

const at = (d: number, h: number, m = 0) => Date.UTC(2024, 0, d, h, m); // Jan 1 2024 = Monday
const win = (start: string, end: string, days = [1], utcOffsetMinutes = 0) => ({ days, start, end, utcOffsetMinutes });

test("window: same day, boundaries and offset", () => {
  assert.equal(isInMaintenanceWindow(at(1, 9), win("09:00", "10:00")), true);
  assert.equal(isInMaintenanceWindow(at(1, 10), win("09:00", "10:00")), false);
  assert.equal(isInMaintenanceWindow(at(1, 23, 30), win("22:00", "23:00", [1], 60)), false);
  assert.equal(isInMaintenanceWindow(at(2, 2), win("20:00", "22:00", [1], -300)), true);
});

test("window: overnight, week wrap, 24 hours, empty days", () => {
  assert.equal(isInMaintenanceWindow(at(2, 1), win("22:00", "02:00")), true);
  assert.equal(isInMaintenanceWindow(at(1, 1), win("22:00", "02:00")), false);
  assert.equal(isInMaintenanceWindow(at(7, 1), win("22:00", "02:00", [6, 6])), true);
  assert.equal(isInMaintenanceWindow(at(2, 11, 59), win("12:00", "12:00")), true);
  assert.equal(isInMaintenanceWindow(at(2, 12), win("12:00", "12:00")), false);
  assert.equal(isInMaintenanceWindow(at(1, 12), win("00:00", "23:59", [])), false);
});

test("window: invalid input throws", () => {
  throwsAll([win("9:00", "10:00"), win("09:00", "24:00"), win("09:60", "10:00", []),
    win("09:00", "10:00", [7]), win("09:00", "10:00", [1], 841), win("09:00", "10:00", [1], 1.5)],
    (w) => isInMaintenanceWindow(0, w));
});

const rule = { threshold: 80, clearBelow: 70, raiseAfter: 2, clearAfter: 2 };
const series = (...v: number[]) => v.map((value, i) => ({ at: i + 1, value }));

test("alert: raise, hysteresis and consecutive counting", () => {
  assert.deepEqual(evaluateAlert([], rule), { state: "ok", events: [] });
  assert.deepEqual(evaluateAlert(series(90, 79, 90), rule), { state: "ok", events: [] });
  assert.deepEqual(evaluateAlert(series(85, 80, 69, 70, 69), rule), {
    state: "alerting", events: [{ type: "raised", at: 2 }],
  });
});

test("alert: unordered input, clear and re-raise, no mutation", () => {
  const input = series(90, 90, 60, 60, 90, 90).reverse();
  const copy = structuredClone(input);
  assert.deepEqual(evaluateAlert(input, rule), {
    state: "alerting",
    events: [{ type: "raised", at: 2 }, { type: "cleared", at: 4 }, { type: "raised", at: 6 }],
  });
  assert.deepEqual(input, copy);
});

test("alert: invalid rule throws", () => {
  throwsAll([{ clearBelow: 81 }, { raiseAfter: 0 }, { clearAfter: 1.5 }],
    (o) => evaluateAlert([], { ...rule, ...o }));
});
