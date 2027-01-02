import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePullRequestUrl, parsePatch, summarizeDiff, summarizeReviews, taskProgress, formatAge } from "../src/index.ts";

const base = "https://github.com/acme/web";
const file = (path: string, additions = 1, deletions = 0) => ({ path, additions, deletions });
const rv = (reviewer: string, state: any, submittedAt: number) => ({ reviewer, state, submittedAt });

test("url: valid", () => {
  assert.deepEqual(parsePullRequestUrl(`${base}-app/pull/42`), { owner: "acme", repo: "web-app", number: 42, tab: "conversation" });
  assert.deepEqual(parsePullRequestUrl(`${base}.js/pull/7/files/?w=1#top`), { owner: "acme", repo: "web.js", number: 7, tab: "files" });
  assert.equal(parsePullRequestUrl(`${base}/pull/7/commits#a/b`)?.tab, "commits");
});

test("url: invalid", () => {
  for (const u of [`${base}/issues/7`, `${base}/pull/07`, `${base}/pull/0`, `${base}/pull/7/other`, `${base}/pull/7/files/x`,
    `${base}/pull/7//`, "http://github.com/acme/web/pull/7", "https://github.com/acme/../pull/7", "https://github.com/a_b/web/pull/7"]) {
    assert.equal(parsePullRequestUrl(u), null, u);
  }
});

test("patch: numbering and preamble", () => {
  assert.deepEqual(parsePatch("--- a/f\n+++ b/f\n@@ -3,2 +3,2 @@ fn()\n a\n-b\n+c\n"), [
    { type: "context", oldLine: 3, newLine: 3, text: "a" },
    { type: "del", oldLine: 4, newLine: null, text: "b" },
    { type: "add", oldLine: null, newLine: 4, text: "c" },
  ]);
  assert.deepEqual(parsePatch("@@ -0,0 +1 @@\n+hi\n\\ No newline at end of file"), [{ type: "add", oldLine: null, newLine: 1, text: "hi" }]);
});

test("patch: several hunks and empty lines", () => {
  assert.deepEqual(parsePatch("@@ -1 +1 @@\n\n@@ -10 +20 @@\n x"), [
    { type: "context", oldLine: 1, newLine: 1, text: "" },
    { type: "context", oldLine: 10, newLine: 20, text: "x" },
  ]);
  assert.deepEqual(parsePatch(""), []);
});

test("patch: errors", () => {
  assert.throws(() => parsePatch("@@ nonsense"), Error);
  assert.throws(() => parsePatch("@@ -1 +1 @@\n?x"), Error);
});

test("diff: ignoring by name and path", () => {
  assert.deepEqual(summarizeDiff([file("src/a.ts", 20, 5), file("web/package-lock.json", 900)], ["package-lock.json"]),
    { files: 1, additions: 20, deletions: 5, ignoredFiles: 1, size: "S" });
  assert.deepEqual(summarizeDiff([file("dist/x/y.js", 1, 1), file("src/b.ts", 60, 40)], ["dist/**"]),
    { files: 1, additions: 60, deletions: 40, ignoredFiles: 1, size: "L" });
});

test("diff: wildcards", () => {
  const n = (path: string, p: string) => summarizeDiff([file(path)], [p]).ignoredFiles;
  assert.equal(n("a/b.snap", "*.snap"), 1);
  assert.equal(n("src/a/b.ts", "src/*.ts"), 0);
  assert.equal(n("gen/a.ts", "**/gen/*"), 1);
  assert.equal(n("x/y/gen/a.ts", "**/gen/*"), 1);
  assert.equal(n("src/a.ts", "src/**/a.ts"), 1);
  assert.equal(n("xgen/a.ts", "**/gen/*"), 0);
  assert.equal(n("axts", "a.ts"), 0);
  assert.equal(n("ab", "a?"), 0);
  assert.equal(n("A.md", "a.md"), 0);
});

test("diff: size boundaries and errors", () => {
  for (const [t, size] of [[0, "XS"], [9, "XS"], [10, "S"], [30, "M"], [100, "L"], [499, "L"], [500, "XL"]] as const) {
    assert.equal(summarizeDiff([file("a", t)], []).size, size, String(t));
  }
  assert.throws(() => summarizeDiff([file("a", -1)], []), RangeError);
  assert.throws(() => summarizeDiff([file("a", 1, 1.5)], ["a"]), RangeError);
});

test("reviews: comments and author", () => {
  assert.deepEqual(summarizeReviews([rv("bo", "APPROVED", 1), rv("bo", "COMMENTED", 2), rv("cy", "COMMENTED", 3)], "al", 1),
    { approved: ["bo"], changesRequested: [], commented: ["cy"], status: "approved" });
  assert.deepEqual(summarizeReviews([rv("Bo", "CHANGES_REQUESTED", 5), rv("AL", "APPROVED", 6)], "al", 1),
    { approved: [], changesRequested: ["Bo"], commented: [], status: "changes_requested" });
});

test("reviews: ordering, case, dismissal", () => {
  const input = [rv("BO", "APPROVED", 9), rv("bo", "CHANGES_REQUESTED", 1), rv("cy", "APPROVED", 2), rv("cy", "DISMISSED", 3),
    rv("di", "COMMENTED", 1), rv("di", "APPROVED", 2), rv("di", "DISMISSED", 3), rv("Zed", "APPROVED", 4), rv("amy", "APPROVED", 4)];
  const copy = structuredClone(input);
  assert.deepEqual(summarizeReviews(input, "al", 4),
    { approved: ["amy", "BO", "Zed"], changesRequested: [], commented: ["di"], status: "review_required" });
  assert.deepEqual(input, copy);
  assert.deepEqual(summarizeReviews([rv("bo", "APPROVED", 1), rv("bo", "CHANGES_REQUESTED", 1)], "al", 0).changesRequested, ["bo"]);
});

test("reviews: zero required and errors", () => {
  assert.equal(summarizeReviews([], "al", 0).status, "approved");
  assert.throws(() => summarizeReviews([], "al", -1), RangeError);
});

test("tasks", () => {
  assert.deepEqual(taskProgress("- [x] tests\r\n- [ ] docs\r\n1. [X] changelog"), { done: 2, total: 3, percent: 66 });
  assert.deepEqual(taskProgress("<!-- - [ ] hidden -->\nNo tasks"), { done: 0, total: 0, percent: null });
  assert.deepEqual(taskProgress("  * [x]\n\t+ [ ] b\n2) [ ] c\n-[ ] no\n- [] no\n- [x]no\ntext - [ ] no"), { done: 1, total: 3, percent: 33 });
  assert.deepEqual(taskProgress("```md\n- [ ] a\n~~~\n- [ ] b\n```\n- [x] c\n  ~~~\n- [ ] d"), { done: 1, total: 1, percent: 100 });
  assert.deepEqual(taskProgress("- [x] a\n<!--\n- [ ] b"), { done: 1, total: 1, percent: 100 });
});

test("age", () => {
  const m = 60_000, h = 60 * m, d = 24 * h;
  for (const [ms, s] of [[-5000, "just now"], [59_999, "just now"], [m, "1m ago"], [h - 1, "59m ago"], [5_400_000, "1h ago"],
    [d, "1d ago"], [30 * d - 1, "29d ago"], [45 * d, "1mo ago"], [364 * d, "12mo ago"], [365 * d, "1y ago"], [800 * d, "2y ago"]] as const) {
    assert.equal(formatAge(0, ms), s, String(ms));
  }
  assert.throws(() => formatAge(NaN, 0), RangeError);
  assert.throws(() => formatAge(0, Infinity), RangeError);
});
