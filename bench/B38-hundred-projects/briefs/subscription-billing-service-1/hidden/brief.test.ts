import { test } from "node:test";
import assert from "node:assert/strict";
import { applyEvent, billingPeriod, buildInvoice, dunningStep, prorate, verifyWebhook } from "../src/index.ts";

test("billingPeriod", () => {
  assert.deepEqual(billingPeriod("2027-01-31", "month", 0), { start: "2027-01-31", end: "2027-02-28" });
  assert.deepEqual(billingPeriod("2027-01-31", "month", 1), { start: "2027-02-28", end: "2027-03-31" });
  assert.deepEqual(billingPeriod("2028-02-29", "year", 4), { start: "2032-02-29", end: "2033-02-28" });
  assert.throws(() => billingPeriod("2027-02-30", "month", 0), RangeError);
  assert.throws(() => billingPeriod("2027-01-01", "month", -1), RangeError);
});

test("prorate", () => {
  const base = { periodStart: "2027-01-01", periodEnd: "2027-01-31", oldAmount: 1000, newAmount: 3000, changeDate: "2027-01-16" };
  assert.deepEqual(prorate(base), { credit: 500, charge: 1500, net: 1000 });
  assert.deepEqual(prorate({ oldAmount: 1999, newAmount: 999, periodStart: "2027-03-01", periodEnd: "2027-04-01", changeDate: "2027-03-11" }),
    { credit: 1354, charge: 677, net: -677 });
  assert.deepEqual(prorate({ oldAmount: 5, newAmount: 7, periodStart: "2027-01-01", periodEnd: "2027-01-03", changeDate: "2027-01-02" }),
    { credit: 3, charge: 4, net: 1 });
  assert.deepEqual(prorate({ ...base, changeDate: "2027-01-31" }), { credit: 0, charge: 0, net: 0 });
  assert.throws(() => prorate({ ...base, changeDate: "2027-02-01" }), RangeError);
  assert.throws(() => prorate({ ...base, oldAmount: -1 }), RangeError);
});

const line = (quantity: number, unitAmount: number) => ({ description: "x", quantity, unitAmount });
const invoice = (subtotal: number, discount: number, tax: number, total: number, creditApplied: number, amountDue: number, remainingCredit: number) =>
  ({ subtotal, discount, tax, total, creditApplied, amountDue, remainingCredit });

test("buildInvoice", () => {
  assert.deepEqual(
    buildInvoice([line(2, 1500), line(1, -500)], { discount: { type: "percent", value: 10 }, taxRateBps: 825, creditBalance: 1000 }),
    invoice(2500, 250, 186, 2436, 1000, 1436, 0));
  assert.deepEqual(buildInvoice([line(1, 1005)], { discount: { type: "percent", value: 10 } }),
    invoice(1005, 101, 0, 904, 0, 904, 0));
  assert.deepEqual(buildInvoice([line(1, 1000)], { taxRateBps: 825 }), invoice(1000, 0, 83, 1083, 0, 1083, 0));
  assert.deepEqual(buildInvoice([line(1, 2000)], { discount: { type: "fixed", value: 5000 }, taxRateBps: 1000, creditBalance: 300 }),
    invoice(2000, 2000, 0, 0, 0, 0, 300));
  assert.deepEqual(
    buildInvoice([line(1, -1200), line(1, 400)], { discount: { type: "percent", value: 50 }, taxRateBps: 1000, creditBalance: 100 }),
    invoice(-800, 0, 0, -800, 0, 0, 900));
  assert.deepEqual(buildInvoice([line(0, -500)]), invoice(0, 0, 0, 0, 0, 0, 0));
  assert.throws(() => buildInvoice([line(-1, 100)]), RangeError);
  assert.throws(() => buildInvoice([line(1, 100)], { discount: { type: "percent", value: 101 } }), RangeError);
});

test("verifyWebhook", () => {
  const payload = '{"id":"evt_1"}';
  const sig = "c89214b5b5da833daed6f0b8c5bb6bd58cea9022bd80ccc78230f3942d632925";
  const base = { payload, secret: "whsec_test", now: 1700000000, header: `t=1700000000,v1=${sig}` };
  const ok = { ok: true, timestamp: 1700000000 };
  const bad = (reason: string) => ({ ok: false, reason });
  assert.deepEqual(verifyWebhook({ ...base, now: 1700000011, toleranceSeconds: 10 }), bad("expired"));
  assert.deepEqual(verifyWebhook({ ...base, header: `v0=zz,v1=deadbeef,v1=${sig},t=1700000000` }), ok);
  assert.deepEqual(verifyWebhook({ ...base, now: 1700000300 }), ok);
  assert.deepEqual(verifyWebhook({ ...base, now: 1699999699 }), bad("expired"));
  assert.deepEqual(verifyWebhook({ ...base, payload: payload + " " }), bad("bad_signature"));
  assert.deepEqual(verifyWebhook({ ...base, header: `t=1700000000,v1=${sig.toUpperCase()}`, now: 0 }), bad("bad_signature"));
  const malformed = ["", `v1=${sig}`, "t=1700000000", `t=abc,v1=${sig}`, `t=1,t=1,v1=${sig}`, `${base.header},junk`];
  assert.deepEqual(malformed.map((header) => verifyWebhook({ ...base, header })), malformed.map(() => bad("malformed")));
});

test("applyEvent", () => {
  const sub = { status: "active" as const, lastEventAt: 100, processedEventIds: ["a"] };
  const ev = (id: string, type: string, createdAt: number) => ({ id, type, createdAt });
  const out = (outcome: string, status: string, lastEventAt: number, processedEventIds: string[]) =>
    ({ outcome, subscription: { status, lastEventAt, processedEventIds } });
  assert.deepEqual(applyEvent(sub, ev("b", "payment_failed", 100)), out("applied", "past_due", 100, ["a", "b"]));
  assert.deepEqual(applyEvent(sub, ev("a", "payment_failed", 50)), out("duplicate", "active", 100, ["a"]));
  assert.deepEqual(applyEvent(sub, ev("b", "payment_failed", 99)), out("stale", "active", 100, ["a", "b"]));
  assert.deepEqual(applyEvent(sub, ev("b", "invoice.created", 200)), out("ignored", "active", 100, ["a", "b"]));
  assert.deepEqual(applyEvent({ ...sub, status: "past_due" }, ev("b", "payment_succeeded", 200)), out("applied", "active", 200, ["a", "b"]));
  assert.deepEqual(applyEvent({ ...sub, status: "canceled" }, ev("b", "payment_succeeded", 200)), out("ignored", "canceled", 100, ["a", "b"]));
  assert.deepEqual(sub, { status: "active", lastEventAt: 100, processedEventIds: ["a"] });
});

test("dunningStep", () => {
  assert.deepEqual(dunningStep("2027-01-30", 0), { action: "retry", date: "2027-02-02" });
  assert.deepEqual(dunningStep("2027-01-30", 3), { action: "cancel", date: "2027-02-14" });
  assert.deepEqual(dunningStep("2027-12-31", 1, [1, 1]), { action: "retry", date: "2028-01-02" });
  assert.deepEqual(dunningStep("2027-05-05", 0, []), { action: "cancel", date: "2027-05-05" });
  assert.throws(() => dunningStep("2027-13-01", 0), RangeError);
  assert.throws(() => dunningStep("2027-01-01", 0, [3, 0]), RangeError);
});
