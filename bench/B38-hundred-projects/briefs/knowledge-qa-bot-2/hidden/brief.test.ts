import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseMessage, filterAccessible, checkRateLimit, selectHistory,
  cacheKey, findCached, splitReply, summarizeFeedback,
} from "../src/index.ts";

test("parseMessage", () => {
  const p = (text: string, isDirect = false) => parseMessage({ text, isDirect }, "B1");
  assert.deepEqual(p("hey <@B1>  ask <@U2>\n\nabout it <@B1>"), { kind: "question", question: "hey ask <@U2> about it" });
  assert.deepEqual(p("<@U2> lunch?"), { kind: "ignore" });
  assert.deepEqual(p(" <@B1> "), { kind: "command", name: "help", args: "" });
  assert.deepEqual(p("<@B1> /Search VPN  Setup"), { kind: "command", name: "search", args: "VPN Setup" });
  assert.deepEqual(p("/RESET", true), { kind: "command", name: "reset", args: "" });
  assert.deepEqual(p("/ hello", true), { kind: "question", question: "/ hello" });
  assert.deepEqual(p("/123", true), { kind: "question", question: "/123" });
});

test("filterAccessible", () => {
  const d = (id: string, visibility: "public" | "restricted", users: string[] = [], groups: string[] = [], archived = false) =>
    ({ id, visibility, allowedUsers: users, allowedGroups: groups, archived });
  const docs = [d("r", "restricted", [], ["hr"]), d("p", "public"), d("x", "public", ["u1", "g1"], ["hr"], true),
    d("l", "restricted", ["u1", "g1"]), d("n", "restricted")];
  const ids = (id: string, groups: string[], isGuest: boolean) =>
    filterAccessible(docs, { id, groups, isGuest }).map((x) => x.id);
  assert.deepEqual(ids("u1", ["it", "hr"], false), ["r", "p", "l"]);
  assert.deepEqual(ids("u9", [], false), ["p"]);
  assert.deepEqual(ids("g1", ["hr"], true), ["l"]);
});

test("checkRateLimit", () => {
  assert.deepEqual(checkRateLimit([2000, 0, 500], 1000, 2, 1000), { allowed: true, history: [500, 1000], retryAfterMs: 0 });
  assert.deepEqual(checkRateLimit([900, 200, 600], 1000, 2, 1000), { allowed: false, history: [200, 600, 900], retryAfterMs: 600 });
  assert.deepEqual(checkRateLimit([1000, 1000], 1000, 2, 50), { allowed: false, history: [1000, 1000], retryAfterMs: 50 });
  const input = [3, 1, 2];
  checkRateLimit(input, 5, 9, 10);
  assert.deepEqual(input, [3, 1, 2]);
  assert.throws(() => checkRateLimit([], 0, 0, 10), RangeError);
  assert.throws(() => checkRateLimit([], 0, 1.5, 10), RangeError);
  assert.throws(() => checkRateLimit([], 0, 1, 0), RangeError);
});

test("selectHistory", () => {
  const t = (role: "user" | "bot", text: string, at: number) => ({ role, text, at });
  const big = { maxAgeMs: 1000, maxChars: 1000 };
  const a = t("user", "old", 1), b = t("user", " /Reset ", 2), c = t("user", "q1", 3),
    d = t("bot", "/reset", 4), e = t("user", "  ", 5), f = t("user", "q2", 6);
  assert.deepEqual(selectHistory([a, b, c, d, e, f], 10, big), [c, d, f]);
  assert.deepEqual(selectHistory([c, d, f], 10, { maxAgeMs: 7, maxChars: 100 }), [c, d, f]);
  assert.deepEqual(selectHistory([c, d, f], 10, { maxAgeMs: 6, maxChars: 100 }), [f]);
  const g = t("user", "a", 1), h = t("user", "bbbbbbbbbb", 2), i = t("user", "cc", 3);
  assert.deepEqual(selectHistory([g, h, i], 5, { maxAgeMs: 100, maxChars: 5 }), [i]);
  assert.deepEqual(selectHistory([h, i], 5, { maxAgeMs: 100, maxChars: 12 }), [h, i]);
});

test("cacheKey", () => {
  assert.equal(cacheKey("  What's the \n Wi-Fi password?! ", ["d2", "d10", "d2", "D3"]), "whats the wifi password|D3,d10,d2");
  assert.equal(cacheKey("Où est le café n°2 ?", []), "où est le café n2|");
});

test("findCached", () => {
  const e = (answer: string, createdAt: number, version = 2, key = "k") =>
    ({ key, answer, createdAt, sources: [{ id: "d1", version }] });
  const v = { d1: 2 };
  assert.equal(findCached([e("new", 120), e("old", 100), e("stale", 130, 1), e("other", 140, 2, "z")], "k", v, 150, 100), "new");
  assert.equal(findCached([e("first", 100), e("second", 100)], "k", v, 150, 100), "second");
  assert.equal(findCached([e("A", 100)], "k", v, 200, 100), null);
  assert.equal(findCached([e("A", 100)], "k", {}, 150, 100), null);
});

test("splitReply", () => {
  assert.deepEqual(splitReply("  \n ", 5), []);
  assert.deepEqual(splitReply("  hello  ", 5), ["hello"]);
  assert.deepEqual(splitReply("one two three", 7), ["one two", "three"]);
  assert.deepEqual(splitReply("ab\n\ncd ef gh", 8), ["ab", "cd ef gh"]);
  assert.deepEqual(splitReply("ab\ncd ef gh", 8), ["ab", "cd ef gh"]);
  assert.deepEqual(splitReply("abcdefghij", 4), ["abcd", "efgh", "ij"]);
  assert.throws(() => splitReply("a", 0), RangeError);
  assert.throws(() => splitReply("a", 2.5), RangeError);
});

test("summarizeFeedback", () => {
  const v = (answerId: string, userId: string, vote: "up" | "down" | "none", at = 1) => ({ answerId, userId, vote, at });
  const out = summarizeFeedback([
    v("half", "1", "up"), v("half", "2", "down"),
    v("few", "1", "down"),
    v("b", "1", "down"), v("b", "2", "down"),
    v("a", "1", "down"), v("a", "2", "up", 5), v("a", "2", "down", 5),
    v("gone", "1", "none", 9), v("gone", "1", "up", 2),
  ], { minVotes: 2, minUpRatio: 0.5 });
  assert.deepEqual(out, [
    { answerId: "a", up: 0, down: 2, needsReview: true },
    { answerId: "b", up: 0, down: 2, needsReview: true },
    { answerId: "few", up: 0, down: 1, needsReview: false },
    { answerId: "half", up: 1, down: 1, needsReview: false },
  ]);
});
