import { test } from "node:test";
import assert from "node:assert/strict";
import {
  correctTimestamp, flattenProperties, evolveSchema, coerceRow,
  partitionPath, sessionize, stitchIdentities,
} from "../src/index.ts";

test("correctTimestamp", () => {
  assert.equal(correctTimestamp(1000, 3000, 10000, 60000), 8000);
  assert.equal(correctTimestamp(20000, null, 10000, 60000), 10000);
  assert.equal(correctTimestamp(5000, 4000, 10000, 60000), 10000);
  assert.equal(correctTimestamp(4000, null, 10000, 6000), 4000);
  assert.equal(correctTimestamp(3999, null, 10000, 6000), null);
});

test("flattenProperties names and nesting", () => {
  assert.deepEqual(
    flattenProperties({ pageURL: "/a", user: { firstName: "Ann", tags: [1, 2] } }, 3),
    { page_url: "/a", user__first_name: "Ann", user__tags: "[1,2]" });
  assert.deepEqual(flattenProperties({ a: { b: { c: 1 } }, "2x": true }, 2), { a__b: '{"c":1}', _2x: true });
  assert.deepEqual(flattenProperties({ " Price ($) ": 3, "!!": { a: 1 }, e: {} }, 2), { price: 3 });
  assert.deepEqual(flattenProperties({ e: {} }, 1), { e: "{}" });
});

test("flattenProperties values and collisions", () => {
  assert.deepEqual(flattenProperties({ a: undefined, b: null, c: NaN, d: Infinity }, 1), { b: null, c: null, d: null });
  assert.deepEqual(flattenProperties({ userId: 1, user_id: 2 }, 1), { user_id: 1 });
  assert.deepEqual(flattenProperties({ a: { b: 1 }, a__b: 2, "a b": 3 }, 2), { a__b: 1, a_b: 2 });
});

test("evolveSchema", () => {
  assert.deepEqual(evolveSchema({ n: "integer" }, { n: 1.5, ok: true }),
    { schema: { n: "float", ok: "boolean" }, added: ["ok"], widened: ["n"] });
  assert.deepEqual(evolveSchema({ at: "timestamp" }, { at: "yesterday", x: null }),
    { schema: { at: "string" }, added: [], widened: ["at"] });
  const input = { f: "float" as const, b: "boolean" as const, k: "string" as const };
  assert.deepEqual(evolveSchema(input, { f: 2, b: 1, k: 7 }),
    { schema: { f: "float", b: "string", k: "string" }, added: [], widened: ["b"] });
  assert.deepEqual(input, { f: "float", b: "boolean", k: "string" });
  assert.deepEqual(evolveSchema({}, { z: "2026-02-30T00:00:00Z", a: "2026-02-28T23:59:59.123Z", m: 2 ** 53 }),
    { schema: { z: "string", a: "timestamp", m: "float" }, added: ["a", "m", "z"], widened: [] });
});

test("coerceRow", () => {
  assert.deepEqual(
    coerceRow({ a: 5, b: "2026-03-01T12:00:00Z", z: 1 }, { a: "string", b: "timestamp", c: "float" }),
    { a: "5", b: "2026-03-01T12:00:00.000Z", c: null });
  assert.deepEqual(coerceRow({ s: false, f: 3, n: null }, { s: "string", f: "float", n: "integer" }),
    { s: "false", f: 3, n: null });
  assert.throws(() => coerceRow({ count: 1.5 }, { count: "integer" }), /count/);
  assert.throws(() => coerceRow({ flag: "true" }, { flag: "boolean" }), /flag/);
  assert.throws(() => coerceRow({ when: "2026-03-01" }, { when: "timestamp" }), /when/);
  assert.throws(() => coerceRow({ ratio: "2" }, { ratio: "float" }), /ratio/);
});

test("partitionPath", () => {
  assert.equal(partitionPath("PageViewed", Date.UTC(2026, 0, 5, 7, 30), Date.UTC(2026, 0, 5, 7, 31), 3600000),
    "events_page_viewed/dt=2026-01-05/hour=07");
  assert.equal(partitionPath("!!", 0, 5000, 1000), "events_unknown/dt=1970-01-01/hour=00/late");
  assert.equal(partitionPath("3D view", 0, 1000, 1000), "events_3_d_view/dt=1970-01-01/hour=00");
});

const ev = (eventId: string, userId: string, timestamp: number) => ({ eventId, userId, timestamp });

test("sessionize", () => {
  const input = [ev("b", "u", 500), ev("a", "u", 0), ev("c", "u", 2000)];
  const copy = structuredClone(input);
  assert.deepEqual(sessionize(input, 1000), [
    { userId: "u", start: 0, end: 500, eventIds: ["a", "b"] },
    { userId: "u", start: 2000, end: 2000, eventIds: ["c"] },
  ]);
  assert.deepEqual(input, copy);
  assert.deepEqual(sessionize([ev("1", "u", 86399999), ev("2", "u", 86400000)], 1000).map((s) => s.eventIds), [["1"], ["2"]]);
  assert.deepEqual(sessionize([ev("y", "v", 10), ev("x", "u", 10), ev("w", "u", 1010), ev("q", "a", 20)], 1000), [
    { userId: "u", start: 10, end: 1010, eventIds: ["x", "w"] },
    { userId: "v", start: 10, end: 10, eventIds: ["y"] },
    { userId: "a", start: 20, end: 20, eventIds: ["q"] },
  ]);
  assert.deepEqual(sessionize([ev("n", "u", 5), ev("m", "u", 5)], 0)[0].eventIds, ["m", "n"]);
  assert.deepEqual(sessionize([], 1000), []);
});

const id = (anonymousId: string, timestamp: number, userId?: string | null) => ({ anonymousId, timestamp, userId });

test("stitchIdentities", () => {
  assert.deepEqual(stitchIdentities([id("x", 1), id("x", 5, "ann"), id("y", 2)]), ["ann", "ann", "y"]);
  assert.deepEqual(stitchIdentities([id("x", 1, "ann"), id("x", 3, ""), id("x", 9, "bob")]), ["ann", "bob", "bob"]);
  assert.deepEqual(stitchIdentities([id("x", 9, null), id("x", 4, "bob"), id("x", 2, "ann")]), ["bob", "bob", "ann"]);
  assert.deepEqual(stitchIdentities([id("x", 5), id("x", 5, "ann"), id("x", 5, "bob")]), ["ann", "ann", "bob"]);
  assert.deepEqual(stitchIdentities([id("x", 7), id("x", 5, "ann"), id("x", 5, "bob")]), ["bob", "ann", "bob"]);
});
