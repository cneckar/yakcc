import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveDate, applyCommands, splitAmount, budgetStatus, expandRecurring, findDuplicates, toCsv } from "../src/index.ts";

const T = "2025-03-12";
const add = (user: string) => ({ type: "add" as const, user, amountCents: 500, category: "food", date: "2025-03-01" });
const exp = (id: number, user: string) => ({ id, user, amountCents: 500, category: "food", date: "2025-03-01" });
const undo = (user: string) => ({ type: "undo" as const, user });

test("resolveDate relative phrases", () => {
  assert.equal(resolveDate("  3   Days Ago ", T), "2025-03-09");
  assert.equal(resolveDate("YESTERDAY", "2024-03-01"), "2024-02-29");
  assert.equal(resolveDate("1 days ago", T), "2025-03-11");
  assert.equal(resolveDate("wednesday", T), T);
  assert.equal(resolveDate("last wednesday", T), "2025-03-05");
});

test("resolveDate explicit dates and rejects", () => {
  assert.equal(resolveDate("2025-12-01", T), "2025-12-01");
  assert.equal(resolveDate("2025-02-30", T), null);
  assert.throws(() => resolveDate("today", "2025-02-29"), RangeError);
});

test("applyCommands undo restores and ids are not reused", () => {
  assert.deepEqual(
    applyCommands([add("ann"), { type: "recategorize", user: "ann", id: 1, category: "fun" }, undo("ann")]),
    [exp(1, "ann")],
  );
  assert.deepEqual(
    applyCommands([add("ann"), add("ann"), { type: "delete", user: "ann", id: 1 }, undo("ann")]),
    [exp(1, "ann"), exp(2, "ann")],
  );
  assert.deepEqual(applyCommands([add("ann"), undo("ann"), undo("ann"), add("ann")]), [exp(2, "ann")]);
});

test("applyCommands ownership and ignored commands", () => {
  assert.deepEqual(
    applyCommands([add("ann"), add("bob"), { type: "delete", user: "bob", id: 1 }, undo("bob")]),
    [exp(1, "ann")],
  );
  assert.deepEqual(applyCommands([add("ann"), add("bob"), undo("ann")]), [exp(2, "bob")]);
  assert.deepEqual(
    applyCommands([add("ann"), { type: "recategorize", user: "ann", id: 1, category: "food" }, undo("ann")]),
    [exp(1, "ann")],
  );
});

test("splitAmount", () => {
  assert.deepEqual(splitAmount(1000, [{ name: "a" }, { name: "b" }, { name: "c" }]), [
    { name: "a", cents: 334 }, { name: "b", cents: 333 }, { name: "c", cents: 333 },
  ]);
  assert.deepEqual(splitAmount(100, [{ name: "a", weight: 1 }, { name: "b", weight: 2 }]), [
    { name: "a", cents: 33 }, { name: "b", cents: 67 },
  ]);
});

test("splitAmount errors", () => {
  assert.throws(() => splitAmount(-1, [{ name: "a" }]), RangeError);
  assert.throws(() => splitAmount(1.5, [{ name: "a" }]), RangeError);
  assert.throws(() => splitAmount(1, []), RangeError);
  assert.throws(() => splitAmount(1, [{ name: "a" }, { name: "a" }]), RangeError);
  assert.throws(() => splitAmount(1, [{ name: "a", weight: 0 }]), RangeError);
});

test("budgetStatus", () => {
  const e = (amountCents: number, category: string, date = "2025-03-02") => ({ amountCents, category, date });
  assert.deepEqual(budgetStatus([e(850, "food"), e(900, "food", "2025-04-01")], { food: 1000 }, "2025-03"), [
    { category: "food", spentCents: 850, limitCents: 1000, remainingCents: 150, percentUsed: 85, status: "warning" },
  ]);
  assert.deepEqual(budgetStatus([e(301, "fun")], { fun: 300, Bills: 100 }, "2025-03"), [
    { category: "Bills", spentCents: 0, limitCents: 100, remainingCents: 100, percentUsed: 0, status: "ok" },
    { category: "fun", spentCents: 301, limitCents: 300, remainingCents: -1, percentUsed: 100, status: "over" },
  ]);
  assert.deepEqual(
    budgetStatus([e(100, "a"), e(799, "b"), e(-5, "c")], { a: 100, b: 1000, c: 1000 }, "2025-03")
      .map((l) => [l.percentUsed, l.status]),
    [[100, "warning"], [79, "ok"], [-1, "ok"]],
  );
  assert.throws(() => budgetStatus([], {}, "2025-13"), RangeError);
  assert.throws(() => budgetStatus([], { a: 0 }, "2025-03"), RangeError);
});

test("expandRecurring", () => {
  const m = { amountCents: 999, category: "subs", frequency: "monthly" as const, startDate: "2025-01-31" };
  assert.deepEqual(
    expandRecurring(m, "2025-02-01", "2025-04-30"),
    ["2025-02-28", "2025-03-31", "2025-04-30"].map((date) => ({ amountCents: 999, category: "subs", date })),
  );
  assert.deepEqual(
    expandRecurring({ ...m, startDate: "2024-01-30" }, "2023-01-01", "2024-02-29").map((x) => x.date),
    ["2024-01-30", "2024-02-29"],
  );
  const w = { amountCents: 50, category: "bus", frequency: "weekly" as const, startDate: "2025-03-03", endDate: "2025-03-17" };
  assert.deepEqual(
    expandRecurring(w, "2025-03-01", "2025-03-31").map((x) => x.date),
    ["2025-03-03", "2025-03-10", "2025-03-17"],
  );
  assert.deepEqual(expandRecurring(w, "2025-03-31", "2025-03-01"), []);
  assert.throws(() => expandRecurring(w, "2025-3-1", "2025-03-31"), RangeError);
});

test("findDuplicates", () => {
  const m = (id: string, timestamp: number, text = "lunch 12", user = "ann") => ({ id, user, text, timestamp });
  assert.deepEqual(findDuplicates([m("1", 0, "Lunch 12"), m("2", 60, " lunch   12 "), m("3", 120)], 100), ["2"]);
  assert.deepEqual(findDuplicates([m("1", 0), m("2", 100), m("3", 101), m("4", 150)], 100), ["2", "4"]);
  assert.deepEqual(findDuplicates([m("1", 0), m("2", 1, "lunch 12", "bob")], 100), []);
  assert.throws(() => findDuplicates([], -1), RangeError);
});

test("toCsv", () => {
  const r = (id: number, note: string, amountCents = 100, date = "2025-01-01", category = "misc") =>
    ({ id, date, category, amountCents, note });
  const H = "id,date,category,amount,note";
  assert.equal(toCsv([]), H);
  const input = [r(2, ""), r(1, "")];
  toCsv(input);
  assert.deepEqual(input.map((x) => x.id), [2, 1]);
  assert.equal(
    toCsv([r(2, "a, b", 5, "2025-03-02", "food"), r(1, "", -1250, "2025-03-02", "fun")]),
    H + '\n1,2025-03-02,fun,-12.50,\n2,2025-03-02,food,0.05,"a, b"',
  );
  assert.equal(toCsv([r(1, "=SUM(A1)")]), H + "\n1,2025-01-01,misc,1.00,'=SUM(A1)");
  assert.equal(
    toCsv([r(1, "-a,b", 100, "2025-02-01", "@c"), r(10, 'say "hi"'), r(9, " x")]),
    H + '\n9,2025-01-01,misc,1.00," x"\n10,2025-01-01,misc,1.00,"say ""hi"""\n1,2025-02-01,\'@c,1.00,"\'-a,b"',
  );
});
