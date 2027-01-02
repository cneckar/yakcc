import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAmount, categorize, parseMessage, periodRange, summarize, formatReport, undoLast } from "../src/index.ts";

const T = "2026-03-01";
const exp = (amountCents: number, description: string, category: string | null = null, date = T) =>
  ({ type: "expense", amountCents, description, category, date });
const e = (id: number, userId: string, amountCents: number, category: string, date: string) =>
  ({ id, userId, amountCents, category, date, description: "" });

test("parseAmount accepts valid forms", () => {
  assert.equal(parseAmount("12.5"), 1250);
  assert.equal(parseAmount(" $1,234.05 "), 123405);
  assert.equal(parseAmount("1234567"), 123456700);
});

test("parseAmount rejects invalid forms", () => {
  assert.deepEqual(["1,23", "1234,567", "1.234"].map(parseAmount), [null, null, null]);
  assert.deepEqual([".5", "12.", "-5", "$ 5", "5$"].map((s) => parseAmount(s)), [null, null, null, null, null]);
  assert.equal(parseAmount("0.00"), null);
});

const rules = [
  { category: "food", keywords: ["lunch", "Coffee"] },
  { category: "travel", keywords: ["taxi", "train"] },
];

test("categorize", () => {
  assert.equal(categorize("Lunch, then coffee; taxi home", rules), "food");
  assert.equal(categorize("taxis", rules), "other");
  assert.equal(categorize("taxi-lunch", rules), "food");
  assert.equal(categorize("lunch TAXI taxi", rules), "travel");
});

test("parseMessage commands", () => {
  assert.deepEqual(parseMessage("  HELP ", T), { type: "help" });
  assert.deepEqual(parseMessage("Undo", T), { type: "undo" });
  assert.deepEqual(parseMessage("report", T), { type: "report", period: "month" });
  assert.deepEqual(parseMessage("Report WEEK", T), { type: "report", period: "week" });
});

test("parseMessage expenses", () => {
  assert.deepEqual(parseMessage("Coffee  4.50 YESTERDAY #Food", T), exp(450, "Coffee", "food", "2026-02-28"));
  assert.deepEqual(parseMessage("$20 taxi 2", T), exp(2000, "taxi 2"));
  assert.deepEqual(parseMessage("help 5", T), exp(500, "help"));
  assert.deepEqual(parseMessage("report 5", T), exp(500, "report"));
  assert.deepEqual(parseMessage("7", T), exp(700, ""));
  assert.deepEqual(parseMessage("pen # 2026-02-30 3", T), exp(300, "pen # 2026-02-30"));
  assert.deepEqual(parseMessage("#a yesterday 3 gum #B 2026-01-15", T), exp(300, "gum", "b", "2026-01-15"));
});

test("parseMessage unknown", () => {
  assert.deepEqual(parseMessage("hello there", T), { type: "unknown" });
  assert.deepEqual(parseMessage("   ", T), { type: "unknown" });
  assert.deepEqual(parseMessage("undo that", T), { type: "unknown" });
});

test("periodRange", () => {
  assert.deepEqual(periodRange("today", T), { from: T, to: T });
  assert.deepEqual(periodRange("yesterday", "2026-01-01"), { from: "2025-12-31", to: "2025-12-31" });
  assert.deepEqual(periodRange("week", T), { from: "2026-02-23", to: T });
  assert.deepEqual(periodRange("week", "2026-03-02"), { from: "2026-03-02", to: "2026-03-02" });
  assert.deepEqual(periodRange("month", "2026-03-18"), { from: T, to: "2026-03-18" });
});

test("summarize", () => {
  const list = [
    e(1, "a", 500, "food", "2026-03-01"),
    e(2, "a", 900, "travel", "2026-03-02"),
    e(3, "a", 300, "food", "2026-03-03"),
    e(4, "b", 999, "food", "2026-03-02"),
    e(5, "a", 999, "food", "2026-03-04"),
    e(6, "a", 999, "food", "2026-02-28"),
  ];
  assert.deepEqual(summarize(list, "a", "2026-03-01", "2026-03-03"), {
    totalCents: 1700,
    count: 3,
    byCategory: [
      { category: "travel", totalCents: 900, count: 1 },
      { category: "food", totalCents: 800, count: 2 },
    ],
  });
  assert.deepEqual(summarize(list, "a", "2026-04-01", "2026-04-30"), { totalCents: 0, count: 0, byCategory: [] });
  const tie = [e(1, "a", 100, "zoo", T), e(2, "a", 100, "art", T)];
  assert.deepEqual(summarize(tie, "a", T, T).byCategory.map((c) => c.category), ["art", "zoo"]);
});

test("formatReport", () => {
  assert.equal(formatReport("March", { totalCents: 0, count: 0, byCategory: [] }), "March: no expenses");
  const big = [
    { category: "rent", totalCents: 120000, count: 1 },
    { category: "food", totalCents: 3450, count: 1 },
  ];
  assert.equal(
    formatReport("March", { totalCents: 123450, count: 2, byCategory: big }),
    "March: $1,234.50 (2 expenses)\n- rent: $1,200.00 (97%)\n- food: $34.50 (3%)",
  );
  assert.equal(
    formatReport("Today", { totalCents: 5, count: 1, byCategory: [{ category: "x", totalCents: 5, count: 1 }] }),
    "Today: $0.05 (1 expense)\n- x: $0.05 (100%)",
  );
  const half = [
    { category: "a", totalCents: 700, count: 1 },
    { category: "b", totalCents: 100, count: 1 },
  ];
  assert.equal(
    formatReport("W", { totalCents: 800, count: 2, byCategory: half }),
    "W: $8.00 (2 expenses)\n- a: $7.00 (88%)\n- b: $1.00 (13%)",
  );
});

test("undoLast", () => {
  const e1 = e(1, "a", 1, "x", "2026-03-05");
  const e2 = e(2, "b", 1, "x", T);
  const e3 = e(3, "a", 1, "x", T);
  const input = [e3, e1, e2];
  assert.deepEqual(undoLast(input, "a"), { expenses: [e1, e2], removed: e3 });
  assert.deepEqual(input, [e3, e1, e2]);
  assert.deepEqual(undoLast([e1], "b"), { expenses: [e1], removed: null });
});
