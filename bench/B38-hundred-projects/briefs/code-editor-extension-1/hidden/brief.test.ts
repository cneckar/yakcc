import { test } from "node:test";
import assert from "node:assert/strict";
import {
  positionAt, offsetAt, applyEdits, toggleLineComment, getCompletions,
  expandSnippet, findDiagnostics, resolveSettings,
} from "../src/index.ts";

const pos = (line: number, character: number) => ({ line, character });
const edit = (a: number, b: number, newText: string) => ({ range: { start: pos(0, a), end: pos(0, b) }, newText });
const diag = (line: number, start: number, end: number, code: string) =>
  ({ line, start, end, code, severity: code === "trailing-whitespace" ? "warning" : "info" });
const stop = (index: number, start: number, end: number) => ({ index, start, end });

test("positionAt", () => {
  assert.deepEqual(positionAt("ab\ncd", 4), pos(1, 1));
  assert.deepEqual(positionAt("ab\r\ncd", 3), pos(0, 2));
  assert.deepEqual([positionAt("a\rb\n", -5), positionAt("a\rb\n", 99)], [pos(0, 0), pos(1, 0)]);
});

test("offsetAt", () => {
  assert.equal(offsetAt("ab\r\ncd", pos(1, 1)), 5);
  assert.equal(offsetAt("ab\r\ncd", pos(0, 99)), 2);
  assert.deepEqual([offsetAt("ab\ncd", pos(-1, 1)), offsetAt("ab\ncd", pos(7, 0)), offsetAt("ab\ncd", pos(1, -3))], [0, 5, 3]);
});

test("applyEdits", () => {
  const edits = [edit(6, 11, "there"), edit(0, 5, "hi")];
  const copy = structuredClone(edits);
  assert.equal(applyEdits("hello world", edits), "hi there");
  assert.deepEqual(edits, copy);
  assert.equal(applyEdits("ac", [edit(1, 1, "1"), edit(1, 1, "2")]), "a12c");
  assert.equal(applyEdits("abcd", [edit(1, 3, "X"), edit(1, 1, "<"), edit(3, 3, ">")]), "a<X>d");
  assert.equal(applyEdits("abcd", [edit(0, 2, "x"), edit(2, 99, "y")]), "xy");
  assert.throws(() => applyEdits("abcd", [edit(0, 2, "x"), edit(1, 3, "y")]), RangeError);
  assert.throws(() => applyEdits("abcd", [edit(0, 3, "x"), edit(2, 2, "y")]), RangeError);
  assert.throws(() => applyEdits("abcd", [edit(3, 1, "x")]), RangeError);
});

test("toggleLineComment", () => {
  const input = ["  a", "", "    b"];
  assert.deepEqual(toggleLineComment(input, "//"), ["  // a", "", "  //   b"]);
  assert.deepEqual(input, ["  a", "", "    b"]);
  assert.deepEqual(toggleLineComment(["  // a", "  //b", " "], "//"), ["  a", "  b", " "]);
  assert.deepEqual(toggleLineComment(["#  a", "b"], "#"), ["# #  a", "# b"]);
  assert.deepEqual(toggleLineComment(["", "\t"], "#"), ["", "\t"]);
  assert.throws(() => toggleLineComment(["a"], ""), Error);
});

test("getCompletions", () => {
  assert.deepEqual(getCompletions("x = get", 7, ["gate", "GetAll", "getB", "getA", "set", "getA"]),
    { replaceStart: 4, replaceEnd: 7, items: ["getA", "getB", "GetAll"] });
  assert.deepEqual(getCompletions("gt", 2, ["get", "agt", "gt2", "Gut"]),
    { replaceStart: 0, replaceEnd: 2, items: ["gt2", "get", "Gut"] });
  assert.deepEqual(getCompletions("a.", 50, ["b", "_c", "B", "a"]),
    { replaceStart: 2, replaceEnd: 2, items: ["_c", "a", "B", "b"] });
  assert.deepEqual(getCompletions("$fo bar", 3, ["$foo", "foo"]),
    { replaceStart: 0, replaceEnd: 3, items: ["$foo"] });
});

test("expandSnippet", () => {
  assert.deepEqual(expandSnippet("for ${1:i} of $2 { $1$0 }"), {
    text: "for i of  { i }",
    tabStops: [stop(1, 4, 5), stop(1, 12, 13), stop(2, 9, 9), stop(0, 13, 13)],
  });
  assert.deepEqual(expandSnippet("\\$1 costs $ ${2:a\\}b}"), { text: "$1 costs $ a}b", tabStops: [stop(2, 11, 14)] });
  assert.deepEqual(expandSnippet("$12 ${12:x} ${12:y}"), {
    text: "x x x",
    tabStops: [stop(12, 0, 1), stop(12, 2, 3), stop(12, 4, 5)],
  });
  assert.deepEqual(expandSnippet("${1:$2} ${3:}"), { text: "$2 ", tabStops: [stop(1, 0, 2), stop(3, 3, 3)] });
  assert.deepEqual(expandSnippet("${1:ab \\n \\\\ \\"), { text: "${1:ab \\n \\ \\", tabStops: [] });
});

test("findDiagnostics", () => {
  const o = { maxLineLength: 0, todoWords: ["TODO"] };
  assert.deepEqual(findDiagnostics("// TODO: x  ", o), [diag(0, 3, 7, "todo"), diag(0, 10, 12, "trailing-whitespace")]);
  assert.deepEqual(findDiagnostics("// lint-disable-next-line todo\nTODO ", o), [diag(1, 4, 5, "trailing-whitespace")]);
  assert.deepEqual(findDiagnostics("TODOS todo _TODO TODO,TODO\r\n \t", o),
    [diag(0, 17, 21, "todo"), diag(0, 22, 26, "todo"), diag(1, 0, 2, "trailing-whitespace")]);
  assert.deepEqual(findDiagnostics("abcd\nabcdef", { maxLineLength: 4, todoWords: [] }), [diag(1, 4, 6, "line-too-long")]);
  assert.deepEqual(findDiagnostics("TODO lint-disable-line */ \nTODO", o), [diag(1, 0, 4, "todo")]);
  assert.deepEqual(findDiagnostics("// lint-disable-next-line todo, trailing-whitespace\nTODO abc ", { maxLineLength: 60, todoWords: ["TODO"] }), []);
});

test("resolveSettings", () => {
  assert.deepEqual(resolveSettings([{ maxLineLength: 80 }, { maxLineLength: -1, tabs: true }]), {
    settings: { maxLineLength: 80, todoWords: ["TODO", "FIXME"], commentToken: "//" },
    warnings: ["1:maxLineLength", "1:tabs"],
  });
  assert.deepEqual(resolveSettings([null, "x", { todoWords: ["XXX", "XXX"], commentToken: "#" }]), {
    settings: { maxLineLength: 100, todoWords: ["XXX"], commentToken: "#" },
    warnings: ["1:*"],
  });
  assert.deepEqual(resolveSettings([undefined, [], { commentToken: "a b", todoWords: ["ok", ""], maxLineLength: 1.5 }]).warnings,
    ["1:*", "2:commentToken", "2:todoWords", "2:maxLineLength"]);
  assert.deepEqual(resolveSettings([{ maxLineLength: 0, todoWords: [] }, { maxLineLength: undefined }]), {
    settings: { maxLineLength: 0, todoWords: [], commentToken: "//" },
    warnings: [],
  });
  resolveSettings([]).settings.todoWords.push("Z");
  assert.deepEqual(resolveSettings([]).settings.todoWords, ["TODO", "FIXME"]);
});
