import { test } from "node:test";
import assert from "node:assert/strict";
import { paginate, toCsv, sheetNames, resolveRecipients, renderTemplate, batchAttachments, nextRetryAt } from "../src/index.ts";

const g = (title: string, ...rows: string[]) => ({ title, rows });
const f = (name: string, size: number) => ({ name, size });

test("paginate", () => {
  assert.deepEqual(paginate([g("A", "1", "2", "3", "4", "5")], 3), [["A", "1", "2"], ["A (cont.)", "3", "4"], ["A (cont.)", "5"]]);
  assert.deepEqual(paginate([g("A", "1"), g("E"), g("B", "2")], 5), [["A", "1", "", "B", "2"]]);
  assert.deepEqual(paginate([g("A", "1"), g("B", "2")], 4), [["A", "1"], ["B", "2"]]);
  assert.deepEqual(paginate([g("E")], 5), []);
  assert.throws(() => paginate([], 1), RangeError);
  assert.throws(() => paginate([], 2.5), RangeError);
});

test("toCsv", () => {
  assert.equal(toCsv(["name", "qty"], [["Bolt, M4", -5], ["=SUM(A1)", null]]), 'name,qty\r\n"Bolt, M4",-5\r\n\'=SUM(A1),\r\n');
  assert.equal(toCsv(["a", "b", "c"], [[true, false, NaN], [" x", 'say "hi"', "l1\nl2"]]), 'a,b,c\r\nTRUE,FALSE,\r\n" x","say ""hi""","l1\nl2"\r\n');
  assert.equal(toCsv(["-h"], [["+1"], ["@x"], ["\ty"], ["\rz"]]), "'-h\r\n'+1\r\n'@x\r\n'\ty\r\n\"'\rz\"\r\n");
  assert.throws(() => toCsv([], []), RangeError);
  assert.throws(() => toCsv(["a"], [["1", "2"]]), RangeError);
});

test("sheetNames", () => {
  assert.deepEqual(sheetNames(["Q1/Q2", "q1_q2", ""]), ["Q1_Q2", "q1_q2 (2)", "Sheet"]);
  assert.deepEqual(sheetNames([" 'Sales' ", "Sales", "sales"]), ["Sales", "Sales (2)", "sales (3)"]);
  assert.deepEqual(sheetNames(["[a]:*?\\"]), ["_a_____"]);
  assert.deepEqual(sheetNames(["a".repeat(30) + " bcd"]), ["a".repeat(30)]);
  const long = "x".repeat(26) + " yyyyyyyy";
  assert.deepEqual(sheetNames([long, long]), ["x".repeat(26) + " yyyy", "x".repeat(26) + " (2)"]);
});

test("resolveRecipients", () => {
  assert.deepEqual(resolveRecipients({ to: ["Ann <Ann@Example.com>; bob@x.io", " "], cc: ["ann@example.com, carl@x.io"] }),
    { to: ["ann@example.com", "bob@x.io"], cc: ["carl@x.io"], bcc: [], invalid: [] });
  assert.deepEqual(resolveRecipients({ to: ["< a@b.co >", "Bad@Host"], cc: ["d@e.fg"], bcc: ["D@E.FG", "a@@b.co", "x@b..co", "Bad@Host"] }),
    { to: ["a@b.co"], cc: ["d@e.fg"], bcc: [], invalid: ["Bad@Host", "a@@b.co", "x@b..co", "Bad@Host"] });
  assert.throws(() => resolveRecipients({ to: ["nope"], cc: ["a@b.co"] }), Error);
});

test("renderTemplate", () => {
  assert.equal(renderTemplate("Sales {month} ({count} rows)", { month: "May", count: 3 }), "Sales May (3 rows)");
  assert.equal(renderTemplate("{{month}} = {month}", { month: "May" }), "{month} = May");
  assert.equal(renderTemplate("{{{a}}} { a } {1} {", { a: "{b}" }), "{{b}} { a } {1} {");
  assert.throws(() => renderTemplate("{missing}", {}), /missing/);
  assert.throws(() => renderTemplate("{toString}", {}), /toString/);
});

test("batchAttachments", () => {
  assert.deepEqual(batchAttachments([f("a", 3), f("b", 3), f("c", 1)], 8), { batches: [["a", "b"], ["c"]], oversized: [] });
  assert.deepEqual(batchAttachments([f("a", 3), f("big", 100), f("b", 2)], 8), { batches: [["a", "b"]], oversized: ["big"] });
  assert.deepEqual(batchAttachments([f("big", 7)], 8), { batches: [], oversized: ["big"] });
  assert.throws(() => batchAttachments([], 0), RangeError);
  assert.throws(() => batchAttachments([f("a", -1)], 8), RangeError);
});

test("nextRetryAt", () => {
  const p = { baseMs: 500, maxMs: 1500, maxAttempts: 5 };
  assert.equal(nextRetryAt(1, 421, 1000, p), 1500);
  assert.equal(nextRetryAt(2, 499, 1000, p), 2000);
  assert.equal(nextRetryAt(3, null, 1000, p), 2500);
  assert.equal(nextRetryAt(5, 421, 1000, p), null);
  assert.equal(nextRetryAt(1, 550, 1000, p), null);
  assert.equal(nextRetryAt(1, 250, 1000, p), null);
  assert.throws(() => nextRetryAt(0, 421, 1000, p), RangeError);
});
