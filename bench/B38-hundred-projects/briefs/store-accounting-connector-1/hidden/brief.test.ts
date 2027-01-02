import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAmount, allocate, splitTax, buildOrderEntry, buildRefundEntry, planSync } from "../src/index.ts";

const settings = {
  utcOffsetMinutes: 0, salesAccount: "4000", salesAccountsBySkuPrefix: { "BK-": "4100" },
  shippingAccount: "4200", taxAccount: "2200", clearingAccounts: { stripe: "1100", paypal: "1110" },
};
const line = (sku: string, quantity: number, unitPrice: number, taxRateBps = 0) => ({ sku, quantity, unitPrice, taxRateBps });
const order = (over = {}) => ({
  number: "1001", createdAt: "2026-03-31T23:30:00-02:00", currency: "USD", pricesIncludeTax: false, gateway: "stripe",
  lines: [line("BK-1", 2, 1000, 1000), line("TOY-9", 1, 500)],
  discount: 250, shipping: { amount: 300, taxRateBps: 1000 }, ...over,
});
const dr = (account: string, n: number) => ({ account, debit: n, credit: 0 });
const cr = (account: string, n: number) => ({ account, debit: 0, credit: n });
const refund = (amount: number, id = "r1", createdAt = "2026-04-05T12:00:00Z") => ({ id, createdAt, amount });

test("parseAmount converts", () => {
  assert.equal(parseAmount("19.99", 2), 1999);
  assert.equal(parseAmount("-5.5", 2), -550);
  assert.equal(parseAmount("1200.00", 0), 1200);
  assert.equal(parseAmount("1.005", 3), 1005);
  assert.equal(parseAmount("-0.00", 2), 0);
});

test("parseAmount rejects", () => {
  for (const bad of ["1.005", "1,000", " 1", "+1", "1.", ".5", "1e3", ""]) {
    assert.throws(() => parseAmount(bad, 2), RangeError, bad);
  }
});

test("allocate shares", () => {
  assert.deepEqual(allocate(100, [1, 1, 1]), [34, 33, 33]);
  assert.deepEqual(allocate(-100, [1, 2]), [-33, -67]);
  assert.deepEqual(allocate(5, [0, 1, 1]), [0, 3, 2]);
  assert.deepEqual(allocate(-1, [1, 1]), [-1, 0]);
});

test("allocate errors", () => {
  assert.throws(() => allocate(1.5, [1]), RangeError);
  assert.throws(() => allocate(1, []), RangeError);
  assert.throws(() => allocate(1, [2, -1]), RangeError);
  assert.throws(() => allocate(1, [0.5]), RangeError);
  assert.throws(() => allocate(0, [0, 0]), RangeError);
});

test("splitTax", () => {
  assert.deepEqual(splitTax(1000, 825, "exclusive"), { net: 1000, tax: 83, gross: 1083 });
  assert.deepEqual(splitTax(1200, 2000, "inclusive"), { net: 1000, tax: 200, gross: 1200 });
  assert.deepEqual(splitTax(-1000, 825, "exclusive"), { net: -1000, tax: -83, gross: -1083 });
  assert.deepEqual(splitTax(3, 10000, "inclusive"), { net: 1, tax: 2, gross: 3 });
  assert.throws(() => splitTax(1.5, 100, "exclusive"), RangeError);
  assert.throws(() => splitTax(100, -1, "inclusive"), RangeError);
});

test("order entry, exclusive with discount and shipping", () => {
  assert.deepEqual(buildOrderEntry(order(), settings), {
    reference: "ORDER-1001", date: "2026-04-01", currency: "USD",
    lines: [dr("1100", 2760), cr("2200", 210), cr("4000", 450), cr("4100", 1800), cr("4200", 300)],
  });
});

test("order entry, inclusive and books date", () => {
  const o = order({ number: "1002", createdAt: "2026-01-01T00:30:00Z", currency: "EUR", pricesIncludeTax: true,
    gateway: "paypal", lines: [line("MUG", 3, 400, 2000)], discount: 0, shipping: null });
  assert.deepEqual(buildOrderEntry(o, { ...settings, utcOffsetMinutes: -60 }), {
    reference: "ORDER-1002", date: "2025-12-31", currency: "EUR",
    lines: [dr("1110", 1200), cr("2200", 200), cr("4000", 1000)],
  });
});

