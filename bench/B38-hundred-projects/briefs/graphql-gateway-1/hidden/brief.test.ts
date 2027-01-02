import { test } from "node:test";
import assert from "node:assert/strict";
import { composeSchema, planQuery, planBatches, distributeResults, cacheKey, cachePolicy, createCache, stitch } from "../src/index.ts";

const f = (type: string, ...services: string[]) => ({ type, services });
const schema = { types: {
  Query: { me: f("User", "users"), top: f("[Review!]!", "reviews"), you: f("User", "users") },
  Mutation: { a: f("Int", "users"), b: f("Int", "reviews"), c: f("Int", "users") },
  User: { id: f("ID!", "users", "reviews"), name: f("String", "users"), reviews: f("[Review!]!", "reviews"), karma: f("Int", "karma") },
  Review: { body: f("String", "reviews"), author: f("User!", "reviews") },
} };
const n = (name: string, selections?: any[]) => (selections ? { name, selections } : { name });
const fetch = (service: string, parentType: string, path: string[], selections: any[], then: any[] = []) =>
  ({ service, parentType, path, selections, then });

test("compose merges shared fields in service order", () => {
  assert.deepEqual(
    composeSchema([{ name: "b", types: { User: { id: "ID!" } } }, { name: "a", types: { User: { id: "ID!", x: "Int" } } }]),
    { ok: true, schema: { types: { User: { id: f("ID!", "b", "a"), x: f("Int", "a") } } } });
  assert.deepEqual(composeSchema([]), { ok: true, schema: { types: {} } });
});

test("compose reports sorted unique conflicts", () => {
  const s = (name: string, t: string) => ({ name, types: { User: { z: t }, Query: { me: "User" } } });
  assert.deepEqual(composeSchema([s("a", "Int"), s("b", "Int!"), s("c", "String")]),
    { ok: false, conflicts: ["Query.me", "User.z"] });
  assert.throws(() => composeSchema([{ name: "a", types: {} }, { name: "a", types: {} }]), Error);
});

test("query groups root fields by service", () => {
  const q = planQuery(schema, "query", [n("me", [n("name")]), n("top", [n("body")]), n("you", [n("__typename")])]);
  assert.deepEqual(q, [
    fetch("users", "Query", [], [n("me", [n("name")]), n("you", [n("__typename")])]),
    fetch("reviews", "Query", [], [n("top", [n("body")])]),
  ]);
});

test("mutation groups only consecutive fields", () => {
  assert.deepEqual(planQuery(schema, "mutation", [n("a"), n("b"), n("c")]),
    [fetch("users", "Mutation", [], [n("a")]), fetch("reviews", "Mutation", [], [n("b")]), fetch("users", "Mutation", [], [n("c")])]);
  assert.deepEqual(planQuery(schema, "mutation", [n("a"), n("c")]), [fetch("users", "Mutation", [], [n("a"), n("c")])]);
});

test("dependent fetches, aliases and id", () => {
  const plan = planQuery(schema, "query", [{ name: "me", alias: "v", selections: [n("reviews", [n("body")])] }]);
  assert.deepEqual(plan, [fetch("users", "Query", [], [{ name: "me", alias: "v", selections: [n("id")] }],
    [fetch("reviews", "User", ["v"], [n("reviews", [n("body")])])])]);
  const kept = planQuery(schema, "query", [n("me", [n("id"), n("karma")])]);
  assert.deepEqual(kept[0].selections, [n("me", [n("id")])]);
  const aliased = planQuery(schema, "query", [n("me", [{ name: "id", alias: "k" }, n("karma")])]);
  assert.deepEqual(aliased[0].selections, [n("me", [{ name: "id", alias: "k" }, n("id")])]);
});

test("recursive plan and ordering of then", () => {
  const plan = planQuery(schema, "query", [
    n("top", [n("author", [n("reviews", [n("author", [n("karma")])]), n("name"), n("karma")])]),
  ]);
  assert.deepEqual(plan, [fetch("reviews", "Query", [],
    [n("top", [n("author", [n("reviews", [n("author", [n("id")])]), n("id")])])],
    [
      fetch("users", "User", ["top", "author"], [n("name")]),
      fetch("karma", "User", ["top", "author"], [n("karma")]),
      fetch("karma", "User", ["top", "author", "reviews", "author"], [n("karma")]),
    ])]);
  const deep = planQuery(schema, "query", [n("me", [n("reviews", [n("author", [n("name")])])])]);
  assert.deepEqual(deep[0].then[0].then,
    [fetch("users", "User", ["me", "reviews", "author"], [n("name")])]);
});

