import { test } from "node:test";
import assert from "node:assert/strict";
import {
  extractText, tokenize, chunkText, coalesceChanges,
  planSync, batchOperations, applyToIndex, search,
} from "../src/index.ts";

test("extractText removes comments, scripts and styles", () => {
  assert.equal(extractText("a<SCRIPT type='x'>if (1) '</p>'</Script >b<style>p{}</style>c<!-- <p> -->d"), "abcd");
  assert.equal(extractText("keep <!-- lost"), "keep");
  assert.equal(extractText("keep <script>lost"), "keep");
});

test("extractText handles tags, entities and whitespace", () => {
  assert.equal(extractText("<ul><LI>one</LI><li>two<br/>three</li></ul><em>fo</em>ur"), "one two three four");
  assert.equal(extractText("1 < 2 and <open"), "1 < 2 and <open");
  assert.equal(extractText(" &amp;lt; &lt;b&gt; &quot;&#65;&quot;&nbsp;\n &copy; &#9999999; "), '&lt; <b> "A" &copy; &#9999999;');
});

test("tokenize normalises, splits and filters", () => {
  assert.deepEqual(tokenize("Éléphants DON’T ﬁt; isn't_it 7 q"), ["elephants", "dont", "fit", "isnt", "it", "7"]);
  assert.deepEqual(tokenize("Über uber the The cat cat", ["ÜBER", "the"]), ["cat", "cat"]);
  assert.deepEqual(tokenize("?! ..."), []);
});

test("chunkText", () => {
  assert.deepEqual(chunkText("a b c d", 3, 2), [
    { index: 0, start: 0, text: "a b c" },
    { index: 1, start: 1, text: "b c d" },
  ]);
  assert.deepEqual(chunkText("a\t b", 5, 1), [{ index: 0, start: 0, text: "a b" }]);
  assert.deepEqual(chunkText("  \n ", 2, 0), []);
  assert.throws(() => chunkText("a", 0, 0), RangeError);
  assert.throws(() => chunkText("a", 2, 2), RangeError);
  assert.throws(() => chunkText("a", 2, -1), RangeError);
});

test("coalesceChanges", () => {
  const events = [
    { id: "constructor", type: "upsert" as const, version: 2, content: "first" },
    { id: "b", type: "delete" as const, version: 1 },
    { id: "constructor", type: "upsert" as const, version: 2, content: "second" },
    { id: "b", type: "upsert" as const, version: 0, content: "stale" },
  ];
  const copy = structuredClone(events);
  assert.deepEqual(coalesceChanges(events), [events[2], events[1]]);
  assert.deepEqual(events, copy);
});

test("planSync", () => {
  assert.deepEqual(
    planSync({ z: "1", y: "1", m: "1", k: "1" }, [
      { id: "toString", hash: "a" }, { id: "B", hash: "a" },
      { id: "m", hash: "2" }, { id: "k", hash: "2" },
    ]),
    { add: ["B", "toString"], update: ["k", "m"], remove: ["y", "z"], unchanged: 0 },
  );
  assert.throws(() => planSync({}, [{ id: "a", hash: "1" }, { id: "a", hash: "1" }]), Error);
});

test("batchOperations", () => {
  assert.deepEqual(batchOperations([1, 2, 3], { maxCount: 2, maxBytes: 100 }), { batches: [[1, 2], [3]], rejected: [] });
  // "é€" is 7 bytes in UTF-8 including quotes
  assert.deepEqual(batchOperations(["é€", 1], { maxCount: 5, maxBytes: 7 }), { batches: [["é€"], [1]], rejected: [] });
  assert.deepEqual(batchOperations(["é€"], { maxCount: 5, maxBytes: 6 }), { batches: [], rejected: ["é€"] });
  assert.throws(() => batchOperations([], { maxCount: 0, maxBytes: 5 }), RangeError);
  assert.throws(() => batchOperations([], { maxCount: 1, maxBytes: 1.5 }), RangeError);
});

test("applyToIndex", () => {
  const index = { old: { a: 1 }, shared: { a: 1, b: 1 } };
  const copy = structuredClone(index);
  assert.deepEqual(
    applyToIndex(index, [
      { type: "upsert", id: "a", tokens: ["constructor", "shared", "shared"] },
      { type: "delete", id: "missing" },
    ]),
    { constructor: { a: 1 }, shared: { a: 2, b: 1 } },
  );
  assert.deepEqual(index, copy);
  assert.deepEqual(
    applyToIndex(index, [
      { type: "upsert", id: "c", tokens: ["x"] },
      { type: "delete", id: "c" },
      { type: "upsert", id: "a", tokens: [] },
    ]),
    { shared: { b: 1 } },
  );
});

test("search", () => {
  const index = { x: { b: 1, a: 1, B: 1, c: 5 }, y: { b: 1, a: 1, B: 1 } };
  assert.deepEqual(search(index, ["x", "y"], 10), [
    { id: "B", score: 2 }, { id: "a", score: 2 }, { id: "b", score: 2 },
  ]);
  assert.deepEqual(search(index, ["x", "x"], 1), [{ id: "c", score: 5 }]);
  assert.deepEqual(search(index, ["x", "toString"], 10), []);
  assert.deepEqual(search(index, ["X"], 10), []);
  assert.deepEqual(search(index, [], 10), []);
  assert.deepEqual(search(index, ["x"], 0), []);
  assert.throws(() => search(index, ["x"], -1), RangeError);
});
