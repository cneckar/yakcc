import { test } from "node:test";
import assert from "node:assert/strict";
import {
  renderTemplate, smsInfo, normalizeRecipient, selectChannels,
  deferForQuietHours, checkRateLimit, nextAttempt,
} from "../src/index.ts";

const T = (s: string) => Date.parse(s);
const night = { start: "22:00", end: "07:00", utcOffsetMinutes: 0 };
const policy = { maxAttempts: 5, baseDelayMs: 1000, maxDelayMs: 5000 };
const limit = [{ max: 2, windowMs: 10000 }];

test("template: escaping and literal text", () => {
  assert.equal(renderTemplate("{{a}}|{{  a }}", { a: `&<>"'` }, "email"), "&amp;&lt;&gt;&quot;&#39;|&amp;&lt;&gt;&quot;&#39;");
  assert.equal(renderTemplate("<b>{{x}}</b> {y} {{1x}} {{ a b }}", { x: "<{{y}}>", y: "no" }, "sms"), "<b><{{y}}></b> {y} {{1x}} {{ a b }}");
  assert.equal(renderTemplate("[{{e}}{{_z9}}]", { e: "", _z9: 0, unused: "u" }, "push"), "[0]");
});

test("template: missing variables", () => {
  assert.throws(() => renderTemplate("{{b}} {{a}} {{b}} {{c}}", { c: 1 }, "push"), { message: "Missing variables: b, a" });
  assert.throws(() => renderTemplate("{{toString}}", {}, "sms"), { message: "Missing variables: toString" });
});

test("sms: GSM-7", () => {
  assert.deepEqual(smsInfo(""), { encoding: "GSM-7", length: 0, segments: 0 });
  assert.deepEqual(smsInfo("a".repeat(160)), { encoding: "GSM-7", length: 160, segments: 1 });
  assert.deepEqual(smsInfo("€{é\n@$\f"), { encoding: "GSM-7", length: 10, segments: 1 });
  assert.deepEqual(smsInfo("a".repeat(152) + "€" + "a".repeat(152)), { encoding: "GSM-7", length: 306, segments: 3 });
});

test("sms: UCS-2", () => {
  assert.deepEqual(smsInfo("`"), { encoding: "UCS-2", length: 1, segments: 1 });
  assert.deepEqual(smsInfo("ж".repeat(71)), { encoding: "UCS-2", length: 71, segments: 2 });
  assert.deepEqual(smsInfo("ж".repeat(66) + "👋" + "ж".repeat(66)), { encoding: "UCS-2", length: 134, segments: 3 });
});

test("recipients: email", () => {
  assert.equal(normalizeRecipient("email", "  Jo.Doe@Example.COM "), "Jo.Doe@example.com");
  const bad = ["a@b", "a@@b.com", "a b@c.com", "a@-b.com", "a@b..com", "x".repeat(65) + "@b.com", "a@b-.com", "a@" + "b".repeat(250) + ".com"];
  assert.deepEqual(bad.map((v) => normalizeRecipient("email", v)), bad.map(() => null));
});

test("recipients: sms and push", () => {
  const sms = ["00 44 (20) 7946-0958", "+1.555.123.4567", "020 7946 0958", "+1234567"];
  assert.deepEqual(sms.map((v) => normalizeRecipient("sms", v)), ["+442079460958", "+15551234567", null, null]);
  const push = [" AbC:def_ghi-1234 ", "a".repeat(15)];
  assert.deepEqual(push.map((v) => normalizeRecipient("push", v)), ["AbC:def_ghi-1234", null]);
});

test("channel selection", () => {
  assert.deepEqual(selectChannels(
    { channels: { email: false }, categories: { billing: { email: true } } },
    { category: "billing", channels: ["sms", "email", "push", "email"] }), ["email", "push"]);
  assert.deepEqual(selectChannels(
    { channels: { sms: true }, categories: { promo: { sms: false } } },
    { category: "promo", channels: ["sms", "email"] }), ["email"]);
  assert.deepEqual(selectChannels(
    { channels: { email: true }, unsubscribedAll: true },
    { category: "promo", channels: ["email"] }), []);
  assert.deepEqual(selectChannels(
    { channels: { push: false }, unsubscribedAll: true, categories: { security: { email: false } } },
    { category: "security", channels: ["push", "sms", "email"], critical: true }), ["sms", "email"]);
});

test("quiet hours", () => {
  assert.equal(deferForQuietHours(T("2024-03-10T23:30:15.500Z"), night, false), T("2024-03-11T07:00:00Z"));
  assert.equal(deferForQuietHours(T("2024-03-10T22:00:00Z"), night, false), T("2024-03-11T07:00:00Z"));
  assert.equal(deferForQuietHours(T("2024-03-10T07:00:00Z"), night, false), T("2024-03-10T07:00:00Z"));
  assert.equal(deferForQuietHours(T("2024-03-10T23:00:00Z"), night, true), T("2024-03-10T23:00:00Z"));
  assert.equal(deferForQuietHours(T("2024-03-10T02:00:00Z"), { start: "20:00", end: "23:00", utcOffsetMinutes: -300 }, false), T("2024-03-10T04:00:00Z"));
  assert.equal(deferForQuietHours(5000, { start: "00:00", end: "00:00", utcOffsetMinutes: 0 }, false), 5000);
  assert.equal(deferForQuietHours(5000, null, false), 5000);
  assert.throws(() => deferForQuietHours(0, { start: "7:00", end: "08:00", utcOffsetMinutes: 0 }, true), RangeError);
});

test("rate limits", () => {
  assert.deepEqual(checkRateLimit([5000, 1000], 6000, limit), { allowed: false, retryAt: 11000 });
  assert.deepEqual(checkRateLimit([1000, 5000], 11000, limit), { allowed: true, retryAt: null });
  assert.deepEqual(checkRateLimit([3000, 1000, 2000, 9999], 4000, limit), { allowed: false, retryAt: 12000 });
  assert.deepEqual(
    checkRateLimit([1000, 5000], 6000, [...limit, { max: 1, windowMs: 2000 }, { max: 2, windowMs: 20000 }]),
    { allowed: false, retryAt: 21000 });
  assert.deepEqual(checkRateLimit([1, 2, 3], 4, []), { allowed: true, retryAt: null });
  assert.throws(() => checkRateLimit([], 0, [{ max: 0, windowMs: 10 }]), RangeError);
});

test("retries", () => {
  assert.deepEqual(nextAttempt({ attempt: 4, status: null }, policy), { retry: true, delayMs: 5000 });
  assert.deepEqual(nextAttempt({ attempt: 1, status: 429, retryAfterMs: 60000 }, policy), { retry: true, delayMs: 60000 });
  assert.deepEqual(nextAttempt({ attempt: 2, status: 408, retryAfterMs: 10 }, policy), { retry: true, delayMs: 2000 });
  assert.deepEqual(nextAttempt({ attempt: 5, status: 400 }, policy), { retry: false, reason: "permanent" });
  assert.deepEqual(nextAttempt({ attempt: 5, status: 500 }, policy), { retry: false, reason: "exhausted" });
  assert.throws(() => nextAttempt({ attempt: 0, status: 500 }, policy), RangeError);
});
