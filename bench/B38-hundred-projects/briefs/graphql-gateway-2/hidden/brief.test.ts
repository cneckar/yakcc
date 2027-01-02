import { test } from "node:test";
import assert from "node:assert/strict";
import { cacheKey, cachePolicy, checkLimits, mergeEntities, remapErrors, completeResult } from "../src/index.ts";

const norm = (query: string) => JSON.parse(cacheKey({ query }))[0];
const msg = (p: string) => `Cannot return null for non-nullable field at ${p}`;

test("cacheKey examples", () => {
  assert.equal(cacheKey({ query: "query  Q {\n  user(id: 1) { name, age } # c\n}" }), '["query Q{user(id:1){name age}}",null,{},null]');
  assert.equal(
    cacheKey({ query: '{ f(s: "a, #b") }', variables: { b: 1, a: { d: undefined, c: [2, 1] } }, operationName: "X" }, "u1"),
    '["{f(s:\\"a, #b\\")}","X",{"a":{"c":[2,1]},"b":1},"u1"]');
});

test("cacheKey normalization", () => {
  assert.equal(norm(" ,\t{ a\r\n,# x\n b }  # end"), "{a b}");
  assert.equal(norm('{f(s:"q\\"  # z",  t: -1)}'), '{f(s:"q\\"  # z" t:-1)}');
  assert.equal(norm("{f(l: [1 -2])}"), "{f(l:[1 -2])}");
  assert.equal(norm('{f(l: ["a"  "b"])}'), '{f(l:["a" "b"])}');
  assert.equal(norm("{a#c\nb}"), "{a b}");
});

test("cacheKey variables", () => {
  assert.equal(
    cacheKey({ query: "{a}", variables: { z: [undefined, { y: 1, B: 2 }], a: null }, operationName: null }, null),
    '["{a}",null,{"a":null,"z":[null,{"B":2,"y":1}]},null]');
});

test("cachePolicy", () => {
  assert.deepEqual(cachePolicy([{ maxAge: 60 }, { maxAge: 30, scope: "PRIVATE" }], 100), { maxAge: 30, scope: "PRIVATE", header: "max-age=30, private" });
  assert.deepEqual(cachePolicy([{ maxAge: 60 }, {}], 0), { maxAge: 0, scope: "PUBLIC", header: "no-store" });
  assert.deepEqual(cachePolicy([], 50), { maxAge: 0, scope: "PUBLIC", header: "no-store" });
  assert.deepEqual(cachePolicy([{}, { maxAge: 90, scope: "PUBLIC" }], 20), { maxAge: 20, scope: "PUBLIC", header: "max-age=20, public" });
  assert.deepEqual(cachePolicy([{ maxAge: 0, scope: "PRIVATE" }], 20), { maxAge: 0, scope: "PRIVATE", header: "no-store" });
});

test("checkLimits", () => {
  const q = [{ name: "users", listSize: 10, children: [{ name: "id" }, { name: "posts", weight: 2, listSize: 5, children: [{ name: "title" }] }] }];
  assert.deepEqual(checkLimits(q, { maxDepth: 2, maxCost: 100 }), { depth: 3, cost: 81, violations: ["DEPTH"] });
  assert.deepEqual(checkLimits(q, { maxDepth: 3, maxCost: 81 }).violations, []);
  assert.deepEqual(checkLimits(q, { maxDepth: 1, maxCost: 80 }).violations, ["DEPTH", "COST"]);
  assert.deepEqual(checkLimits([{ name: "a" }, { name: "__schema", children: [{ name: "types" }] }], { maxDepth: 1, maxCost: 0 }), { depth: 1, cost: 1, violations: ["COST"] });
  assert.deepEqual(checkLimits([{ name: "__typename" }], { maxDepth: 0, maxCost: 0 }), { depth: 0, cost: 0, violations: [] });
  assert.deepEqual(checkLimits([{ name: "a", weight: 0, listSize: 0, children: [{ name: "b" }] }], { maxDepth: 5, maxCost: 5 }), { depth: 2, cost: 0, violations: [] });
});

