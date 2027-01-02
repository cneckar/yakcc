import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeReviews, findOwners, taskProgress, linkifyReferences, summarizeThreads, planWidgets } from "../src/index.ts";

const rv = (user: string, state: any, submittedAt: number, commitSha = "h2") => ({ user, state, submittedAt, commitSha });
const opts = { author: "ann", headSha: "h2", requiredApprovals: 1 };
const own = (file: string, paths: string[]) => findOwners(file, paths).map((r) => r.owners.join(","));
const links = (s: string) => linkifyReferences(s, "o/r").filter((p) => p.type === "link").map((p) => p.value);
const c = (id: number, replyTo: number | null, user: string, createdAt: number, resolved?: boolean) =>
  ({ id, replyTo, user, createdAt, ...(resolved === undefined ? {} : { resolved }) });
const w = (id: string, anchor: string, content: string) => ({ id, anchor, content });

test("reviews: verdicts", () => {
  assert.deepEqual(summarizeReviews([rv("bob", "approved", 1, "h1")], opts),
    { status: "pending", approved: [], stale: ["bob"], changesRequested: [], commented: [] });
  assert.deepEqual(summarizeReviews([rv("Cat", "commented", 3), rv("cat", "approved", 2), rv("ANN", "changes_requested", 4)], opts),
    { status: "approved", approved: ["Cat"], stale: [], changesRequested: [], commented: [] });
  assert.deepEqual(summarizeReviews([rv("zed", "changes_requested", 1, "h1"), rv("Bo", "approved", 1), rv("al", "approved", 1), rv("d", "approved", 1), rv("d", "dismissed", 2)], opts),
    { status: "changes_requested", approved: ["al", "Bo"], stale: [], changesRequested: ["zed"], commented: ["d"] });
});

test("reviews: thresholds and errors", () => {
  assert.equal(summarizeReviews([], { ...opts, requiredApprovals: 0 }).status, "approved");
  assert.equal(summarizeReviews([rv("b", "approved", 1)], { ...opts, requiredApprovals: 2 }).status, "pending");
  assert.throws(() => summarizeReviews([], { ...opts, requiredApprovals: -1 }), RangeError);
  assert.throws(() => summarizeReviews([], { ...opts, requiredApprovals: 1.5 }), RangeError);
});

test("owners: file rules", () => {
  assert.deepEqual(findOwners("* @all\r\n\r\n# c\r\n*.ts @web @ts # note", ["README.md", "src/a.ts"]),
    [{ path: "README.md", owners: ["@all"] }, { path: "src/a.ts", owners: ["@web", "@ts"] }]);
  assert.deepEqual(own("/docs/ @doc\ndocs/tmp", ["docs/a.md", "docs/tmp/x", "src/docs/a.md"]), ["@doc", "", ""]);
});

test("owners: patterns", () => {
  assert.deepEqual(own("docs/* @d", ["docs/a.md", "docs/x/a.md", "z/docs/a.md"]), ["@d", "", ""]);
  assert.deepEqual(own("build/ @b", ["build", "x/build/o", "Build/o"]), ["", "@b", ""]);
  assert.deepEqual(own("lib @l", ["lib", "a/lib/c", "libx"]), ["@l", "@l", ""]);
  assert.deepEqual(own("a/**/b @x", ["a/b", "a/x/y/b", "z/a/b"]), ["@x", "@x", ""]);
  assert.deepEqual(own("a/** @x", ["a", "a/x/y"]), ["", "@x"]);
  assert.deepEqual(own("**/c.d @x", ["c.d", "p/q/c.d", "cxd"]), ["@x", "@x", ""]);
});

test("tasks", () => {
  assert.deepEqual(taskProgress("- [x] a\r\n- [ ] b\r\n1. [X] c"), { done: 2, total: 3, percent: 66 });
  assert.deepEqual(taskProgress("<!--\n- [ ] hidden\n-->\nplain"), { done: 0, total: 0, percent: null });
  assert.deepEqual(taskProgress("  * [x]\n+  [ ] b\n2) [x] c\n-[x] no\n- [x]no\n- [y] no"), { done: 2, total: 3, percent: 66 });
  assert.deepEqual(taskProgress("````\n- [ ] a\n```\n- [ ] b\n`````\n- [x] c\n~~~\n- [ ] d"), { done: 1, total: 1, percent: 100 });
  assert.deepEqual(taskProgress("```\n<!--\n```\n- [x] a\n<!--\n```\n-->\n- [ ] b\n<!-- open\n- [ ] c"), { done: 1, total: 2, percent: 50 });
  assert.deepEqual(taskProgress("- [x] <!-- a\nb --> - [ ] c"), { done: 1, total: 1, percent: 100 });
});

