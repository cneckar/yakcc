import { test } from "node:test";
import assert from "node:assert/strict";
import { moveTabs, pushClosed, reopenClosed, diffSessions, planRestore, exportText, importText, pruneBackups } from "../src/index.ts";

const t = (id: string, extra: object = {}) => ({ id, url: `https://x/${id}`, title: id, pinned: id.startsWith("P"), ...extra });
const [P1, P2, a, b, c, d] = ["P1", "P2", "a", "b", "c", "d"].map((i) => t(i));
const ids = (l: { id: string }[]) => l.map((x) => x.id);

test("moveTabs keeps source order, ignores unknown and repeated ids", () => {
  const input = [P1, a, b, c];
  assert.deepEqual(ids(moveTabs(input, ["c", "a", "a", "zz"], 1)), ["P1", "a", "c", "b"]);
  assert.deepEqual(ids(input), ["P1", "a", "b", "c"]);
});
test("moveTabs clamps pinned and unpinned separately", () => {
  assert.deepEqual(ids(moveTabs([P1, P2, a, b], ["P1", "b"], 99)), ["P2", "P1", "a", "b"]);
  assert.deepEqual(ids(moveTabs([P1, P2, a, b], ["b", "P2"], -5)), ["P2", "P1", "b", "a"]);
  assert.deepEqual(ids(moveTabs([P1, a, b, c], ["P1", "a"], 1)), ["P1", "b", "a", "c"]);
});
test("moveTabs rejects non-integers", () => {
  assert.throws(() => moveTabs([a], ["a"], 0.5), RangeError);
});
test("pushClosed adds newest first and caps total tabs", () => {
  const s = [{ windowId: "w1", tabs: [a, b] }];
  assert.deepEqual(pushClosed(s, "w2", [c], 3), [{ windowId: "w2", tabs: [c] }, ...s]);
  assert.deepEqual(pushClosed(s, "w2", [c], 2), [{ windowId: "w2", tabs: [c] }]);
  assert.equal(s.length, 1);
});
test("pushClosed drops everything older than the first misfit", () => {
  const s = [{ windowId: "w1", tabs: [a, b] }, { windowId: "w0", tabs: [c] }];
  assert.deepEqual(pushClosed(s, "w2", [d], 2), [{ windowId: "w2", tabs: [d] }]);
  assert.deepEqual(pushClosed(s, "w2", [a, b, c], 2), []);
});
test("pushClosed filters blank pages and validates limit", () => {
  const blank = t("e", { url: "about:blank" }), nt = t("f", { url: "about:newtab" });
  assert.deepEqual(pushClosed([], "w", [blank, a, nt], 5), [{ windowId: "w", tabs: [a] }]);
  assert.deepEqual(pushClosed([{ windowId: "w1", tabs: [a, b] }], "w", [blank], 1), []);
  assert.throws(() => pushClosed([], "w", [a], -1), RangeError);
});
test("reopenClosed", () => {
  const s = [{ windowId: "w2", tabs: [c] }, { windowId: "w1", tabs: [a] }];
  assert.deepEqual(reopenClosed(s, 1), { entry: s[1], stack: [s[0]] });
  assert.deepEqual(reopenClosed(s), { entry: s[0], stack: [s[1]] });
  assert.equal(reopenClosed([]), null);
  assert.equal(reopenClosed(s, -1), null);
});
test("diffSessions additions and removals are not moves", () => {
  assert.deepEqual(diffSessions([a, b, c], [b, c, d]), { added: ["d"], removed: ["a"], updated: [], moved: [] });
});
test("diffSessions updated and moved", () => {
  assert.deepEqual(diffSessions([a, b, c], [c, t("b", { title: "new" }), a]), { added: [], removed: [], updated: ["b"], moved: ["c", "a"] });
  assert.deepEqual(diffSessions([a, b], [t("b", { pinned: true }), t("a", { url: "https://y" })]), { added: [], removed: [], updated: ["b", "a"], moved: ["b", "a"] });
});
test("planRestore orders, activates and suspends", () => {
  const r = planRestore([a, b, P1], [], { eagerLimit: 2, activeId: "b" });
  assert.deepEqual(r.steps.map((s) => [s.id, s.active, s.suspended]), [["P1", false, false], ["a", false, true], ["b", true, false]]);
  assert.deepEqual([r.skipped, r.alreadyOpen], [[], []]);
});
test("planRestore skips and matches open urls", () => {
  const r = planRestore([a, b, t("c", { url: "chrome://settings" })], ["https://x/a"], { eagerLimit: 0 });
  assert.deepEqual(r, { steps: [{ id: "b", url: "https://x/b", pinned: false, active: true, suspended: false }], skipped: ["c"], alreadyOpen: ["a"] });
});
test("planRestore duplicates, schemes, fallback active", () => {
  const dup = t("d", { url: a.url });
  const r = planRestore([a, dup, t("e", { url: "FILE:///tmp" }), t("f", { url: "nocolon" })], [a.url], { eagerLimit: 5, activeId: "a" });
  assert.deepEqual(r.alreadyOpen, ["a"]);
  assert.deepEqual(r.skipped, ["f"]);
  assert.deepEqual(r.steps.map((s) => [s.id, s.active, s.suspended]), [["d", true, false], ["e", false, false]]);
  assert.throws(() => planRestore([], [], { eagerLimit: 1.5 }), RangeError);
});
test("exportText", () => {
  assert.equal(exportText([
    { name: "Work", tabs: [{ url: "https://a.io", title: "A" }, { url: "https://b.io", title: "" }] },
    { name: "Empty", tabs: [] },
    { name: " ", tabs: [{ url: "https://c.io", title: " C\r\nsee " }, { url: "https://d.io", title: "https://d.io" }] },
  ]), "# Work\nhttps://a.io | A\nhttps://b.io\n\n# Untitled\nhttps://c.io | C see\nhttps://d.io");
  assert.equal(exportText([{ name: "Empty", tabs: [] }]), "");
});
test("importText", () => {
  assert.deepEqual(importText("https://a.io | A | B\r\n\r\n# Work\r\n  https://b.io  "), [
    { name: "Untitled", tabs: [{ url: "https://a.io", title: "A | B" }] },
    { name: "Work", tabs: [{ url: "https://b.io", title: "https://b.io" }] },
  ]);
  assert.deepEqual(importText("#\na:1\n\na:2\n# None\n#X\na:3\n#X\na:4").map((g) => [g.name, g.tabs.length]), [["Untitled", 2], ["X", 1], ["X", 1]]);
});
test("importText errors", () => {
  assert.throws(() => importText("# X\n\nnot a url"), (e: Error) => e instanceof SyntaxError && e.message.includes("line 3"));
  assert.throws(() => importText("nocolon"), SyntaxError);
});