test("unknown fields throw", () => {
  assert.throws(() => planQuery(schema, "query", [n("nope")]), { message: "Unknown field Query.nope" });
  assert.throws(() => planQuery(schema, "query", [n("me", [n("zzz")])]), { message: "Unknown field User.zzz" });
});

test("batching", () => {
  assert.deepEqual(planBatches<string | number>([3, 1, 3, "1", 2], 2), [[3, 1], ["1", 2]]);
  assert.deepEqual(planBatches([], 3), []);
  assert.throws(() => planBatches([1], 0), RangeError);
  assert.throws(() => planBatches([1], 1.5), RangeError);
  assert.deepEqual(distributeResults([2, "1", 2, 9], [{ id: 1 }, { id: 2, v: "a" }, { id: 2, v: "b" }], "id"),
    [{ id: 2, v: "a" }, null, { id: 2, v: "a" }, null]);
});

test("cache key", () => {
  assert.equal(cacheKey("users", "  { me {\n\t name } } "), "users|{ me { name } }|{}");
  assert.equal(cacheKey("a", '{ f(s:  "x  \\"  y")   { z } }'), 'a|{ f(s: "x  \\"  y") { z } }|{}');
  assert.equal(cacheKey("a", "q", { b: 1, u: undefined, a: { d: [2, { f: 1, e: 2 }], c: null } }),
    'a|q|{"a":{"c":null,"d":[2,{"e":2,"f":1}]},"b":1}');
});

test("cache policy", () => {
  assert.deepEqual(cachePolicy([{ maxAge: 60, scope: "PRIVATE" }, { maxAge: 30 }]),
    { maxAge: 30, scope: "PRIVATE", header: "max-age=30, private" });
  assert.deepEqual(cachePolicy([{ maxAge: 60 }, {}]), { maxAge: 0, scope: "PUBLIC", header: "no-store" });
  assert.deepEqual(cachePolicy([{ maxAge: 60 }, {}], 10), { maxAge: 10, scope: "PUBLIC", header: "max-age=10, public" });
  assert.deepEqual(cachePolicy([], 10), { maxAge: 0, scope: "PUBLIC", header: "no-store" });
});

test("cache expiry and zero ttl", () => {
  const c = createCache(3);
  c.set("a", 1, 10, 0);
  assert.equal(c.get("a", 9), 1);
  assert.equal(c.get("a", 10), undefined);
  c.set("b", 2, 10, 10);
  c.set("b", 3, 0, 11);
  assert.equal(c.get("b", 11), undefined);
});

test("cache eviction", () => {
  const c = createCache(2);
  c.set("a", 1, 100, 0); c.set("b", 2, 100, 0); c.get("a", 1);
  c.set("c", 3, 100, 2);
  assert.deepEqual([c.get("a", 3), c.get("b", 3), c.get("c", 3)], [1, undefined, 3]);
  const d = createCache(2);
  d.set("old", 1, 100, 0); d.set("short", 2, 5, 1);
  d.set("new", 3, 100, 10);
  assert.equal(d.get("old", 10), 1);
  d.set("old", 4, 100, 11);
  assert.equal(d.get("new", 11), 3);
});

test("cache invalidation by tag", () => {
  const c = createCache(5);
  c.set("a", 1, 100, 0, ["u"]); c.set("b", 2, 1, 0, ["u"]); c.set("c", 3, 100, 0, ["u"]);
  c.set("c", 3, 100, 0, ["other"]);
  assert.equal(c.invalidate("u", 5), 1);
  assert.equal(c.size(5), 1);
});

test("stitch", () => {
  const data = { a: [[{ b: { id: 1, k: "old" } }], [{ b: null }, { b: { id: 2 } }, {}]] };
  const copy = structuredClone(data);
  assert.deepEqual(stitch(data, ["a", "b"], [{ id: 1, k: "new" }, { id: 1, k: "later" }, { id: "2", k: "no" }]),
    { a: [[{ b: { id: 1, k: "new" } }], [{ b: null }, { b: { id: 2 } }, {}]] });
  assert.deepEqual(data, copy);
  assert.deepEqual(stitch([{ id: 1 }, { x: 1 }], [], [{ id: 1, n: 2 }]), [{ id: 1, n: 2 }, { x: 1 }]);
});
