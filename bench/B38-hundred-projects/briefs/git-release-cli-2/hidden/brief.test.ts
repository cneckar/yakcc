import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLog, cancelReverts, latestRelease, nextVersion, insertRelease, setManifestVersion } from "../src/index.ts";

const c = (hash: string, body = "", subject = "s") => ({ hash, subject, body });

test("parseLog splits records and cleans fields", () => {
  assert.deepEqual(
    parseLog("abc1234\x1ffix: a\x1f\x1e\r\ndef5678\x1f feat: b \x1f\nline 1\r\nline 2\n\x1e\n"),
    [c("abc1234", "", "fix: a"), c("def5678", "line 1\nline 2", "feat: b")],
  );
  assert.deepEqual(parseLog("0123456\x1fs\x1fx\x1fy"), [c("0123456", "x\x1fy")]);
});

test("parseLog rejects malformed records", () => {
  assert.throws(() => parseLog("abc1234\x1fonly subject\x1e"), Error);
  assert.throws(() => parseLog("ABC1234\x1fs\x1f\x1e"), Error);
  assert.throws(() => parseLog("abc123\x1fs\x1f\x1e"), Error);
});

test("cancelReverts removes pairs and restores on re-revert", () => {
  const a = c("aaaaaaa111");
  const r1 = c("bbbbbbb222", "Why.\n  This reverts commit aaaaaaa.  ");
  const r2 = c("ccccccc333", "This reverts commit bbbbbbb222.");
  const other = c("ddddddd444");
  assert.deepEqual(cancelReverts([other, r1, a]), [other]);
  assert.deepEqual(cancelReverts([r2, r1, a]), [a]);
});

test("cancelReverts needs every target, older than the revert", () => {
  const a = c("aaaaaaa111");
  const b = c("bbbbbbb222");
  const partial = c("eeeeeee555", "This reverts commit aaaaaaa111.\nThis reverts commit 9999999.");
  const both = c("fffffff666", "This reverts commit aaaaaaa111.\nThis reverts commit bbbbbbb222.");
  const early = c("1234567", "This reverts commit aaaaaaa111.");
  const inline = c("7654321", "Note: This reverts commit aaaaaaa111.", 'Revert "s"');
  assert.deepEqual(cancelReverts([partial, a]), [partial, a]);
  assert.deepEqual(cancelReverts([both, b, a]), []);
  assert.deepEqual(cancelReverts([a, early]), [a, early]);
  assert.deepEqual(cancelReverts([inline, a]), [inline, a]);
});

test("latestRelease uses numeric precedence and the prefix", () => {
  const tags = ["v1.10.0", "v1.9.0", "v2.0.0-rc.1", "V3.0.0", "v4.0", "v05.0.0", "v6.0.0+1", "nightly"];
  assert.deepEqual(latestRelease(tags, { prefix: "v" }), { tag: "v1.10.0", version: "1.10.0" });
  assert.deepEqual(latestRelease(tags, { prefix: "v", includePrereleases: true }), { tag: "v2.0.0-rc.1", version: "2.0.0-rc.1" });
  assert.equal(latestRelease(["api@1.0.0"], { prefix: "web@" }), null);
});

test("latestRelease orders prereleases", () => {
  const opts = { prefix: "", includePrereleases: true };
  assert.equal(latestRelease(["1.0.0-rc.2", "1.0.0-rc.10", "1.0.0-beta.20"], opts)?.tag, "1.0.0-rc.10");
  assert.equal(latestRelease(["1.0.0", "1.0.0-rc.1"], opts)?.tag, "1.0.0");
});

test("nextVersion from null and stable", () => {
  assert.equal(nextVersion(null, "major"), "0.1.0");
  assert.equal(nextVersion(null, "patch", "alpha"), "0.1.0-alpha.1");
  assert.equal(nextVersion("1.4.2", "patch"), "1.4.3");
  assert.equal(nextVersion("1.4.2", "minor"), "1.5.0");
  assert.equal(nextVersion("1.4.2", "major", "beta"), "2.0.0-beta.1");
});

test("nextVersion from a prerelease", () => {
  assert.equal(nextVersion("1.5.0-beta.9", "patch", "beta"), "1.5.0-beta.10");
  assert.equal(nextVersion("1.5.0-beta.2", "minor"), "1.5.0");
  assert.equal(nextVersion("1.5.0-beta.2", "major"), "2.0.0");
  assert.equal(nextVersion("2.0.0-beta.2", "major", "rc"), "2.0.0-rc.1");
  assert.equal(nextVersion("1.4.3-rc.2", "minor", "beta"), "1.5.0-beta.1");
  assert.throws(() => nextVersion("1.5.0-rc.1", "patch", "beta"), Error);
});

test("nextVersion rejects bad input", () => {
  assert.throws(() => nextVersion("v1.0.0", "patch"), Error);
  assert.throws(() => nextVersion("1.0.0", "patch", "RC1"), Error);
});

test("insertRelease places a new entry", () => {
  assert.equal(
    insertRelease("# Changelog\r\n\r\n## [unreleased]\r\n\r\n\r\n## [1.0.0] - 2026-01-01\r\n### Fixed\r\n- first\r\n", "1.1.0", "## [1.1.0]\r\n- new\r\n\r\n"),
    "# Changelog\n\n## [unreleased]\n\n## [1.1.0]\n- new\n\n## [1.0.0] - 2026-01-01\n### Fixed\n- first\n",
  );
  assert.equal(insertRelease("# Log\n## Unreleased\n- wip", "0.1.0", "## 0.1.0"), "# Log\n\n## Unreleased\n- wip\n\n## 0.1.0\n");
});

test("insertRelease replaces in place and checks the heading", () => {
  assert.equal(
    insertRelease("## 2.0.0\n- two\n\n## 1.0.0 (old)\n- one\n\n## 0.9.0\n", "1.0.0", "## 1.0.0\n- redo"),
    "## 2.0.0\n- two\n\n## 1.0.0\n- redo\n\n## 0.9.0\n",
  );
  assert.throws(() => insertRelease("", "1.0.0", "## [1.0.1]\n- x"), Error);
});

test("setManifestVersion edits only the top-level value", () => {
  assert.equal(
    setManifestVersion('{\r\n\t"name": "a",\r\n\t"version":   "1.0.0"\r\n}\r\n', "1.1.0"),
    '{\r\n\t"name": "a",\r\n\t"version":   "1.1.0"\r\n}\r\n',
  );
  assert.equal(
    setManifestVersion('{"d":"version","e":"a \\"version\\": {","x":[{"version":"9"}],"version" : "0.1.0"}', "0.2.0-rc.1"),
    '{"d":"version","e":"a \\"version\\": {","x":[{"version":"9"}],"version" : "0.2.0-rc.1"}',
  );
});

test("setManifestVersion rejects bad input", () => {
  assert.throws(() => setManifestVersion('{"version":"1.0.0",}', "1.0.1"), Error);
  assert.throws(() => setManifestVersion('{"a":{"version":"1.0.0"}}', "1.0.1"), Error);
  assert.throws(() => setManifestVersion('{"version":1}', "1.0.1"), Error);
  assert.throws(() => setManifestVersion('{"version":"1.0.0"}', "v1.0.1"), Error);
});
