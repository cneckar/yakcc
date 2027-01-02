import { test } from "node:test";
import assert from "node:assert/strict";
import { pickLots, releaseExpired, fillBackorders, orderStatus, reorderPlan, reconcileCount } from "../src/index.ts";

const lot = (lotId: string, quantity: number, expiresOn: string | null = null, receivedOn = "2026-01-01") =>
  ({ lotId, quantity, expiresOn, receivedOn });
const bo = (orderId: string, sku: string, quantity: number, priority = 0, placedAt = 0) =>
  ({ orderId, sku, quantity, priority, placedAt });
const line = (ordered: number, shipped = 0, cancelled = 0, returned = 0) => ({ ordered, shipped, cancelled, returned });
const item = (sku: string, onHand: number, reserved: number, incoming: number, reorderPoint: number, targetLevel: number, packSize: number) =>
  ({ sku, onHand, reserved, incoming, reorderPoint, targetLevel, packSize });
const scan = (sku: string, quantity: number) => ({ sku, quantity });

test("pickLots: expiry order, today excluded, shortfall", () => {
  const lots = [lot("A", 5), lot("B", 3, "2026-06-01"), lot("C", 4, "2026-03-01")];
  const before = structuredClone(lots);
  assert.deepEqual(pickLots(lots, 5, "2026-02-15"), { picks: [{ lotId: "C", quantity: 4 }, { lotId: "B", quantity: 1 }], shortfall: 0 });
  assert.deepEqual(pickLots(lots, 10, "2026-03-01"), { picks: [{ lotId: "B", quantity: 3 }, { lotId: "A", quantity: 5 }], shortfall: 2 });
  assert.deepEqual(lots, before);
});

test("pickLots: tie breaks and empty lots", () => {
  const lots = [lot("a", 1), lot("B", 1), lot("z", 1, null, "2025-12-01"), lot("0", 0)];
  assert.deepEqual(pickLots(lots, 3, "2026-02-01").picks.map((p) => p.lotId), ["z", "B", "a"]);
});

test("pickLots: errors", () => {
  assert.throws(() => pickLots([lot("A", 1)], 0, "2026-01-01"), RangeError);
  assert.throws(() => pickLots([lot("A", 1)], 1.5, "2026-01-01"), RangeError);
  assert.throws(() => pickLots([lot("A", 5), lot("B", -1, "2000-01-01")], 1, "2026-01-01"), RangeError);
  assert.throws(() => pickLots([lot("A", 5), lot("A", 0)], 1, "2026-01-01"), RangeError);
});

test("releaseExpired", () => {
  const r = (id: string, sku: string, quantity: number, status: "held" | "confirmed", expiresAt: number) =>
    ({ id, sku, quantity, status, expiresAt });
  const input = [r("r1", "X", 2, "held", 100), r("r2", "X", 1, "confirmed", 50), r("r3", "X", 3, "held", 90), r("r4", "Y", 2, "held", 101)];
  const before = structuredClone(input);
  assert.deepEqual(releaseExpired(input, 100), { active: [before[1], before[3]], expiredIds: ["r1", "r3"], released: { X: 5 } });
  assert.deepEqual(input, before);
  assert.deepEqual(releaseExpired([], 100), { active: [], expiredIds: [], released: {} });
});

test("fillBackorders: priority, partial fill, leftover", () => {
  const input = [bo("o1", "X", 4, 1, 10), bo("o2", "X", 3, 2, 20)];
  const incoming = { X: 5, Z: 2 };
  const before = structuredClone({ input, incoming });
  assert.deepEqual(fillBackorders(input, incoming), {
    fills: [{ orderId: "o2", sku: "X", quantity: 3 }, { orderId: "o1", sku: "X", quantity: 2 }],
    remaining: [bo("o1", "X", 2, 1, 10)],
    leftover: { X: 0, Z: 2 },
  });
  assert.deepEqual({ input, incoming }, before);
});

