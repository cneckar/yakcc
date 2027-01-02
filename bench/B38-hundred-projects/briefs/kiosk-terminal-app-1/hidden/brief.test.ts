import { test } from "node:test";
import assert from "node:assert/strict";
import { formatMoney, computeTotals, renderReceipt, parseTrack2, stepSession, decodePrinterStatus } from "../src/index.ts";

const sep = "-".repeat(20);
const zero = { subtotal: 0, discount: 0, tax: 0, total: 0 };
const NOW = { year: 2027, month: 1 };
const S = (screen: any, items: number, lastActivity: number) => ({ screen, items, lastActivity });
const step = (s: any, type: string, at: number) => stepSession(s, { type, at } as any);

test("formatMoney", () => {
  assert.equal(formatMoney(123456789), "$1,234,567.89");
  assert.equal(formatMoney(-5), "-$0.05");
  assert.equal(formatMoney(-0), "$0.00");
  assert.throws(() => formatMoney(1.5), RangeError);
});

test("totals group by rate and round half up", () => {
  const l = { unitPrice: 5, quantity: 1, taxRateBp: 1000 };
  assert.deepEqual(computeTotals([l, l]), { subtotal: 10, discount: 0, tax: 1, total: 11 });
  assert.deepEqual(computeTotals([{ unitPrice: 105, quantity: 1, taxRateBp: 1000 }], 1000), { subtotal: 105, discount: 11, tax: 9, total: 103 });
  const a = { unitPrice: 5, quantity: 1, taxRateBp: 0 };
  assert.deepEqual(computeTotals([a, { ...a, taxRateBp: 1 }], 1000), { subtotal: 10, discount: 2, tax: 0, total: 8 });
  assert.deepEqual(computeTotals([]), zero);
});

test("totals validation", () => {
  const l = { unitPrice: 5, quantity: 1, taxRateBp: 0 };
  assert.throws(() => computeTotals([{ ...l, quantity: 0 }]), RangeError);
  assert.throws(() => computeTotals([{ ...l, unitPrice: -1 }]), RangeError);
  assert.throws(() => computeTotals([{ ...l, taxRateBp: 0.5 }]), RangeError);
  assert.throws(() => computeTotals([l], 10001), RangeError);
});

test("receipt with header, wrapping and no discount", () => {
  assert.deepEqual(renderReceipt({
    header: ["  CAFE  ", "ABCDEFGHIJKLMNOPQRS TU"],
    items: [{ name: "Tea", quantity: 1, amount: 200 }, { name: "Blueberry   muffin", quantity: 2, amount: 700 }],
    totals: { subtotal: 900, discount: 0, tax: 90, total: 990 },
  }, 20), ["        CAFE", "ABCDEFGHIJKLMNOPQRS", sep, "Tea            $2.00", "2 x Blueberry  $7.00", "muffin", sep,
    "Subtotal       $9.00", "Tax            $0.90", "TOTAL          $9.90"]);
});

test("receipt long word and discount", () => {
  assert.deepEqual(renderReceipt({
    header: [""],
    items: [{ name: "A Supercalifragilistic bar", quantity: 1, amount: 100 }],
    totals: { subtotal: 100, discount: 10, tax: 0, total: 90 },
  }, 20), ["", sep, "A              $1.00", "Supercalifragi", "listic bar", sep,
    "Subtotal       $1.00", "Discount      -$0.10", "Tax            $0.00", "TOTAL          $0.90"]);
  assert.throws(() => renderReceipt({ header: [], items: [], totals: zero }, 19), RangeError);
});

test("track2 success and expiry", () => {
  assert.deepEqual(parseTrack2(";4111111111111111=2812101123?\n", NOW),
    { ok: true, maskedPan: "************1111", last4: "1111", expiryMonth: 12, expiryYear: 2028 });
  assert.equal(parseTrack2(";4111111111111111=2701101?", NOW).ok, true);
  assert.deepEqual(parseTrack2(";4111111111111111=2612101?", NOW), { ok: false, error: "expired" });
});

test("track2 errors and precedence", () => {
  const format = { ok: false, error: "format" };
  assert.deepEqual(parseTrack2("4111111111111111=2812101?", NOW), format);
  assert.deepEqual(parseTrack2(";4111111111111112=2813101?", NOW), format);
  assert.deepEqual(parseTrack2(";41111111111=2812101?", NOW), format);
  assert.deepEqual(parseTrack2(";4111111111111112=2001101?", NOW), { ok: false, error: "luhn" });
});

test("session transitions", () => {
  assert.deepEqual(step(S("idle", 0, 0), "start", 500), S("cart", 0, 500));
  assert.deepEqual(step(S("cart", 0, 5), "checkout", 9), S("cart", 0, 5));
  assert.deepEqual(step(S("cart", 0, 5), "remove", 9), S("cart", 0, 5));
  assert.deepEqual(step(S("cart", 2, 5), "cancel", 9), S("idle", 0, 9));
  assert.deepEqual(step(S("payment", 2, 5), "paymentDeclined", 9), S("cart", 2, 9));
  assert.deepEqual(step(S("printing", 2, 5), "cancel", 9), S("printing", 2, 5));
  const input = Object.freeze(S("cart", 1, 5));
  assert.deepEqual(step(input, "add", 9), S("cart", 2, 9));
});

test("session timeouts", () => {
  assert.deepEqual(step(S("cart", 1, 1000), "tick", 60999), S("cart", 1, 1000));
  assert.deepEqual(step(S("cart", 1, 1000), "tick", 61000), S("idle", 0, 61000));
  assert.deepEqual(step(S("payment", 2, 1000), "tick", 121000), S("cart", 2, 121000));
  assert.deepEqual(step(S("done", 2, 0), "tick", 10000), S("idle", 0, 10000));
  assert.deepEqual(step(S("printing", 2, 0), "tick", 999999), S("printing", 2, 0));
});

test("printer status", () => {
  assert.deepEqual(decodePrinterStatus(0x08), { canPrint: true, problems: ["paperLow"] });
  assert.deepEqual(decodePrinterStatus(0xc0), { canPrint: true, problems: [] });
  assert.deepEqual(decodePrinterStatus(0x3f), { canPrint: false, problems: ["paperOut", "coverOpen", "cutterError", "overheated", "offline", "paperLow"] });
  assert.throws(() => decodePrinterStatus(256), RangeError);
});
