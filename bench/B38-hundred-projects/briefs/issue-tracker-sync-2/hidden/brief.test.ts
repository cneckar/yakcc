import { test } from "node:test";
import assert from "node:assert/strict";
import {
  readStamp, stampComment, rewriteReferences, orderByParent, retryDelayMs, coalesceEvents, advanceCursor,
} from "../src/index.ts";

test("readStamp", () => {
  assert.deepEqual(readStamp("Hi\n\n<!-- mirrored:jira:10_a -->\n"), { body: "Hi", origin: { system: "jira", id: "10_a" } });
  assert.deepEqual(readStamp("see <!-- mirrored:jira:1 -->"), { body: "see <!-- mirrored:jira:1 -->", origin: null });
  assert.deepEqual(readStamp("a\n<!-- mirrored:x:1 -->\nb "), { body: "a\n<!-- mirrored:x:1 -->\nb ", origin: null });
  assert.deepEqual(readStamp("a\n<!-- mirrored:x:1 -->\n<!-- mirrored:y:2 -->"),
    { body: "a\n<!-- mirrored:x:1 -->", origin: { system: "y", id: "2" } });
});

test("stampComment", () => {
  assert.equal(stampComment("Hello  \n", { system: "linear", id: "c-9" }), "Hello\n\n<!-- mirrored:linear:c-9 -->");
  assert.equal(stampComment("<!-- mirrored:jira:1 -->", { system: "linear", id: "2" }), "<!-- mirrored:linear:2 -->");
  assert.equal(stampComment("a\n<!-- mirrored:x:1 -->\n<!-- mirrored:y:2 -->", { system: "z", id: "3" }), "a\n\n<!-- mirrored:z:3 -->");
  assert.throws(() => stampComment("a", { system: "Jira", id: "1" }), RangeError);
  assert.throws(() => stampComment("a", { system: "jira", id: "" }), RangeError);
});

const maps = { users: { ann: "ann.lee" }, issues: { "OPS-7": "#31" } };
const r = (s: string) => rewriteReferences(s, maps);

test("rewriteReferences", () => {
  assert.equal(r("@ann see OPS-7."), "@ann.lee see #31.");
  assert.equal(r("ask @bob, not `@ann` (x@ann.io, OPS-8)"), "ask `@bob`, not `@ann` (x@ann.io, OPS-8)");
  assert.equal(r("```\n@ann OPS-7\n``` @ann"), "```\n@ann OPS-7\n``` @ann.lee");
  assert.equal(r("```\n@ann OPS-7"), "```\n@ann OPS-7");
  assert.equal(r("a ` b\n@ann `"), "a ` b\n@ann.lee `");
  assert.equal(r("xOPS-7 OPS-7a a-OPS-7 OPS-7_ (OPS-7)"), "xOPS-7 OPS-7a a-OPS-7 OPS-7_ (#31)");
  assert.equal(r("@Ann @constructor @OPS-7"), "`@Ann` `@constructor` `@OPS-7`");
});

const issue = (id: string, parentId: string | null) => ({ id, parentId });

test("orderByParent", () => {
  assert.deepEqual(orderByParent([issue("b", "a"), issue("a", null), issue("c", null)]), { ordered: ["a", "b", "c"], cyclic: [] });
  assert.deepEqual(orderByParent([issue("x", "x"), issue("y", "gone")]), { ordered: ["y"], cyclic: ["x"] });
  assert.deepEqual(orderByParent([issue("c", "a"), issue("a", "b"), issue("b", "a"), issue("d", null)]),
    { ordered: ["d"], cyclic: ["c", "a", "b"] });
  assert.throws(() => orderByParent([issue("a", null), issue("a", null)]), RangeError);
});

const policy = { baseMs: 500, maxMs: 4000, maxAttempts: 10 };
const d = (status: number, attempt: number, retryAfter?: string, nowMs = 0) =>
  retryDelayMs({ status, attempt, retryAfter, nowMs }, policy);

test("retryDelayMs", () => {
  assert.equal(d(503, 3), 2000);
  assert.equal(d(408, 6), 4000);
  assert.equal(d(429, 1, "120"), 120000);
  assert.deepEqual([d(404, 1), d(501, 1), d(500, 10)], [null, null, null]);
  assert.equal(d(429, 1, "1970-01-01T00:01:00Z", 15000), 45000);
  assert.equal(d(429, 1, "1970-01-01T00:00:01Z", 15000), 0);
  assert.equal(d(500, 2, "soon"), 1000);
  assert.throws(() => d(500, 0), RangeError);
  assert.throws(() => d(500, 1.5), RangeError);
});

type E = Parameters<typeof coalesceEvents>[0][number];
const e = (entityId: string, type: E["type"], seq: number, fields?: Record<string, unknown>): E =>
  ({ entityId, type, seq, fields });

test("coalesceEvents", () => {
  assert.deepEqual(coalesceEvents([e("1", "updated", 5, { t: "new" }), e("1", "created", 2, { t: "old", p: 1 })]),
    [{ entityId: "1", type: "created", fields: { t: "new", p: 1 } }]);
  assert.deepEqual(coalesceEvents([e("2", "created", 1), e("3", "updated", 2), e("2", "deleted", 3), e("3", "deleted", 4, { a: 1 })]),
    [{ entityId: "3", type: "deleted", fields: {} }]);
  assert.deepEqual(coalesceEvents([e("a", "updated", 1, { x: 1 }), e("a", "deleted", 2), e("a", "created", 3, { y: 2 })]),
    [{ entityId: "a", type: "updated", fields: { y: 2 } }]);
  assert.deepEqual(coalesceEvents([e("b", "updated", 1, { v: "first" }), e("b", "updated", 1, { v: "dup" }), e("a", "updated", 1)]),
    [{ entityId: "a", type: "updated", fields: {} }, { entityId: "b", type: "updated", fields: { v: "first" } }]);
  const input = [e("z", "updated", 9, { a: 1 }), e("z", "updated", 3, { b: 2 })];
  const copy = structuredClone(input);
  coalesceEvents(input);
  assert.deepEqual(input, copy);
});

const res = (seq: number, ok: boolean) => ({ seq, ok });

test("advanceCursor", () => {
  assert.deepEqual(advanceCursor(10, [res(14, true), res(11, true), res(13, false)]), { cursor: 11, retry: [13] });
  assert.deepEqual(advanceCursor(10, [res(12, true), res(20, true)]), { cursor: 20, retry: [] });
  assert.deepEqual(advanceCursor(10, [res(9, false), res(10, false), res(11, false), res(12, true)]), { cursor: 10, retry: [11] });
  assert.deepEqual(advanceCursor(0, [res(2, false), res(1, true), res(2, true), res(1, false)]), { cursor: 2, retry: [] });
  assert.deepEqual(advanceCursor(0, [res(5, false), res(3, false), res(5, false)]), { cursor: 0, retry: [3, 5] });
  assert.deepEqual(advanceCursor(7, []), { cursor: 7, retry: [] });
});
