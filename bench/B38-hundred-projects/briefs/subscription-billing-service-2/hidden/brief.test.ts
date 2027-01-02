import { test } from "node:test";
import assert from "node:assert/strict";
import { priceUsage, applyDiscounts, applyCredit, dunningStatus, applyWebhookEvents, nextInvoiceNumber } from "../src/index.ts";

const T = [{ upTo: 10, unitAmount: 100, flatAmount: 0 }, { upTo: null, unitAmount: 50, flatAmount: 200 }];

test("tiered pricing", () => {
  assert.deepEqual(priceUsage(15, T, "graduated"), { total: 1450, breakdown: [{ tier: 0, quantity: 10, amount: 1000 }, { tier: 1, quantity: 5, amount: 450 }] });
  assert.deepEqual(priceUsage(15, T, "volume"), { total: 950, breakdown: [{ tier: 1, quantity: 15, amount: 950 }] });
  assert.deepEqual(priceUsage(10, T, "volume"), { total: 1000, breakdown: [{ tier: 0, quantity: 10, amount: 1000 }] });
  assert.deepEqual(priceUsage(0, [{ upTo: null, unitAmount: 5, flatAmount: 99 }], "volume"), { total: 0, breakdown: [] });
});

test("tiered pricing errors", () => {
  assert.throws(() => priceUsage(1.5, T, "volume"), RangeError);
  assert.throws(() => priceUsage(0, [], "graduated"), RangeError);
  assert.throws(() => priceUsage(1, [T[0]], "graduated"), RangeError);
  assert.throws(() => priceUsage(1, [T[0], T[0], T[1]], "graduated"), RangeError);
});

test("discounts", () => {
  assert.deepEqual(applyDiscounts([1000, 1000, 1000], [{ type: "fixed", amount: 100 }]), { lines: [966, 967, 967], couponAmounts: [100], total: 2900 });
  assert.deepEqual(applyDiscounts([999], [{ type: "percent", percent: 50 }, { type: "fixed", amount: 1000 }]), { lines: [0], couponAmounts: [500, 499], total: 0 });
  // shares 2.5 and 7.5: tie goes to the earlier line
  assert.deepEqual(applyDiscounts([25, 75], [{ type: "fixed", amount: 10 }]).lines, [22, 68]);
  // larger fraction wins over position
  assert.deepEqual(applyDiscounts([100, 200], [{ type: "fixed", amount: 10 }]).lines, [97, 193]);
  assert.deepEqual(applyDiscounts([0, 0], [{ type: "percent", percent: 10 }]), { lines: [0, 0], couponAmounts: [0], total: 0 });
  assert.throws(() => applyDiscounts([100], [{ type: "percent", percent: 101 }]), RangeError);
  assert.throws(() => applyDiscounts([100], [{ type: "fixed", amount: 0 }]), RangeError);
  assert.throws(() => applyDiscounts([-1], []), RangeError);
});

test("credit", () => {
  const G = [{ id: "a", remaining: 500, expiresAt: null, createdAt: 1 }, { id: "b", remaining: 300, expiresAt: 100, createdAt: 2 }];
  const copy = structuredClone(G);
  assert.deepEqual(applyCredit(400, G, 50), { amountDue: 0, applied: [{ id: "b", amount: 300 }, { id: "a", amount: 100 }], grants: [{ ...copy[0], remaining: 400 }, { ...copy[1], remaining: 0 }] });
  assert.deepEqual(G, copy);
  assert.deepEqual(applyCredit(700, G, 100), { amountDue: 200, applied: [{ id: "a", amount: 500 }], grants: [{ ...copy[0], remaining: 0 }, copy[1]] });
  const ties = [
    { id: "z", remaining: 1, expiresAt: 9, createdAt: 2 },
    { id: "y", remaining: 1, expiresAt: 9, createdAt: 1 },
    { id: "x", remaining: 1, expiresAt: 9, createdAt: 2 },
  ];
  assert.deepEqual(applyCredit(3, ties, 0).applied.map((a) => a.id), ["y", "x", "z"]);
  assert.throws(() => applyCredit(-1, [], 0), RangeError);
});

test("dunning", () => {
  assert.deepEqual(dunningStatus(1000, [1, 3], 2, [], 1000), { status: "retrying", attemptsUsed: 0, nextRetryAt: 87400, accessAllowed: true });
  assert.deepEqual(dunningStatus(1000, [1, 3], 2, [{ at: 87400, succeeded: false }, { at: 260200, succeeded: false }], 300000), { status: "exhausted", attemptsUsed: 2, nextRetryAt: null, accessAllowed: false });
  // grace boundary, overdue retry, future attempt ignored
  assert.deepEqual(dunningStatus(0, [1, 3], 2, [{ at: 999999, succeeded: true }], 172800), { status: "retrying", attemptsUsed: 0, nextRetryAt: 86400, accessAllowed: false });
  assert.deepEqual(dunningStatus(0, [1], 0, [{ at: 86400, succeeded: true }], 86400), { status: "recovered", attemptsUsed: 1, nextRetryAt: null, accessAllowed: true });
  assert.equal(dunningStatus(0, [], 5, [], 0).status, "exhausted");
  assert.throws(() => dunningStatus(0, [3, 3], 1, [], 0), RangeError);
  assert.throws(() => dunningStatus(0, [1], -1, [], 0), RangeError);
});

test("webhooks", () => {
  const R = { status: "active" as const, updatedAt: 10, seenEventIds: [] as string[] };
  const e = (id: string, type: string, createdAt: number) => ({ id, type, createdAt });
  assert.deepEqual(applyWebhookEvents(R, [e("e1", "payment.failed", 20), e("e1", "payment.failed", 20)]), {
    record: { status: "past_due", updatedAt: 20, seenEventIds: ["e1"] },
    outcomes: [{ id: "e1", outcome: "applied" }, { id: "e1", outcome: "duplicate" }],
  });
  assert.deepEqual(R.seenEventIds, []);
  assert.deepEqual(applyWebhookEvents(R, [e("e2", "payment.failed", 5)]).record, { status: "active", updatedAt: 10, seenEventIds: ["e2"] });
  const r = applyWebhookEvents(R, [e("u", "x.y", 50), e("c", "subscription.canceled", 10), e("p", "payment.succeeded", 60)]);
  assert.deepEqual(r.outcomes.map((o) => o.outcome), ["unknown", "applied", "terminal"]);
  assert.deepEqual(r.record, { status: "canceled", updatedAt: 10, seenEventIds: ["u", "c", "p"] });
});

test("invoice numbers", () => {
  assert.equal(nextInvoiceNumber("INV-2026-9999", "INV", 2026), "INV-2026-10000");
  assert.equal(nextInvoiceNumber("INV-2026-0042", "INV", 2027), "INV-2027-0001");
  assert.equal(nextInvoiceNumber(null, "AB", 2026), "AB-2026-0001");
  assert.throws(() => nextInvoiceNumber("INV-2027-0001", "INV", 2026), RangeError);
  assert.throws(() => nextInvoiceNumber("INV-2026-001", "INV", 2026), RangeError);
  assert.throws(() => nextInvoiceNumber("ABC-2026-0001", "INV", 2026), RangeError);
});
