import { test } from "node:test";
import assert from "node:assert/strict";
import { parseQuickAdd, dropTarget, applyEvents, timeInColumns, dueStatus, groupActivity } from "../src/index.ts";

test("quick add: all fields", () => {
  assert.deepEqual(parseQuickAdd("Fix login #Bug @ana !high due:2026-03-01"),
    { title: "Fix login", labels: ["bug"], assignees: ["ana"], priority: "high", due: "2026-03-01" });
});
test("quick add: dedupe, order, last wins", () => {
  assert.deepEqual(parseQuickAdd("  Go #b @Z #a #B @z !low !MEDIUM DUE:2026-01-01 now due:2028-02-29 "),
    { title: "Go now", labels: ["b", "a"], assignees: ["z"], priority: "medium", due: "2028-02-29" });
});
test("quick add: non-matching tokens stay in title", () => {
  assert.deepEqual(parseQuickAdd("# C# #a.b !urgent due:2026-02-30"),
    { title: "# C# #a.b !urgent due:2026-02-30", labels: [], assignees: [], priority: null, due: null });
});
test("quick add: empty title", () => {
  assert.throws(() => parseQuickAdd("#a @b !low"), Error);
  assert.throws(() => parseQuickAdd("   "), Error);
});

const rects = [{ id: "a", top: 0, height: 40 }, { id: "b", top: 50, height: 40 }, { id: "c", top: 100, height: 40 }];
test("drop target", () => {
  assert.deepEqual(dropTarget(rects, 75, "a"), { index: 1, changed: true });
  assert.deepEqual(dropTarget(rects, 70, "b"), { index: 1, changed: false });
  assert.deepEqual(dropTarget(rects, 70, "x"), { index: 1, changed: true });
  assert.deepEqual(dropTarget(rects, 500, "a"), { index: 2, changed: true });
  assert.deepEqual(dropTarget([], 10, "a"), { index: 0, changed: true });
});

test("events: out of order", () => {
  assert.deepEqual(applyEvents({ seq: 0, cards: {}, pending: [] }, [
    { seq: 2, type: "move", id: "a", column: "done" },
    { seq: 1, type: "add", id: "a", title: "T", column: "todo" },
  ]), { seq: 2, cards: { a: { title: "T", column: "done" } }, pending: [] });
});
test("events: gap and stale", () => {
  assert.deepEqual(applyEvents({ seq: 5, cards: {}, pending: [] },
    [{ seq: 9, type: "remove", id: "y" }, { seq: 7, type: "remove", id: "z" }, { seq: 5, type: "remove", id: "q" }]),
    { seq: 5, cards: {}, pending: [{ seq: 7, type: "remove", id: "z" }, { seq: 9, type: "remove", id: "y" }] });
});
test("events: pending first, unknown ids, replace, no mutation", () => {
  const state = { seq: 1, cards: { a: { title: "A", column: "x" }, b: { title: "B", column: "x" } },
    pending: [{ seq: 3, type: "rename" as const, id: "a", title: "first" }] };
  const before = structuredClone(state);
  const out = applyEvents(state, [
    { seq: 2, type: "move", id: "nope", column: "y" },
    { seq: 3, type: "rename", id: "a", title: "second" },
    { seq: 4, type: "remove", id: "b" },
    { seq: 5, type: "add", id: "a", title: "new", column: "z" },
    { seq: 6, type: "rename", id: "ghost", title: "g" },
  ]);
  assert.deepEqual(out, { seq: 6, cards: { a: { title: "new", column: "z" } }, pending: [] });
  assert.deepEqual(state, before);
  assert.deepEqual(applyEvents(state, [{ seq: 2, type: "remove", id: "b" }]),
    { seq: 3, cards: { a: { title: "first", column: "x" } }, pending: [] });
});

test("time in columns", () => {
  assert.deepEqual(timeInColumns([{ column: "todo", at: 0 }, { column: "doing", at: 10 }, { column: "todo", at: 30 }], 35), { todo: 15, doing: 20 });
  assert.deepEqual(timeInColumns([{ column: "b", at: 5 }, { column: "a", at: 0 }, { column: "c", at: 99 }], 5), { a: 5, b: 0 });
  assert.deepEqual(timeInColumns([{ column: "a", at: 1 }, { column: "b", at: 1 }], 4), { a: 0, b: 3 });
  assert.deepEqual(timeInColumns([{ column: "a", at: 9 }], 4), {});
});

test("due status", () => {
  assert.equal(dueStatus("2028-03-01", "2028-02-27", false), "soon");
  assert.equal(dueStatus("2028-03-02", "2028-02-27", false), "later");
  assert.equal(dueStatus("2026-01-01", "2025-12-31", false), "soon");
  assert.equal(dueStatus("2026-05-01", "2026-05-01", false), "today");
  assert.equal(dueStatus("2026-04-30", "2026-05-01", false), "overdue");
  assert.equal(dueStatus("2026-01-01", "2026-06-01", true), "done");
  assert.equal(dueStatus(null, "2026-06-01", true), "none");
});
test("due status: invalid", () => {
  assert.throws(() => dueStatus("2026-02-29", "2026-01-01", true), RangeError);
  assert.throws(() => dueStatus(null, "2026-1-01", false), RangeError);
});

const m = (from: string, to: string, at: number, actor = "u", cardId = "1") => ({ actor, cardId, from, to, at });
test("activity: merging with sliding window", () => {
  assert.deepEqual(groupActivity([m("a", "b", 0), m("b", "c", 100), m("c", "d", 200), m("d", "e", 301)], 100), [
    { actor: "u", cardId: "1", from: "a", to: "d", start: 0, end: 200, count: 3 },
    { actor: "u", cardId: "1", from: "d", to: "e", start: 301, end: 301, count: 1 },
  ]);
});
test("activity: only adjacent, actor and card must match", () => {
  assert.equal(groupActivity([m("a", "b", 0), m("a", "b", 1, "v"), m("b", "c", 2), m("a", "b", 3, "u", "2")], 100).length, 4);
});
test("activity: no-ops removed without re-merging", () => {
  assert.deepEqual(groupActivity([m("a", "b", 0), m("b", "a", 1)], 10), []);
  assert.deepEqual(groupActivity([m("a", "a", 0)], 10), []);
  assert.equal(groupActivity([m("a", "b", 0), m("x", "x", 1, "v"), m("b", "c", 2)], 10).length, 2);
});
