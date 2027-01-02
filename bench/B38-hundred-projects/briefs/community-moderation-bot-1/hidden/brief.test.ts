import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseDuration, formatDuration, parseCommand, findBannedWords, findBlockedLinks,
  detectSpam, nextSanction, checkPermission, formatLogEntry,
} from "../src/index.ts";

test("parseDuration", () => {
  assert.deepEqual(["1h30m", "2W", "007s", "90m", "1w1d1h1m1s"].map((t) => parseDuration(t)), [5400, 1209600, 7, 5400, 694861]);
  const bad = ["30m1h", "1h1h", "", "10", "h", "1h 30m", " 5m", "1.5h", "-1m", "5y", "0h0m"];
  assert.deepEqual(bad.map((t) => parseDuration(t)), bad.map(() => null));
});

test("formatDuration", () => {
  assert.deepEqual([5400, 694861, 604800, 59].map((s) => formatDuration(s)), ["1h30m", "1w1d1h1m1s", "1w", "59s"]);
  for (const bad of [0, -5, 1.5]) assert.throws(() => formatDuration(bad), RangeError);
});

const ok = (command: string, durationSeconds: number | null, reason: string) =>
  ({ ok: true, command, targetId: "42", durationSeconds, reason });
const err = (error: string) => ({ ok: false, error });
const parse = (messages: string[]) => messages.map((m) => parseCommand(m, "!"));

test("parseCommand: accepted commands", () => {
  assert.deepEqual(parseCommand("!mute <@42> 10m  being   rude", "!"), ok("mute", 600, "being rude"));
  assert.deepEqual(parseCommand("  mod:BAN 42  ", "mod:"), ok("ban", null, ""));
  assert.deepEqual(parse(["!ban 42 1d raid", "!ban 42 raiding again"]), [ok("ban", 86400, "raid"), ok("ban", null, "raiding again")]);
  assert.deepEqual(parse(["!warn 42 10m late", "!unban 42 1d"]), [ok("warn", null, "10m late"), ok("unban", null, "1d")]);
});

test("parseCommand: errors and non-commands", () => {
  assert.deepEqual(parse(["!mute 42 rude", "!mute 42"]), [err("missing-duration"), err("missing-duration")]);
  assert.deepEqual(parseCommand("!warn", "!"), err("missing-target"));
  assert.deepEqual(parse(["!warn bob", "!warn <@bob>", "!warn @42"]), Array(3).fill(err("invalid-target")));
  assert.deepEqual(parse(["hello", "! warn 42", "!warning 42", "!kick 42", "?warn 42"]), Array(5).fill(null));
});

test("findBannedWords", () => {
  assert.deepEqual(findBannedWords("You are a N00B, noob!", ["scam", "noob"]), ["noob"]);
  assert.deepEqual(findBannedWords("classic $C4M", ["ass", "Scam"]), ["Scam"]);
  assert.deepEqual(findBannedWords("7e5t_@1 b3", ["be", "ai", "test", "test"]), ["be", "ai", "test"]);
  assert.deepEqual(findBannedWords("spam", ["5P4M"]), ["5P4M"]);
});

test("findBlockedLinks", () => {
  assert.deepEqual(findBlockedLinks("see https://docs.example.com/a and http://Evil.io:8080/x.", ["Example.com"]), ["evil.io"]);
  assert.deepEqual(findBlockedLinks("WWW.bad.net, https://example.com@bad.org", ["example.com"]), ["www.bad.net", "bad.org"]);
  assert.deepEqual(
    findBlockedLinks("https://notexample.com?q=1 https://example.com.evil.com#a", ["example.com"]),
    ["notexample.com", "example.com.evil.com"],
  );
  assert.deepEqual(findBlockedLinks("(see:http://x.com) x.com https:// HTTPS://A.io.:443!) http://a.io", []), ["a.io"]);
});

const msg = (content: string, timestamp: number, userId = "a") => ({ userId, content, timestamp });
const limits = { windowMs: 10000, maxMessages: 3, maxDuplicates: 1 };

test("detectSpam: duplicates and window", () => {
  const h = [msg("Buy  NOW", 1000)];
  assert.deepEqual(
    [msg(" buy now ", 2000), msg("buy now", 11000), msg("buy now", 1000)].map((i) => detectSpam(h, i, limits)),
    ["duplicate", null, "duplicate"],
  );
  assert.equal(detectSpam([msg("x", 3000), msg("x", 1000, "b")], msg("x", 2000), limits), null);
});

test("detectSpam: rate", () => {
  const three = [msg("3", 3), msg("1", 1), msg("2", 2)];
  assert.equal(detectSpam(three, msg("4", 4), limits), "rate");
  assert.equal(detectSpam(three.slice(1), msg("4", 4), limits), null);
  assert.equal(detectSpam(three, msg("1", 4), limits), "duplicate");
});

test("nextSanction", () => {
  const policy = {
    expiryMs: 1000,
    steps: [{ count: 4, action: "ban" as const }, { count: 2, action: "mute" as const, durationSeconds: 600 }],
  };
  const w = { issuedAt: 4500 };
  assert.deepEqual(nextSanction([w], 5000, policy), { activeCount: 2, action: "mute", durationSeconds: 600 });
  assert.deepEqual(
    nextSanction([{ issuedAt: 4000 }, { issuedAt: 4900, revoked: true }], 5000, policy),
    { activeCount: 1, action: "none", durationSeconds: null },
  );
  assert.deepEqual(nextSanction([w, w, w, w], 5000, policy), { activeCount: 5, action: "ban", durationSeconds: null });
  assert.deepEqual(policy.steps.map((s) => s.count), [4, 2]);
});

const m = (role: "member" | "moderator" | "admin" | "owner", id = "1") => ({ id, role });

test("checkPermission", () => {
  assert.equal(checkPermission(m("member"), m("member"), "warn"), "self");
  assert.equal(checkPermission(m("member"), m("owner", "2"), "warn"), "insufficient-role");
  assert.deepEqual(
    (["warn", "mute", "kick", "ban", "unban"] as const).map((a) => checkPermission(m("moderator"), m("member", "2"), a)),
    ["ok", "ok", "ok", "insufficient-role", "insufficient-role"],
  );
  assert.equal(checkPermission(m("admin"), m("admin", "2"), "ban"), "target-protected");
  assert.equal(checkPermission(m("moderator"), m("owner", "2"), "mute"), "target-protected");
  assert.equal(checkPermission(m("owner"), m("admin", "2"), "unban"), "ok");
});

test("formatLogEntry", () => {
  const base = { timestamp: 0, action: "mute" as const, moderatorId: "1", targetId: "2", durationSeconds: 3600, reason: "spam" };
  const head = "[1970-01-01T00:00:00Z] MUTE target=<@2> by=<@1> duration=1h reason: ";
  assert.equal(formatLogEntry(base), head + "spam");
  assert.equal(
    formatLogEntry({ ...base, timestamp: 86400999, durationSeconds: null, reason: "  " }),
    "[1970-01-02T00:00:00Z] MUTE target=<@2> by=<@1> reason: no reason given",
  );
  assert.equal(formatLogEntry({ ...base, reason: " a\n\n b\t c " }), head + "a b c");
  assert.equal(formatLogEntry({ ...base, reason: "x".repeat(100) }), head + "x".repeat(100));
  assert.equal(formatLogEntry({ ...base, reason: "x".repeat(101) }), head + "x".repeat(97) + "...");
});
