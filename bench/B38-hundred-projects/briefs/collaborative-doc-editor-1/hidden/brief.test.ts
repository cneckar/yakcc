import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyOp, invertOp, transformOp, transformSelection, toggleMark, adjustMarks, toSegments,
} from "../src/index.ts";

const ins = (pos: number, text: string) => ({ type: "insert" as const, pos, text });
const del = (pos: number, length: number) => ({ type: "delete" as const, pos, length });
const b = (start: number, end: number) => ({ type: "bold" as const, start, end });
const i = (start: number, end: number) => ({ type: "italic" as const, start, end });
const at = (anchor: number, head = anchor) => ({ anchor, head });

test("applyOp", () => {
  assert.equal(applyOp("helo", ins(3, "l")), "hello");
  assert.equal(applyOp("hello", del(1, 3)), "ho");
  assert.throws(() => applyOp("hi", ins(3, "!")), RangeError);
  assert.throws(() => applyOp("hi", del(1, 2)), RangeError);
  assert.throws(() => applyOp("hi", ins(0.5, "")), RangeError);
});

test("invertOp", () => {
  assert.deepEqual(invertOp("ab", ins(1, "XY")), del(1, 2));
  assert.deepEqual(invertOp("hello", del(1, 3)), ins(1, "ell"));
  assert.throws(() => invertOp("ab", del(1, 5)), RangeError);
});

test("transformOp inserts", () => {
  assert.deepEqual(transformOp(ins(2, "A"), ins(2, "BB"), false), [ins(4, "A")]);
  assert.deepEqual(transformOp(ins(2, "A"), ins(2, "BB"), true), [ins(2, "A")]);
  assert.deepEqual(transformOp(ins(5, "A"), ins(1, "BB"), true), [ins(7, "A")]);
  assert.deepEqual(transformOp(ins(1, "A"), ins(5, "BB"), false), [ins(1, "A")]);
  assert.deepEqual(transformOp(ins(4, "A"), del(1, 5), true), [ins(1, "A")]);
  assert.deepEqual(transformOp(ins(6, "A"), del(1, 5), false), [ins(1, "A")]);
});

test("transformOp deletes", () => {
  assert.deepEqual(transformOp(del(1, 4), ins(3, "XY"), true), [del(1, 2), del(3, 2)]);
  assert.deepEqual(transformOp(del(1, 4), ins(1, "XY"), true), [del(3, 4)]);
  assert.deepEqual(transformOp(del(1, 4), ins(5, "XY"), false), [del(1, 4)]);
  assert.deepEqual(transformOp(del(2, 4), del(0, 3), true), [del(0, 3)]);
  assert.deepEqual(transformOp(del(2, 2), del(1, 5), false), []);
});

test("transformOp empty operations", () => {
  assert.deepEqual(transformOp(ins(2, ""), ins(0, "a"), true), []);
  assert.deepEqual(transformOp(del(1, 4), ins(3, ""), true), [del(1, 4)]);
});

test("transformSelection", () => {
  assert.deepEqual(transformSelection(at(3), ins(3, "ab"), true), at(5));
  assert.deepEqual(transformSelection(at(3), ins(3, "ab"), false), at(3));
  assert.deepEqual(transformSelection(at(2, 6), ins(4, "ab"), false), at(2, 8));
  assert.deepEqual(transformSelection(at(8, 2), del(1, 4), false), at(4, 1));
});

test("toggleMark", () => {
  assert.deepEqual(toggleMark([b(0, 3)], "bold", 2, 6), [b(0, 6)]);
  assert.deepEqual(toggleMark([b(0, 10)], "bold", 3, 5), [b(0, 3), b(5, 10)]);
  assert.deepEqual(toggleMark([b(3, 5), b(0, 3)], "bold", 0, 5), []);
  assert.deepEqual(toggleMark([i(0, 4)], "bold", 0, 4), [b(0, 4), i(0, 4)]);
  assert.deepEqual(toggleMark([i(5, 6), b(2, 2), b(0, 1), b(1, 2)], "bold", 3, 3), [b(0, 2), i(5, 6)]);
  assert.throws(() => toggleMark([], "bold", 3, 2), RangeError);
});

test("adjustMarks", () => {
  assert.deepEqual(adjustMarks([b(2, 5)], ins(5, "xx")), [b(2, 7)]);
  assert.deepEqual(adjustMarks([b(2, 5)], ins(2, "xx")), [b(4, 7)]);
  assert.deepEqual(adjustMarks([b(2, 5), b(3, 3)], ins(6, "xx")), [b(2, 5)]);
  assert.deepEqual(adjustMarks([i(0, 2), i(4, 6)], del(2, 2)), [i(0, 4)]);
  assert.deepEqual(adjustMarks([b(2, 4), i(3, 8)], del(1, 4)), [i(1, 4)]);
});

test("toSegments", () => {
  assert.deepEqual(toSegments("abcd", [i(1, 9), b(2, 3)]), [
    { text: "a", marks: [] }, { text: "b", marks: ["italic"] },
    { text: "c", marks: ["bold", "italic"] }, { text: "d", marks: ["italic"] },
  ]);
  assert.deepEqual(toSegments("abcd", [b(2, 4), b(0, 2), b(1, 3)]), [{ text: "abcd", marks: ["bold"] }]);
  assert.deepEqual(toSegments("", [b(0, 2)]), []);
});

test("arguments are not modified", () => {
  const marks = [b(2, 5), b(0, 3)];
  toggleMark(marks, "bold", 1, 2);
  adjustMarks(marks, ins(0, "x"));
  assert.deepEqual(marks, [b(2, 5), b(0, 3)]);
});