const at = (s: string) => Date.parse(s + ":00Z");
const now = at("2027-01-06T12:00");
const all = [["q", "2026-12-28T10:00"], ["n", "2027-01-06T08:00"], ["p", "2027-01-03T10:00"], ["m", "2027-01-06T09:00"], ["o", "2027-01-04T10:00"]]
  .map(([id, s]) => ({ id, createdAt: at(s) }));

test("pruneBackups daily and weekly", () => {
  assert.deepEqual(pruneBackups(all, now, { keepLast: 0, daily: 3, weekly: 0 }), { keep: ["m", "o"], drop: ["n", "p", "q"] });
  assert.deepEqual(pruneBackups(all, now, { keepLast: 2, daily: 0, weekly: 2 }), { keep: ["m", "n", "p"], drop: ["o", "q"] });
});
test("pruneBackups future, ties and validation", () => {
  const list = [{ id: "a", createdAt: now }, { id: "b", createdAt: now }, { id: "f", createdAt: now + 1 }];
  assert.deepEqual(pruneBackups(list, now, { keepLast: 1, daily: 0, weekly: 0 }), { keep: ["f", "b"], drop: ["a"] });
  assert.throws(() => pruneBackups([], now, { keepLast: 0, daily: -1, weekly: 0 }), RangeError);
});
