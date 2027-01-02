import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  verifySignature, matchGlob, computeLabels, selectReviewers,
  summarizeReviews, evaluateMerge, parseCommands,
} from "../src/index.ts";

const secret = "It's a Secret to Everybody";
const sig = "757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17";

test("verifySignature accepts and rejects", () => {
  assert.equal(verifySignature("Hello, World!", `sha256=${sig}`, secret), true);
  assert.equal(verifySignature("Hello, World!", `sha256=${sig.toUpperCase()}`, secret), true);
  assert.equal(verifySignature("Hello, World", `sha256=${sig}`, secret), false);
  const bad = [undefined, "", sig, `SHA256=${sig}`, "sha256=abc", `sha256=${sig}00`, ` sha256=${sig}`];
  assert.deepEqual(bad.map((h) => verifySignature("Hello, World!", h, secret)), bad.map(() => false));
});

test("verifySignature empty secret and UTF-8", () => {
  const empty = createHmac("sha256", "").update("x").digest("hex");
  assert.equal(verifySignature("x", `sha256=${empty}`, ""), false);
  const uni = createHmac("sha256", "k").update("héllo ✓", "utf8").digest("hex");
  assert.equal(verifySignature("héllo ✓", `sha256=${uni}`, "k"), true);
});

test("matchGlob single-segment wildcards", () => {
  assert.equal(matchGlob("src/*.ts", "src/a.ts"), true);
  assert.equal(matchGlob("src/*.ts", "src/x/a.ts"), false);
  assert.equal(matchGlob("*.md", "docs/a.md"), false);
  assert.equal(matchGlob("*", ".env"), true);
  assert.deepEqual([matchGlob("a?.js", "ab.js"), matchGlob("a?.js", "a.js")], [true, false]);
  assert.deepEqual(
    [matchGlob("a.(js)", "a.(js)"), matchGlob("a.js", "abjs"), matchGlob("Docs/*", "docs/a")],
    [true, false, false],
  );
});

test("matchGlob double star", () => {
  assert.equal(matchGlob("**/*.md", "README.md"), true);
  assert.equal(matchGlob("**/*.md", "a/b/c.md"), true);
  assert.deepEqual([matchGlob("a/**/b", "a/b"), matchGlob("a/**/b", "a/x/y/b")], [true, true]);
  assert.equal(matchGlob("docs/**", "docs/a/b"), true);
  assert.equal(matchGlob("docs/**", "docs"), false);
  assert.deepEqual([matchGlob("src/a**", "src/abc"), matchGlob("src/a**", "src/ab/c")], [true, false]);
});

const f = (path: string, additions = 1, deletions = 0) => ({ path, additions, deletions });

test("computeLabels rules", () => {
  const rules = [
    { label: "docs", patterns: ["**/*.md"] },
    { label: "code", patterns: ["!**/*.test.ts", "src/**"] },
    { label: "docs", patterns: ["docs/**"] },
  ];
  assert.deepEqual(computeLabels([f("src/a.test.ts"), f("docs/x.png")], rules, ["code", "bug", "size/XL"]),
    { add: ["docs", "size/XS"], remove: ["code", "size/XL"] });
  assert.deepEqual(computeLabels([f("src/a.test.ts"), f("src/a.ts")], rules, ["size/XS"]),
    { add: ["code"], remove: [] });
});

test("computeLabels sizes", () => {
  const totals = [0, 9, 10, 29, 30, 99, 100, 499, 500];
  assert.deepEqual(totals.map((n) => computeLabels([f("a", n, 0)], [], []).add[0]),
    ["XS", "XS", "S", "S", "M", "M", "L", "L", "XL"].map((s) => `size/${s}`));
  assert.deepEqual(computeLabels([f("a", 4, 3), f("b", 0, 3)], [], []).add, ["size/S"]);
  assert.deepEqual(computeLabels([], [], []), { add: ["size/XS"], remove: [] });
});

test("selectReviewers", () => {
  const base = { candidates: ["dee", "bob", "amy", "bob", "cat"], author: "amy", alreadyRequested: [] as string[], openReviewCounts: { dee: 0, bob: 2 }, count: 5 };
  assert.deepEqual(selectReviewers(base), ["cat", "dee", "bob"]);
  assert.deepEqual(selectReviewers({ ...base, count: 2, alreadyRequested: ["cat", "cat", "amy"] }), ["dee"]);
  assert.deepEqual(selectReviewers({ ...base, count: 1, alreadyRequested: ["zed", "cat"] }), []);
  assert.deepEqual(selectReviewers({ ...base, count: 0 }), []);
  assert.throws(() => selectReviewers({ ...base, count: -1 }), RangeError);
  assert.throws(() => selectReviewers({ ...base, count: 1.5 }), RangeError);
});

