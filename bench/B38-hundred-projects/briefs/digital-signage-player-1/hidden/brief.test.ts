import { test } from "node:test";
import assert from "node:assert/strict";
import { isScheduled, selectPlaylist, playableItems, positionAt, planSync, retryDelay } from "../src/index.ts";

const item = { assetId: "a", durationMs: 1000 };
const noon = "2026-03-02T12:00";
const a = (id: string, size: number, hash = "1") => ({ id, size, hash });
const c = (id: string, size: number, lastUsed: number) => ({ id, size, hash: "1", lastUsed });

test("isScheduled: times and days", () => {
  const s = { days: [1], startTime: "09:00", endTime: "17:00" };
  assert.equal(isScheduled(s, "2026-03-02T09:00"), true);
  assert.equal(isScheduled(s, "2026-03-02T17:00"), false);
  assert.equal(isScheduled({}, "2026-03-02T23:59"), true);
  assert.equal(isScheduled({ days: [] }, noon), false);
  assert.equal(isScheduled({ startTime: "12:00", endTime: "12:00" }, noon), false);
});

test("isScheduled: inclusive dates", () => {
  const s = { startDate: "2026-03-02", endDate: "2026-03-03" };
  assert.equal(isScheduled(s, "2026-03-02T00:00"), true);
  assert.equal(isScheduled(s, "2026-03-03T23:59"), true);
  assert.equal(isScheduled(s, "2026-03-04T00:00"), false);
});

test("isScheduled: overnight belongs to the starting day", () => {
  const s = { days: [5], startTime: "22:00", endTime: "02:00" };
  assert.equal(isScheduled(s, "2026-03-07T01:00"), true);
  assert.equal(isScheduled(s, "2026-03-06T01:00"), false);
  assert.equal(isScheduled(s, "2026-03-07T02:00"), false);
  const d = { startDate: "2026-02-28", endDate: "2026-02-28", startTime: "22:00", endTime: "02:00" };
  assert.equal(isScheduled(d, "2026-03-01T01:59"), true);
  assert.equal(isScheduled(d, "2026-02-28T01:00"), false);
});

test("selectPlaylist", () => {
  const base = { id: "base", priority: 0, items: [item] };
  const promo = { id: "promo", priority: 5, schedule: { startDate: "2026-03-01" }, items: [item] };
  const empty = { id: "empty", priority: 9, items: [] };
  assert.deepEqual(selectPlaylist([base, promo, empty], noon), promo);
  assert.deepEqual(selectPlaylist([base, promo], "2026-02-28T12:00"), base);
  const list = [{ id: "b", priority: 1, items: [item] }, { id: "a", priority: 1, items: [item] }];
  assert.equal(selectPlaylist(list, noon)?.id, "a");
  assert.equal(list[0].id, "b");
  assert.equal(selectPlaylist([empty], noon), null);
});

test("playableItems", () => {
  const items = [
    { assetId: "b", durationMs: 5 },
    { assetId: "missing", durationMs: 5 },
    { assetId: "a", durationMs: 0 },
    { assetId: "a", durationMs: 10, schedule: { days: [0] } },
    { assetId: "a", durationMs: 7, schedule: { days: [1] } },
  ];
  assert.deepEqual(playableItems(items, ["a", "b"], noon), [items[0], items[4]]);
});

test("positionAt", () => {
  const items = [item, { assetId: "z", durationMs: 0 }, { assetId: "b", durationMs: 2000, schedule: { days: [] } }];
  assert.deepEqual(positionAt(items, 1000), { index: 2, offsetMs: 0, remainingMs: 2000 });
  assert.deepEqual(positionAt(items, 3500), { index: 0, offsetMs: 500, remainingMs: 500 });
  assert.deepEqual(positionAt(items, -1), { index: 2, offsetMs: 1999, remainingMs: 1 });
  assert.equal(positionAt([], 5), null);
  assert.equal(positionAt([{ assetId: "z", durationMs: 0 }], 5), null);
});

test("planSync: stale, unused and skipping", () => {
  assert.deepEqual(planSync([a("a", 40, "2"), a("b", 50)], [c("a", 40, 1), c("old", 30, 2)], 100),
    { download: ["a", "b"], remove: ["a", "old"] });
  assert.deepEqual(planSync([a("big", 200), a("s", 10)], [c("old", 30, 2)], 100), { download: ["s"], remove: [] });
  assert.deepEqual(planSync([a("k", 200, "2")], [c("k", 10, 1)], 100), { download: [], remove: ["k"] });
});

test("planSync: eviction order, exact fit, duplicates", () => {
  const cached = [c("z", 20, 5), c("y", 20, 1), c("x", 20, 5), c("w", 20, 9)];
  assert.deepEqual(planSync([a("n", 50), a("n", 1, "2")], cached, 100), { download: ["n"], remove: ["y", "x"] });
  assert.deepEqual(planSync([a("n", 100)], [], 100), { download: ["n"], remove: [] });
});

test("planSync: current assets over capacity, and bad capacity", () => {
  assert.deepEqual(planSync([a("k", 80), a("n", 1)], [c("k", 80, 1), c("u", 5, 1)], 50),
    { download: [], remove: ["u"] });
  assert.throws(() => planSync([], [], -1), RangeError);
});

test("retryDelay", () => {
  const o = { baseMs: 1000, maxMs: 60000 };
  assert.equal(retryDelay(1, o, 0), 500);
  assert.equal(retryDelay(3, o, 0.5), 3000);
  assert.equal(retryDelay(5000, o, 0), 30000);
  assert.equal(retryDelay(1, { baseMs: 3, maxMs: 10 }, 0.5), 2);
  assert.throws(() => retryDelay(0, o, 0), RangeError);
  assert.throws(() => retryDelay(1.5, o, 0), RangeError);
  assert.throws(() => retryDelay(1, o, 1), RangeError);
  assert.throws(() => retryDelay(1, o, -0.1), RangeError);
});
