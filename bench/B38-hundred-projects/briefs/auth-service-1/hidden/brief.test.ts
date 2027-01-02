import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeEmail, checkPassword, attemptLogin, redeemResetToken,
  rotateRefreshToken, sessionStatus, resolveOAuthLogin,
} from "../src/index.ts";

test("normalizeEmail", () => {
  assert.deepEqual(["  Ada.Lovelace@Example.COM ", "a_%+-1@sub.ex-ample.io"].map((s) => normalizeEmail(s)),
    ["ada.lovelace@example.com", "a_%+-1@sub.ex-ample.io"]);
  const bad = ["ada@localhost", "a@b@example.com", "@example.com", ".a@example.com", "a.@example.com",
    "a..b@example.com", "a b@example.com", "a@-example.com", "a@example-.com", "a@example..com"];
  assert.deepEqual(bad.map((s) => normalizeEmail(s)), bad.map(() => null));
});

test("normalizeEmail length limits", () => {
  const l = (n: number) => "a".repeat(n);
  const long = (last: number) => `${l(64)}@${l(63)}.${l(63)}.${l(last)}`;
  const inputs = [`${l(64)}@x.io`, `${l(65)}@x.io`, `a@${l(64)}.io`, long(61), long(62)]; // long(61) is 254 characters
  assert.deepEqual(inputs.map((s) => normalizeEmail(s)), [inputs[0], null, null, long(61), null]);
});

test("checkPassword", () => {
  const e = "ada@example.com";
  const check = (...list: string[]) => list.map((p) => checkPassword(p, e));
  assert.deepEqual(checkPassword("correct7horse", e), []);
  assert.deepEqual(checkPassword(" ADA ", e), ["too_short", "missing_digit", "contains_email", "surrounding_space"]);
  assert.deepEqual(check("abcdefgh1", "abcdefghi1"), [["too_short"], []]);
  assert.deepEqual(check("a1" + "x".repeat(126), "a1" + "x".repeat(127)), [[], ["too_long"]]);
  assert.deepEqual(checkPassword("1234567890", e), ["missing_letter"]);
  assert.deepEqual(checkPassword("abcdefg1😀", e), ["too_short"]);
  assert.deepEqual(checkPassword("jo-password1", "jo@example.com"), []);
});

test("attemptLogin", () => {
  const four = { failures: [10, 20, 30, 40], lockedUntil: null };
  assert.deepEqual(attemptLogin(four, false, 50), { outcome: "locked", state: { failures: [], lockedUntil: 950 } });
  assert.deepEqual(four, { failures: [10, 20, 30, 40], lockedUntil: null });
  assert.deepEqual(attemptLogin(four, true, 50), { outcome: "ok", state: { failures: [], lockedUntil: null } });
  assert.deepEqual(attemptLogin({ failures: [100, 101], lockedUntil: null }, false, 1000),
    { outcome: "failed", state: { failures: [101, 1000], lockedUntil: null } });
  const locked = { failures: [], lockedUntil: 950 };
  assert.deepEqual([attemptLogin(locked, true, 949), attemptLogin(locked, false, 500)],
    [{ outcome: "locked", state: locked }, { outcome: "locked", state: locked }]);
  assert.deepEqual(attemptLogin(locked, false, 950), { outcome: "failed", state: { failures: [950], lockedUntil: null } });
});

test("redeemResetToken", () => {
  const r = { userId: "u1", createdAt: 1000, usedAt: null, passwordChangedAt: null };
  assert.deepEqual([redeemResetToken(r, 4599), redeemResetToken({ ...r, passwordChangedAt: 999 }, 2000)],
    [{ ok: true, userId: "u1" }, { ok: true, userId: "u1" }]);
  assert.deepEqual(redeemResetToken(r, 4600), { ok: false, reason: "expired" });
  assert.deepEqual(redeemResetToken(undefined, 2000), { ok: false, reason: "not_found" });
  assert.deepEqual(redeemResetToken({ ...r, usedAt: 1100, passwordChangedAt: 1100 }, 9000), { ok: false, reason: "used" });
  assert.deepEqual(redeemResetToken({ ...r, passwordChangedAt: 1000 }, 9000), { ok: false, reason: "superseded" });
});

