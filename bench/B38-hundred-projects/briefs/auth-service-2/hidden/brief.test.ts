import { test } from "node:test";
import assert from "node:assert/strict";
import {
  safeReturnPath, matchRedirectUri, resolveScopes, checkCallback,
  resolveIdentity, unlinkProvider, limitSessions,
} from "../src/index.ts";

test("safeReturnPath accepts local paths", () => {
  assert.equal(safeReturnPath("/settings?tab=2#top", "/"), "/settings?tab=2#top");
  assert.equal(safeReturnPath("/%2F%2Fx", "/h"), "/%2F%2Fx");
});

test("safeReturnPath rejects unsafe values", () => {
  for (const bad of [undefined, "", "https://evil.example", "//evil.example", "/\\evil", "/a\\b", "/a b", "/a\nb", "/a\x7f"])
    assert.equal(safeReturnPath(bad, "/h"), "/h", String(bad));
});

test("matchRedirectUri exact", () => {
  const reg = ["https://app.example/cb"];
  assert.deepEqual([
    matchRedirectUri(reg, "https://app.example/cb"),
    matchRedirectUri(reg, "https://app.example/cb/"),
    matchRedirectUri(reg, "https://App.example/cb"),
    matchRedirectUri(["https://a.example/#x"], "https://a.example/#x"),
  ], [true, false, false, false]);
});

test("matchRedirectUri loopback", () => {
  assert.deepEqual([
    matchRedirectUri(["http://127.0.0.1/cb"], "http://127.0.0.1:51234/cb"),
    matchRedirectUri(["http://[::1]:80/cb"], "http://[::1]/cb"),
    matchRedirectUri(["http://127.0.0.1/cb"], "http://127.0.0.1:5000/other"),
    matchRedirectUri(["http://127.0.0.1/cb"], "http://[::1]:5000/cb"),
    matchRedirectUri(["http://127.0.0.1/cb"], "http://127.0.0.1:70000/cb"),
    matchRedirectUri(["http://localhost/cb"], "http://localhost:5000/cb"),
    matchRedirectUri(["https://127.0.0.1/cb"], "https://127.0.0.1:5000/cb"),
  ], [true, true, false, false, false, false, false]);
});

test("resolveScopes", () => {
  const all = ["openid", "email"];
  assert.deepEqual(resolveScopes(" email  openid email ", all, ["openid"]), { ok: true, scopes: ["email", "openid"] });
  assert.deepEqual(resolveScopes(undefined, all, ["openid"]), { ok: true, scopes: ["openid"] });
  assert.deepEqual(resolveScopes("   ", all, ["email", "openid"]), { ok: true, scopes: ["email", "openid"] });
  assert.deepEqual(resolveScopes("z openid Email z", all, []), { ok: false, invalid: ["z", "Email"] });
});

test("checkCallback", () => {
  const p = { state: "abc", provider: "github", createdAt: 1000 };
  const run = (params: object, pending: typeof p | null = p, provider = "github", now = 2000) =>
    checkCallback(params, pending, provider, now, 5000);
  const no = (reason: string) => ({ ok: false, reason });
  assert.deepEqual(run({ state: "abc", code: "xyz" }), { ok: true, code: "xyz" });
  assert.deepEqual(run({ state: "abc", code: "xyz", error: "" }), { ok: true, code: "xyz" });
  assert.deepEqual(run({ state: "abc", code: "x" }, null), no("state_mismatch"));
  assert.deepEqual(run({ code: "x" }, p, "google", 9000), no("state_mismatch"));
  assert.deepEqual(run({ state: "abc" }, p, "google", 9000), no("provider_mismatch"));
  assert.deepEqual(run({ state: "abc", error: "access_denied" }, p, "github", 6000), no("expired"));
  assert.deepEqual(run({ state: "abc", code: "x", error: "access_denied" }), no("access_denied"));
  assert.deepEqual(run({ state: "abc", error: "server_error" }), no("provider_error"));
  assert.deepEqual(run({ state: "abc", code: "" }), no("missing_code"));
});

test("resolveIdentity", () => {
  const users = [
    { id: "u1", email: "Ann@x.io", emailVerified: true, identities: [{ provider: "google", subject: "g1" }] },
    { id: "u2", email: "cy@x.io", emailVerified: false, identities: [] },
  ];
  const run = (provider: string, subject: string, email: string | null, emailVerified = true) =>
    resolveIdentity({ provider, subject, email, emailVerified }, users);
  const conflict = { action: "reject", reason: "email_conflict" };
  assert.deepEqual(run("google", "g1", null, false), { action: "login", userId: "u1" });
  assert.deepEqual(run("github", "7", "  "), { action: "reject", reason: "email_required" });
  assert.deepEqual(run("github", "7", " ann@X.io "), { action: "link", userId: "u1" });
  assert.deepEqual(run("github", "7", "bob@x.io", false), { action: "create" });
  assert.deepEqual(run("github", "7", "ann@x.io", false), conflict);
  assert.deepEqual(run("github", "7", "cy@x.io"), conflict);
  assert.deepEqual(run("google", "G1", "ann@x.io"), conflict);
});

test("unlinkProvider", () => {
  const g = { provider: "google", subject: "g1" };
  const h = { provider: "github", subject: "h1" };
  const account = { hasPassword: false, identities: [g, h, { provider: "google", subject: "g2" }] };
  assert.deepEqual(unlinkProvider(account, "google"), { ok: true, identities: [h] });
  assert.equal(account.identities.length, 3);
  assert.deepEqual(unlinkProvider({ hasPassword: true, identities: [g] }, "google"), { ok: true, identities: [] });
  assert.deepEqual(unlinkProvider({ hasPassword: false, identities: [g] }, "google"), { ok: false, reason: "last_method" });
  assert.deepEqual(unlinkProvider({ hasPassword: false, identities: [g] }, "github"), { ok: false, reason: "not_linked" });
});

test("limitSessions", () => {
  const s = (id: string, createdAt: number, lastSeenAt: number, expiresAt = 100) => ({ id, createdAt, lastSeenAt, expiresAt });
  const list = [s("a", 1, 10), s("b", 2, 30), s("c", 3, 20)];
  assert.deepEqual(limitSessions(list, 50, 2), { keep: ["b", "c"], evict: ["a"] });
  assert.deepEqual(limitSessions(list, 100, 2), { keep: [], evict: ["a", "b", "c"] });
  assert.deepEqual(limitSessions(list, 50, 0), { keep: [], evict: ["a", "b", "c"] });
  assert.deepEqual(limitSessions([s("x", 1, 90, 40), s("y", 1, 5)], 50, 1), { keep: ["y"], evict: ["x"] });
  assert.deepEqual(limitSessions([s("old", 1, 5), s("new", 2, 5)], 50, 1), { keep: ["new"], evict: ["old"] });
  assert.deepEqual(limitSessions([s("n", 1, 5), s("m", 1, 5)], 50, 1), { keep: ["m"], evict: ["n"] });
  assert.throws(() => limitSessions(list, 50, -1), RangeError);
  assert.throws(() => limitSessions(list, 50, 1.5), RangeError);
});
