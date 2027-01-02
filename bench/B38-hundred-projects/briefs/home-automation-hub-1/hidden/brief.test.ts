import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyUpdate, evaluateCondition, matchesTrigger, nextRunTime, validateCommand, resolveCommands, runRules,
} from "../src/index.ts";

const at = (s: string) => Date.parse(s);
const cmd = (deviceId: string, attribute: string, value: any, priority: number, ruleId: string) =>
  ({ deviceId, attribute, value, priority, ruleId });
const cmp = (op: any, value: any, attribute = "t") =>
  ({ type: "compare" as const, deviceId: "s", attribute, op, value });

test("applyUpdate merges, sorts changes, does not mutate", () => {
  const before = { s: { b: 1, a: "x", keep: true }, o: { on: true } };
  const r = applyUpdate(before, { deviceId: "s", attributes: { b: "1", a: null, keep: true, gone: null, Z: 2 } });
  assert.deepEqual(r, {
    states: { s: { b: "1", keep: true, Z: 2 }, o: { on: true } },
    changes: [
      { deviceId: "s", attribute: "Z", from: null, to: 2 },
      { deviceId: "s", attribute: "a", from: "x", to: null },
      { deviceId: "s", attribute: "b", from: 1, to: "1" },
    ],
  });
  assert.deepEqual(before, { s: { b: 1, a: "x", keep: true }, o: { on: true } });
});

test("applyUpdate adds unknown device even when empty", () => {
  assert.deepEqual(applyUpdate({}, { deviceId: "n", attributes: { x: null } }), { states: { n: {} }, changes: [] });
});

test("compare conditions", () => {
  const s = { s: { t: 20, str: "5" } };
  const ev = (c: any) => evaluateCondition(c, s, 0);
  assert.deepEqual([cmp("gte", 20), cmp("lte", 20), cmp("gt", 20), cmp("lt", 20), cmp("eq", "20"), cmp("neq", "20")].map(ev),
    [true, true, false, false, false, true]);
  assert.deepEqual([cmp("neq", 1, "missing"), cmp("gt", 1, "str")].map(ev), [false, false]);
});

test("logical conditions", () => {
  const ev = (c: any) => evaluateCondition(c, {}, 0);
  assert.deepEqual([
    ev({ type: "all", conditions: [] }),
    ev({ type: "any", conditions: [] }),
    ev({ type: "not", condition: cmp("eq", 1) }),
  ], [true, false, true]);
});

test("time windows", () => {
  const w = (start: string, end: string, m: number) => evaluateCondition({ type: "timeWindow", start, end }, {}, m);
  assert.deepEqual([w("09:00", "17:00", 540), w("09:00", "17:00", 1020), w("09:00", "17:00", 539)], [true, false, false]);
  assert.deepEqual([w("22:00", "06:00", 1320), w("22:00", "06:00", 0), w("22:00", "06:00", 360), w("22:00", "06:00", 720)], [true, true, false, false]);
  assert.equal(w("08:00", "08:00", 100), true);
  assert.throws(() => w("7:00", "08:00", 0), RangeError);
  assert.throws(() => w("07:00", "24:00", 0), RangeError);
  assert.throws(() => evaluateCondition({ type: "all", conditions: [] }, {}, 1440), RangeError);
});

test("triggers", () => {
  const c = (from: any, to: any) => ({ deviceId: "s", attribute: "t", from, to });
  const m = (extra: object, from: any, to: any) => matchesTrigger({ deviceId: "s", attribute: "t", ...extra }, c(from, to));
  assert.deepEqual([m({ above: 25 }, 25, 26), m({ above: 25 }, 26, 27), m({ above: 25 }, null, 26), m({ above: 25 }, 20, 25)], [true, false, true, false]);
  assert.deepEqual([m({ below: 10 }, 10, 9), m({ below: 10 }, 9, 8), m({ below: 10 }, "n/a", 9), m({ below: 10 }, 11, null)], [true, false, true, false]);
  assert.deepEqual([m({ from: false, to: true }, false, true), m({ from: false, to: true }, null, true), m({ to: 1 }, 0, "1")], [true, false, false]);
  assert.equal(matchesTrigger({ deviceId: "other", attribute: "t" }, c(1, 2)), false);
});

