import { test } from "node:test";
import assert from "node:assert/strict";
import { positionAt, offsetAt, applyEdits, adjustRange, toggleLineComment, expandSnippet, evaluateWhen } from "../src/index.ts";

const ed = (start: number, end: number, newText: string) => ({ start, end, newText });
const rg = (start: number, end: number) => ({ start, end });
const pos = (line: number, character: number) => ({ line, character });

test("positionAt handles terminators", () => {
  assert.deepEqual(
    [positionAt("ab\r\ncd", 5), positionAt("ab\r\ncd", 3), positionAt("a\rb\n", 4), positionAt("", 0)],
    [pos(1, 1), pos(0, 2), pos(2, 0), pos(0, 0)],
  );
});

test("positionAt clamps", () => {
  assert.deepEqual([positionAt("ab", -3), positionAt("ab", 50)], [pos(0, 0), pos(0, 2)]);
});

test("offsetAt converts and clamps", () => {
  const t = "ab\r\ncd";
  assert.deepEqual(
    [offsetAt(t, pos(1, 1)), offsetAt(t, pos(0, 99)), offsetAt(t, pos(-1, 1)), offsetAt(t, pos(7, 0)), offsetAt(t, pos(1, -4))],
    [5, 2, 0, 6, 4],
  );
});

test("applyEdits applies against the original without mutating", () => {
  const edits = [ed(6, 11, "there"), ed(0, 1, "J")];
  assert.equal(applyEdits("hello world", edits), "Jello there");
  assert.deepEqual(edits, [ed(6, 11, "there"), ed(0, 1, "J")]);
});

test("applyEdits insertion order and boundaries", () => {
  assert.equal(applyEdits("ac", [ed(1, 1, "x"), ed(1, 1, "y")]), "axyc");
  assert.equal(applyEdits("abcd", [ed(1, 3, "R"), ed(1, 1, "<"), ed(3, 3, ">")]), "a<R>d");
});

test("applyEdits errors", () => {
  const overlap = (e: unknown) => e instanceof Error && !(e instanceof RangeError);
  assert.throws(() => applyEdits("abcd", [ed(0, 3, ""), ed(2, 4, "")]), overlap);
  assert.throws(() => applyEdits("abcd", [ed(0, 3, ""), ed(1, 1, "z")]), overlap);
  for (const bad of [ed(-1, 1, ""), ed(0, 5, ""), ed(3, 2, ""), ed(0.5, 1, "")])
    assert.throws(() => applyEdits("abcd", [bad]), RangeError);
});

test("adjustRange outside the range", () => {
  const r = rg(5, 10);
  assert.deepEqual([adjustRange(r, ed(0, 0, "ab")), adjustRange(r, ed(5, 5, "ab"))], [rg(7, 12), rg(7, 12)]);
  assert.deepEqual(adjustRange(r, ed(10, 10, "ab")), r);
  assert.deepEqual(adjustRange(rg(4, 4), ed(4, 4, "x")), rg(5, 5));
});

test("adjustRange covering, inside and partial", () => {
  const r = rg(5, 10);
  assert.deepEqual([adjustRange(r, ed(5, 10, "new")), adjustRange(r, ed(2, 12, ""))], [null, null]);
  assert.deepEqual(
    [adjustRange(r, ed(5, 7, "abcd")), adjustRange(r, ed(3, 7, "x")), adjustRange(r, ed(8, 13, "zz"))],
    [rg(5, 12), rg(4, 7), rg(5, 8)],
  );
});

test("toggleLineComment comments", () => {
  const input = ["  a", "", "    b"];
  assert.deepEqual(toggleLineComment(input, "//"), ["  // a", "", "  //   b"]);
  assert.deepEqual(input, ["  a", "", "    b"]);
  assert.deepEqual(toggleLineComment(["# a", "b", "   "], "#"), ["# # a", "# b", "   "]);
  assert.deepEqual(toggleLineComment(["\t\ta", "\tb"], "#"), ["\t# \ta", "\t# b"]);
});

test("toggleLineComment uncomments and edge cases", () => {
  assert.deepEqual(toggleLineComment(["  // a", "  //b"], "//"), ["  a", "  b"]);
  assert.deepEqual(toggleLineComment(["//  a // c", " "], "//"), [" a // c", " "]);
  assert.deepEqual(toggleLineComment(["", "  "], "//"), ["", "  "]);
  assert.throws(() => toggleLineComment(["a"], ""), Error);
});

test("expandSnippet mirrors and ordering", () => {
  assert.deepEqual(expandSnippet("for (${1:i} = 0; $1 < $2; $1++) {$0}"), {
    text: "for (i = 0; i < ; i++) {}",
    tabstops: [
      { index: 1, ...rg(5, 6) }, { index: 1, ...rg(12, 13) }, { index: 1, ...rg(18, 19) },
      { index: 2, ...rg(16, 16) }, { index: 0, ...rg(24, 24) },
    ],
  });
  assert.equal(expandSnippet("$1 ${1:ab} ${1:zz}").text, "ab ab ab");
  assert.equal(expandSnippet("[${1:}${1:q}]").text, "[]");
  assert.deepEqual(expandSnippet("${10}$2").tabstops.map((t) => t.index), [2, 10]);
});

test("expandSnippet escapes and literals", () => {
  assert.deepEqual(expandSnippet("cost: \\$5 $x"), { text: "cost: $5 $x", tabstops: [] });
  assert.equal(expandSnippet("${1:a\\}b$2}").text, "a}b$2");
  assert.equal(expandSnippet("a\\\\b \\n \\} \\").text, "a\\b \\n } \\");
  assert.deepEqual(expandSnippet("${1:abc"), { text: "${1:abc", tabstops: [] });
  assert.deepEqual(expandSnippet("${x $3"), { text: "${x ", tabstops: [{ index: 3, ...rg(4, 4) }] });
});

test("evaluateWhen logic", () => {
  assert.deepEqual(
    [
      evaluateWhen("editorFocus && lang == 'python'", { editorFocus: true, lang: "python" }),
      evaluateWhen("!readonly && (tabs != 1 || dirty)", { tabs: 1, dirty: false }),
      evaluateWhen("a || b && c", { a: true }),
      evaluateWhen("!a && b", { a: true, b: false }),
      evaluateWhen("!!n", { n: 0 }),
      evaluateWhen("true", {}),
      evaluateWhen(" \t", {}),
    ],
    [true, false, true, false, false, false, true],
  );
});

test("evaluateWhen comparisons", () => {
  assert.deepEqual(
    [
      evaluateWhen("n==3", { n: 3 }),
      evaluateWhen("ext == .d-ts", { ext: ".d-ts" }),
      evaluateWhen("x == ''", {}),
      evaluateWhen("x != undefined", {}),
      evaluateWhen("t == 'a && (b)'", { t: "a && (b)" }),
      evaluateWhen("!(a == b)", { a: "b", b: "z" }),
    ],
    [true, true, false, true, true, false],
  );
});

test("evaluateWhen syntax errors", () => {
  for (const bad of ["!a == b", "a = b", "a &&", "(a", "a b", "a == 'x", "'a' == b", "a == b == c", "a || (", "1a", "a-b", "()"])
    assert.throws(() => evaluateWhen(bad, { a: true }), SyntaxError, bad);
});
