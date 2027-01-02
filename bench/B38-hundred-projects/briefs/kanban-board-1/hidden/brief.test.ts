import { test } from "node:test";
import assert from "node:assert/strict";
import {
  sortColumn, positionForIndex, moveCard, dropIndex, applyEvents, filterCards, columnSummaries,
} from "../src/index.ts";

const c = (id: string, columnId: string, position: number, version: number) => ({
  id, columnId, position, version, title: id, assignee: null as string | null, labels: [] as string[],
});

test("sortColumn orders by position then code units without mutating", () => {
  const cards = [c("b", "t", 20, 1), c("x", "d", 1, 1), c("a", "t", 10, 1), c("B", "t", 20, 1)];
  const copy = structuredClone(cards);
  assert.deepEqual(sortColumn(cards, "t").map((k) => k.id), ["a", "B", "b"]);
  assert.deepEqual(sortColumn(cards, "none"), []);
  assert.deepEqual(cards, copy);
});

test("positionForIndex", () => {
  assert.equal(positionForIndex([], 0), 1024);
  assert.equal(positionForIndex([10, 20], 0), -1014);
  assert.equal(positionForIndex([10, 20], 2), 1044);
  assert.equal(positionForIndex([1, 2], 1), 1.5);
  assert.equal(positionForIndex([5, 5], 1), null);
  assert.equal(positionForIndex([1, 1 + Number.EPSILON], 1), null);
});

test("positionForIndex rejects bad indexes", () => {
  for (const i of [-1, 2, 0.5]) assert.throws(() => positionForIndex([1], i), RangeError);
});

test("moveCard across columns, clamping, input untouched", () => {
  const cards = [c("a", "t", 1024, 1), c("b", "d", 1024, 1)];
  const copy = structuredClone(cards);
  assert.deepEqual(moveCard(cards, "a", "d", 99), [c("a", "d", 2048, 2), c("b", "d", 1024, 1)]);
  assert.deepEqual(cards, copy);
});

test("moveCard within a column counts without the moved card", () => {
  const cards = [c("a", "t", 10, 1), c("b", "t", 20, 1), c("d", "t", 30, 1)];
  assert.deepEqual(moveCard(cards, "a", "t", 1), [c("a", "t", 25, 2), cards[1], cards[2]]);
});

test("moveCard no-op", () => {
  const cards = [c("a", "t", 10, 1), c("b", "t", 20, 1)];
  assert.deepEqual(moveCard(cards, "a", "t", 0), cards);
  assert.deepEqual(moveCard(cards, "b", "t", 9), cards);
});

test("moveCard renumbers when there is no room", () => {
  const cards = [c("a", "t", 5, 1), c("b", "t", 5, 1), c("m", "u", 9, 3), c("z", "u", 7, 1)];
  const copy = structuredClone(cards);
  assert.deepEqual(moveCard(cards, "m", "t", 1),
    [c("a", "t", 1024, 1), c("b", "t", 3072, 1), c("m", "t", 2048, 4), c("z", "u", 7, 1)]);
  assert.deepEqual(cards, copy);
});

test("moveCard errors", () => {
  const cards = [c("a", "t", 1, 1)];
  assert.throws(() => moveCard(cards, "q", "t", 0), Error);
  assert.throws(() => moveCard(cards, "a", "t", -1), RangeError);
  assert.throws(() => moveCard(cards, "a", "t", 1.5), RangeError);
});

test("dropIndex", () => {
  const r = [{ id: "a", top: 0, height: 100 }, { id: "b", top: 100, height: 50 }];
  assert.equal(dropIndex(r, 50, "z"), 0);
  assert.equal(dropIndex(r, 51, "z"), 1);
  assert.equal(dropIndex(r, 500, "z"), 2);
  assert.equal(dropIndex(r, 500, "a"), 1);
  assert.equal(dropIndex([], 10, "a"), 0);
});

test("applyEvents updated respects versions", () => {
  const cards = [{ ...c("a", "t", 1, 2), assignee: "ann", labels: ["x"] }];
  const copy = structuredClone(cards);
  assert.deepEqual(applyEvents(cards, [
    { type: "updated", id: "a", version: 2, changes: { title: "stale" } },
    { type: "updated", id: "a", version: 5, changes: { assignee: null, labels: ["y"] } },
    { type: "updated", id: "a", version: 4, changes: { title: "late" } },
    { type: "updated", id: "nope", version: 9, changes: { title: "n" } },
  ]), [{ ...c("a", "t", 1, 5), labels: ["y"] }]);
  assert.deepEqual(cards, copy);
});

test("applyEvents created and deleted", () => {
  const cards = [c("a", "t", 1, 2), c("b", "t", 2, 1)];
  assert.deepEqual(applyEvents(cards, [
    { type: "created", card: c("a", "d", 9, 2) },
    { type: "deleted", id: "a", version: 2 },
    { type: "deleted", id: "nope", version: 2 },
    { type: "created", card: c("n", "t", 3, 1) },
  ]), [...cards, c("n", "t", 3, 1)]);
  assert.deepEqual(applyEvents(cards, [{ type: "created", card: c("a", "d", 9, 3) }]),
    [c("a", "d", 9, 3), cards[1]]);
  assert.deepEqual(applyEvents(cards, [
    { type: "deleted", id: "a", version: 3 },
    { type: "created", card: c("a", "t", 1, 1) },
  ]), [cards[1], c("a", "t", 1, 1)]);
});

test("filterCards", () => {
  const x = { ...c("x", "t", 2, 1), title: "Fix login bug", assignee: "ann", labels: ["bug", "ui"] };
  const y = { ...c("y", "t", 1, 1), title: "Write docs" };
  const all = [x, y];
  assert.deepEqual(filterCards(all, {}), all);
  assert.deepEqual(filterCards(all, { text: "  ", labels: [] }), all);
  assert.deepEqual(filterCards(all, { text: "BUG  fix" }), [x]);
  assert.deepEqual(filterCards(all, { text: "fix docs" }), []);
  assert.deepEqual(filterCards(all, { assignee: null }), [y]);
  assert.deepEqual(filterCards(all, { assignee: "ann", labels: ["ui", "bug"] }), [x]);
  assert.deepEqual(filterCards(all, { labels: ["Bug"] }), []);
});

test("columnSummaries", () => {
  const cards = [c("a", "t", 1, 1), c("b", "d", 1, 1), c("e", "d", 2, 1), c("z", "gone", 1, 1)];
  assert.deepEqual(
    columnSummaries([{ id: "d", limit: 1 }, { id: "t", limit: 1 }, { id: "e", limit: 0 },
      { id: "f", limit: null }], cards),
    [
      { columnId: "d", count: 2, limit: 1, status: "over" },
      { columnId: "t", count: 1, limit: 1, status: "full" },
      { columnId: "e", count: 0, limit: 0, status: "full" },
      { columnId: "f", count: 0, limit: null, status: "ok" },
    ]);
  assert.deepEqual(columnSummaries([{ id: "t", limit: 2 }], cards),
    [{ columnId: "t", count: 1, limit: 2, status: "ok" }]);
});
