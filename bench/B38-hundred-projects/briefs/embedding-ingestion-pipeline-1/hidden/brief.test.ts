import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeText, chunkText, buildRecords, planSync, batchTexts, normalizeVector, retryDelay,
} from "../src/index.ts";

const pieces = (t: string, maxChars: number, overlap: number) =>
  chunkText(t, { maxChars, overlap }).map((c) => c.text);
const close = (a: number[], b: number[]) => {
  assert.equal(a.length, b.length);
  a.forEach((x, i) => assert.ok(Math.abs(x - b[i]!) < 1e-9, `${a} != ${b}`));
};

test("normalizeText: line endings, spaces and blank lines", () => {
  assert.equal(normalizeText("  Hello \t  world  \r\nbye "), "Hello world\nbye");
  assert.equal(normalizeText("a\n \t\n\n\nb\rc\n\n"), "a\n\nb\nc");
});

test("normalizeText: other characters are kept", () => {
  assert.equal(normalizeText("\u00a0a\u00a0\u00a0b\u00a0"), "\u00a0a\u00a0\u00a0b\u00a0");
});

test("chunkText: breaks at whitespace and reports positions", () => {
  assert.deepEqual(chunkText("aaa bbb ccc", { maxChars: 8, overlap: 0 }), [
    { index: 0, start: 0, end: 8, text: "aaa bbb " },
    { index: 1, start: 8, end: 11, text: "ccc" },
  ]);
});

test("chunkText: hard split with overlap", () => {
  assert.deepEqual(pieces("abcdefghij", 4, 1), ["abcd", "defg", "ghij"]);
});

test("chunkText: paragraph break preferred, even if begun before start", () => {
  assert.deepEqual(pieces("ab\n\ncd ef gh", 8, 0), ["ab\n\n", "cd ef gh"]);
  assert.deepEqual(pieces("ab\n\ncdefg", 3, 0), ["ab\n", "\n", "cde", "fg"]);
});

test("chunkText: a break inside the overlap is not used", () => {
  assert.deepEqual(pieces("ab cdefghij", 6, 3), ["ab cde", "cdefgh", "fghij"]);
});

test("chunkText: short and empty text, no trimming", () => {
  assert.deepEqual(pieces(" hi ", 4, 2), [" hi "]);
  assert.deepEqual(chunkText("", { maxChars: 5, overlap: 0 }), []);
});

test("chunkText: invalid options", () => {
  assert.throws(() => chunkText("abc", { maxChars: 0, overlap: 0 }), RangeError);
  assert.throws(() => chunkText("abc", { maxChars: 4, overlap: 4 }), RangeError);
  assert.throws(() => chunkText("abc", { maxChars: 4, overlap: -1 }), RangeError);
});

test("buildRecords", () => {
  assert.deepEqual(buildRecords("a/b", ["abc", ""]), [
    { id: "a/b#0", documentId: "a/b", index: 0, text: "abc", hash: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" },
    { id: "a/b#1", documentId: "a/b", index: 1, text: "", hash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" },
  ]);
  assert.deepEqual(buildRecords("doc", []), []);
  assert.throws(() => buildRecords("", ["a"]), Error);
  assert.throws(() => buildRecords("a#b", ["a"]), Error);
});

test("planSync", () => {
  assert.deepEqual(
    planSync(
      [{ id: "a", hash: "1" }, { id: "b", hash: "2" }, { id: "c", hash: "3" }],
      [{ id: "b", hash: "9", text: "B" }, { id: "a", hash: "1", text: "A" }, { id: "d", hash: "4", text: "D" }],
    ),
    { upsert: [{ id: "b", hash: "9", text: "B" }, { id: "d", hash: "4", text: "D" }], remove: ["c"], unchanged: ["a"] },
  );
  assert.deepEqual(planSync([{ id: "d#2", hash: "x" }, { id: "d#10", hash: "y" }], []), {
    upsert: [], remove: ["d#10", "d#2"], unchanged: [],
  });
  const dup = [{ id: "a", hash: "1" }, { id: "a", hash: "2" }];
  assert.throws(() => planSync(dup, []), Error);
  assert.throws(() => planSync([], dup), Error);
});

test("batchTexts", () => {
  assert.deepEqual(batchTexts(["aaaa", "bbbbb", "cc", "d"], { maxItems: 10, maxTokens: 3 }), [["aaaa", "bbbbb"], ["cc", "d"]]);
  assert.deepEqual(batchTexts(["a", "b", "c"], { maxItems: 2, maxTokens: 100 }), [["a", "b"], ["c"]]);
  assert.deepEqual(batchTexts(["", ""], { maxItems: 5, maxTokens: 1 }), [["", ""]]);
  assert.deepEqual(batchTexts([], { maxItems: 1, maxTokens: 1 }), []);
  assert.throws(() => batchTexts(["abcde"], { maxItems: 5, maxTokens: 1 }), RangeError);
  assert.throws(() => batchTexts([], { maxItems: 0, maxTokens: 1 }), RangeError);
});

test("normalizeVector", () => {
  const input = [3, 4];
  close(normalizeVector(input, 2), [0.6, 0.8]);
  assert.deepEqual(input, [3, 4]);
  assert.throws(() => normalizeVector([1, 2], 3), RangeError);
  assert.throws(() => normalizeVector([1, NaN], 2), RangeError);
  assert.throws(() => normalizeVector([1, Infinity], 2), RangeError);
  assert.throws(() => normalizeVector([0, 0], 2), RangeError);
});

test("retryDelay", () => {
  const o = { baseMs: 100, maxMs: 1000 };
  assert.equal(retryDelay(1, o, 0), 50);
  assert.equal(retryDelay(3, o, 0.5), 300);
  assert.equal(retryDelay(10, o, 0), 500);
  assert.equal(retryDelay(1, { baseMs: 5, maxMs: 100 }, 0), 2);
  assert.throws(() => retryDelay(0, o, 0), RangeError);
  assert.throws(() => retryDelay(1.5, o, 0), RangeError);
  assert.throws(() => retryDelay(1, o, 1), RangeError);
});