test("nextRunTime", () => {
  assert.equal(nextRunTime({ time: "07:30" }, at("2027-01-02T07:30:00Z")), at("2027-01-03T07:30:00Z"));
  assert.equal(nextRunTime({ time: "07:30" }, at("2027-01-02T07:29:59.999Z")), at("2027-01-02T07:30:00Z"));
  assert.equal(nextRunTime({ time: "18:00", days: [1, 1] }, at("2027-01-02T12:00:00Z")), at("2027-01-04T18:00:00Z"));
  assert.equal(nextRunTime({ time: "06:00", days: [6] }, at("2027-01-02T06:00:00Z")), at("2027-01-09T06:00:00Z"));
  assert.throws(() => nextRunTime({ time: "12:60" }, 0), RangeError);
  assert.throws(() => nextRunTime({ time: "12:00", days: [] }, 0), RangeError);
  assert.throws(() => nextRunTime({ time: "12:00", days: [7] }, 0), RangeError);
});

test("validateCommand errors in order", () => {
  const caps = {
    ro: { type: "number" as const, readOnly: true },
    n: { type: "number" as const, min: 0, max: 10, step: 4 },
    m: { type: "enum" as const, values: ["heat"] },
    b: { type: "boolean" as const },
  };
  const v = (attribute: string, value: any) => validateCommand(caps, { deviceId: "d", attribute, value });
  assert.deepEqual(v("zz", 1), { ok: false, error: "unknown_attribute" });
  assert.deepEqual(v("ro", "x"), { ok: false, error: "read_only" });
  assert.deepEqual(v("b", "true"), { ok: false, error: "wrong_type" });
  assert.deepEqual(v("m", "Heat"), { ok: false, error: "not_allowed" });
  assert.deepEqual([v("n", 10.5), v("n", -1)], [{ ok: false, error: "out_of_range" }, { ok: false, error: "out_of_range" }]);
  assert.deepEqual(v("n", 10), { ok: true, command: { deviceId: "d", attribute: "n", value: 8 } });
});

test("validateCommand snapping", () => {
  const snap = (cap: object, value: number) =>
    (validateCommand({ a: { type: "number", ...cap } }, { deviceId: "d", attribute: "a", value }) as any).command.value;
  assert.deepEqual([snap({ min: 16, max: 30, step: 0.5 }, 21.25), snap({ min: 16, step: 0.5 }, 21.2)], [21.5, 21]);
  assert.deepEqual([snap({ step: 0.1 }, 0.3), snap({ min: 1, step: 3 }, 5), snap({ max: 100 }, 33.3)], [0.3, 4, 33.3]);
});

test("resolveCommands", () => {
  assert.deepEqual(
    resolveCommands([cmd("l", "on", true, 1, "a"), cmd("f", "on", true, 0, "b"), cmd("l", "on", false, 1, "c"), cmd("l", "on", true, 0, "d")], {}),
    [cmd("l", "on", false, 1, "c"), cmd("f", "on", true, 0, "b")],
  );
  assert.deepEqual(resolveCommands([cmd("l", "on", true, 5, "a"), cmd("l", "on", false, 1, "b")], { l: { on: true } }), []);
});

const motion = { deviceId: "m", attribute: "motion", to: true };
const update = { deviceId: "m", attributes: { motion: true } };
const on = [{ deviceId: "l", attribute: "on", value: true }];

test("runRules fires and respects cooldown boundary", () => {
  const rules = [{ id: "r1", trigger: motion, cooldownMs: 1000, actions: on }];
  const last = { r1: 4000, other: 1 };
  assert.deepEqual(runRules(rules, {}, update, { now: 5000, lastFired: last }), {
    states: { m: { motion: true } },
    commands: [cmd("l", "on", true, 0, "r1")],
    fired: ["r1"],
    lastFired: { r1: 5000, other: 1 },
  });
  assert.deepEqual(last, { r1: 4000, other: 1 });
  assert.deepEqual(runRules(rules, {}, update, { now: 4999, lastFired: last }).fired, []);
  assert.deepEqual(runRules(rules, { m: { motion: true } }, update, { now: 9000, lastFired: {} }).fired, []);
});

test("runRules conditions, disabled, priority, dropped commands", () => {
  const rules = [
    { id: "off", enabled: false, priority: 9, trigger: motion, actions: on },
    { id: "night", priority: 2, trigger: motion, condition: { type: "timeWindow" as const, start: "22:00", end: "23:00" }, actions: on },
    { id: "day", trigger: motion, actions: [{ deviceId: "l", attribute: "on", value: false }] },
    { id: "updated", trigger: motion, condition: { type: "compare" as const, deviceId: "m", attribute: "motion", op: "eq" as const, value: true }, actions: [] },
  ];
  const now = at("2027-01-02T22:59:59Z");
  const r = runRules(rules, { l: { on: true } }, update, { now, lastFired: {} });
  assert.deepEqual(r, {
    states: { l: { on: true }, m: { motion: true } },
    commands: [],
    fired: ["night", "day", "updated"],
    lastFired: { night: now, day: now, updated: now },
  });
});
