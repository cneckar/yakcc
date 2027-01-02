import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAmount, daysBetween, normalizeReference, findDuplicates, matchTransactions, buildReport } from "../src/index.ts";

const t = (id: string, date: string, amountCents: number, reference = "") => ({ id, date, amountCents, reference });
const m = (bankId: string, ledgerId: string, type: "reference" | "amount-date" | "amount-mismatch") => ({ bankId, ledgerId, type });
const D = "2025-03-10";

test("parseAmount valid", () => {
  assert.equal(parseAmount("1,234.56"), 123456);
  assert.equal(parseAmount(" (12.5) "), -1250);
  assert.equal(parseAmount("-7"), -700);
  assert.equal(parseAmount("+1234.05"), 123405);
  assert.equal(parseAmount("-0.00"), 0);
});
test("parseAmount invalid", () => {
  for (const s of ["", "$5", "1.234", "12,34", "1234,567", ".5", "5.", "-(5)", "- 5", "( 5)", "abc"]) {
    assert.throws(() => parseAmount(s), Error, s);
  }
});
test("daysBetween", () => {
  assert.equal(daysBetween("2024-02-28", "2024-03-01"), 2);
  assert.equal(daysBetween("2025-01-01", "2024-12-31"), -1);
  assert.equal(daysBetween(D, D), 0);
});
test("daysBetween invalid", () => {
  for (const s of ["2025-02-29", "2025-13-01", "2025-3-10", " 2025-03-10", "2100-02-29"]) {
    assert.throws(() => daysBetween(s, D), Error, s);
  }
  assert.throws(() => daysBetween(D, "2025-04-31"), Error);
});
test("normalizeReference", () => {
  assert.equal(normalizeReference("inv-00123"), "INV123");
  assert.equal(normalizeReference(" Ref: 000 / ab 010"), "REF0AB10");
  assert.equal(normalizeReference("é-ß 1-007"), "1007");
});
test("findDuplicates", () => {
  assert.deepEqual(findDuplicates([t("a", D, 500, "INV-1"), t("b", D, 900, "X"), t("c", D, 500, "inv 001")]), [["a", "c"]]);
  assert.deepEqual(findDuplicates([t("a", D, 500, "--"), t("b", D, 500, "--")]), []);
  assert.deepEqual(
    findDuplicates([t("a", D, 1, "P"), t("b", D, 2, "Q"), t("c", D, 2, "Q"), t("d", D, 1, "P"), t("e", "2025-03-11", 1, "P")]),
    [["a", "d"], ["b", "c"]]);
});
test("match: reference pass runs first", () => {
  assert.deepEqual(
    matchTransactions([t("b1", D, 1000), t("b2", D, 1000, "INV-7")], [t("l1", D, 1000, "inv007"), t("l2", "2025-03-12", 1000)]),
    { matches: [m("b1", "l2", "amount-date"), m("b2", "l1", "reference")], unmatchedBank: [], unmatchedLedger: [] });
});
test("match: mismatch and zero window", () => {
  assert.deepEqual(
    matchTransactions([t("b1", D, 1000, "A1"), t("b2", D, 300, "Z")], [t("l1", D, 1200, "a-1"), t("l2", "2025-03-11", 300, "Z")], { dateWindowDays: 0 }),
    { matches: [m("b1", "l1", "amount-mismatch")], unmatchedBank: ["b2"], unmatchedLedger: ["l2"] });
});
test("match: default window is inclusive", () => {
  assert.deepEqual(matchTransactions([t("b", D, 5)], [t("l", "2025-03-07", 5)]).matches, [m("b", "l", "amount-date")]);
  assert.deepEqual(matchTransactions([t("b", D, 5)], [t("l", "2025-03-14", 5)]).matches, []);
});
test("match: closest date, then ledger order; one to one", () => {
  const r = matchTransactions(
    [t("b1", D, 5), t("b2", D, 5)],
    [t("far", "2025-03-12", 5), t("x", "2025-03-11", 5), t("y", "2025-03-09", 5)]);
  assert.deepEqual(r.matches, [m("b1", "x", "amount-date"), m("b2", "y", "amount-date")]);
  assert.deepEqual(r.unmatchedLedger, ["far"]);
});
test("match: amount beats mismatch; empty refs never mismatch", () => {
  assert.deepEqual(
    matchTransactions([t("b1", D, 9, "R"), t("b2", D, 5, "S")], [t("l1", D, 5, "R")]).matches,
    [m("b2", "l1", "amount-date")]);
  assert.deepEqual(matchTransactions([t("b", D, 5)], [t("l", D, 6)]).matches, []);
});
test("match: errors", () => {
  assert.throws(() => matchTransactions([], [], { dateWindowDays: -1 }), RangeError);
  assert.throws(() => matchTransactions([], [], { dateWindowDays: 1.5 }), RangeError);
  assert.throws(() => matchTransactions([], [t("l", "2025-02-30", 1)]), Error);
});
test("buildReport: date and missing", () => {
  assert.deepEqual(
    buildReport([t("b1", "2025-03-11", 1000), t("b2", D, 500)], [t("l1", D, 1000)],
      { matches: [m("b1", "l1", "reference")], unmatchedBank: ["b2"], unmatchedLedger: [] }),
    { matchedCount: 1, bankTotalCents: 1500, ledgerTotalCents: 1000, differenceCents: 500, discrepancies: [
      { kind: "date-mismatch", bankId: "b1", ledgerId: "l1", days: 1 },
      { kind: "missing-in-ledger", bankId: "b2", amountCents: 500 }] });
});
test("buildReport: amount mismatch", () => {
  assert.deepEqual(
    buildReport([t("b1", D, -900)], [t("l1", "2025-03-12", -1000), t("l2", D, 250)],
      { matches: [m("b1", "l1", "amount-mismatch")], unmatchedBank: [], unmatchedLedger: ["l2"] }),
    { matchedCount: 0, bankTotalCents: -900, ledgerTotalCents: -750, differenceCents: -150, discrepancies: [
      { kind: "amount-mismatch", bankId: "b1", ledgerId: "l1", differenceCents: 100 },
      { kind: "missing-in-bank", ledgerId: "l2", amountCents: 250 }] });
});
test("buildReport: ordering and negative days", () => {
  const r = buildReport(
    [t("u", D, 1), t("p", "2025-03-08", 2), t("q", D, 3), t("s", D, 4)],
    [t("v", D, 7), t("P", D, 2), t("Q", D, 5), t("S", D, 4)],
    { matches: [m("p", "P", "amount-date"), m("q", "Q", "amount-mismatch"), m("s", "S", "reference")], unmatchedBank: ["u"], unmatchedLedger: ["v"] });
  assert.equal(r.matchedCount, 2);
  assert.deepEqual(r.discrepancies, [
    { kind: "date-mismatch", bankId: "p", ledgerId: "P", days: -2 },
    { kind: "amount-mismatch", bankId: "q", ledgerId: "Q", differenceCents: -2 },
    { kind: "missing-in-ledger", bankId: "u", amountCents: 1 },
    { kind: "missing-in-bank", ledgerId: "v", amountCents: 7 }]);
});
