import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeRecipient, smsSegments, nextSendTime, retryDecision, applyDeliveryEvent, buildDigests,
} from "../src/index.ts";

const H = 3600000;

test("email recipient", () => {
  assert.equal(normalizeRecipient("email", "  Jo.Doe@Example.COM "), "Jo.Doe@example.com");
  assert.deepEqual(
    ["jo@localhost", "a@b@c.com", "a b@c.com", "a@-b.com", "a@b..com", "a@b.c1", "x".repeat(65) + "@b.com",
      "a@" + ("b".repeat(63) + ".").repeat(4) + "com"]
      .map((s) => normalizeRecipient("email", s)),
    Array(8).fill(null),
  );
});

test("sms recipient", () => {
  assert.deepEqual(
    [
      normalizeRecipient("sms", "(0)7700 900-123", "44"),
      normalizeRecipient("sms", "0044 7700.900123"),
      normalizeRecipient("sms", "07700900123"),
    ],
    ["+447700900123", "+447700900123", null],
  );
  assert.deepEqual(
    ["+1234567", "+1234567890123456", "+0123456789", "+44 7700 abc123"].map((s) => normalizeRecipient("sms", s)),
    [null, null, null, null],
  );
});

test("push recipient", () => {
  const t = "Ab_-:9".repeat(6);
  assert.equal(normalizeRecipient("push", ` ${t} `), t);
  assert.deepEqual(
    ["a".repeat(31), "a".repeat(4097), "a".repeat(31) + "."].map((s) => normalizeRecipient("push", s)),
    [null, null, null],
  );
});

test("gsm segments", () => {
  assert.deepEqual(smsSegments(""), { encoding: "GSM-7", units: 0, segments: 0, perSegment: 160 });
  assert.deepEqual(smsSegments("Hi €"), { encoding: "GSM-7", units: 5, segments: 1, perSegment: 160 });
  assert.deepEqual(smsSegments("a".repeat(160)), { encoding: "GSM-7", units: 160, segments: 1, perSegment: 160 });
  assert.deepEqual(smsSegments("a".repeat(161)), { encoding: "GSM-7", units: 161, segments: 2, perSegment: 153 });
  const split = "a".repeat(152) + "{" + "a".repeat(152);
  assert.deepEqual(smsSegments(split), { encoding: "GSM-7", units: 306, segments: 3, perSegment: 153 });
});

test("ucs2 segments", () => {
  assert.deepEqual(smsSegments("`€"), { encoding: "UCS-2", units: 2, segments: 1, perSegment: 70 });
  assert.deepEqual(smsSegments("`".repeat(71)), { encoding: "UCS-2", units: 71, segments: 2, perSegment: 67 });
  const split = "a".repeat(66) + "😀" + "a".repeat(66);
  assert.deepEqual(smsSegments(split), { encoding: "UCS-2", units: 134, segments: 3, perSegment: 67 });
});

test("quiet hours", () => {
  const q = { start: "22:00", end: "07:00", utcOffsetMinutes: 0 };
  assert.deepEqual(
    [23 * H, 3 * H + 1234, 22 * H, 7 * H].map((t) => nextSendTime(t, q, "normal")),
    [31 * H, 7 * H, 31 * H, 7 * H],
  );
  assert.deepEqual(
    [
      nextSendTime(23 * H, { ...q, utcOffsetMinutes: -120 }, "normal"),
      nextSendTime(0, { start: "09:00", end: "17:00", utcOffsetMinutes: 600 }, "normal"),
    ],
    [23 * H, 7 * H],
  );
  assert.deepEqual(
    [
      nextSendTime(23 * H, q, "critical"),
      nextSendTime(5 * H, { ...q, start: "05:00", end: "05:00" }, "normal"),
      nextSendTime(5, null, "normal"),
    ],
    [23 * H, 5 * H, 5],
  );
  assert.throws(() => nextSendTime(0, { ...q, start: "7:00" }, "critical"), RangeError);
  assert.throws(() => nextSendTime(0, { ...q, utcOffsetMinutes: 841 }, "normal"), RangeError);
});

test("retry", () => {
  const p = { maxAttempts: 5, baseDelayMs: 100, maxDelayMs: 500 };
  assert.deepEqual(retryDecision(3, { status: 503 }, 1000, p), { action: "retry", atMs: 1400 });
  assert.deepEqual(retryDecision(4, {}, 0, p), { action: "retry", atMs: 500 });
  assert.deepEqual(retryDecision(1, { status: 429, retryAfterSeconds: 2 }, 0, p), { action: "retry", atMs: 2000 });
  assert.deepEqual(retryDecision(3, { status: 408, retryAfterSeconds: 0 }, 0, p), { action: "retry", atMs: 400 });
  assert.deepEqual(retryDecision(5, { status: 400 }, 0, p), { action: "give_up", reason: "permanent" });
  assert.deepEqual(retryDecision(5, { status: 500 }, 0, p), { action: "give_up", reason: "exhausted" });
  assert.throws(() => retryDecision(0, {}, 0, p), RangeError);
});

test("delivery events", () => {
  const rec = { status: "sent" as const, atMs: 10, seenEventIds: ["a"] };
  assert.deepEqual(applyDeliveryEvent(rec, { id: "b", type: "opened", atMs: 5 }),
    { status: "opened", atMs: 5, seenEventIds: ["a", "b"] });
  assert.deepEqual(rec, { status: "sent", atMs: 10, seenEventIds: ["a"] });
  assert.deepEqual(applyDeliveryEvent(rec, { id: "a", type: "delivered", atMs: 20 }), rec);
  assert.deepEqual(applyDeliveryEvent(rec, { id: "b", type: "bounced", atMs: 20 }),
    { status: "bounced", atMs: 20, seenEventIds: ["a", "b"] });
  assert.deepEqual(applyDeliveryEvent({ ...rec, status: "delivered" }, { id: "c", type: "failed", atMs: 30 }),
    { status: "delivered", atMs: 10, seenEventIds: ["a", "c"] });
  assert.deepEqual(applyDeliveryEvent({ ...rec, status: "failed" }, { id: "c", type: "delivered", atMs: 30 }),
    { status: "failed", atMs: 10, seenEventIds: ["a", "c"] });
});

const n = (id: string, createdAtMs: number, userId = "u", channel = "email", category = "social") =>
  ({ id, userId, channel, category, createdAtMs });
const d = (itemIds: string[], sendAtMs: number, userId = "u", channel = "email", category = "social") =>
  ({ userId, channel, category, itemIds, sendAtMs });

test("digests", () => {
  assert.deepEqual(buildDigests([], 100, 5), []);
  assert.deepEqual(buildDigests([n("c", 100), n("b", 50), n("a", 50), n("a", 999)], 100, 10),
    [d(["a", "b", "c"], 150)]);
  assert.deepEqual(buildDigests([n("a", 0), n("b", 100)], 100, 10), [d(["a"], 100), d(["b"], 200)]);
  assert.deepEqual(buildDigests([n("a", 0), n("b", 10), n("c", 20)], 100, 2),
    [d(["a", "b"], 10), d(["c"], 120)]);
  assert.deepEqual(
    buildDigests([n("1", 0, "u"), n("2", 0, "Z"), n("3", 0, "u", "sms"), n("4", 0, "u", "email", "billing")], 10, 5),
    [d(["2"], 10, "Z"), d(["4"], 10, "u", "email", "billing"), d(["1"], 10), d(["3"], 10, "u", "sms")],
  );
  assert.throws(() => buildDigests([], 0, 1), RangeError);
  assert.throws(() => buildDigests([], 1, 1.5), RangeError);
});
