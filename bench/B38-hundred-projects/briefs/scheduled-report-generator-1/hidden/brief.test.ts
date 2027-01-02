import { test } from "node:test";
import assert from "node:assert/strict";
import { nextRun, reportPeriod, summarize, formatValue, toCsv, renderTemplate, parseRecipients } from "../src/index.ts";

const T = "2025-01-01T00:00:00.000Z";

test("nextRun daily", () => {
  const s = { frequency: "daily" as const, hour: 6, minute: 30, weekday: 99 };
  assert.equal(nextRun(s, "2025-03-10T06:30:00.000Z"), "2025-03-11T06:30:00.000Z");
  assert.equal(nextRun(s, "2025-03-10T06:29:59.999Z"), "2025-03-10T06:30:00.000Z");
});
test("nextRun weekly", () => {
  const s = { frequency: "weekly" as const, hour: 9, minute: 0, weekday: 1 };
  assert.equal(nextRun(s, "2025-03-10T09:00:00.000Z"), "2025-03-17T09:00:00.000Z");
  assert.equal(nextRun(s, "2024-12-31T00:00:00.000Z"), "2025-01-06T09:00:00.000Z");
});
test("nextRun monthly", () => {
  const s = { frequency: "monthly" as const, hour: 8, minute: 0, dayOfMonth: 31 };
  assert.equal(nextRun(s, "2025-02-28T08:00:00.000Z"), "2025-03-31T08:00:00.000Z");
  assert.equal(nextRun(s, "2024-12-31T09:00:00.000Z"), "2025-01-31T08:00:00.000Z");
  assert.equal(nextRun(s, "2025-04-01T00:00:00.000Z"), "2025-04-30T08:00:00.000Z");
});
test("nextRun errors", () => {
  assert.throws(() => nextRun({ frequency: "daily", hour: 24, minute: 0 }, T), RangeError);
  assert.throws(() => nextRun({ frequency: "daily", hour: 1, minute: 1.5 }, T), RangeError);
  assert.throws(() => nextRun({ frequency: "weekly", hour: 1, minute: 0 }, T), RangeError);
  assert.throws(() => nextRun({ frequency: "monthly", hour: 1, minute: 0, dayOfMonth: 0 }, T), RangeError);
});
test("reportPeriod", () => {
  assert.deepEqual(reportPeriod("daily", T), { start: "2024-12-31", end: "2024-12-31" });
  assert.deepEqual(reportPeriod("weekly", "2025-03-09T23:00:00.000Z"), { start: "2025-02-24", end: "2025-03-02" });
  assert.deepEqual(reportPeriod("weekly", "2025-03-10T00:00:00.000Z"), { start: "2025-03-03", end: "2025-03-09" });
  assert.deepEqual(reportPeriod("monthly", "2024-03-31T00:00:00.000Z"), { start: "2024-02-01", end: "2024-02-29" });
  assert.deepEqual(reportPeriod("monthly", "2025-01-15T00:00:00.000Z"), { start: "2024-12-01", end: "2024-12-31" });
});
test("summarize", () => {
  const rows = [{ r: "b", v: 0.1 }, { r: "", v: 1 }, { r: "a", v: "7" }, { r: "b", v: 0.2 }, { v: NaN }, { r: "Z", v: 2 }];
  assert.deepEqual(summarize(rows, "r", ["v"]), {
    groups: [
      { key: "Z", count: 1, sums: { v: 2 } },
      { key: "a", count: 1, sums: { v: 0 } },
      { key: "b", count: 2, sums: { v: 0.3 } },
      { key: "(none)", count: 2, sums: { v: 1 } },
    ],
    totals: { count: 6, sums: { v: 3.3 } },
  });
  assert.deepEqual(summarize([], "r", ["v"]), { groups: [], totals: { count: 0, sums: { v: 0 } } });
});
test("formatValue", () => {
  assert.equal(formatValue(-1234.5, "currency"), "-$1,234.50");
  assert.equal(formatValue(-0.001, "currency"), "$0.00");
  assert.equal(formatValue(12.5, "percent"), "1,250.0%");
  assert.equal(formatValue(-2.5, "integer"), "-3");
  assert.equal(formatValue(-0.2, "integer"), "0");
  assert.equal(formatValue("5", "integer"), "");
  assert.equal(formatValue(Infinity, "currency"), "");
  assert.equal(formatValue(null, "text"), "");
  assert.equal(formatValue(42, "text"), "42");
});
test("toCsv", () => {
  const cols = [{ key: "n", header: "Name" }, { key: "q", header: "@Qty" }];
  assert.equal(
    toCsv(cols, [{ n: 'say "hi", ok', q: -2, x: 1 }, { n: "-5\nx", q: false }, { n: " a ", q: null }, { n: "+1" }]),
    'Name,\'@Qty\r\n"say ""hi"", ok",-2\r\n"\'-5\nx",false\r\n a ,\r\n\'+1,\r\n',
  );
  assert.throws(() => toCsv([], []), RangeError);
});
test("renderTemplate", () => {
  assert.equal(renderTemplate("{{ a }}-{{a}} {x} {{}} {{a-b}}", { a: 0 }), "0-0 {x} {{}} {{a-b}}");
  assert.equal(renderTemplate("{{a}}", { a: "{{b}}" }), "{{b}}");
  assert.throws(() => renderTemplate("{{missing}}", {}), /missing/);
  assert.throws(() => renderTemplate("{{toString}}", {}), /toString/);
});
test("parseRecipients", () => {
  assert.deepEqual(parseRecipients("Ann <Ann@Example.com>; bob@x.io,, ann@example.com\n"),
    { valid: ["ann@example.com", "bob@x.io"], invalid: [] });
  assert.deepEqual(parseRecipients(" Nobody ,a@b, a@@b.com, a@b..com, @x.com, a b@x.com, Nobody, Z <bad>, c@d.org"),
    { valid: ["c@d.org"], invalid: ["Nobody", "a@b", "a@@b.com", "a@b..com", "@x.com", "a b@x.com", "Nobody", "Z <bad>"] });
});
