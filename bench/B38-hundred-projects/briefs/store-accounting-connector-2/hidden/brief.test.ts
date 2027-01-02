import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAmount, allocate, convertAmount, resolveAccount, bookingDate, planSync } from "../src/index.ts";

test("parseAmount values", () => {
  assert.equal(parseAmount("19.9", 2), 1990);
  assert.equal(parseAmount("-5.2500", 2), -525);
  assert.equal(parseAmount("1200", 0), 1200);
  assert.equal(parseAmount("-0.00", 2), 0);
});

test("parseAmount errors", () => {
  for (const bad of ["1.005", ".5", "5.", "+1", "1,000", " 1", "1e3", "90071992547409.93"])
    assert.throws(() => parseAmount(bad, 2), RangeError, bad);
});

test("allocate", () => {
  assert.deepEqual(allocate(100, [1, 1, 1]), [34, 33, 33]);
  assert.deepEqual(allocate(-1000, [1, 2, 0]), [-333, -667, 0]);
  assert.deepEqual(allocate(-1, [1, 1]), [-1, 0]);
  assert.deepEqual(allocate(9007199254740991, [3000000, 3000000]), [4503599627370496, 4503599627370495]);
});

test("allocate errors", () => {
  assert.throws(() => allocate(0, [0, 0]), RangeError);
  assert.throws(() => allocate(10, []), RangeError);
  assert.throws(() => allocate(10, [2, -1]), RangeError);
  assert.throws(() => allocate(1.5, [1]), RangeError);
});

test("convertAmount", () => {
  assert.equal(convertAmount(1000, "0.9215", 2, 2), 922);
  assert.equal(convertAmount(-1000, "0.9215", 2, 2), -922);
  assert.equal(convertAmount(1050, "150", 2, 0), 1575);
  assert.equal(convertAmount(100, "1.005", 2, 2), 101);
  assert.equal(convertAmount(-1, "0.1", 2, 2), 0);
});

test("convertAmount errors", () => {
  for (const bad of ["0.00", "-1", "1e2", ""]) assert.throws(() => convertAmount(100, bad, 2, 2), RangeError, bad);
  assert.throws(() => convertAmount(1.5, "1", 2, 2), RangeError);
  assert.throws(() => convertAmount(9007199254740991, "2", 2, 2), RangeError);
});

const rules = [
  { account: "400", category: "books" },
  { account: "410", sku: "BK-*" },
  { account: "420", sku: "BK-001" },
];

test("resolveAccount examples", () => {
  assert.equal(resolveAccount({ sku: "bk-001", category: "Books" }, rules, "499"), "420");
  assert.equal(resolveAccount({ sku: "BK-002", category: "books" }, rules, "499"), "410");
  assert.equal(resolveAccount({ sku: null, category: "toys" }, rules, "499"), "499");
});

test("resolveAccount precedence", () => {
  const r = [
    { account: "any" },
    { account: "star", sku: "*" },
    { account: "short", sku: "A*", category: "x" },
    { account: "long", sku: "AB*" },
    { account: "longcat", sku: "ab*", category: "X" },
    { account: "later", sku: "ab*", category: "x" },
  ];
  assert.equal(resolveAccount({ sku: "abc", category: "x" }, r, "f"), "longcat");
  assert.equal(resolveAccount({ sku: "abc", category: null }, r, "f"), "long");
  assert.equal(resolveAccount({ sku: "zz", category: null }, r, "f"), "star");
  assert.equal(resolveAccount({ sku: null, category: "x" }, r, "f"), "any");
});

test("bookingDate", () => {
  assert.deepEqual(bookingDate("2026-03-31T23:30:00Z", 60, null), { date: "2026-04-01", shifted: false });
  assert.deepEqual(bookingDate("2026-01-15T12:00:00+02:00", 0, "2026-01-31"), { date: "2026-02-01", shifted: true });
  assert.deepEqual(bookingDate("2026-01-01T00:30:00.000+01:00", -300, null), { date: "2025-12-31", shifted: false });
  assert.deepEqual(bookingDate("2028-02-28T10:00:00Z", 0, "2028-02-28"), { date: "2028-02-29", shifted: true });
  assert.deepEqual(bookingDate("2026-02-01T00:00:00Z", 0, "2026-01-31"), { date: "2026-02-01", shifted: false });
});

test("bookingDate errors", () => {
  for (const bad of ["2026-02-30T10:00:00Z", "2026-01-01T24:00:00Z", "2026-01-01T10:00:00", "2026-01-01", "2026-01-01T10:00:00+01:60"])
    assert.throws(() => bookingDate(bad, 0, null), RangeError, bad);
});

const rec = (id: string, version: number, status: "paid" | "pending" | "cancelled", amount = 500) => ({ id, version, status, amount });
const ent = (sourceId: string, version: number, voided = false) => ({ sourceId, version, amount: 500, voided });

test("planSync examples", () => {
  assert.deepEqual(planSync([rec("A", 1, "paid")], []), [{ id: "A", action: "create" }]);
  assert.deepEqual(planSync([rec("B", 3, "cancelled"), rec("C", 1, "pending", 200)], [ent("B", 2)]), [
    { id: "B", action: "void" },
    { id: "C", action: "skip", reason: "not-paid" },
  ]);
});

test("planSync duplicates and order", () => {
  const out = planSync(
    [rec("A", 1, "pending"), rec("B", 2, "paid"), rec("A", 3, "paid"), rec("A", 2, "cancelled"), rec("B", 2, "cancelled")],
    [],
  );
  assert.deepEqual(out, [{ id: "A", action: "create" }, { id: "B", action: "skip", reason: "not-paid" }]);
});

test("planSync against ledger", () => {
  const out = planSync(
    [rec("s", 2, "cancelled"), rec("u", 3, "paid", 700), rec("n", 3, "paid"), rec("p", 3, "pending"), rec("r", 3, "paid"), rec("v", 2, "paid"), rec("c", 3, "cancelled")],
    [ent("s", 2), ent("u", 2), ent("n", 2), ent("p", 2), ent("r", 2, true), ent("v", 2, true), ent("c", 2, true), ent("zzz", 1)],
  );
  assert.deepEqual(out, [
    { id: "s", action: "skip", reason: "stale" },
    { id: "u", action: "update" },
    { id: "n", action: "skip", reason: "unchanged" },
    { id: "p", action: "skip", reason: "not-paid" },
    { id: "r", action: "create" },
    { id: "v", action: "skip", reason: "stale" },
    { id: "c", action: "skip", reason: "not-paid" },
  ]);
});