test("mergeEntities", () => {
  const o = { keyFields: ["id"], fields: ["name"] };
  assert.deepEqual(mergeEntities([{ id: "1" }, { id: "2" }, null], [{ id: "1", name: "Ann", extra: true }], o),
    [{ id: "1", name: "Ann" }, { id: "2", name: null }, null]);
  assert.deepEqual(
    mergeEntities([{ sku: "x", region: "eu", price: 0 }], [{ sku: "x", region: "us", price: 5 }, { sku: "x", region: "eu", price: 7 }], { keyFields: ["sku", "region"], fields: ["price"] }),
    [{ sku: "x", region: "eu", price: 7 }]);
  assert.deepEqual(mergeEntities([{ id: 1, name: "old" }], [null, { id: "1", name: "s" }], o), [{ id: 1, name: null }]);
  assert.deepEqual(mergeEntities([{ id: null }, {}], [{ id: null, name: "n" }, { name: "m" }], o), [{ id: null, name: null }, { name: null }]);
  assert.deepEqual(mergeEntities([{ id: 1 }], [{ id: 1, name: "first" }, { id: 1, name: "second" }], o), [{ id: 1, name: "first" }]);
  assert.deepEqual(mergeEntities([{ a: "a|b", b: "c" }], [{ a: "a", b: "b|c", v: 1 }], { keyFields: ["a", "b"], fields: ["v"] }), [{ a: "a|b", b: "c", v: null }]);
  const parents = [{ id: 1 }];
  mergeEntities(parents, [{ id: 1, name: "z" }], o);
  assert.deepEqual(parents, [{ id: 1 }]);
  assert.throws(() => mergeEntities([], [], { keyFields: [], fields: [] }), Error);
});

test("remapErrors", () => {
  assert.deepEqual(remapErrors([{ message: "boom", path: ["_entities", 0, "name"] }], { service: "users", targets: [[["me"], ["orders", 2, "buyer"]]] }), [
    { message: "boom", path: ["me", "name"], extensions: { service: "users" } },
    { message: "boom", path: ["orders", 2, "buyer", "name"], extensions: { service: "users" } }]);
  assert.deepEqual(remapErrors([{ message: "down", path: ["_entities", 5], extensions: { code: "X" } }], { service: "users", targets: [[["me"]]] }),
    [{ message: "down", extensions: { code: "X", service: "users" } }]);
  const ctx = { service: "s", targets: [[], [["a"]]] };
  assert.deepEqual(remapErrors([
    { message: "1" },
    { message: "2", path: ["other", 1] },
    { message: "3", path: ["_entities"] },
    { message: "4", path: ["_entities", 0, "x"] },
    { message: "5", path: ["_entities", -1] },
    { message: "6", path: ["_entities", "1"] },
  ], ctx), ["1", "2", "3", "4", "5", "6"].map((message) => ({ message, extensions: { service: "s" } })));
  assert.deepEqual(remapErrors([{ message: "m", path: ["_entities", 1], extensions: { service: "old" } }], ctx),
    [{ message: "m", path: ["a"], extensions: { service: "s" } }]);
});

test("completeResult examples and basics", () => {
  assert.deepEqual(completeResult({ me: { name: "A", secret: 1 } }, [{ name: "me", children: [{ name: "name" }, { name: "age" }] }]),
    { data: { me: { name: "A", age: null } }, errors: [] });
  assert.deepEqual(completeResult({ users: [{ id: "1" }, {}] }, [{ name: "users", list: true, itemNonNull: true, children: [{ name: "id", nonNull: true }] }]),
    { data: { users: null }, errors: [{ message: msg("users.1.id"), path: ["users", 1, "id"] }] });
  assert.deepEqual(completeResult(null, [{ name: "a", nonNull: true }]), { data: null, errors: [] });
  const r = completeResult({ b: 2, a: { x: [1] } }, [{ name: "a" }, { name: "b" }]);
  assert.deepEqual(Object.keys(r.data!), ["a", "b"]);
  assert.deepEqual(r.data, { a: { x: [1] }, b: 2 });
});

test("completeResult wrong kinds", () => {
  assert.deepEqual(
    completeResult({ l: "no", o: [], p: 3 }, [{ name: "l", list: true }, { name: "o", children: [] }, { name: "p", children: [{ name: "q" }] }]),
    { data: { l: null, o: null, p: null }, errors: [] });
});

test("completeResult propagation", () => {
  assert.deepEqual(completeResult({ l: [{ id: 1 }, { id: null }, null] }, [{ name: "l", list: true, nonNull: true, children: [{ name: "id", nonNull: true }] }]),
    { data: { l: [{ id: 1 }, null, null] }, errors: [{ message: msg("l.1.id"), path: ["l", 1, "id"] }] });
  assert.deepEqual(
    completeResult({ o: { l: [null, 1, undefined] }, k: 1 }, [
      { name: "o", nonNull: true, children: [{ name: "l", list: true, nonNull: true, itemNonNull: true }, { name: "z", nonNull: true }] },
      { name: "k" }]),
    { data: null, errors: [
      { message: msg("o.l.0"), path: ["o", "l", 0] },
      { message: msg("o.l.2"), path: ["o", "l", 2] },
      { message: msg("o.z"), path: ["o", "z"] }] });
  assert.deepEqual(completeResult({}, [{ name: "o", nonNull: true, children: [{ name: "a", nonNull: true }] }]),
    { data: null, errors: [{ message: msg("o"), path: ["o"] }] });
});
