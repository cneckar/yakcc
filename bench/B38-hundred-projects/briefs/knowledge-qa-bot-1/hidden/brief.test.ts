import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMessage, chunkDocument, searchChunks, buildPrompt, formatReply, checkRateLimit } from "../src/index.ts";

const msg = (text: string, channelType: "dm" | "channel" = "channel", senderIsBot = false) => ({ text, channelType, senderIsBot });
const doc = (text: string) => ({ id: "d", title: "T", text, allowedGroups: ["g"] });
const texts = (text: string, n: number) => chunkDocument(doc(text), n).map(c => c.text);
const chunk = (docId: string, title: string, text: string, index = 0, allowedGroups: string[] = []) =>
  ({ docId, title, index, text, allowedGroups });
const H = "Answer using only the sources below. Cite them like [1]. If they do not contain the answer, say you don't know.";

test("parseMessage", () => {
  assert.deepEqual(parseMessage(msg("<@U1>  what is\nthe VPN? "), "U1"), { kind: "question", question: "what is the VPN?" });
  assert.deepEqual(parseMessage(msg("what is the VPN?"), "U1"), { kind: "ignore" });
  assert.deepEqual(parseMessage(msg("<@U1> hi", "dm", true), "U1"), { kind: "ignore" });
  assert.deepEqual(parseMessage(msg("ask<@U1><@U2> now <@U1>"), "U1"), { kind: "question", question: "ask <@U2> now" });
  assert.deepEqual([parseMessage(msg("<@U1> HeLp "), "U1"), parseMessage(msg("<@U1>"), "U1")], [{ kind: "help" }, { kind: "help" }]);
  assert.deepEqual(parseMessage(msg("help me", "dm"), "U1"), { kind: "question", question: "help me" });
});

test("chunkDocument packing", () => {
  assert.deepEqual(chunkDocument(doc("aaa\n\nbbb\n\ncccccc"), 8), [
    chunk("d", "T", "aaa\n\nbbb", 0, ["g"]), chunk("d", "T", "cccccc", 1, ["g"])]);
  assert.deepEqual(texts("  a\r\nb  \r\n \t \r\n\r\n\r\nc ", 100), ["a\nb\n\nc"]);
  assert.deepEqual(texts(" \n\n  ", 10), []);
  assert.deepEqual(texts("aaa\n\nbbb", 7), ["aaa", "bbb"]);
});

test("chunkDocument long paragraphs", () => {
  assert.deepEqual(texts("one two three", 7), ["one two", "three"]);
  assert.deepEqual(texts("abcdefghij kl", 4), ["abcd", "efgh", "ij", "kl"]);
  assert.deepEqual(texts("a bcdefg h", 4), ["a", "bcde", "fg h"]);
  assert.deepEqual(texts("x\n\naaaa bbbb", 7), ["x\n\naaaa", "bbbb"]);
});

test("chunkDocument errors", () => {
  assert.throws(() => chunkDocument(doc("a"), 0), RangeError);
  assert.throws(() => chunkDocument(doc("a"), 2.5), RangeError);
});

const A = chunk("a", "VPN Guide", "Connect to the vpn. VPN needs a token.");
const B = chunk("b", "Payroll", "Token token token token", 0, ["hr"]);

test("searchChunks scoring and access", () => {
  assert.deepEqual(searchChunks([B, A], "What is the VPN token?", ["hr"], 5), [{ chunk: A, score: 8 }, { chunk: B, score: 3 }]);
  assert.deepEqual(searchChunks([B, A], "token", [], 5), [{ chunk: A, score: 1 }]);
  assert.deepEqual(searchChunks([B], "token", ["eng", "hr"], 5), [{ chunk: B, score: 3 }]);
  assert.deepEqual(searchChunks([A], "what is the a to", [], 5), []);
  const C = chunk("c", "Wifi wifi", "tokens, wi-fi");
  assert.deepEqual(searchChunks([C], "WIFI wifi token", [], 5), [{ chunk: C, score: 5 }]);
});

test("searchChunks ordering and limit", () => {
  const list = [chunk("b", "x", "cat", 0), chunk("a", "x", "cat", 2), chunk("a", "x", "cat", 1), chunk("B", "x", "cat", 0)];
  assert.deepEqual(searchChunks(list, "cat", [], 10).map(r => r.chunk.docId + r.chunk.index), ["B0", "a1", "a2", "b0"]);
  assert.equal(searchChunks(list, "cat", [], 2).length, 2);
  assert.deepEqual(searchChunks(list, "cat", [], 0), []);
  assert.throws(() => searchChunks(list, "cat", [], -1), RangeError);
});

test("buildPrompt", () => {
  const c = chunk("a", "T", "body");
  const one = H + "\n\n[1] T\nbody\n\nQuestion: Q?";
  assert.deepEqual(buildPrompt("Q?", [c], 1000), { prompt: one, sources: [c] });
  assert.deepEqual(buildPrompt("Q?", [], 1000), { prompt: H + "\n\n(no sources found)\n\nQuestion: Q?", sources: [] });
  const big = chunk("b", "Big", "z".repeat(500));
  assert.deepEqual(buildPrompt("Q?", [big, c], one.length), { prompt: one, sources: [c] });
  const d = chunk("d", "U", "more");
  assert.deepEqual(buildPrompt("Q?", [c, d], 1000), { prompt: H + "\n\n[1] T\nbody\n\n[2] U\nmore\n\nQuestion: Q?", sources: [c, d] });
  assert.throws(() => buildPrompt("Q?", [big], 20), RangeError);
});

const S = [chunk("a", "Alpha", "1"), chunk("b", "Beta", "2"), chunk("a", "Alpha", "3", 1)];

test("formatReply", () => {
  assert.equal(formatReply("Use it [2]. Then [1][3] [7].", S), "Use it [1]. Then [2].\n\nSources:\n1. Beta\n2. Alpha");
  assert.equal(formatReply("  I don't know [4]. ", S), "I don't know.");
  assert.equal(formatReply("No \t[0], yes [x].", S), "No, yes [x].");
  assert.equal(formatReply("A [1] [3] B [2]", S), "A [1] [1] B [2]\n\nSources:\n1. Alpha\n2. Beta");
});

test("checkRateLimit", () => {
  assert.deepEqual(checkRateLimit([500, 0], 1000, 3, 1000), { allowed: true, timestamps: [500, 1000], retryAfterMs: 0 });
  assert.deepEqual(checkRateLimit([900, 500], 1000, 2, 1000), { allowed: false, timestamps: [500, 900], retryAfterMs: 500 });
  assert.deepEqual(checkRateLimit([800, 600, 700], 1000, 2, 1000), { allowed: false, timestamps: [600, 700, 800], retryAfterMs: 700 });
  const input = [900, 100];
  checkRateLimit(input, 1000, 5, 1000);
  assert.deepEqual(input, [900, 100]);
  assert.throws(() => checkRateLimit([], 0, 0, 1000), RangeError);
  assert.throws(() => checkRateLimit([], 0, 1, 0), RangeError);
});
