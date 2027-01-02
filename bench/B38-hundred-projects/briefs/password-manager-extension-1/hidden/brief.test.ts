import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSite, matchCredentials, analyzeForm, decideSave, generatePassword, auditPasswords } from "../src/index.ts";

const cred = (id: string, url: string, username = "u", password = "p", lastUsed = 0) =>
  ({ id, url, username, password, lastUsed });
const ids = (list: { id: string }[]) => list.map((c) => c.id);
const text = (id: string, extra = {}) => ({ id, type: "text", ...extra });
const pw = (id: string, extra = {}) => ({ id, type: "password", ...extra });
const form = (kind: string, usernameId: string | null, passwordId: string | null, newPasswordId: string | null) =>
  ({ kind, usernameId, passwordId, newPasswordId });

test("parseSite: normalises", () => {
  assert.deepEqual(["https://WWW.Example.com:443/login?x=1", "http://me:pw@app.example.com.:8080/#a"].map(parseSite), [
    { scheme: "https", host: "example.com", port: null },
    { scheme: "http", host: "app.example.com", port: 8080 },
  ]);
});

test("parseSite: rejects", () => {
  assert.deepEqual(["ftp://example.com", "example.com", ""].map(parseSite), [null, null, null]);
});

const saved = [
  cred("a", "https://example.com", "u", "p", 1), cred("b", "https://login.example.com"),
  cred("c", "http://example.com", "u", "p", 9), cred("d", "https://other.example.com"),
  cred("e", "https://example.com:8443"), cred("f", "nonsense"),
  cred("g", "https://notexample.com"), cred("h", "https://com"),
];

test("matchCredentials: hosts", () => {
  assert.deepEqual(ids(matchCredentials(saved, "https://login.example.com/x")), ["b", "a", "c"]);
});

test("matchCredentials: schemes, ports, bad page", () => {
  const pages = ["http://example.com", "https://example.com:8443", "about:blank"];
  assert.deepEqual(pages.map((page) => ids(matchCredentials(saved, page))), [["c"], ["e"], []]);
});

test("matchCredentials: ordering and no mutation", () => {
  const list = [
    cred("w", "https://example.com", "u", "p", 99), cred("z", "https://b.example.com", "u", "p", 1),
    cred("y", "https://b.example.com", "u", "p", 5), cred("x", "https://b.example.com", "u", "p", 1),
  ];
  assert.deepEqual(ids(matchCredentials(list, "https://a.b.example.com")), ["y", "x", "z", "w"]);
  assert.deepEqual(ids(list), ["w", "z", "y", "x"]);
});

test("analyzeForm: no password field", () => {
  assert.deepEqual(analyzeForm([text("q"), text("u", { autocomplete: "section-a USERNAME" })]), form("username-only", "u", null, null));
  assert.deepEqual(analyzeForm([{ id: "e", type: "email" }, pw("p", { visible: false })]), form("none", null, null, null));
});

test("analyzeForm: unmarked passwords", () => {
  const forms = [[{ id: "u", type: "email" }, { id: "p", type: "PASSWORD" }], [pw("a"), pw("b")], [pw("a"), pw("b"), pw("c")]];
  assert.deepEqual(forms.map(analyzeForm), [
    form("login", "u", "p", null),
    form("signup", null, null, "a"),
    form("password-change", null, "a", "b"),
  ]);
});

test("analyzeForm: autocomplete markers", () => {
  const cur = { autocomplete: "current-password" };
  const neu = { autocomplete: "new-password" };
  assert.deepEqual(analyzeForm([pw("o", cur), pw("n", neu), pw("r", neu)]), form("password-change", null, "o", "n"));
  assert.deepEqual(analyzeForm([pw("x"), pw("n", neu)]), form("signup", null, null, "n"));
  assert.deepEqual(analyzeForm([pw("x"), pw("y"), pw("o", cur)]), form("login", null, "o", null));
  assert.deepEqual(analyzeForm([pw("b", { autocomplete: "current-password new-password" })]), form("signup", null, null, "b"));
});

test("analyzeForm: username choice", () => {
  const user = (...fields: Parameters<typeof analyzeForm>[0]) => analyzeForm(fields).usernameId;
  assert.equal(user(text("a", { name: "UserName" }), text("b"), pw("p")), "a");
  assert.equal(user(text("a"), { id: "b", type: "tel" }, pw("p"), text("c")), "b");
  assert.equal(user(text("a", { name: "login" }), pw("p"), text("c", { autocomplete: "username" })), "c");
  assert.equal(user(pw("x"), text("a"), pw("o", { autocomplete: "current-password" })), null);
});

