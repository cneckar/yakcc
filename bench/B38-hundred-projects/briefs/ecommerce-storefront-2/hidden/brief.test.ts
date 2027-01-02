import { test } from "node:test";
import assert from "node:assert/strict";
import { optionStates, mergeCarts, revalidateCart, validateAddress, checkCard, allocateDiscount, applyOrderEvent } from "../src/index.ts";

const V = [
  { id: "a", options: { size: "S", color: "red" }, stock: 2 },
  { id: "b", options: { size: "M", color: "red" }, stock: 0 },
  { id: "c", options: { size: "M", color: "blue" }, stock: 1 },
];
const base = { name: "Bo", line1: "1 High St", city: "Town" };
const now = { year: 2027, month: 3 };
const order = (status: any, paidCents = 500, refundedCents = 0) => ({ status, totalCents: 500, paidCents, refundedCents });
const bad = { name: "InvalidTransitionError" };

test("optionStates", () => {
  assert.deepEqual(optionStates(V, { size: "M", color: "red" }), {
    variantId: "b",
    options: {
      size: [{ value: "S", status: "available" }, { value: "M", status: "soldOut" }],
      color: [{ value: "red", status: "soldOut" }, { value: "blue", status: "available" }],
    },
  });
  const p = optionStates(V, { color: "blue" });
  assert.deepEqual([p.variantId, ...p.options.size.map((x: any) => x.status)], [null, "unavailable", "available"]);
  assert.deepEqual(optionStates(V, { color: "green" }).options.size.map((x: any) => x.status), ["unavailable", "unavailable"]);
  assert.throws(() => optionStates(V, { fit: "slim" }), RangeError);
  assert.deepEqual(optionStates([], {}), { variantId: null, options: {} });
});

test("mergeCarts", () => {
  const saved = [{ sku: "A", quantity: 2 }];
  const guest = [{ sku: "C", quantity: 1 }, { sku: "B", quantity: 1 }, { sku: "A", quantity: 3 }, { sku: "B", quantity: 1 }];
  assert.deepEqual(mergeCarts(saved, guest, { A: 4, B: 9 }), {
    lines: [{ sku: "A", quantity: 4 }, { sku: "B", quantity: 2 }],
    adjustments: [{ sku: "A", requested: 5, granted: 4 }, { sku: "C", requested: 1, granted: 0 }],
  });
  assert.throws(() => mergeCarts([{ sku: "A", quantity: 0 }], [], { A: 1 }), RangeError);
});

test("revalidateCart", () => {
  const line = (sku: string, quantity = 1) => ({ sku, quantity, unitPriceCents: 100 });
  const cat = {
    A: { priceCents: 80, stock: 3, active: true },
    B: { priceCents: 90, stock: 0, active: false },
    C: { priceCents: 90, stock: 0, active: true },
  };
  assert.deepEqual(revalidateCart([line("A", 5), line("B"), line("C"), line("D")], cat), {
    lines: [{ sku: "A", quantity: 3, unitPriceCents: 80 }],
    issues: [
      { sku: "A", type: "quantityReduced", from: 5, to: 3 },
      { sku: "A", type: "priceChanged", from: 100, to: 80 },
      { sku: "B", type: "removed" }, { sku: "C", type: "outOfStock" }, { sku: "D", type: "removed" },
    ],
    canCheckout: false,
  });
  assert.equal(revalidateCart([], cat).canCheckout, false);
  assert.equal(revalidateCart([{ sku: "A", quantity: 3, unitPriceCents: 80 }], cat).canCheckout, true);
});

