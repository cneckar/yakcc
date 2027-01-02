import { test } from "node:test";
import assert from "node:assert/strict";
import {
  reserveStock, settleReservation, transitionOrder, calculateOrderTotal,
  allocateShipment, reorderSuggestions, expireReservations,
} from "../src/index.ts";

const L = (sku: string, quantity: number) => ({ sku, quantity });

test("reserveStock succeeds, merges lines, keeps other SKUs, no mutation", () => {
  const stock = { A: { onHand: 5, reserved: 1 }, B: { onHand: 2, reserved: 0 } };
  assert.deepEqual(reserveStock(stock, [L("A", 2), L("A", 2)]),
    { ok: true, stock: { A: { onHand: 5, reserved: 5 }, B: { onHand: 2, reserved: 0 } } });
  assert.deepEqual(stock, { A: { onHand: 5, reserved: 1 }, B: { onHand: 2, reserved: 0 } });
  assert.deepEqual(reserveStock(stock, []), { ok: true, stock });
});

test("reserveStock reports all shortages in first-appearance order", () => {
  const stock = { A: { onHand: 5, reserved: 1 }, C: { onHand: 9, reserved: 0 } };
  assert.deepEqual(reserveStock(stock, [L("B", 1), L("C", 1), L("A", 3), L("A", 2)]), {
    ok: false,
    shortages: [{ sku: "B", requested: 1, available: 0 }, { sku: "A", requested: 5, available: 4 }],
  });
});

test("reserveStock rejects bad quantities", () => {
  assert.throws(() => reserveStock({}, [L("A", 1), L("A", 0)]), RangeError);
  assert.throws(() => reserveStock({}, [L("A", 1.5)]), RangeError);
});

test("settleReservation", () => {
  const stock = { A: { onHand: 5, reserved: 3 }, B: { onHand: 1, reserved: 1 } };
  assert.deepEqual(settleReservation(stock, [L("A", 2)], "release"),
    { A: { onHand: 5, reserved: 1 }, B: { onHand: 1, reserved: 1 } });
  assert.deepEqual(settleReservation(stock, [L("A", 1), L("A", 2)], "ship"),
    { A: { onHand: 2, reserved: 0 }, B: { onHand: 1, reserved: 1 } });
  assert.deepEqual(stock, { A: { onHand: 5, reserved: 3 }, B: { onHand: 1, reserved: 1 } });
  assert.throws(() => settleReservation(stock, [L("A", 2), L("A", 2)], "release"), Error);
  assert.throws(() => settleReservation(stock, [L("Z", 1)], "ship"), Error);
  assert.throws(() => settleReservation(stock, [L("Z", 1), L("A", -1)], "ship"), RangeError);
});

test("transitionOrder allowed transitions", () => {
  const rows = [
    ["pending", "reserve", "reserved", "reserve"], ["reserved", "pay", "paid", null],
    ["paid", "pick", "picking", null], ["picking", "ship", "shipped", "ship"],
    ["shipped", "deliver", "delivered", null], ["delivered", "return", "returned", "restock"],
    ["pending", "cancel", "cancelled", null], ["reserved", "cancel", "cancelled", "release"],
    ["paid", "cancel", "cancelled", "release"], ["picking", "cancel", "cancelled", "release"],
  ] as const;
  assert.deepEqual(rows.map(([s, e]) => transitionOrder(s, e)),
    rows.map(([, , status, stockAction]) => ({ status, stockAction })));
});

test("transitionOrder invalid", () => {
  assert.throws(() => transitionOrder("shipped", "cancel"), Error);
  assert.throws(() => transitionOrder("pending", "pay"), Error);
  assert.throws(() => transitionOrder("lost", "cancel"), Error);
  assert.throws(() => transitionOrder("pending", "teleport"), Error);
});

