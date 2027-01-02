import { test } from "node:test";
import assert from "node:assert/strict";
import {
  tokenizeMessage, findMentionQuery, suggestMentions, applyOutboxEvent,
  validateAttachments, summarizeReactions, conversationPreview,
} from "../src/index.ts";

const t = (text: string) => ({ type: "text", text });
const link = (url: string) => ({ type: "link", url });
const at = (username: string) => ({ type: "mention", username });

test("tokenize links and mentions", () => {
  assert.deepEqual(tokenizeMessage("hi @ANA, see https://x.io/a.", ["Ana"]),
    [t("hi "), at("Ana"), t(", see "), link("https://x.io/a"), t(".")]);
  assert.deepEqual(tokenizeMessage("(http://a.io/(b)!?) @ana", ["ana"]),
    [t("("), link("http://a.io/(b"), t(")!?) "), at("ana")]);
  assert.deepEqual(tokenizeMessage("bob@ana.com @anab xhttp://a.io HTTP://a.io https://.", ["ana"]),
    [t("bob@ana.com @anab xhttp://a.io HTTP://a.io https://.")]);
  assert.deepEqual(tokenizeMessage("", ["ana"]), []);
});

test("mention query", () => {
  assert.deepEqual(findMentionQuery("hey @an", 7), { start: 4, query: "an" });
  assert.deepEqual(findMentionQuery("(@ more", 2), { start: 1, query: "" });
  assert.deepEqual(findMentionQuery("@anna", 3), { start: 0, query: "an" });
  assert.equal(findMentionQuery("a@b", 3), null);
  assert.throws(() => findMentionQuery("ab", 3), RangeError);
  assert.throws(() => findMentionQuery("ab", 1.5), RangeError);
});

test("suggestions", () => {
  const m = [
    { username: "zed", displayName: "Sam Fox" },
    { username: "sara", displayName: "Sara Li" },
    { username: "bob", displayName: "Bob Stone" },
    { username: "S_x", displayName: "X" },
    { username: "sZ", displayName: "Y" },
  ];
  const names = (q: string, n: number) => suggestMentions(m, q, n).map((x) => x.username);
  assert.deepEqual(names("s", 9), ["S_x", "sara", "sZ", "bob", "zed"]);
  assert.deepEqual(names("FO", 9), ["zed"]);
  assert.deepEqual(names("", 2), ["bob", "S_x"]);
  assert.throws(() => suggestMentions(m, "s", -1), RangeError);
});

test("outbox lifecycle", () => {
  const start = applyOutboxEvent([], { type: "send", clientId: "a", text: "yo" });
  assert.deepEqual(start, [{ clientId: "a", text: "yo", status: "sending", attempts: 1, retryAt: null }]);
  assert.deepEqual(applyOutboxEvent(start, { type: "send", clientId: "a", text: "other" }), start);
  let box = start;
  const delays: number[] = [];
  for (let i = 0; i < 4; i++) {
    box = applyOutboxEvent(box, { type: "fail", clientId: "a", now: 10000 });
    delays.push(box[0].retryAt! - 10000);
    assert.deepEqual(applyOutboxEvent(box, { type: "tick", now: box[0].retryAt! - 1 }), box);
    box = applyOutboxEvent(box, { type: "tick", now: box[0].retryAt! });
  }
  assert.deepEqual(delays, [1000, 2000, 4000, 5000]);
  box = applyOutboxEvent(box, { type: "fail", clientId: "a", now: 10000 });
  assert.deepEqual(box, [{ clientId: "a", text: "yo", status: "failed", attempts: 5, retryAt: null }]);
  assert.deepEqual(applyOutboxEvent(box, { type: "fail", clientId: "a", now: 1 }), box);
  assert.deepEqual(applyOutboxEvent(box, { type: "retry", clientId: "a" }), start);
  assert.deepEqual(applyOutboxEvent(start, { type: "retry", clientId: "a" }), start);
  assert.deepEqual(applyOutboxEvent(box, { type: "ack", clientId: "a" }), []);
  assert.deepEqual(start, [{ clientId: "a", text: "yo", status: "sending", attempts: 1, retryAt: null }]);
});

test("attachments", () => {
  const rules = { maxFiles: 3, maxFileBytes: 100, maxTotalBytes: 200, allowedTypes: ["image/*", "text/plain"] };
  const f = (name: string, size: number, type = "image/png") => ({ name, size, type });
  const res = validateAttachments([
    f("e", 0, "bad/x"), f("t", 500, "application/pdf"), f("big", 101), f("old", 50),
    f("a", 100, "IMAGE/PNG"), f("over", 51), f("b", 50, "text/plain"), f("a", 100), f("c", 1),
  ], [f("old", 50)], rules);
  assert.deepEqual(
    { accepted: res.accepted, rejected: res.rejected.map((r) => `${r.name}:${r.reason}`) },
    {
      accepted: [f("a", 100, "IMAGE/PNG"), f("b", 50, "text/plain")],
      rejected: ["e:empty", "t:type", "big:too-large", "old:duplicate", "over:total-too-large", "a:duplicate", "c:too-many"],
    });
});

test("reactions", () => {
  const e = (userId: string, emoji: string, action: "add" | "remove" = "add") => ({ userId, emoji, action });
  assert.deepEqual(summarizeReactions([e("u1", "a"), e("u2", "b"), e("u2", "a"), e("u2", "a")], "u1"),
    [{ emoji: "a", count: 2, mine: true }, { emoji: "b", count: 1, mine: false }]);
  assert.deepEqual(
    summarizeReactions([e("u1", "a"), e("u1", "b"), e("u1", "a", "remove"), e("u2", "a"), e("u3", "b", "remove")], "u2"),
    [{ emoji: "b", count: 1, mine: false }, { emoji: "a", count: 1, mine: true }]);
  assert.deepEqual(summarizeReactions([e("u1", "a"), e("u1", "a"), e("u1", "a", "remove")], "u1"), []);
});

test("preview", () => {
  const m = (text: string, types: string[] = [], extra = {}) =>
    ({ senderId: "u2", senderName: "  Ana Diaz", text, attachments: types.map((type) => ({ type })), ...extra });
  const p = (msg: ReturnType<typeof m> | null, n = 40, me = "u1") => conversationPreview(msg, me, n);
  assert.equal(p(m(" see you\n\n soon ")), "Ana: see you soon");
  assert.equal(p(m("hi"), 40, "u2"), "You: hi");
  assert.equal(p(m("secret", ["image/png"], { deleted: true })), "Ana: Message deleted");
  assert.equal(p(m("  ", ["image/png"])), "Ana: 📷 Photo");
  assert.equal(p(m("", ["application/pdf"])), "Ana: 📎 File");
  assert.equal(p(m("", ["image/png", "image/png"])), "Ana: 📎 2 attachments");
  assert.equal(p(m("")), "Ana: (empty message)");
  assert.equal(p(null, 6), "No me…");
  assert.equal(p(m("😀😀😀"), 8), "Ana: 😀😀😀");
  assert.equal(p(m("😀😀😀"), 7), "Ana: 😀…");
  assert.throws(() => p(null, 0), RangeError);
});