test("linkify", () => {
  assert.deepEqual(linkifyReferences("Fixes #12.", "o/r"), [
    { type: "text", value: "Fixes " },
    { type: "link", value: "#12", href: "https://github.com/o/r/issues/12" },
    { type: "text", value: "." },
  ]);
  assert.deepEqual(linkifyReferences("a/b#3 `#4`", "o/r"), [
    { type: "link", value: "a/b#3", href: "https://github.com/a/b/issues/3" },
    { type: "text", value: " `#4`" },
  ]);
  assert.deepEqual(links("x#1 &#2; ##3 /#4 .#5 -#6 _#7 #08 #9a #10_ https://h.com/a/b#11"), []);
  assert.deepEqual(links("(#1), #2-#3 ` #4"), ["#1", "#2", "#4"]);
  assert.deepEqual(linkifyReferences("", "o/r"), []);
  assert.throws(() => linkifyReferences("x", "nope"), TypeError);
});

test("threads", () => {
  assert.deepEqual(summarizeThreads([c(2, 1, "Ann", 9, true), c(1, null, "bob", 5)], "ann"),
    [{ rootId: 1, count: 2, participants: ["bob", "Ann"], lastActivityAt: 9, state: "awaiting_reviewer" }]);
  assert.deepEqual(summarizeThreads([c(3, null, "bob", 1, true), c(4, 99, "cat", 2)], "ann"), [
    { rootId: 4, count: 1, participants: ["cat"], lastActivityAt: 2, state: "awaiting_author" },
    { rootId: 3, count: 1, participants: ["bob"], lastActivityAt: 1, state: "resolved" },
  ]);
  assert.deepEqual(summarizeThreads([c(7, 6, "BOB", 4), c(6, 5, "ann", 4), c(5, null, "bob", 1)], "ann"),
    [{ rootId: 5, count: 3, participants: ["bob", "ann"], lastActivityAt: 4, state: "awaiting_author" }]);
  assert.deepEqual(summarizeThreads([c(3, null, "x", 8), c(2, null, "x", 3), c(1, null, "x", 8)], "ann").map((t) => t.rootId), [2, 1, 3]);
  assert.throws(() => summarizeThreads([c(1, null, "a", 1), c(1, null, "b", 2)], "ann"), Error);
});

test("widgets", () => {
  assert.deepEqual(planWidgets([w("a", "top", "1"), w("a", "top", "1")], [w("a", "top", "2"), w("b", "side", "x")]),
    [{ type: "remove", index: 1 }, { type: "update", index: 0, content: "2" }, { type: "insert", id: "b", anchor: "side", content: "x" }]);
  assert.deepEqual(planWidgets([w("a", "top", "1")], [w("a", "side", "1")]),
    [{ type: "remove", index: 0 }, { type: "insert", id: "a", anchor: "side", content: "1" }]);
  assert.deepEqual(
    planWidgets([w("z", "t", "1"), w("b", "t", "1"), w("y", "t", "1"), w("c", "t", "1")], [w("n", "t", "n"), w("c", "t", "3"), w("b", "t", "2"), w("m", "t", "m")]),
    [{ type: "remove", index: 2 }, { type: "remove", index: 0 }, { type: "update", index: 1, content: "2" }, { type: "update", index: 3, content: "3" },
      { type: "insert", id: "n", anchor: "t", content: "n" }, { type: "insert", id: "m", anchor: "t", content: "m" }]);
  assert.deepEqual(planWidgets([w("a", "t", "1")], [w("a", "t", "1")]), []);
  assert.throws(() => planWidgets([], [w("a", "t", "1"), w("a", "t", "2")]), Error);
});
