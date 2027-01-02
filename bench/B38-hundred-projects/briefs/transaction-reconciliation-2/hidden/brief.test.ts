import { test } from "node:test";
import assert from "node:assert/strict";
import { checkRunningBalance, findDuplicates, findSplitMatch, classifyDifference, ageOutstanding, buildBridge } from "../src/index.ts";

const bl = (id: string, amountCents: number, balanceCents: number) => ({ id, amountCents, balanceCents });
const dl = (id: string, date: string, amountCents = 50, description = "fee") => ({ id, date, amountCents, description });
const c = (...a: number[]) => a.map((amountCents, i) => ({ id: "abcdefgh"[i], amountCents }));

test("running balance", () => {
  assert.deepEqual(checkRunningBalance(1000, [bl("a", 500, 1600), bl("b", -200, 1400)]), {
    breaks: [{ id: "a", expectedCents: 1500, actualCents: 1600 }], closingCents: 1400 });
  assert.deepEqual(checkRunningBalance(-5, []), { breaks: [], closingCents: -5 });
  assert.deepEqual(checkRunningBalance(0, [bl("a", 10, 11), bl("b", 10, 20)]).breaks, [
    { id: "a", expectedCents: 10, actualCents: 11 }, { id: "b", expectedCents: 21, actualCents: 20 }]);
});

test("duplicates: normalisation and order", () => {
  const input = [dl("1", "2024-03-05", -999, "ACME \t Ltd"), dl("2", "2024-03-04", -999, " acme ltd "), dl("3", "2024-03-05", -998, "acme ltd")];
  const copy = structuredClone(input);
  assert.deepEqual(findDuplicates(input, 1), [["2", "1"]]);
  assert.deepEqual(input, copy);
  assert.deepEqual(findDuplicates([dl("x", "2024-02-02", 1), dl("y", "2024-02-02", 2), dl("z", "2024-02-02", 2), dl("w", "2024-02-02", 1)], 0), [["x", "w"], ["y", "z"]]);
  assert.deepEqual(findDuplicates([dl("x", "2024-02-02", 1), dl("y", "2024-02-01", 2), dl("z", "2024-02-03", 2), dl("w", "2024-02-03", 1)], 5), [["y", "z"], ["x", "w"]]);
});

test("duplicates: window chaining and errors", () => {
  assert.deepEqual(findDuplicates([dl("a", "2024-01-01"), dl("b", "2024-01-03"), dl("c", "2024-01-05"), dl("d", "2024-01-08")], 2), [["a", "b", "c"]]);
  assert.deepEqual(findDuplicates([dl("a", "2024-02-28"), dl("b", "2024-03-01")], 1), []);
  assert.throws(() => findDuplicates([], -1), RangeError);
  assert.throws(() => findDuplicates([], 1.5), RangeError);
});

test("split match", () => {
  assert.deepEqual(findSplitMatch(1000, c(200, 300, 500, 700, 800), 3), ["a", "e"]);
  assert.deepEqual(findSplitMatch(10, c(4, 7, 3, 6), 2), ["a", "d"]);
  assert.deepEqual(findSplitMatch(-600, c(-100, -200, -300), 3), ["a", "b", "c"]);
  assert.equal(findSplitMatch(-600, c(-100, -200, -300), 2), null);
  assert.equal(findSplitMatch(500, c(500, 100), 3), null);
  assert.equal(findSplitMatch(100, c(150, -50), 2), null);
  assert.equal(findSplitMatch(0, c(5, -5), 2), null);
  assert.deepEqual(findSplitMatch(5, c(5, 0, 2, 3), 3), ["c", "d"]);
  assert.throws(() => findSplitMatch(5, [], 1), RangeError);
});

test("classify", () => {
  assert.equal(classifyDifference(0, 0, 0), "match");
  assert.equal(classifyDifference(-70, 70, 1000), "sign-flipped");
  assert.equal(classifyDifference(-500, -50000, 0), "decimal-shift");
  assert.equal(classifyDifference(120, 12, 500), "decimal-shift");
  assert.equal(classifyDifference(12345, 12354, 100), "transposed");
  assert.equal(classifyDifference(132, 312, 0), "transposed");
  assert.equal(classifyDifference(1234, 1432, 0), "mismatch");
  assert.equal(classifyDifference(12, -21, 0), "mismatch");
  assert.equal(classifyDifference(1000, 1005, 5), "small-difference");
  assert.equal(classifyDifference(1000, 1006, 5), "mismatch");
  assert.throws(() => classifyDifference(1, 1, -1), RangeError);
});

test("ageing", () => {
  const items = [dl("a", "2024-03-01", 100), dl("b", "2024-01-31", -40), dl("c", "2024-01-01", 7)];
  assert.deepEqual(ageOutstanding(items, "2024-03-01", [30, 60]), [
    { label: "0-30", count: 2, totalCents: 60 }, { label: "31-60", count: 1, totalCents: 7 }, { label: "61+", count: 0, totalCents: 0 }]);
  assert.deepEqual(ageOutstanding([dl("f", "2024-05-09", 5), dl("g", "2024-05-01", 9)], "2024-05-02", [0]), [
    { label: "0-0", count: 1, totalCents: 5 }, { label: "1+", count: 1, totalCents: 9 }]);
  for (const bad of [[], [-1], [1.5], [30, 30], [60, 30]]) assert.throws(() => ageOutstanding([], "2024-01-01", bad), RangeError);
});

test("bridge", () => {
  assert.deepEqual(buildBridge({ statementClosingCents: 10000, ledgerClosingCents: 9000, unmatchedBank: [{ amountCents: -25 }], unmatchedLedger: [{ amountCents: -1025 }] }),
    { adjustedBankCents: 8975, adjustedLedgerCents: 8975, differenceCents: 0, reconciled: true });
  assert.deepEqual(buildBridge({ statementClosingCents: 500, ledgerClosingCents: 700, unmatchedBank: [], unmatchedLedger: [{ amountCents: 100 }] }),
    { adjustedBankCents: 600, adjustedLedgerCents: 700, differenceCents: -100, reconciled: false });
});