test("fillBackorders: tie breaks and missing sku", () => {
  const res = fillBackorders([bo("b", "Y", 1, 0, 5), bo("a", "Y", 1, 0, 5), bo("a", "X", 1, 0, 5), bo("c", "Y", 1, 0, 1)], {});
  assert.deepEqual(res, {
    fills: [],
    remaining: [bo("c", "Y", 1, 0, 1), bo("a", "X", 1, 0, 5), bo("a", "Y", 1, 0, 5), bo("b", "Y", 1, 0, 5)],
    leftover: {},
  });
});

test("fillBackorders: errors", () => {
  assert.throws(() => fillBackorders([bo("o", "X", 0)], { X: 1 }), RangeError);
  assert.throws(() => fillBackorders([], { X: -1 }), RangeError);
});

test("orderStatus: rules", () => {
  assert.equal(orderStatus([line(2, 0, 2), line(1, 0, 1)]), "cancelled");
  assert.equal(orderStatus([line(3, 2, 1, 2)]), "returned");
  assert.equal(orderStatus([line(3, 2, 1, 1)]), "fulfilled");
  assert.equal(orderStatus([line(2, 1, 0, 1), line(1)]), "partially_shipped");
  assert.equal(orderStatus([line(2, 0, 1)]), "open");
});

test("orderStatus: errors", () => {
  assert.throws(() => orderStatus([]), RangeError);
  assert.throws(() => orderStatus([line(0)]), RangeError);
  assert.throws(() => orderStatus([line(2, 2, 1)]), RangeError);
  assert.throws(() => orderStatus([line(2, 1, 0, 2), line(5, 5)]), RangeError);
});

test("reorderPlan: quantities and urgency", () => {
  assert.deepEqual(
    reorderPlan([item("A", 10, 4, 0, 6, 20, 6), item("B", 2, 5, 0, 5, 10, 1), item("C", 50, 0, 0, 5, 10, 1)]),
    [{ sku: "B", projected: -3, orderQuantity: 13 }, { sku: "A", projected: 6, orderQuantity: 18 }],
  );
  assert.deepEqual(reorderPlan([item("D", 5, 0, 0, 5, 5, 10)]), []);
  assert.deepEqual(
    reorderPlan([item("b", 1, 0, 0, 2, 5, 4), item("a", 0, 0, 3, 4, 7, 4)]),
    [{ sku: "a", projected: 3, orderQuantity: 4 }, { sku: "b", projected: 1, orderQuantity: 4 }],
  );
});

test("reorderPlan: errors", () => {
  assert.throws(() => reorderPlan([item("A", 100, 0, 0, 1, 2, 0)]), RangeError);
  assert.throws(() => reorderPlan([item("A", 100, 0, 0, 5, 4, 1)]), RangeError);
});

test("reconcileCount: actions and net variance", () => {
  assert.deepEqual(reconcileCount({ B: 4, A: 10 }, [scan("C", 5), scan("A", 6), scan("A", 3)], 1), {
    lines: [
      { sku: "A", expected: 10, counted: 9, variance: -1, action: "adjust" },
      { sku: "B", expected: 4, counted: null, variance: null, action: "uncounted" },
      { sku: "C", expected: 0, counted: 5, variance: 5, action: "recount" },
    ],
    netVariance: 4,
  });
});

test("reconcileCount: corrections and zero counts", () => {
  assert.deepEqual(reconcileCount({ D: 2, E: 3 }, [scan("D", -1), scan("D", 3), scan("E", 0)], 0), {
    lines: [
      { sku: "D", expected: 2, counted: 2, variance: 0, action: "match" },
      { sku: "E", expected: 3, counted: 0, variance: -3, action: "recount" },
    ],
    netVariance: -3,
  });
});

test("reconcileCount: errors", () => {
  assert.throws(() => reconcileCount({}, [], -1), RangeError);
  assert.throws(() => reconcileCount({ A: 1 }, [scan("A", 1), scan("A", -2)], 0), RangeError);
});