const t = { id: "a", familyId: "f", userId: "u", status: "active" as const, expiresAt: 500, familyExpiresAt: 900 };

test("rotateRefreshToken success", () => {
  const store = [{ ...t }];
  assert.deepEqual(rotateRefreshToken(store, "a", "b", 100), {
    ok: true,
    tokens: [{ ...t, status: "rotated" }, { ...t, id: "b", expiresAt: 900 }],
  });
  assert.deepEqual(store, [t]);
  const far = { ...t, familyExpiresAt: 5000000 };
  assert.deepEqual(rotateRefreshToken([far], "a", "b", 100).tokens[1], { ...far, id: "b", expiresAt: 1209700 });
});

test("rotateRefreshToken failures", () => {
  assert.deepEqual(rotateRefreshToken([t], "z", "b", 100), { ok: false, error: "unknown", tokens: [t] });
  const revoked = { ...t, status: "revoked" as const };
  assert.deepEqual(rotateRefreshToken([revoked], "a", "b", 999), { ok: false, error: "revoked", tokens: [revoked] });
  assert.deepEqual(rotateRefreshToken([t], "a", "b", 500), { ok: false, error: "expired", tokens: [t] });
  const capped = { ...t, expiresAt: 2000 };
  assert.deepEqual(rotateRefreshToken([capped], "a", "b", 900), { ok: false, error: "expired", tokens: [capped] });
  const old = { ...t, status: "rotated" as const };
  const next = { ...t, id: "b" };
  const other = { ...t, id: "c", familyId: "g" };
  assert.deepEqual(rotateRefreshToken([old, other, next], "a", "d", 600), {
    ok: false, error: "reused",
    tokens: [{ ...old, status: "revoked" }, other, { ...next, status: "revoked" }],
  });
  assert.equal(next.status, "active");
});

test("sessionStatus", () => {
  const s = { createdAt: 0, lastSeenAt: 100 };
  const busy = { createdAt: 0, lastSeenAt: 43000 };
  assert.deepEqual([sessionStatus(s, 1899), sessionStatus(busy, 43100)],
    [{ active: true, expiresAt: 1900 }, { active: true, expiresAt: 43200 }]);
  assert.deepEqual(sessionStatus(s, 1900), { active: false, reason: "idle" });
  assert.deepEqual([sessionStatus(busy, 43200), sessionStatus(s, 50000)],
    [{ active: false, reason: "absolute" }, { active: false, reason: "absolute" }]);
});

test("resolveOAuthLogin", () => {
  const users = [
    { id: "u1", email: "Ada@Example.com", emailVerified: true, identities: [] },
    { id: "u2", email: "eve@example.com", emailVerified: false, identities: [{ provider: "github", subject: "7" }] },
  ];
  const p = { provider: "github", subject: "42", email: " ADA@example.com ", emailVerified: true };
  assert.deepEqual(resolveOAuthLogin(users, p), { action: "link", userId: "u1" });
  assert.deepEqual(resolveOAuthLogin(users, { ...p, subject: "7", email: null, emailVerified: false }),
    { action: "login", userId: "u2" });
  assert.deepEqual(resolveOAuthLogin(users, { ...p, provider: "google", subject: "7", email: "Bob@Example.com" }),
    { action: "create", email: "bob@example.com" });
  const invalid = { action: "reject", reason: "invalid_email" };
  assert.deepEqual(
    [resolveOAuthLogin(users, { ...p, email: null }), resolveOAuthLogin(users, { ...p, email: "nope", emailVerified: false })],
    [invalid, invalid]);
  assert.deepEqual(resolveOAuthLogin(users, { ...p, emailVerified: false }),
    { action: "reject", reason: "unverified_email" });
  assert.deepEqual(resolveOAuthLogin(users, { ...p, email: "eve@example.com" }),
    { action: "reject", reason: "account_unverified" });
});
