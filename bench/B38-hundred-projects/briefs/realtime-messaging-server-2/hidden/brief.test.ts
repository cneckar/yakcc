import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseFrame, consumeToken, aggregatePresence, diffPresence, typingUsers, enqueueOutbound, replaySince,
} from "../src/index.ts";

const err = (error: string) => ({ ok: false, error });
const opts = { capacity: 3, refillPerSecond: 2 };

test("parseFrame accepts and cleans frames", () => {
  assert.deepEqual(parseFrame('{"type":"message","room":"lobby","text":"  hi ","x":1}'),
    { ok: true, frame: { type: "message", room: "lobby", text: "hi" } });
  assert.deepEqual([parseFrame('{"type":"ping","room":"a"}'), parseFrame('{"type":"leave","room":"r-1","text":"x"}')],
    [{ ok: true, frame: { type: "ping" } }, { ok: true, frame: { type: "leave", room: "r-1" } }]);
  const room = "a".repeat(32);
  const text = "x".repeat(500);
  assert.deepEqual(parseFrame(JSON.stringify({ type: "message", room, text: ` ${text} ` })),
    { ok: true, frame: { type: "message", room, text } });
});

test("parseFrame errors and order", () => {
  assert.deepEqual([4097, 4096].map((n) => parseFrame("{".repeat(n))), [err("too_large"), err("bad_json")]);
  assert.deepEqual(["null", "[]", "3", '"a"', "true"].map((r) => parseFrame(r)), Array(5).fill(err("not_object")));
  assert.deepEqual(["{}", '{"type":"JOIN","room":"a"}'].map((r) => parseFrame(r)), Array(2).fill(err("unknown_type")));
  const bad = [
    { type: "join", room: "Lobby" }, { type: "join", room: "" }, { type: "leave", room: "a".repeat(33) },
    { type: "join" }, { type: "message", room: "a", text: "   " }, { type: "message", room: "a", text: 5 },
    { type: "message", room: "a", text: "x".repeat(501) }, { type: "message", text: "hi" },
  ];
  assert.deepEqual(bad.map((b) => parseFrame(JSON.stringify(b))), Array(bad.length).fill(err("bad_field")));
});

test("consumeToken refill and refusal", () => {
  assert.deepEqual(consumeToken(null, 1000, opts), { allowed: true, bucket: { tokens: 2, updatedAt: 1000 }, retryAfterMs: 0 });
  assert.deepEqual(consumeToken({ tokens: 0, updatedAt: 1000 }, 1250, opts),
    { allowed: false, bucket: { tokens: 0.5, updatedAt: 1250 }, retryAfterMs: 250 });
  assert.deepEqual(consumeToken({ tokens: 0, updatedAt: 1000 }, 1500, opts),
    { allowed: true, bucket: { tokens: 0, updatedAt: 1500 }, retryAfterMs: 0 });
  // never above capacity
  assert.deepEqual(consumeToken({ tokens: 1, updatedAt: 0 }, 60000, opts).bucket, { tokens: 2, updatedAt: 60000 });
  // clock going backwards
  assert.deepEqual(consumeToken({ tokens: 0.5, updatedAt: 5000 }, 1000, opts),
    { allowed: false, bucket: { tokens: 0.5, updatedAt: 5000 }, retryAfterMs: 250 });
  // rounded up
  assert.equal(consumeToken({ tokens: 0, updatedAt: 0 }, 0, { capacity: 1, refillPerSecond: 3 }).retryAfterMs, 334);
});

test("consumeToken errors and no mutation", () => {
  for (const [capacity, refillPerSecond] of [[0, 1], [1, 0]]) {
    assert.throws(() => consumeToken(null, 0, { capacity, refillPerSecond }), RangeError);
  }
  const b = { tokens: 2, updatedAt: 0 };
  consumeToken(b, 100, opts);
  assert.deepEqual(b, { tokens: 2, updatedAt: 0 });
});

test("aggregatePresence", () => {
  const o = { timeoutMs: 30000, awayAfterMs: 60000 };
  const c = (userId: string, lastSeenAt: number, lastActiveAt: number, dnd?: boolean) =>
    ({ userId, lastSeenAt, lastActiveAt, dnd });
  assert.deepEqual(aggregatePresence([c("amy", 90000, 10000), c("amy", 95000, 80000)], 100000, o), { amy: "online" });
  // "ed" is exactly at the timeout, so still live
  assert.deepEqual(
    aggregatePresence([c("bo", 90000, 40000), c("cy", 60000, 60000), c("ed", 70000, 40001)], 100000, o),
    { bo: "away", ed: "online" });
  assert.deepEqual(aggregatePresence([c("d", 90000, 0, true), c("d", 90000, 99000)], 100000, o), { d: "dnd" });
  assert.deepEqual(aggregatePresence([c("e", 1000, 99000, true), c("e", 90000, 0)], 100000, o), { e: "away" });
});

