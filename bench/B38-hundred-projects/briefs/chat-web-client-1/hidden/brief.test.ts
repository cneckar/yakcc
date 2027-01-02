import { test } from "node:test";
import assert from "node:assert/strict";
import * as chat from "../src/index.ts";
import type { Message } from "../src/index.ts";

const msg = (id: string, sentAt: number, extra: Partial<Message> = {}): Message =>
  ({ id, senderId: "a", text: "x", sentAt, status: "sent", ...extra });

test("mergeMessages", () => {
  const pending = msg("tmp", 100, { clientId: "c1", status: "pending", text: "old" });
  const echo = msg("m1", 105, { clientId: "c1" });
  const existing = [pending];
  assert.deepEqual(chat.mergeMessages(existing, [echo]), [echo]);
  assert.deepEqual(existing, [pending]);
  const a = msg("a", 200);
  const b = msg("b", 200);
  assert.deepEqual(chat.mergeMessages([b], [a, msg("b", 200, { status: "failed" })]), [a, b]);
  const edited = msg("b", 200, { text: "edited" });
  assert.deepEqual(chat.mergeMessages([b], [edited]), [edited]);
  const failed = msg("f", 1, { status: "failed" });
  assert.deepEqual(chat.mergeMessages([], [msg("f", 1, { status: "pending" }), failed]), [failed]);
  assert.deepEqual(chat.mergeMessages([b, a], []), [a, b]);
});

test("unreadInfo", () => {
  const list = [
    msg("y", 300), msg("x", 200), msg("z", 400, { senderId: "me" }),
    msg("p", 500, { status: "pending" }), msg("f", 600, { status: "failed" }),
  ];
  assert.deepEqual(chat.unreadInfo(list, "me", 200), { count: 1, firstUnreadId: "y" });
  assert.deepEqual(chat.unreadInfo(list, "me", null), { count: 2, firstUnreadId: "x" });
  assert.deepEqual(chat.unreadInfo(list, "me", 300), { count: 0, firstUnreadId: null });
  assert.equal(chat.unreadInfo([msg("b", 1), msg("a", 1)], "me", null).firstUnreadId, "a");
});

test("formatBadge", () => {
  assert.deepEqual([0, 7, 99, 100].map(n => chat.formatBadge(n)), ["", "7", "99", "99+"]);
  assert.throws(() => chat.formatBadge(-1), RangeError);
  assert.throws(() => chat.formatBadge(1.5), RangeError);
});

test("typingLabel", () => {
  const names = { u1: "Ann", u2: "Bo", u3: "Cy", u4: "Di", me: "Me" };
  const on = (userId: string, at = 9000) => ({ userId, isTyping: true, at });
  const off = (userId: string, at = 9000) => ({ userId, isTyping: false, at });
  const label = (ev: ReturnType<typeof on>[], now = 10000) => chat.typingLabel(ev, now, "me", names);
  assert.equal(label([on("u2"), on("u1", 8000)]), "Ann and Bo are typing…");
  assert.equal(label([on("u1", 1000)], 6000), "");
  assert.equal(label([on("u1", 1001), on("me", 5000)], 6000), "Ann is typing…");
  assert.equal(label([on("u3"), on("u2"), on("u1")]), "Ann, Bo and Cy are typing…");
  assert.equal(label([on("u4"), on("u3"), on("u2"), on("u1")]), "Several people are typing…");
  assert.equal(label([on("u1"), off("u1")]), "");
  assert.equal(label([on("u1", 9500), off("u1")]), "Ann is typing…");
  assert.equal(label([on("zz"), on("u4")]), "Di and Someone are typing…");
});

