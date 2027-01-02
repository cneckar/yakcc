import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseCommands, authorizeCommand, linkedIssues, squashMessage, recordDelivery, retryDelay, planStickyComment,
} from "../src/index.ts";

const ann = { name: "Ann", email: "ann@x.io" };
const bo = { name: "Bo", email: "bo@x.io" };

test("parseCommands: names, args, line numbers", () => {
  assert.deepEqual(parseCommands("LGTM\r\n/Approve\r\n/label \t bug UI \r\n/label x"), [
    { name: "approve", args: [], line: 2 },
    { name: "label", args: ["bug", "UI"], line: 3 },
    { name: "label", args: ["x"], line: 4 },
  ]);
  assert.deepEqual(parseCommands("/usr/bin\n/ approve\n/1\n /merge\n> /merge"), []);
});

test("parseCommands: fenced blocks", () => {
  assert.deepEqual(parseCommands("  ```sh\n/merge\n  ```\n/retest\n```\n/merge"), [
    { name: "retest", args: [], line: 4 },
  ]);
});

test("authorizeCommand", () => {
  const policy = {
    approve: { minRole: "write" as const, allowAuthor: true },
    retest: { minRole: "triage" as const, allowAuthor: true },
    merge: { minRole: "write" as const },
  };
  const ok = { allowed: true, reason: "ok" };
  const low = { allowed: false, reason: "insufficient-role" };
  assert.deepEqual(authorizeCommand("retest", { login: "Ann", role: "none" }, "ann", policy), ok);
  assert.deepEqual(authorizeCommand("merge", { login: "bo", role: "write" }, "ann", policy), ok);
  assert.deepEqual(authorizeCommand("merge", { login: "bo", role: "triage" }, "ann", policy), low);
  assert.deepEqual(authorizeCommand("merge", { login: "ann", role: "read" }, "ann", policy), low);
  assert.deepEqual(authorizeCommand("approve", { login: "ANN", role: "admin" }, "ann", policy),
    { allowed: false, reason: "self-approval" });
  assert.deepEqual(authorizeCommand("constructor", { login: "bo", role: "admin" }, "ann", policy),
    { allowed: false, reason: "unknown-command" });
});

test("linkedIssues", () => {
  assert.deepEqual(linkedIssues("Fixes #12 and closes:\tAcme/Lib.js#3.", "Acme/App"),
    ["acme/app#12", "acme/lib.js#3"]);
  assert.deepEqual(linkedIssues("prefix #1, hotfix #4, fixes #2, #3; RESOLVED ACME/APP#2", "acme/app"), ["acme/app#2"]);
  assert.deepEqual(linkedIssues("fix#1 fix #0 fix #05 fix #6a closing #7", "a/b"), []);
  assert.deepEqual(linkedIssues("```\nclose #9\n```", "a/b"), ["a/b#9"]);
});

test("squashMessage: subject", () => {
  const subject = (title: string) =>
    squashMessage({ number: 5, title, body: null, author: ann, commits: [] }).subject;
  assert.equal(subject("  Add \t  cache (#5) "), "Add cache (#5)");
  assert.equal(subject("Revert (#4)"), "Revert (#4) (#5)");
  assert.equal(subject("a".repeat(67)), "a".repeat(67) + " (#5)");
  assert.equal(subject("a".repeat(68)), "a".repeat(66) + "… (#5)");
  assert.equal(subject("a".repeat(65) + " bcdefgh"), "a".repeat(65) + "… (#5)");
});

test("squashMessage: body and co-authors", () => {
  const pr = {
    number: 7, title: "T", author: ann,
    body: "One.\r\n\r\n<!-- a\nb -->\r\n\r\nTwo.\n<!-- open",
    commits: [
      { author: ann, message: "x\n\nco-authored-by:  Cy  <cy@x.io>\nCo-authored-by: A <ANN@x.io>" },
      { author: bo, message: "y\nCo-authored-by: Other <CY@X.IO>" },
      { author: { name: "Bobby", email: "BO@x.io" }, message: "z" },
    ],
  };
  const copy = structuredClone(pr);
  assert.equal(squashMessage(pr).body,
    "One.\n\nTwo.\n\nCo-authored-by: Cy <cy@x.io>\nCo-authored-by: Bo <bo@x.io>");
  assert.deepEqual(pr, copy);
  assert.equal(squashMessage({ ...pr, body: "<!-- t -->", commits: [{ author: bo, message: "m" }] }).body,
    "Co-authored-by: Bo <bo@x.io>");
  assert.equal(squashMessage({ ...pr, body: " Only. ", commits: [] }).body, "Only.");
});

test("recordDelivery", () => {
  const seen = [{ id: "a", at: 0 }, { id: "b", at: 600 }];
  assert.deepEqual(recordDelivery(seen, "a", 999, 1000, 10), { duplicate: true, seen });
  assert.deepEqual(recordDelivery(seen, "a", 1000, 1000, 10),
    { duplicate: false, seen: [{ id: "b", at: 600 }, { id: "a", at: 1000 }] });
  assert.deepEqual(recordDelivery(seen, "c", 700, 1000, 2),
    { duplicate: false, seen: [{ id: "b", at: 600 }, { id: "c", at: 700 }] });
  assert.deepEqual(seen, [{ id: "a", at: 0 }, { id: "b", at: 600 }]);
});

test("retryDelay", () => {
  const r = (status: number, headers: Record<string, string> = {}, attempt = 1) =>
    retryDelay({ status, headers }, attempt, 10_000);
  assert.equal(r(429, { "Retry-After": "30", "x-ratelimit-remaining": "0", "x-ratelimit-reset": "99" }), 30000);
  assert.equal(r(403, { "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": "25" }), 15000);
  assert.equal(r(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "5" }), 0);
  assert.equal(r(403, { "retry-after": "2" }), 2000);
  assert.equal(r(403, { "retry-after": "soon" }), null);
  assert.equal(r(404, { "retry-after": "2" }), null);
  assert.equal(r(502, {}, 4), 8000);
  assert.equal(r(503, { "retry-after": "1" }, 5), null);
  assert.equal(r(429, { "retry-after": "1.5", "x-ratelimit-remaining": "0" }, 2), 2000);
});

test("planStickyComment", () => {
  const m = "<!-- bot:ci -->";
  const c = (id: number, body: string, author = "MyBot") => ({ id, author, body });
  const others = [c(8, `${m}\nx`, "eve"), c(9, `hi\n${m}`), c(10, "<!-- bot:cd -->\nx")];
  assert.deepEqual(planStickyComment(others, "mybot", "ci", "ok"), [{ type: "create", body: `${m}\nok` }]);
  const mine = [...others, c(1, `${m}\r\nok`), c(2, `${m}\nold`)];
  assert.deepEqual(planStickyComment(mine, "mybot", "ci", "ok"), [{ type: "delete", id: 2 }]);
  assert.deepEqual(planStickyComment(mine, "mybot", "ci", "new"),
    [{ type: "update", id: 1, body: `${m}\nnew` }, { type: "delete", id: 2 }]);
  assert.deepEqual(planStickyComment(mine, "mybot", "ci", null), [{ type: "delete", id: 1 }, { type: "delete", id: 2 }]);
  assert.deepEqual(planStickyComment(others, "mybot", "ci", null), []);
});
