import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDue, nextDue, resolveId, wrapText, highlight, taskProgress } from "../src/index.ts";

const T = "2025-03-14";
const t = (id: string, parentId: string | null, done = false) => ({ id, parentId, done });
const p = (id: string, done: number, total: number, percent: number) => ({ id, done, total, percent, complete: done === total });

test("parseDue words and offsets", () => {
  assert.equal(parseDue(" TODAY ", T), T);
  assert.equal(parseDue("tomorrow", "2024-02-28"), "2024-02-29");
  assert.equal(parseDue("+0d", T), T);
  assert.equal(parseDue("+2w", T), "2025-03-28");
  assert.equal(parseDue("+20d", T), "2025-04-03");
});

test("parseDue weekdays", () => {
  assert.equal(parseDue("  Fri ", T), "2025-03-21");
  assert.equal(parseDue("Monday", T), "2025-03-17");
});

test("parseDue dates and rejects", () => {
  assert.equal(parseDue("2001-01-05", T), "2001-01-05");
  for (const bad of ["2025-02-30", "", "next week", "+1000d", "2025-3-1", "tues"]) {
    assert.equal(parseDue(bad, T), null, bad);
  }
});

test("nextDue days and weeks", () => {
  assert.equal(nextDue("2025-03-01", { every: 1, unit: "week" }, "2025-03-20"), "2025-03-22");
  assert.equal(nextDue("2025-03-10", { every: 3, unit: "day" }, "2025-03-01"), "2025-03-13");
});

test("nextDue months", () => {
  const m = { every: 1, unit: "month" as const };
  assert.equal(nextDue("2025-01-31", m, "2025-01-31"), "2025-02-28");
  assert.equal(nextDue("2025-01-31", m, "2025-03-01"), "2025-03-31");
  assert.equal(nextDue("2024-02-29", { every: 12, unit: "month" }, "2027-03-01"), "2028-02-29");
});

test("nextDue errors", () => {
  assert.throws(() => nextDue(T, { every: 0, unit: "day" }, T), RangeError);
  assert.throws(() => nextDue(T, { every: 1.5, unit: "week" }, T), RangeError);
});

test("resolveId", () => {
  assert.deepEqual(resolveId(["a1f", "a1", "b7"], " #A1 "), { status: "found", id: "a1" });
  const ids = ["c9b", "C9A", "d00"];
  assert.deepEqual(resolveId(ids, "c9"), { status: "ambiguous", matches: ["C9A", "c9b"] });
  assert.deepEqual(ids, ["c9b", "C9A", "d00"]);
  assert.deepEqual(resolveId(["Xy12", "b7"], "xy"), { status: "found", id: "Xy12" });
  assert.deepEqual(resolveId(["b7"], "#"), { status: "missing" });
  assert.deepEqual(resolveId(["b7"], "##b7"), { status: "missing" });
  assert.deepEqual(resolveId(["ab7"], "b7"), { status: "missing" });
});

test("wrapText words", () => {
  assert.deepEqual(wrapText("  the \t quick brown  fox ", 9), ["the quick", "brown fox"]);
  assert.deepEqual(wrapText("ab abcdefgh ij", 6), ["ab", "abcdef", "gh ij"]);
  assert.deepEqual(wrapText("a\r\n \n", 5), ["a", "", ""]);
});

test("wrapText bullets", () => {
  assert.deepEqual(wrapText("- buy milk and eggs\n\nsoon", 10), ["- buy milk", "  and eggs", "", "soon"]);
  assert.deepEqual(wrapText("- abcde", 5), ["- abc", "  de"]);
  assert.deepEqual(wrapText("- ab", 2), ["-", "ab"]);
  assert.deepEqual(wrapText("- ", 8), ["-"]);
});

test("wrapText errors", () => {
  assert.throws(() => wrapText("a", 0), RangeError);
  assert.throws(() => wrapText("a", 2.5), RangeError);
});

test("highlight", () => {
  assert.equal(highlight("Call Bob about the bobcat", ["BOB"], "[", "]"), "Call [Bob] about the [bob]cat");
  assert.equal(highlight("Banana", ["ana"], "<", ">"), "B<anana>");
  assert.equal(highlight("foobar baz", ["bar", "foo"], "[", "]"), "[foobar] baz");
  assert.equal(highlight("a.c abc", ["a.c", ""], "*", "*"), "*a.c* abc");
});

test("taskProgress rollup", () => {
  const input = [t("c", "b", true), t("a", null, true), t("b", "a"), t("d", "b"), t("e", "a", true)];
  assert.deepEqual(taskProgress(input), [
    p("c", 1, 1, 100), p("a", 2, 3, 66), p("b", 1, 2, 50), p("d", 0, 1, 0), p("e", 1, 1, 100),
  ]);
  assert.deepEqual(taskProgress([t("x", "gone", true)]), [p("x", 1, 1, 100)]);
});

test("taskProgress cycles", () => {
  assert.throws(() => taskProgress([t("a", "a")]), Error);
  assert.throws(() => taskProgress([t("a", "b"), t("b", "a")]), Error);
});