const url = "https://example.com/login";
const one = [cred("1", "https://example.com", "Ann@x.io", "old", 1)];
const two = [cred("1", url, "a", "one", 1), cred("2", url, "a", "two", 5)];

test("decideSave: known username", () => {
  assert.deepEqual(decideSave(one, { url, username: " ann@x.io", password: "OLD" }), { action: "update", id: "1" });
  assert.deepEqual(decideSave(one, { url, username: "ann@x.io", password: "old" }), { action: "none" });
  assert.deepEqual(decideSave(two, { url, username: "a", password: "three" }), { action: "update", id: "2" });
  assert.deepEqual(decideSave(two, { url, username: "a", password: "one" }), { action: "none" });
});

test("decideSave: add and ignore", () => {
  assert.deepEqual(decideSave(one, { url, username: "bob", password: "old" }), { action: "add" });
  assert.deepEqual(decideSave(one, { url, username: "ann@x.io", password: "" }), { action: "none" });
  assert.deepEqual(decideSave(one, { url: "file:///x", username: "a", password: "b" }), { action: "none" });
});

test("decideSave: empty username", () => {
  assert.deepEqual(decideSave(two, { url, username: "  ", password: "three" }), { action: "add" });
  assert.deepEqual(decideSave(two, { url, username: "", password: "two" }), { action: "none" });
  assert.deepEqual(decideSave(one, { url, username: "", password: "x" }), { action: "update", id: "1" });
});

const opts = { length: 4, lowercase: true, uppercase: false, digits: true, symbols: false };
const all = { length: 4, lowercase: true, uppercase: true, digits: true, symbols: true };
const zero = () => 0;

test("generatePassword: output", () => {
  assert.equal(generatePassword(opts, zero), "aaa0");
  assert.equal(generatePassword(opts, (n) => n - 1), "999z");
  assert.deepEqual(
    [generatePassword(all, zero), generatePassword({ ...all, excludeAmbiguous: true }, zero)],
    ["aA0!", "aA2!"]);
});

test("generatePassword: one call per character", () => {
  const seen: number[] = [];
  generatePassword(opts, (n) => { seen.push(n); return 0; });
  assert.deepEqual(seen, [36, 36, 36, 10]);
});

test("generatePassword: limits", () => {
  const bad = [{ lowercase: false, digits: false }, { length: 1 }, { length: 4.5 }, { length: 129 }];
  for (const change of bad) assert.throws(() => generatePassword({ ...opts, ...change }, zero), RangeError);
  assert.equal(generatePassword({ ...opts, length: 128 }, zero).length, 128);
});

test("auditPasswords: weak", () => {
  const passwords = ["aB3$xyz", "aB3defgh", "abcdefgh1234567", "abcdefgh12345678", "aB3\u{1F600}\u{1F600}\u{1F600}\u{1F600}", ""];
  const list = passwords.map((p, i) => cred(String(i), "https://a.com", "u", p));
  assert.deepEqual(auditPasswords(list), ["0", "2", "4"].map((id) => ({ id, issues: ["weak"] })));
});

test("auditPasswords: reused", () => {
  const s = "Tr0ub4dor&3x";
  assert.deepEqual(auditPasswords([cred("1", "https://a.com", "u", s), cred("2", "https://b.com", "u", s)]),
    [{ id: "1", issues: ["reused"] }, { id: "2", issues: ["reused"] }]);
  assert.deepEqual(auditPasswords([cred("1", "https://a.com", "u", s), cred("2", "http://www.a.com:81", "v", s)]), []);
  assert.deepEqual(ids(auditPasswords([cred("1", "bad", "u", s), cred("2", "bad", "u", s)])), ["1", "2"]);
});

test("auditPasswords: both issues, input order, empty skipped", () => {
  assert.deepEqual(auditPasswords([cred("2", "https://a.com", "u", "abc"), cred("1", "https://b.com", "u", "abc")]),
    [{ id: "2", issues: ["weak", "reused"] }, { id: "1", issues: ["weak", "reused"] }]);
  assert.deepEqual(auditPasswords([cred("1", "https://a.com", "u", ""), cred("2", "https://b.com", "u", "")]), []);
});
