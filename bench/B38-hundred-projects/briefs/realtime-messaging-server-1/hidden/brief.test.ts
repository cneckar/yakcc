import { test } from "node:test";
import assert from "node:assert/strict";
import * as s from "../src/index.ts";

const p = s.parseClientMessage;
const err = (error: string) => ({ ok: false, error });
const conn = (id: string, userId: string, lastSeen: number, lastActive: number) => ({ id, userId, lastSeen, lastActive });
const m = (seq: number, body: string) => ({ seq, from: "u", body });

test("parse: valid frames", () => {
  assert.deepEqual(p('{"type":"join","room":"  Lobby ","x":1}'), { ok: true, message: { type: "join", room: "lobby" } });
  assert.deepEqual(p('{"type":"ping","room":5}'), { ok: true, message: { type: "ping" } });
  assert.deepEqual(p('{"type":"message","room":"A_1-b","body":" hi "}'), { ok: true, message: { type: "message", room: "a_1-b", body: " hi " } });
});

test("parse: errors and limits", () => {
  assert.deepEqual(p("{nope"), err("invalid_json"));
  assert.deepEqual(["null", "[]", "3"].map((r) => p(r)), [err("invalid_shape"), err("invalid_shape"), err("invalid_shape")]);
  assert.deepEqual(p('{"type":"JOIN","room":"a"}'), err("unknown_type"));
  assert.deepEqual(p('{"type":"leave","room":"a b"}'), err("invalid_room"));
  assert.deepEqual(p(JSON.stringify({ type: "join", room: "a".repeat(33) })), err("invalid_room"));
  assert.deepEqual(p('{"type":"message","room":"","body":""}'), err("invalid_room"));
  assert.deepEqual(p('{"type":"message","room":"a","body":"   "}'), err("invalid_body"));
  assert.equal(p(JSON.stringify({ type: "message", room: "a".repeat(32), body: "x".repeat(500) })).ok, true);
  assert.deepEqual(p(JSON.stringify({ type: "message", room: "a", body: "x".repeat(501) })), err("invalid_body"));
});

test("join and leave", () => {
  const rooms = { lobby: ["c2"] };
  assert.deepEqual(s.joinRoom(rooms, "lobby", "c10"), { lobby: ["c10", "c2"] });
  assert.deepEqual(s.joinRoom(rooms, "lobby", "c2"), { lobby: ["c2"] });
  assert.deepEqual(s.leaveRoom(rooms, "lobby", "c2"), {});
  assert.deepEqual(s.leaveRoom(rooms, "nope", "c2"), { lobby: ["c2"] });
  assert.deepEqual(s.leaveRoom({ a: ["c1", "c2"] }, "a", "c1"), { a: ["c2"] });
  assert.deepEqual(rooms, { lobby: ["c2"] });
});

test("leave all", () => {
  const rooms = { b: ["c1"], a: ["c1", "c2"], z: ["c3"] };
  assert.deepEqual(s.leaveAllRooms(rooms, "c1"), { rooms: { a: ["c2"], z: ["c3"] }, left: ["a", "b"] });
  assert.deepEqual(s.leaveAllRooms({ a: ["c2"] }, "c9"), { rooms: { a: ["c2"] }, left: [] });
  assert.deepEqual(rooms, { b: ["c1"], a: ["c1", "c2"], z: ["c3"] });
});

test("routing", () => {
  const rooms = { a: ["c1", "c2", "c3"] };
  assert.deepEqual(s.recipientsFor(rooms, "a", "c2"), ["c1", "c3"]);
  assert.deepEqual(s.recipientsFor(rooms, "a", "c2", { includeSender: true }), ["c1", "c2", "c3"]);
  assert.throws(() => s.recipientsFor(rooms, "a", "c9"), Error);
  assert.throws(() => s.recipientsFor(rooms, "b", "c1"), Error);
});

test("presence", () => {
  const cs = [conn("c1", "u1", 900, 100), conn("c2", "u1", 900, 800)];
  assert.equal(s.userStatus(cs, "u1", 1299, 500), "online");
  assert.equal(s.userStatus(cs, "u1", 1300, 500), "away");
  assert.equal(s.userStatus(cs, "u2", 1000, 500), "offline");
});

test("heartbeat", () => {
  const cs = [conn("b", "u", 100, 999), conn("a", "u", 200, 0)];
  assert.deepEqual(s.findStaleConnections(cs, 1000, 500), ["a", "b"]);
  assert.deepEqual(s.findStaleConnections(cs, 700, 500), ["b"]);
});

test("rate limit", () => {
  const l = { capacity: 5, refillPerSecond: 2 };
  const b = { tokens: 0, updatedAt: 1000 };
  assert.deepEqual(s.consumeToken({ tokens: 5, updatedAt: 0 }, 10000, l), { allowed: true, bucket: { tokens: 4, updatedAt: 10000 }, retryAfterMs: 0 });
  assert.deepEqual(s.consumeToken(b, 1250, l), { allowed: false, bucket: { tokens: 0.5, updatedAt: 1250 }, retryAfterMs: 250 });
  assert.deepEqual(s.consumeToken(b, 1500, l), { allowed: true, bucket: { tokens: 0, updatedAt: 1500 }, retryAfterMs: 0 });
  assert.deepEqual(s.consumeToken(b, 500, l), { allowed: false, bucket: { tokens: 0, updatedAt: 1000 }, retryAfterMs: 500 });
  assert.equal(s.consumeToken(b, 1000, { capacity: 1, refillPerSecond: 3 }).retryAfterMs, 334);
});

test("history", () => {
  const h = { nextSeq: 3, messages: [m(1, "a"), m(2, "b")] };
  assert.deepEqual(s.appendMessage(h, { from: "u", body: "c" }, 2), { history: { nextSeq: 4, messages: [m(2, "b"), m(3, "c")] }, message: m(3, "c") });
  assert.deepEqual(h, { nextSeq: 3, messages: [m(1, "a"), m(2, "b")] });
  assert.throws(() => s.appendMessage(h, { from: "u", body: "c" }, 0), RangeError);
});

test("since", () => {
  const h = { nextSeq: 5, messages: [m(3, "c"), m(4, "d")] };
  assert.deepEqual(s.messagesSince(h, 2), { messages: [m(3, "c"), m(4, "d")], gap: false });
  assert.deepEqual(s.messagesSince(h, 1), { messages: [m(3, "c"), m(4, "d")], gap: true });
});
