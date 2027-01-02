import { test } from "node:test";
import assert from "node:assert/strict";
import { generatePassword, lockStatus, searchEntries, auditVault, parseImportCsv, mergeVaults } from "../src/index.ts";

const all = { length: 4, lowercase: true, uppercase: true, digits: true, symbols: true };
const none = { length: 8, lowercase: false, uppercase: false, digits: false, symbols: false };
const E = (id: string, o: object = {}) => ({ id, title: id, url: "https://x.com", username: "u", password: "Str0ng!pass-" + id, updatedAt: 0, ...o });

test("generate: examples", () => {
  assert.equal(generatePassword(all, () => 0), "A0!a");
  assert.equal(generatePassword({ ...none, lowercase: true, digits: true, length: 3 }, (m) => m - 1), "z99");
});
test("generate: ambiguous characters removed", () => {
  assert.equal(generatePassword({ ...none, uppercase: true, digits: true, length: 2, excludeAmbiguous: true }, () => 0), "2A");
});
test("generate: errors and maximum length", () => {
  for (const o of [none, { ...all, length: 3 }, { ...all, length: 129 }, { ...all, length: 8.5 }]) {
    assert.throws(() => generatePassword(o, () => 0), RangeError);
  }
  assert.equal(generatePassword({ ...all, length: 128 }, () => 0).length, 128);
});

const cfg = { idleTimeoutMs: 100, maxSessionMs: 1000 };
const S = (o: object = {}) => ({ unlockedAt: 0, lastActivityAt: 50, manuallyLocked: false, ...o });
test("lock: idle boundary", () => {
  assert.deepEqual(lockStatus(S(), cfg, 120), { locked: false, reason: null, msUntilLock: 30 });
  assert.deepEqual(lockStatus(S(), cfg, 150), { locked: true, reason: "idle", msUntilLock: 0 });
});
test("lock: precedence", () => {
  assert.equal(lockStatus(S({ unlockedAt: null, manuallyLocked: true }), cfg, 0).reason, "never-unlocked");
  assert.equal(lockStatus(S({ manuallyLocked: true }), cfg, 5000).reason, "manual");
  assert.equal(lockStatus(S(), cfg, 1000).reason, "session-expired");
});
test("lock: last activity and disabled limits", () => {
  assert.equal(lockStatus(S({ unlockedAt: 500 }), cfg, 550).msUntilLock, 50);
  assert.equal(lockStatus(S({ lastActivityAt: null }), cfg, 40).msUntilLock, 60);
  assert.equal(lockStatus(S({ lastActivityAt: 950 }), cfg, 960).msUntilLock, 40);
  assert.equal(lockStatus(S(), { idleTimeoutMs: 0, maxSessionMs: 0 }, 1e9).msUntilLock, null);
  assert.equal(lockStatus(S(), { idleTimeoutMs: 0, maxSessionMs: 1000 }, 900).msUntilLock, 100);
});

const vault = [
  E("1", { title: "My GitHub", url: "https://github.com", username: "ann" }),
  E("2", { title: "GitHub work", url: "https://github.com/login", username: "bob" }),
  E("3", { title: "Mail", url: "https://mail.example.com/secretpath", username: "gitfan" }),
  E("4", { title: "git old", deleted: true }),
];
const ids = (q: string) => searchEntries(vault, q).map((e) => e.id);
test("search: ranking and all terms", () => {
  assert.deepEqual(ids("git"), ["2", "1", "3"]);
  assert.deepEqual(ids(" GIT  bob "), ["2"]);
});
test("search: empty query, host only", () => {
  assert.deepEqual(ids("  "), ["2", "3", "1"]);
  assert.deepEqual(ids("example.com"), ["3"]);
  assert.deepEqual(ids("secretpath"), []);
});

test("audit: examples", () => {
  assert.deepEqual(auditVault([E("a", { password: "abc", url: "http://x.com" })], 0, 90), [{ id: "a", issues: ["weak", "insecure-url"] }]);
  const p = { password: "Str0ng!pass" };
  assert.deepEqual(auditVault([E("a", p), E("b", p)], 0, 90), [{ id: "a", issues: ["reused"] }, { id: "b", issues: ["reused"] }]);
});
test("audit: weak and url boundaries, deleted ignored", () => {
  const r = auditVault([
    E("a", { password: "abcdefghijklmnop" }),
    E("b", { password: "abcdefghijklmno" }),
    E("c", { password: "Abcdef1g", url: "HTTP://localhost:3000/x" }),
    E("d", { password: "Abcdef1g", deleted: true }),
  ], 0, 90);
  assert.deepEqual(r, [{ id: "b", issues: ["weak"] }]);
});
test("audit: age is strict", () => {
  const day = 86_400_000;
  assert.deepEqual(auditVault([E("a")], 90 * day, 90), []);
  assert.deepEqual(auditVault([E("a")], 90 * day + 1, 90), [{ id: "a", issues: ["old"] }]);
});

test("csv: examples", () => {
  assert.deepEqual(parseImportCsv('name,url,username,password\nSite,https://a.com,ann,"p,1"\nX,https://b.com,bob,\n'),
    { entries: [{ title: "Site", url: "https://a.com", username: "ann", password: "p,1" }], skipped: [2] });
  assert.deepEqual(parseImportCsv('login_uri,login_password\r\nhttps://www.B.com/x,s""t'),
    { entries: [{ title: "b.com", url: "https://www.B.com/x", username: "", password: 's""t' }], skipped: [] });
});
test("csv: BOM, quotes, blank lines, header matching", () => {
  const r = parseImportCsv('\uFEFF Title ,URL,extra,Password,login_password\n\n"a ""q""\nb",u,z, pw ,no,more\n\nshort,u\n');
  assert.deepEqual(r, { entries: [{ title: 'a "q"\nb', url: "u", username: "", password: " pw " }], skipped: [2] });
});
test("csv: errors", () => {
  assert.throws(() => parseImportCsv(""), Error);
  assert.throws(() => parseImportCsv("url,username\na,b"), Error);
  assert.throws(() => parseImportCsv("password\na"), Error);
  assert.throws(() => parseImportCsv('url,password\na,"b'), Error);
});

test("merge: newer wins, sorted", () => {
  const a = E("a"), b2 = E("b", { updatedAt: 2, password: "new" });
  assert.deepEqual(mergeVaults([E("b", { updatedAt: 1 })], [b2, a]), { entries: [a, b2], conflicts: [] });
});
test("merge: equal timestamps", () => {
  const x = E("a", { password: "x" });
  assert.deepEqual(mergeVaults([x], [E("a", { password: "y" })]), { entries: [x], conflicts: ["a"] });
  const d = E("a", { deleted: true });
  assert.deepEqual(mergeVaults([x], [d]), { entries: [d], conflicts: [] });
  assert.deepEqual(mergeVaults([d], [x]), { entries: [d], conflicts: [] });
  assert.deepEqual(mergeVaults([d], [E("a", { deleted: true, title: "z" })]), { entries: [d], conflicts: [] });
});
