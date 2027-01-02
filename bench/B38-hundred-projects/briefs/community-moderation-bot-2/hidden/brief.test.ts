import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDuration, parseModCommand, checkModeration, activeSanctions, selectForPurge, detectRaids } from "../src/index.ts";

test("parseDuration", () => {
  assert.equal(parseDuration("1h30m"), 5400);
  assert.equal(parseDuration("1W2d"), 777600);
  assert.equal(parseDuration("0h05s"), 5);
  assert.deepEqual(["30m1h", "1m1m", "", "0m", " 5m", "1.5h", "-5m", "10", "5y"].map(parseDuration), Array(9).fill(null));
});

test("parseModCommand", () => {
  assert.deepEqual(parseModCommand("  !MUTE   <@42>  10m spamming \t links "),
    { ok: true, action: "mute", targetId: "42", durationSeconds: 600, reason: "spamming links" });
  assert.deepEqual(parseModCommand("!warn 7"),
    { ok: true, action: "warn", targetId: "7", durationSeconds: null, reason: "No reason given" });
  assert.deepEqual(parseModCommand("!ban 7 raiding again"),
    { ok: true, action: "ban", targetId: "7", durationSeconds: null, reason: "raiding again" });
  assert.deepEqual(parseModCommand("!ban 7 1d"),
    { ok: true, action: "ban", targetId: "7", durationSeconds: 86400, reason: "No reason given" });
  assert.deepEqual(parseModCommand("!kick 7 10m late"),
    { ok: true, action: "kick", targetId: "7", durationSeconds: null, reason: "10m late" });
  assert.deepEqual(parseModCommand("!mute 7 being rude"), { ok: false, error: "missing_duration" });
  assert.deepEqual(["!purge bob", ""].map((s) => parseModCommand(s)),
    Array(2).fill({ ok: false, error: "unknown_command" }));
  assert.deepEqual(["!mute @bob", "!unban"].map((s) => parseModCommand(s)),
    Array(2).fill({ ok: false, error: "invalid_target" }));
});

const server = { ownerId: "1", roles: {
  mod: { rank: 5, permissions: ["mute"] }, vip: { rank: 8, permissions: [] }, boss: { rank: 9, permissions: ["admin"] },
} };
const m = (id: string, ...roleIds: string[]) => ({ id, roleIds });

test("checkModeration", () => {
  assert.equal(checkModeration(m("2", "mod"), m("3"), "mute", server), "ok");
  assert.equal(checkModeration(m("2", "mod"), m("3", "vip"), "mute", server), "hierarchy");
  assert.equal(checkModeration(m("2", "mod"), m("3", "mod"), "mute", server), "hierarchy");
  assert.equal(checkModeration(m("1"), m("1"), "ban", server), "self");
  assert.equal(checkModeration(m("2"), m("1"), "ban", server), "target_is_owner");
  assert.equal(checkModeration(m("1"), m("3", "boss"), "ban", server), "ok");
  assert.equal(checkModeration(m("2", "mod", "ghost"), m("3", "boss"), "ban", server), "missing_permission");
  assert.equal(checkModeration(m("2", "boss"), m("3", "vip", "ghost"), "ban", server), "ok");
  assert.equal(checkModeration(m("2", "mod", "boss"), m("3", "vip"), "mute", server), "ok");
});

const a = (userId: string, type: "mute" | "ban" | "unmute" | "unban", at: number, durationSeconds: number | null = null) =>
  ({ userId, type, at, durationSeconds });

test("activeSanctions", () => {
  assert.deepEqual(activeSanctions([a("a", "mute", 100, 60)], 120), [{ userId: "a", type: "mute", expiresAt: 160 }]);
  assert.deepEqual(activeSanctions([a("a", "ban", 10), a("a", "unban", 20)], 30), []);
  assert.deepEqual(activeSanctions([a("a", "mute", 100, 60)], 160), []);
  assert.deepEqual(activeSanctions([a("a", "mute", 50, 10), a("a", "mute", 10), a("a", "ban", 51)], 50),
    [{ userId: "a", type: "mute", expiresAt: 60 }]);
  assert.deepEqual(activeSanctions([a("9", "mute", 1), a("10", "mute", 1), a("10", "ban", 2), a("9", "unban", 3)], 5), [
    { userId: "10", type: "ban", expiresAt: null },
    { userId: "10", type: "mute", expiresAt: null },
    { userId: "9", type: "mute", expiresAt: null },
  ]);
  assert.deepEqual(activeSanctions([a("a", "ban", 5), a("a", "unban", 5)], 5), []);
});

const msg = (id: string, authorId: string, content: string, sentAt: number, pinned = false) =>
  ({ id, authorId, content, sentAt, pinned });

test("selectForPurge", () => {
  const msgs = [msg("m1", "a", "Buy NOW", 10), msg("m2", "b", "hello", 20)];
  assert.deepEqual(selectForPurge(msgs, { limit: 10 }, 30), ["m2", "m1"]);
  assert.deepEqual(selectForPurge(msgs, { limit: 10, contains: "now" }, 30), ["m1"]);
  const more = [msg("d", "a", "x", 5), msg("c", "a", "x", 20), msg("b", "a", "x", 20), msg("p", "a", "x", 30, true), msg("o", "z", "x", 25)];
  assert.deepEqual(selectForPurge(more, { limit: 2, authorId: "a" }, 30), ["b", "c"]);
  assert.deepEqual(selectForPurge(more, { limit: 100, maxAgeSeconds: 10 }, 30), ["o", "b", "c"]);
  for (const limit of [0, 101, 1.5]) assert.throws(() => selectForPurge(msgs, { limit }, 30), RangeError);
});

const j = (userId: string, at: number) => ({ userId, at });

test("detectRaids", () => {
  const o = { windowSeconds: 10, threshold: 3 };
  assert.deepEqual(detectRaids([j("a", 0), j("b", 5), j("c", 10), j("d", 100)], o), [{ start: 0, end: 10, userIds: ["a", "b", "c"] }]);
  assert.deepEqual(detectRaids([j("a", 0), j("b", 50)], { windowSeconds: 10, threshold: 2 }), []);
  assert.deepEqual(detectRaids([j("d", 16), j("b", 8), j("a", 0), j("c", 10)], o), [{ start: 0, end: 16, userIds: ["a", "b", "c", "d"] }]);
  assert.deepEqual(detectRaids([j("a", 0), j("b", 0), j("c", 0), j("d", 11), j("a", 11), j("a", 11)], o), [
    { start: 0, end: 0, userIds: ["a", "b", "c"] },
    { start: 11, end: 11, userIds: ["d", "a"] },
  ]);
  for (const bad of [{ windowSeconds: 10, threshold: 1 }, { windowSeconds: 0, threshold: 2 }])
    assert.throws(() => detectRaids([], bad), RangeError);
});
