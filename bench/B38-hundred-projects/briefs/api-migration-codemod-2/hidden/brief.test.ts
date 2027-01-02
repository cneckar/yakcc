import { test } from "node:test";
import assert from "node:assert/strict";
import { positionAt, applyEdits, partitionEdits, reindent, fillTemplate, planMigrations, summarizeRun } from "../src/index.ts";

const ed = (start: number, end: number, text = "!") => ({ start, end, text });
const conflict = { name: "EditConflictError" };
const missing = { name: "MissingCaptureError" };

test("positionAt lines, columns and range", () => {
  assert.deepEqual(positionAt("ab\ncd", 2), { line: 1, column: 3 });
  assert.deepEqual(positionAt("a\r\nb\rc", 5), { line: 2, column: 3 });
  assert.deepEqual(positionAt("a\n", 2), { line: 2, column: 1 });
  assert.throws(() => positionAt("ab", 3), RangeError);
});

test("applyEdits ordering, touching ranges and duplicates", () => {
  assert.equal(applyEdits("abc", [ed(1, 2, "X"), ed(2, 2, ">"), ed(1, 1, "<")]), "a<X>c");
  assert.equal(applyEdits("abcd", [ed(2, 4, "Y"), ed(0, 2, "X")]), "XY");
  assert.equal(applyEdits("abc", [ed(1, 1, "+"), ed(1, 1, "+")]), "a+bc");
});

test("applyEdits conflicts and invalid edits", () => {
  assert.throws(() => applyEdits("abcd", [ed(0, 2), ed(1, 3)]), conflict);
  assert.throws(() => applyEdits("abcd", [ed(0, 3), ed(1, 1)]), conflict);
  assert.throws(() => applyEdits("abcd", [ed(1, 1, "x"), ed(1, 1, "y")]), conflict);
  assert.throws(() => applyEdits("abcd", [ed(0, 2), ed(1, 3), ed(3, 9)]), RangeError);
  assert.throws(() => applyEdits("abcd", [ed(2, 1)]), RangeError);
});

test("partitionEdits next-line, same line and input order", () => {
  const src = "a // codemod-ignore-next-line\nb\nc //codemod-ignore-line";
  const a = ed(0, 1), b = ed(30, 31), c = ed(32, 33);
  assert.deepEqual(partitionEdits(src, [c, a, b]), { kept: [a], skipped: [c, b] });
});

test("partitionEdits blocks", () => {
  const src = "x\n// codemod-ignore-start\n// codemod-ignore-start\ny\n// codemod-ignore-end\nz";
  const at = src.indexOf("\ny") + 1;
  const x = ed(0, 1), y = ed(at, at + 1), z = ed(src.length - 1, src.length);
  assert.deepEqual(partitionEdits(src, [x, y, z]), { kept: [x, z], skipped: [y] });
  const open = "// codemod-ignore-end\nq\n// codemod-ignore-start\nr";
  const q = ed(22, 23), r = ed(open.length, open.length);
  assert.deepEqual(partitionEdits(open, [q, r]), { kept: [q], skipped: [r] });
});

test("partitionEdits whole file and non-directives", () => {
  const e = ed(0, 1);
  assert.deepEqual(partitionEdits("a\nb\n// codemod-ignore-file", [e]), { kept: [], skipped: [e] });
  assert.deepEqual(partitionEdits("a /* codemod-ignore-file */ // codemod-ignore-lines", [e]), { kept: [e], skipped: [] });
  assert.deepEqual(partitionEdits('a = "// codemod-ignore-line "', [e]).skipped, [e]);
});

test("partitionEdits multi-line edits", () => {
  const src = "a\nb // codemod-ignore-line";
  const into = ed(0, 3), upto = ed(0, 2);
  assert.deepEqual(partitionEdits(src, [into, upto]), { kept: [upto], skipped: [into] });
  assert.throws(() => partitionEdits(src, [ed(0, 99)]), RangeError);
});

test("reindent", () => {
  assert.equal(reindent("if (x) {\n    old();\n}", 13, "next({\n  a: 1,\n})"), "next({\n      a: 1,\n    })");
  assert.equal(reindent("\told();", 0, "f(\nx,\n  \n)"), "f(\n\tx,\n\n\t)");
  assert.equal(reindent("  a", 2, "  f(\r\n\tx\n  y)"), "  f(\n  \tx\n    y)");
  assert.equal(reindent("a\r\n  b", 5, "f(\n)"), "f(\r\n  )");
  assert.throws(() => reindent("a", 2, "b"), RangeError);
});

test("fillTemplate", () => {
  assert.equal(fillTemplate("`$${id}-$x`", { x: "$y" }), "`${id}-$y`");
  assert.equal(fillTemplate("$1ab $ab", { "1": "one", ab: "", extra: "z" }), "oneab ");
  assert.equal(fillTemplate("$ ${ ${a.b} ${1a} $", {}), "$ ${ ${a.b} ${1a} $");
  assert.throws(() => fillTemplate("$ab", { a: "1" }), missing);
  assert.throws(() => fillTemplate("${toString}", {}), missing);
});

test("planMigrations", () => {
  const m = [
    { id: "b", version: "2.10.0" }, { id: "a", version: "2.9.0" }, { id: "z", version: "1.0.0" },
    { id: "B", version: "2.10.0" }, { id: "n", version: "3.0.0" },
  ];
  assert.deepEqual(planMigrations(m, "1.0.0", "2.10.0"), ["a", "B", "b"]);
  assert.deepEqual(planMigrations(m, "2.9.0", "2.9.0"), []);
  assert.throws(() => planMigrations([], "2.0.0", "1.0.0"), RangeError);
  assert.throws(() => planMigrations([], "1.0", "2.0.0"), RangeError);
  assert.throws(() => planMigrations([{ id: "a", version: "v9.0.0" }], "1.0.0", "2.0.0"), RangeError);
  assert.throws(() => planMigrations([{ id: "a", version: "9.0.0" }, { id: "a", version: "9.0.0" }], "1.0.0", "2.0.0"), Error);
});

test("summarizeRun", () => {
  assert.equal(
    summarizeRun([{ path: "a.ts", status: "changed", applied: 1, skipped: 0 }]),
    "1 file: 1 changed, 0 unchanged, 0 errored\n1 edit applied, 0 skipped\n  M a.ts (1 applied)",
  );
  assert.equal(
    summarizeRun([
      { path: "d", status: "error", applied: 5, skipped: 5 },
      { path: "c", status: "unchanged", applied: 0, skipped: 2 },
      { path: "b", status: "unchanged", applied: 0, skipped: 0 },
      { path: "a", status: "changed", applied: 3, skipped: 1 },
      { path: "B", status: "error", applied: 0, skipped: 0, message: "boom\r\ntrace" },
    ]),
    "5 files: 1 changed, 2 unchanged, 2 errored\n3 edits applied, 3 skipped\n  E B: boom\n  M a (3 applied, 1 skipped)\n  S c (2 skipped)\n  E d: unknown error",
  );
});
