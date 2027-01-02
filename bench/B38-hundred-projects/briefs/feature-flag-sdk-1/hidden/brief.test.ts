import { test } from "node:test";
import assert from "node:assert/strict";
import { bucketOf, matchesCondition, pickVariation, evaluateFlag, cacheStatus, applyUpdates } from "../src/index.ts";

test("bucketOf", () => {
  const got = [bucketOf("new-ui", "user-1"), bucketOf("search", "user-1"), bucketOf("new-ui", "zoë")];
  assert.deepEqual(got, [7765, 2592, 6853]);
});

test("matchesCondition", () => {
  const ctx = { key: "user-1", attributes: { plan: "pro", age: 30, app: "2.10", email: "a@acme.com" } };
  const m = (attribute: string, operator: any, values: any[], negate?: boolean) =>
    matchesCondition({ attribute, operator, values, negate }, ctx);
  assert.equal(m("plan", "equals", ["free", "pro"]), true);
  assert.equal(m("age", "equals", ["30"]), false);
  assert.equal(m("key", "equals", ["user-1"]), true);
  assert.equal(m("email", "endsWith", ["@acme.com"]), true);
  assert.equal(m("email", "startsWith", ["A@"]), false);
  assert.equal(m("email", "contains", ["acme"]), true);
  assert.equal(m("age", "contains", ["3"], true), true);
  assert.equal(m("age", "lessThan", [30]), false);
  assert.equal(m("age", "greaterThan", ["x", 18]), true);
  assert.equal(m("app", "versionAtLeast", ["2.9.5"]), true);
  assert.equal(m("app", "versionAtLeast", ["2.10.0"]), true);
  assert.equal(m("app", "versionAtLeast", ["v1"]), false);
  assert.equal(m("country", "equals", ["CZ"], true), false);
  assert.equal(m("plan", "equals", [], true), true);
});

const half = [{ variation: "on", weight: 5000 }, { variation: "off", weight: 5000 }];

test("pickVariation", () => {
  assert.equal(pickVariation(half, 4999), "on");
  assert.equal(pickVariation(half, 5000), "off");
  assert.equal(pickVariation([{ variation: "a", weight: 0 }, { variation: "b", weight: 10000 }], 0), "b");
  assert.throws(() => pickVariation([{ variation: "a", weight: 9999 }], 0), RangeError);
  assert.throws(() => pickVariation([{ variation: "a", weight: -1 }, { variation: "b", weight: 10001 }], 0), RangeError);
  assert.throws(() => pickVariation([{ variation: "a", weight: 0.5 }, { variation: "b", weight: 9999.5 }], 0), RangeError);
  assert.throws(() => pickVariation(half, 10000), RangeError);
});

test("evaluateFlag", () => {
  const flag = {
    key: "new-ui", enabled: true, variations: { on: true, off: false }, offVariation: "off",
    rules: [
      { id: "staff", conditions: [{ attribute: "staff", operator: "equals" as const, values: [true] }], serve: { variation: "on" } },
      { id: "pro-cz", conditions: [
        { attribute: "plan", operator: "equals" as const, values: ["pro"] },
        { attribute: "country", operator: "equals" as const, values: ["CZ"] },
      ], serve: { rollout: half } },
    ],
    fallthrough: { rollout: half },
  };
  assert.deepEqual(evaluateFlag(flag, { key: "user-3" }), { value: true, variation: "on", reason: "fallthrough" });
  assert.deepEqual(evaluateFlag(flag, { key: "user-1", attributes: { plan: "pro" } }), { value: false, variation: "off", reason: "fallthrough" });
  assert.deepEqual(evaluateFlag(flag, { key: "user-1", attributes: { staff: true, plan: "pro", country: "CZ" } }),
    { value: true, variation: "on", reason: "rule", ruleId: "staff" });
  assert.deepEqual(evaluateFlag(flag, { key: "user-2", attributes: { plan: "pro", country: "CZ" } }),
    { value: true, variation: "on", reason: "rule", ruleId: "pro-cz" });
  assert.deepEqual(evaluateFlag({ ...flag, enabled: false }, { key: "user-3", attributes: { staff: true } }),
    { value: false, variation: "off", reason: "off" });
  assert.equal(evaluateFlag({ ...flag, rules: [{ id: "all", conditions: [], serve: { variation: "on" } }] }, { key: "x" }).ruleId, "all");
  assert.throws(() => evaluateFlag({ ...flag, enabled: false, offVariation: "nope" }, { key: "x" }), Error);
});

test("cacheStatus", () => {
  const got = [1999, 2000, 2500].map((now) => cacheStatus(1000, now, 1000, 500));
  assert.deepEqual(got, ["fresh", "stale", "expired"]);
  assert.equal(cacheStatus(null, 0, 1000, 500), "expired");
  assert.equal(cacheStatus(5000, 1000, 1000, 0), "fresh");
  assert.throws(() => cacheStatus(0, 0, -1, 0), RangeError);
  assert.throws(() => cacheStatus(null, 0, 0, -1), RangeError);
});

test("applyUpdates", () => {
  const store = { a: { version: 2, flag: "A2" }, b: { version: 1, flag: "B1" } };
  const r = applyUpdates(store, [
    { key: "c", version: 1, flag: "C1" },
    { key: "a", version: 2, flag: "same" },
    { key: "b", version: 3, flag: null },
    { key: "b", version: 2, flag: "late" },
    { key: "d", version: 5, flag: null },
  ]);
  assert.deepEqual(r.store, {
    a: { version: 2, flag: "A2" }, b: { version: 3, flag: null },
    c: { version: 1, flag: "C1" }, d: { version: 5, flag: null },
  });
  assert.deepEqual(r.changed, ["b", "c"]);
  assert.deepEqual(store, { a: { version: 2, flag: "A2" }, b: { version: 1, flag: "B1" } });
  assert.deepEqual(applyUpdates({}, [{ key: "x", version: 1, flag: 1 }, { key: "x", version: 2, flag: null }]).changed, []);
});
