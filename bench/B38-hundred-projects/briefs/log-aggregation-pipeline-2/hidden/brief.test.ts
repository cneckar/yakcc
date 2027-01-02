import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLogfmt, groupMultiline, fingerprint, sessionize, mergeRollups, reorder } from "../src/index.ts";

const ev = (s: string) => { const [id, ts] = s.split("@"); return { id, ts: Number(ts) }; };
const evs = (...s: string[]) => s.map(ev);

test("logfmt pairs, flags and empty values", () => {
  assert.deepEqual(parseLogfmt('level=info msg="user logged in" cached'), { level: "info", msg: "user logged in", cached: "true" });
  assert.deepEqual(parseLogfmt(" \tq=a=b \t empty= n=1 n=2  "), { q: "a=b", empty: "", n: "2" });
  assert.deepEqual(parseLogfmt("  \t "), {});
});

test("logfmt escapes", () => {
  assert.deepEqual(parseLogfmt(String.raw`m="say \"hi\" \\ a\nb\tc \x"`), { m: 'say "hi" \\ a\nb\tc \\x' });
  assert.deepEqual(parseLogfmt(String.raw`p=C:\new`), { p: String.raw`C:\new` });
});

test("logfmt errors", () => {
  for (const bad of ['msg="oops', "=1", '"a"=1', 'a"b=1', 'a=b"c', 'a="b"c']) {
    assert.throws(() => parseLogfmt(bad), SyntaxError, bad);
  }
});

test("multiline grouping", () => {
  assert.deepEqual(groupMultiline(["Error: boom", "  at a()", "Caused by: io", "ok"]), [
    { line: 1, head: "Error: boom", continuation: ["  at a()", "Caused by: io"] },
    { line: 4, head: "ok", continuation: [] },
  ]);
  assert.deepEqual(groupMultiline(["a\r", "  ", "  b", "\tc\r"]), [
    { line: 1, head: "a", continuation: [] },
    { line: 3, head: "  b", continuation: ["\tc"] },
  ]);
  assert.deepEqual(groupMultiline(["x", "", "Caused by: y", "Caused by:z"]), [
    { line: 1, head: "x", continuation: [] },
    { line: 3, head: "Caused by: y", continuation: [] },
    { line: 4, head: "Caused by:z", continuation: [] },
  ]);
  assert.deepEqual(groupMultiline([]), []);
});

test("fingerprint", () => {
  assert.equal(fingerprint("User 42 from 10.0.0.1:8080 took  15ms."), "User <num> from <ip> took <num>ms.");
  assert.equal(fingerprint("(id=550E8400-e29b-41d4-a716-446655440000, ptr=0x1F) v2 300.1.1.1"), "(id=<uuid>, ptr=<hex>) v2 300.1.1.1");
  assert.equal(fingerprint(`["-3.5s"] 90% 2KB 7MB 5GB`), `["<num>s"] <num>% <num>KB <num>MB 5GB`);
  assert.equal(fingerprint("a=b=1 n=1 #5"), "a=b=1 n=<num> #5");
  assert.equal(fingerprint(" \t "), "");
});

test("sessionize", () => {
  const input = [{ user: "b", ts: 100 }, { user: "a", ts: 100 }, { user: "a", ts: 160 }, { user: "a", ts: 111 }];
  const copy = structuredClone(input);
  assert.deepEqual(sessionize(input, 49), [
    { user: "a", start: 100, end: 160, count: 3 },
    { user: "b", start: 100, end: 100, count: 1 },
  ]);
  assert.deepEqual(input, copy);
  assert.deepEqual(sessionize([{ user: "a", ts: 0 }, { user: "a", ts: 10 }, { user: "a", ts: 21 }], 10), [
    { user: "a", start: 0, end: 10, count: 2 },
    { user: "a", start: 21, end: 21, count: 1 },
  ]);
  assert.deepEqual(sessionize([{ user: "a", ts: 5 }, { user: "B", ts: 5 }, { user: "a", ts: 5 }], 0), [
    { user: "B", start: 5, end: 5, count: 1 },
    { user: "a", start: 5, end: 5, count: 2 },
  ]);
  assert.throws(() => sessionize([], -1), RangeError);
  assert.throws(() => sessionize([], Infinity), RangeError);
});

test("mergeRollups", () => {
  const parts = [
    [{ key: "b", count: 1, sum: 5, min: 5, max: 5 }],
    [{ key: "a", count: 2, sum: 3, min: 1, max: 2 }, { key: "b", count: 2, sum: 4, min: 1, max: 3 }],
  ];
  const copy = structuredClone(parts);
  assert.deepEqual(mergeRollups(parts), [
    { key: "a", count: 2, sum: 3, min: 1, max: 2 },
    { key: "b", count: 3, sum: 9, min: 1, max: 5 },
  ]);
  assert.deepEqual(parts, copy);
  assert.deepEqual(mergeRollups([[{ key: "x", count: 0, sum: 0, min: 0, max: 0 }], []]), []);
  assert.deepEqual(mergeRollups([[
    { key: "a", count: 0, sum: 0, min: 0, max: 0 },
    { key: "a", count: 1, sum: 7, min: 7, max: 7 },
    { key: "Z", count: 1, sum: -2, min: -2, max: -2 },
  ]]), [
    { key: "Z", count: 1, sum: -2, min: -2, max: -2 },
    { key: "a", count: 1, sum: 7, min: 7, max: 7 },
  ]);
});

test("reorder", () => {
  assert.deepEqual(reorder(evs("a@10", "b@8", "c@15", "d@9", "e@13"), 5), {
    batches: [evs("b@8", "a@10"), evs("e@13", "c@15")], late: evs("d@9"),
  });
  assert.deepEqual(reorder(evs("a@1", "b@2", "c@2", "d@1"), 0), {
    batches: [evs("a@1"), evs("b@2"), evs("c@2")], late: evs("d@1"),
  });
  const input = evs("z@5", "y@5", "x@1", "w@0");
  assert.deepEqual(reorder(input, 100), { batches: [evs("w@0", "x@1", "z@5", "y@5")], late: [] });
  assert.deepEqual(input, evs("z@5", "y@5", "x@1", "w@0"));
  assert.deepEqual(reorder([], 3), { batches: [], late: [] });
  assert.throws(() => reorder([], -1), RangeError);
  assert.throws(() => reorder([], NaN), RangeError);
});
