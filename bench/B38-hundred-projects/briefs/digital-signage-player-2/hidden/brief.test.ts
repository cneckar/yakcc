import { test } from "node:test";
import assert from "node:assert/strict";
import {
  planSync, planEviction, retryDelay, missingRanges, fitMedia, summarizePlays, selectPlayable,
} from "../src/index.ts";

const a = (id: string, hash = "h", size = 10) => ({ id, hash, size });
const c = (id: string, hash = "h", size = 10, complete = true) => ({ id, hash, size, complete });
const e = (id: string, size: number, lastUsed: number, pinned = false) => ({ id, size, lastUsed, pinned });
const p = (assetId: string, startedAt: number, endedAt: number, completed = true) => ({ assetId, startedAt, endedAt, completed });
const r = (start: number, end: number) => ({ start, end });
// Treats -0 as 0 so that either is accepted.
const fit = (...args: Parameters<typeof fitMedia>) => {
  const o = fitMedia(...args);
  return { x: o.x + 0, y: o.y + 0, width: o.width, height: o.height };
};

test("planSync: classification and order", () => {
  const out = planSync(
    [a("new"), a("ok"), a("partial"), a("hash", "2"), a("size", "h", 25)],
    [c("y"), c("size"), c("hash", "1"), c("partial", "h", 10, false), c("ok"), c("b")],
  );
  assert.deepEqual(out, { download: ["new", "partial", "hash", "size"], keep: ["ok"], remove: ["y", "b"], bytesToDownload: 55 });
});

test("planSync: repeats", () => {
  assert.deepEqual(planSync([a("q"), a("p"), a("q")], []), { download: ["q", "p"], keep: [], remove: [], bytesToDownload: 20 });
  assert.throws(() => planSync([a("q", "1"), a("q", "2")], []), Error);
  assert.throws(() => planSync([a("q", "h", 1), a("q", "h", 2)], []), Error);
});

test("planEviction: ordering", () => {
  const list = [e("d", 10, 5), e("c", 10, 1), e("b", 10, 1), e("big", 20, 1)];
  assert.deepEqual(planEviction(list, 50, 0), []);
  assert.deepEqual(planEviction(list, 0, 0), ["big", "b", "c", "d"]);
  assert.deepEqual(planEviction(list, 50, 25), ["big", "b"]);
});

test("planEviction: strict order, pinned, errors", () => {
  assert.deepEqual(planEviction([e("z", 0, 1), e("s", 10, 2), e("l", 50, 3)], 60, 40), ["z", "s", "l"]);
  assert.deepEqual(planEviction([e("p", 50, 1, true), e("u", 50, 2)], 100, 50), ["u"]);
  assert.equal(planEviction([], 10, 11), null);
  assert.throws(() => planEviction([], -1, 0), RangeError);
  assert.throws(() => planEviction([], 10, -1), RangeError);
});

test("retryDelay", () => {
  const o = { baseMs: 500, maxMs: 3000 };
  assert.equal(retryDelay(4, o), 3000);
  assert.equal(retryDelay(5000, o), 3000);
  assert.equal(retryDelay(5000, { baseMs: 0, maxMs: 3000 }), 0);
  assert.equal(retryDelay(3, { ...o, retryAfterSeconds: 1 }), 2000);
  assert.equal(retryDelay(1, { ...o, retryAfterSeconds: 10 }), 10000);
  assert.throws(() => retryDelay(0, o), RangeError);
  assert.throws(() => retryDelay(1.5, o), RangeError);
});

test("missingRanges", () => {
  assert.deepEqual(missingRanges(10, [], 4), [r(0, 4), r(4, 8), r(8, 10)]);
  const rec = [r(8, 10), r(2, 6), r(3, 4), r(6, 7), r(1, 1), r(15, 12), r(30, 40)];
  assert.deepEqual(missingRanges(12, rec, 100), [r(0, 2), r(7, 8), r(10, 12)]);
  assert.deepEqual(rec[0], r(8, 10));
  assert.deepEqual(missingRanges(10, [r(20, 30)], 100), [r(0, 10)]);
  assert.deepEqual(missingRanges(0, [], 5), []);
  assert.throws(() => missingRanges(10, [], 0), RangeError);
  assert.throws(() => missingRanges(10, [], 2.5), RangeError);
});

test("fitMedia", () => {
  const s = { width: 100, height: 100 };
  assert.deepEqual(fit({ width: 101, height: 200 }, s, "contain"), { x: 24, y: 0, width: 51, height: 100 });
  assert.deepEqual(fit({ width: 50, height: 25 }, s, "contain"), { x: 0, y: 25, width: 100, height: 50 });
  assert.deepEqual(fit({ width: 400, height: 800 }, s, "cover"), { x: 0, y: -50, width: 100, height: 200 });
  assert.deepEqual(fit({ width: 7, height: 9 }, s, "stretch"), { x: 0, y: 0, width: 100, height: 100 });
  assert.deepEqual(fit({ width: 103, height: 50 }, s, "none"), { x: -2, y: 25, width: 103, height: 50 });
  assert.throws(() => fitMedia({ width: 0, height: 5 }, s, "none"), RangeError);
  assert.throws(() => fitMedia(s, { width: 5, height: -1 }, "stretch"), RangeError);
});

test("summarizePlays: window", () => {
  const events = [p("before", 0, 100), p("after", 200, 250), p("zero", 150, 150), p("in", 50, 130), p("edge", 190, 200), p("over", 180, 220)];
  assert.deepEqual(summarizePlays(events, 100, 200), [
    { assetId: "in", plays: 1, completed: 1, totalMs: 30 },
    { assetId: "over", plays: 1, completed: 0, totalMs: 20 },
    { assetId: "edge", plays: 1, completed: 1, totalMs: 10 },
  ]);
  assert.throws(() => summarizePlays([], 5, 5), RangeError);
});

test("summarizePlays: dedupe, grouping, ties", () => {
  const events = [
    p("b", 0, 5, true), p("b", 0, 8, false), p("b", 10, 12, true),
    p("a", 0, 10, false), p("a", 0, 10, true), p("a", 0, 10, false),
    p("B", 20, 30, false),
  ];
  assert.deepEqual(summarizePlays(events, 0, 100), [
    { assetId: "B", plays: 1, completed: 0, totalMs: 10 },
    { assetId: "a", plays: 1, completed: 1, totalMs: 10 },
    { assetId: "b", plays: 2, completed: 1, totalMs: 10 },
  ]);
});

test("selectPlayable", () => {
  const i = (assetId: string, type: "image" | "video" | "web", durationMs = 10) => ({ assetId, type, durationMs });
  const items = [i("img", "image"), i("miss", "image"), i("web", "web"), i("vid", "video"), i("zero", "image", 0), i("img", "image")];
  const cached = ["img", "vid", "zero"];
  const fallback = i("logo", "video", 0);
  const opts = { online: true, supportedTypes: ["image", "web"] as ("image" | "web")[], fallback };
  assert.deepEqual(selectPlayable(items, cached, opts), [items[0], items[2], items[0]]);
  assert.deepEqual(selectPlayable(items, cached, { ...opts, online: false }), [items[0], items[0]]);
  assert.deepEqual(selectPlayable([i("web", "web")], ["web"], { ...opts, online: false }), [fallback]);
  assert.deepEqual(selectPlayable([], [], { ...opts, fallback: null }), []);
});