test("order entry: per-line tax, longest prefix, merged accounts, string ordering", () => {
  const s = { ...settings, salesAccountsBySkuPrefix: { "BK-": "4100", "BK-R-": "900" }, shippingAccount: "4100" };
  const o = order({ lines: [line("BK-R-1", 1, 5, 1000), line("BK-2", 1, 5, 1000), line("bk-3", 1, 5, 1000)],
    discount: 0, shipping: { amount: 10, taxRateBps: 0 } });
  assert.deepEqual(buildOrderEntry(o, s).lines,
    [dr("1100", 28), cr("2200", 3), cr("4000", 5), cr("4100", 15), cr("900", 5)]);
});

test("order entry: free orders", () => {
  assert.deepEqual(buildOrderEntry(order({ discount: 2500, shipping: null }), settings).lines, []);
  assert.deepEqual(buildOrderEntry(order({ lines: [line("A", 1, 0)], discount: 0, shipping: null }), settings).lines, []);
});

test("order entry errors", () => {
  assert.throws(() => buildOrderEntry(order({ discount: -1 }), settings), RangeError);
  assert.throws(() => buildOrderEntry(order({ discount: 2501 }), settings), RangeError);
  assert.throws(() => buildOrderEntry(order({ gateway: "klarna" }), settings), /klarna/);
});

test("refunds, partial then the rest", () => {
  const sale = buildOrderEntry(order(), settings);
  const first = buildRefundEntry(sale, refund(1000), [], 0);
  assert.deepEqual(first, {
    reference: "REFUND-r1", date: "2026-04-05", currency: "USD",
    lines: [dr("2200", 76), dr("4000", 163), dr("4100", 652), dr("4200", 109), cr("1100", 1000)],
  });
  const second = buildRefundEntry(sale, refund(1760, "r2", "2026-04-06T23:00:00Z"), [first], 120);
  assert.deepEqual(second, {
    reference: "REFUND-r2", date: "2026-04-07", currency: "USD",
    lines: [dr("2200", 134), dr("4000", 287), dr("4100", 1148), dr("4200", 191), cr("1100", 1760)],
  });
  assert.throws(() => buildRefundEntry(sale, refund(1761), [first], 0), RangeError);
});

test("refund omits zero shares and validates amount", () => {
  const sale = { reference: "ORDER-1", date: "2026-01-01", currency: "USD",
    lines: [dr("1100", 100), cr("2200", 1), cr("4000", 99)] };
  assert.deepEqual(buildRefundEntry(sale, refund(1), [], 0).lines, [dr("4000", 1), cr("1100", 1)]);
  assert.throws(() => buildRefundEntry(sale, refund(0), [], 0), RangeError);
  assert.throws(() => buildRefundEntry(sale, refund(1.5), [], 0), RangeError);
  assert.throws(() => buildRefundEntry(sale, refund(101), [], 0), RangeError);
});

const ev = (key: string, updatedAt: string, status: "pending" | "paid" | "cancelled") => ({ key, updatedAt, status });
const rec = (updatedAt: string, voided = false) => ({ updatedAt, voided });

test("planSync rules", () => {
  const events = [
    ev("a", "2026-05-01T10:00:00Z", "paid"), ev("b", "2026-05-01T10:00:00Z", "cancelled"),
    ev("c", "2026-05-01T12:00:00+02:00", "paid"), ev("d", "2026-05-02T00:00:00Z", "paid"),
    ev("e", "2026-05-02T00:00:00Z", "pending"), ev("f", "2026-05-02T00:00:00Z", "cancelled"),
    ev("g", "2026-05-02T00:00:00Z", "paid"),
  ];
  const synced = { b: rec("2026-04-01T00:00:00Z"), c: rec("2026-05-01T10:00:00Z"),
    d: rec("2026-05-01T00:00:00Z"), g: rec("2026-05-01T00:00:00Z", true) };
  assert.deepEqual(planSync(events, synced), { create: ["a"], update: ["d"], void: ["b"], skip: ["c", "e", "f", "g"] });
});

test("planSync duplicates", () => {
  const events = [
    ev("x", "2026-05-01T09:00:00Z", "pending"), ev("y", "2026-05-01T10:00:00Z", "paid"),
    ev("x", "2026-05-01T10:00:00Z", "paid"), ev("y", "2026-05-01T11:00:00+02:00", "pending"),
    ev("z", "2026-05-01T10:00:00Z", "paid"), ev("z", "2026-05-01T10:00:00Z", "pending"),
  ];
  assert.deepEqual(planSync(events, {}), { create: ["x", "y"], update: [], void: [], skip: ["z"] });
});