test("diffPresence", () => {
  assert.deepEqual(diffPresence({ bo: "online" }, { bo: "away", amy: "online" }),
    [{ userId: "amy", from: "offline", to: "online" }, { userId: "bo", from: "online", to: "away" }]);
  assert.deepEqual(diffPresence({ cy: "dnd", di: "away" }, { di: "away" }), [{ userId: "cy", from: "dnd", to: "offline" }]);
  // code unit order
  assert.deepEqual(diffPresence({}, { amy: "away", Zed: "away" }).map((d) => d.userId), ["Zed", "amy"]);
});

test("typingUsers", () => {
  const e = (userId: string, at: number, typing = true, room = "a") => ({ userId, room, at, typing });
  assert.deepEqual(typingUsers([e("bo", 900), e("amy", 950), e("bo", 920)], "a", 1000, 500), ["amy", "bo"]);
  assert.deepEqual(typingUsers([e("bo", 900, false), e("bo", 800)], "a", 1000, 500), []);
  assert.deepEqual(typingUsers([e("old", 500), e("new", 501), e("now", 1000)], "a", 1000, 500), ["new", "now"]);
  // future events and other rooms are ignored
  assert.deepEqual(
    typingUsers([e("x", 900), e("x", 1100, false), e("y", 900, true, "b"), e("x", 950, false, "b")], "a", 1000, 500),
    ["x"]);
  // tie on "at": later in the array wins
  assert.deepEqual(typingUsers([e("p", 900), e("p", 900, false), e("q", 900, false), e("q", 900)], "a", 1000, 500), ["q"]);
});

const m = (key: string) => ({ kind: "message" as const, key, body: key });
const t = (key: string) => ({ kind: "typing" as const, key, body: "t" });
const p = (key: string, body = "p") => ({ kind: "presence" as const, key, body });

test("enqueueOutbound merging", () => {
  const q = [p("amy", "online"), m("m1")];
  assert.deepEqual(enqueueOutbound(q, p("amy", "away"), 2), { queue: [p("amy", "away"), m("m1")], dropped: null });
  assert.deepEqual(q, [p("amy", "online"), m("m1")]);
  assert.deepEqual(enqueueOutbound([t("amy")], p("amy"), 5), { queue: [t("amy"), p("amy")], dropped: null });
  assert.deepEqual(enqueueOutbound([m("m1")], m("m1"), 5).queue, [m("m1"), m("m1")]);
});

test("enqueueOutbound overflow", () => {
  assert.deepEqual(enqueueOutbound([m("m1")], m("m2"), 1), { queue: [m("m2")], dropped: m("m1") });
  assert.deepEqual(enqueueOutbound([p("a"), t("b"), t("c")], m("m"), 3), { queue: [p("a"), t("c"), m("m")], dropped: t("b") });
  assert.deepEqual(enqueueOutbound([m("1"), p("a")], m("2"), 2), { queue: [m("1"), m("2")], dropped: p("a") });
  assert.deepEqual(enqueueOutbound([m("1")], t("a"), 1), { queue: [m("1")], dropped: t("a") });
  for (const size of [0, 1.5]) assert.throws(() => enqueueOutbound([], m("1"), size), RangeError);
});

test("replaySince", () => {
  const e = { seq: 5, body: "e" }, f = { seq: 6, body: "f" }, g = { seq: 7, body: "g" };
  const h = [e, f, g];
  const none = { messages: [], gap: false, more: false };
  assert.deepEqual(replaySince(h, 2, 2), { messages: [e, f], gap: true, more: true });
  assert.deepEqual(replaySince(h, null, 2), { messages: [f, g], gap: false, more: false });
  assert.deepEqual([replaySince(h, 4, 3), replaySince(h, 7, 2), replaySince([], 3, 2)],
    [{ messages: [e, f, g], gap: false, more: false }, none, none]);
  for (const limit of [0, 2.5]) assert.throws(() => replaySince(h, null, limit), RangeError);
});