const rv = (user: string, state: any, minute: number, commitId = "head") =>
  ({ user, state, submittedAt: `2026-01-01T00:0${minute}:00Z`, commitId });
const opts = { author: "me", headSha: "head", dismissStale: false };

test("summarizeReviews", () => {
  const reviews = [
    rv("zoe", "APPROVED", 5), rv("zoe", "CHANGES_REQUESTED", 1),
    rv("bob", "CHANGES_REQUESTED", 1), rv("bob", "COMMENTED", 2),
    rv("cat", "APPROVED", 1), rv("cat", "DISMISSED", 2),
    rv("amy", "APPROVED", 1, "old"), rv("me", "APPROVED", 1),
    rv("dan", "APPROVED", 3), rv("dan", "CHANGES_REQUESTED", 3),
  ];
  assert.deepEqual(summarizeReviews(reviews, opts), { approvals: ["amy", "zoe"], changesRequested: ["bob", "dan"] });
  assert.deepEqual(summarizeReviews(reviews, { ...opts, dismissStale: true }), { approvals: ["zoe"], changesRequested: ["bob", "dan"] });
});

test("summarizeReviews stale", () => {
  const s = { ...opts, dismissStale: true };
  assert.deepEqual(summarizeReviews([rv("a", "CHANGES_REQUESTED", 1, "old")], s), { approvals: [], changesRequested: ["a"] });
  assert.deepEqual(summarizeReviews([rv("a", "CHANGES_REQUESTED", 1), rv("a", "APPROVED", 2, "old")], s), { approvals: [], changesRequested: [] });
});

const ok = { state: "open" as "open" | "closed", draft: false, mergeable: true as boolean | null, labels: [] as string[], approvals: ["a"], changesRequested: [] as string[], checks: [] as any[] };
const rules = { requiredApprovals: 1, requiredChecks: [] as string[], blockingLabels: ["wip", "hold"] };
const ck = (name: string, conclusion: string | null, status = "completed") => ({ name, status, conclusion });

test("evaluateMerge", () => {
  assert.deepEqual(evaluateMerge(ok, rules), { mergeable: true, reasons: [] });
  assert.deepEqual(
    evaluateMerge({ ...ok, state: "closed", draft: true, mergeable: false, approvals: [], changesRequested: ["b"], labels: ["wip", "x", "hold", "wip"] }, rules),
    { mergeable: false, reasons: ["not_open", "draft", "conflicts", "changes_requested", "insufficient_approvals", "blocked_label:hold", "blocked_label:wip"] });
  assert.deepEqual(evaluateMerge({ ...ok, mergeable: null }, rules).reasons, ["mergeability_unknown"]);
});

test("evaluateMerge checks", () => {
  const checks = [ck("s", "success"), ck("n", "neutral"), ck("k", "skipped"), ck("p", null, "queued"), ck("q", null, "in_progress"),
    ck("f", "cancelled"), ck("r", "failure"), ck("r", "success"), ck("other", "failure")];
  const requiredChecks = ["q", "m", "f", "s", "n", "k", "r", "p", "m"];
  assert.deepEqual(evaluateMerge({ ...ok, checks }, { ...rules, requiredChecks }).reasons,
    ["check_pending:q", "check_missing:m", "check_failed:f", "check_pending:p"]);
});

test("parseCommands", () => {
  assert.deepEqual(parseCommands("Nice!\r\n/LABEL bug  Ui \r\n/assign @amy bob @\n/merge now"),
    [{ name: "label", args: ["bug", "Ui"] }, { name: "assign", args: ["amy", "bob"] }, { name: "merge", args: [] }]);
  assert.deepEqual(parseCommands(" /merge\nplease /merge\n/mergex\n/merge!\n/dance\n/label\n/unlabel   \n/assign @"), []);
  assert.deepEqual(parseCommands("/hold\n  ```js\n/merge\n```\n/unlabel @x\n```\n/merge"),
    [{ name: "hold", args: [] }, { name: "unlabel", args: ["@x"] }]);
});