test("validateAddress", () => {
  assert.deepEqual(validateAddress({ ...base, name: "  Bo \t  Li ", line2: "  ", region: "on", postalCode: "k1a0b1", country: "ca" }), {
    ok: true, address: { name: "Bo Li", line1: "1 High St", city: "Town", region: "ON", postalCode: "K1A 0B1", country: "CA" },
  });
  assert.deepEqual(validateAddress({ ...base, region: "West Yorks", postalCode: "ls1  4ap", country: "GB" }), {
    ok: true, address: { ...base, region: "West Yorks", postalCode: "LS1 4AP", country: "GB" },
  });
  assert.deepEqual(validateAddress({ ...base, region: "TX", postalCode: "78701", country: "US" }), {
    ok: true, address: { ...base, region: "TX", postalCode: "78701", country: "US" },
  });
  assert.deepEqual(validateAddress({ ...base, region: "Tex", postalCode: "7870", country: "US" }), {
    ok: false, errors: { region: "invalid", postalCode: "invalid" },
  });
  assert.deepEqual(validateAddress({ ...base, postalCode: "zzz", country: "FR" }), { ok: false, errors: { country: "invalid" } });
  assert.deepEqual(validateAddress({}), {
    ok: false, errors: { name: "required", line1: "required", city: "required", postalCode: "required", country: "required" },
  });
});

test("checkCard", () => {
  assert.deepEqual(checkCard("4242-4242 4242 4242", 3, 27, now), { brand: "visa", valid: true, errors: [] });
  assert.deepEqual(checkCard("4242424242424241", 2, 2027, now), { brand: "visa", valid: false, errors: ["number", "expired"] });
  assert.deepEqual(checkCard("5555555555554444", 13, 2030, now), { brand: "mastercard", valid: false, errors: ["expiryInvalid"] });
  assert.deepEqual(checkCard("2223003122003222", 1, 2028, now), { brand: "mastercard", valid: true, errors: [] });
  assert.deepEqual(checkCard("42424242424242a", 4, 2027, now), { brand: "unknown", valid: false, errors: ["number"] });
  // passes the digit test, but 14 is not a visa length
  assert.deepEqual(checkCard("40000000000002", 4, 2027, now), { brand: "visa", valid: false, errors: ["number"] });
});

test("allocateDiscount", () => {
  assert.deepEqual(allocateDiscount([1000, 1000, 1000], 100), [34, 33, 33]);
  assert.deepEqual(allocateDiscount([100, 200], 100), [33, 67]);
  assert.deepEqual(allocateDiscount([100, 200], 1000), [100, 200]);
  assert.deepEqual(allocateDiscount([0, 0], 50), [0, 0]);
  assert.throws(() => allocateDiscount([100], -1), RangeError);
  assert.throws(() => allocateDiscount([10.5], 1), RangeError);
});

test("applyOrderEvent", () => {
  const p = order("pending", 0);
  assert.deepEqual(applyOrderEvent(p, { type: "pay", amountCents: 200 }), order("pending", 200));
  assert.deepEqual(p, order("pending", 0));
  assert.deepEqual(applyOrderEvent(order("pending", 200), { type: "pay", amountCents: 300 }), order("paid"));
  assert.deepEqual(applyOrderEvent(order("paid"), { type: "ship" }), order("shipped"));
  assert.deepEqual(applyOrderEvent(order("shipped"), { type: "deliver" }), order("delivered"));
  assert.deepEqual(applyOrderEvent(order("pending", 200), { type: "cancel" }), order("cancelled", 200, 200));
  assert.deepEqual(applyOrderEvent(order("delivered", 500, 100), { type: "refund", amountCents: 400 }), order("refunded", 500, 500));
  assert.deepEqual(applyOrderEvent(order("shipped"), { type: "refund", amountCents: 100 }), order("shipped", 500, 100));
  assert.throws(() => applyOrderEvent(order("shipped"), { type: "cancel" }), bad);
  assert.throws(() => applyOrderEvent(order("refunded", 500, 500), { type: "refund", amountCents: -1 }), bad);
  assert.throws(() => applyOrderEvent(order("pending", 200), { type: "pay", amountCents: 301 }), RangeError);
  assert.throws(() => applyOrderEvent(order("paid", 500, 100), { type: "refund", amountCents: 401 }), RangeError);
});