test("calculateOrderTotal rounding and shipping", () => {
  assert.deepEqual(
    calculateOrderTotal([{ quantity: 3, unitPriceCents: 335 }],
      { discountBps: 1000, taxRateBps: 825, shippingCents: 500, freeShippingThresholdCents: 5000 }),
    { subtotalCents: 1005, discountCents: 101, taxCents: 75, shippingCents: 500, totalCents: 1479 });
  // discounted subtotal equals the threshold; the tax half rounds up
  assert.deepEqual(
    calculateOrderTotal([{ quantity: 1, unitPriceCents: 1000 }, { quantity: 1, unitPriceCents: 100 }],
      { discountBps: 1000, taxRateBps: 500, shippingCents: 300, freeShippingThresholdCents: 990 }),
    { subtotalCents: 1100, discountCents: 110, taxCents: 50, shippingCents: 0, totalCents: 1040 });
  // threshold is compared with the discounted subtotal, not the raw one
  assert.equal(calculateOrderTotal([{ quantity: 1, unitPriceCents: 1100 }],
    { discountBps: 1000, shippingCents: 300, freeShippingThresholdCents: 1000 }).shippingCents, 300);
  assert.deepEqual(calculateOrderTotal([], { shippingCents: 500 }),
    { subtotalCents: 0, discountCents: 0, taxCents: 0, shippingCents: 0, totalCents: 0 });
});

test("calculateOrderTotal errors", () => {
  const ok = [{ quantity: 1, unitPriceCents: 1 }];
  assert.throws(() => calculateOrderTotal([{ quantity: 0, unitPriceCents: 1 }]), RangeError);
  assert.throws(() => calculateOrderTotal([{ quantity: 1, unitPriceCents: -1 }]), RangeError);
  assert.throws(() => calculateOrderTotal(ok, { discountBps: 10001 }), RangeError);
  assert.throws(() => calculateOrderTotal(ok, { taxRateBps: 1.5 }), RangeError);
  assert.throws(() => calculateOrderTotal(ok, { shippingCents: -5 }), RangeError);
});

test("allocateShipment prefers a single warehouse", () => {
  const w = [
    { id: "b", priority: 2, available: { A: 5, B: 5 } },
    { id: "c", priority: 1, available: { A: 5 } },
    { id: "a", priority: 2, available: { A: 5, B: 5 } },
  ];
  assert.deepEqual(allocateShipment(w, [L("B", 1), L("A", 1), L("B", 1)]),
    { allocations: [{ warehouseId: "a", lines: [L("B", 2), L("A", 1)] }], unfilled: [] });
  assert.deepEqual(allocateShipment(w, []), { allocations: [], unfilled: [] });
});

test("allocateShipment splits and reports unfilled", () => {
  const w = [
    { id: "west", priority: 2, available: { A: 5, B: 1 } },
    { id: "none", priority: 0, available: {} },
    { id: "east", priority: 1, available: { A: 2 } },
  ];
  assert.deepEqual(allocateShipment(w, [L("B", 3), L("A", 8)]), {
    allocations: [
      { warehouseId: "east", lines: [L("A", 2)] },
      { warehouseId: "west", lines: [L("B", 1), L("A", 5)] },
    ],
    unfilled: [L("B", 2), L("A", 1)],
  });
  assert.throws(() => allocateShipment(w, [L("A", -2)]), RangeError);
});

test("reorderSuggestions", () => {
  const item = (sku: string, onHand: number, reserved: number, incoming: number,
    reorderPoint: number, targetLevel: number, packSize: number) =>
    ({ sku, onHand, reserved, incoming, reorderPoint, targetLevel, packSize });
  assert.deepEqual(reorderSuggestions([
    item("d", 5, 2, 0, 3, 20, 6),   // at reorder point
    item("c", 1, 0, 0, 5, 10, 1),
    item("b", 2, 0, 0, 6, 10, 4),
    item("e", 1, 0, 9, 5, 20, 1),   // incoming lifts it above
    item("f", 4, 0, 0, 5, 4, 1),    // already at target
  ]), [{ sku: "b", quantity: 8 }, { sku: "c", quantity: 9 }, { sku: "d", quantity: 18 }]);
  assert.throws(() => reorderSuggestions([item("z", 100, 0, 0, 1, 2, 0)]), RangeError);
});

test("expireReservations", () => {
  const r = (id: string, sku: string, quantity: number, expiresAt: number) => ({ id, sku, quantity, expiresAt });
  const input = [r("1", "A", 2, 100), r("2", "B", 1, 101), r("3", "A", 3, 50)];
  assert.deepEqual(expireReservations(input, 100),
    { active: [input[1]], expired: [input[0], input[2]], released: { A: 5 } });
  assert.deepEqual(expireReservations([], 0), { active: [], expired: [], released: {} });
});