test("groupMessages", () => {
  const two = [msg("1", 0), msg("2", 60000)];
  assert.deepEqual(chat.groupMessages(two, 0), [{ day: "1970-01-01", senderId: "a", messageIds: ["1", "2"] }]);
  assert.deepEqual(chat.groupMessages(two, -1), [
    { day: "1969-12-31", senderId: "a", messageIds: ["1"] },
    { day: "1970-01-01", senderId: "a", messageIds: ["2"] },
  ]);
  const ids = (l: Message[]) => chat.groupMessages(l, 0).map(g => g.messageIds);
  assert.deepEqual(ids([msg("1", 0), msg("2", 300000), msg("3", 600000), msg("4", 900001)]), [["1", "2", "3"], ["4"]]);
  assert.deepEqual(ids([msg("1", 0), msg("2", 1, { senderId: "b" }), msg("3", 2)]), [["1"], ["2"], ["3"]]);
});

test("formatFileSize", () => {
  assert.deepEqual([0, 1023, 1024, 1280, 1536].map(n => chat.formatFileSize(n)),
    ["0 B", "1023 B", "1 KB", "1.3 KB", "1.5 KB"]);
  assert.deepEqual([1048575, 1572864, 1073741824, 1099511627776].map(n => chat.formatFileSize(n)),
    ["1 MB", "1.5 MB", "1 GB", "1024 GB"]);
  assert.throws(() => chat.formatFileSize(-1), RangeError);
  assert.throws(() => chat.formatFileSize(0.5), RangeError);
});

test("validateAttachments", () => {
  const f = (name: string, size: number, mimeType = "image/png") => ({ name, size, mimeType });
  const limits = { maxFiles: 1, maxSizeBytes: 1000, allowedTypes: ["image/*", "Application/PDF"] };
  assert.deepEqual(
    chat.validateAttachments([f("e", 0), f("big", 1001), f("a", 1000, "IMAGE/PNG"), f("b", 5, "application/pdf"), f("t", 0, "text/plain")], limits),
    {
      accepted: [f("a", 1000, "IMAGE/PNG")],
      rejected: [
        { name: "e", reason: "empty" }, { name: "big", reason: "size" },
        { name: "b", reason: "count" }, { name: "t", reason: "type" },
      ],
    });
  assert.deepEqual(chat.validateAttachments([f("a", 1)], { ...limits, allowedTypes: [] }),
    { accepted: [], rejected: [{ name: "a", reason: "type" }] });
});

const conv = (id: string, messages: Message[], title = id, pinned = false) => ({ id, title, pinned, messages });
const previewOf = (text: string, extra: Partial<Message> = {}) =>
  chat.summarizeConversations([conv("c", [msg("m", 1, { text, ...extra })])])[0].preview;

test("summarizeConversations order", () => {
  const out = chat.summarizeConversations([
    conv("empty", []),
    conv("old", [msg("m", 10)], "z"),
    conv("new", [msg("n2", 90, { text: "later id", status: "failed" }), msg("n1", 90), msg("n0", 5)]),
    conv("pin", [], "pin", true),
    conv("t2", [msg("m", 10)], "b"),
    conv("t1", [msg("m", 10)], "b"),
  ]);
  assert.deepEqual(out.map(s => s.id), ["pin", "new", "t1", "t2", "old", "empty"]);
  assert.deepEqual(out.slice(0, 2), [
    { id: "pin", preview: "", lastActivityAt: null },
    { id: "new", preview: "later id", lastActivityAt: 90 },
  ]);
});

test("summarizeConversations preview", () => {
  const file = { name: "cat.jpg", size: 1, mimeType: "image/jpeg" };
  assert.equal(previewOf(" hi\n\t there "), "hi there");
  assert.equal(previewOf("  ", { attachments: [file] }), "📎 cat.jpg");
  assert.equal(previewOf("", { attachments: [file, file] }), "📎 2 attachments");
  assert.equal(previewOf("look", { attachments: [file] }), "look");
  assert.equal(previewOf("😀".repeat(40)), "😀".repeat(40));
  assert.equal(previewOf("😀".repeat(41)), "😀".repeat(39) + "…");
  assert.equal(previewOf("", { attachments: [{ ...file, name: "n".repeat(50) }] }), "📎 " + "n".repeat(37) + "…");
});
