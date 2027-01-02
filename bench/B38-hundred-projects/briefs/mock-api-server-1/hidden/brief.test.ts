import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseRequestUrl, matchPath, findRoute, matchesRequest,
  renderTemplate, exampleFromSchema, nextResponse,
} from "../src/index.ts";

const ref = (n: string) => ({ $ref: `#/components/schemas/${n}` });
const req = (body?: unknown) => ({ query: { tag: ["a", "b"] }, headers: { "x-env": "test", extra: "1" }, body });

test("parseRequestUrl splits, decodes and groups", () => {
  assert.deepEqual(parseRequestUrl("/users?tag=a&tag=b+c&flag#top?x=1"), { path: "/users", query: { tag: ["a", "b c"], flag: [""] } });
  assert.deepEqual(parseRequestUrl("/a%20b?q=x%3Dy=z&&bad=100%&my+k=%2B"), { path: "/a%20b", query: { q: ["x=y=z"], bad: ["100%"], "my k": ["+"] } });
  assert.deepEqual(parseRequestUrl("/plain"), { path: "/plain", query: {} });
});

test("matchPath captures and decodes", () => {
  assert.deepEqual(matchPath("/users/:id", "//users/a%2Fb/"), { id: "a/b" });
  assert.deepEqual(matchPath("/a b/:x", "/a%20b/%zz"), { x: "%zz" });
  assert.deepEqual(matchPath("/files/*", "/files/x/y.txt"), { "*": "x/y.txt" });
  assert.deepEqual(matchPath("/files/*", "/files"), { "*": "" });
});

test("matchPath rejects non-matches", () => {
  assert.deepEqual(
    [matchPath("/Users", "/users"), matchPath("/users/:id", "/users"), matchPath("/users", "/users/1")],
    [null, null, null],
  );
});

test("findRoute precedence", () => {
  const routes = [
    { method: "*", path: "/u/*" },
    { method: "GET", path: "/u/:id" },
    { method: "*", path: "/u/me" },
    { method: "get", path: "/u/me" },
    { method: "GET", path: "/u/me" },
    { method: "GET", path: "/u" },
  ];
  const a = findRoute(routes, "get", "/u/me");
  assert.deepEqual(a, { status: "matched", route: routes[3], params: {} });
  assert.equal((a as any).route, routes[3]);
  assert.deepEqual(findRoute(routes, "GET", "/u/5"), { status: "matched", route: routes[1], params: { id: "5" } });
  assert.deepEqual(findRoute(routes, "GET", "/u"), { status: "matched", route: routes[5], params: {} });
  assert.deepEqual(findRoute(routes, "POST", "/u/5"), { status: "matched", route: routes[0], params: { "*": "5" } });
});

test("findRoute compares from the left", () => {
  const routes = [{ method: "GET", path: "/:a/b" }, { method: "*", path: "/a/:b" }];
  assert.deepEqual(findRoute(routes, "GET", "/a/b"), { status: "matched", route: routes[1], params: { b: "b" } });
});

test("findRoute failures", () => {
  const routes = [{ method: "put", path: "/a" }, { method: "GET", path: "/a" }, { method: "PUT", path: "/:x" }];
  assert.deepEqual(findRoute(routes, "DELETE", "/a"), { status: "method_not_allowed", allow: ["GET", "PUT"] });
  assert.deepEqual(findRoute(routes, "GET", "/a/b"), { status: "not_found" });
});

test("matchesRequest query and headers", () => {
  assert.deepEqual(
    [
      matchesRequest({ query: { tag: "b" }, headers: { "X-Env": "test" } }, req()),
      matchesRequest({}, req()),
      matchesRequest({ query: { page: "" } }, req()),
      matchesRequest({ headers: { "x-env": "TEST" } }, req()),
    ],
    [true, true, false, false],
  );
});

test("matchesRequest body", () => {
  assert.equal(matchesRequest({ body: { items: [{ id: 1 }], n: null } }, req({ items: [{ id: 1, z: 2 }], n: null, more: 1 })), true);
  assert.equal(matchesRequest({ body: { items: [{ id: 1 }] } }, req({ items: [{ id: 1 }, { id: 2 }] })), false);
  assert.deepEqual([matchesRequest({ body: {} }, req([])), matchesRequest({ body: null }, req())], [false, false]);
});

const context = { params: { id: "7" }, query: { page: ["2", "3"] }, body: { n: 5, ok: false, nil: null, list: ["a"], s: "{{params.id}}" } };

test("renderTemplate typed and embedded values", () => {
  const template = { "{{params.id}}": "/u/{{params.id}}?p={{ query.page }}", n: "{{ body.n }}", deep: ["{{body.list}}", 3, "{{body.list.0}}"] };
  const copy = structuredClone(template);
  assert.deepEqual(renderTemplate(template, context), { "{{params.id}}": "/u/7?p=2", n: 5, deep: [["a"], 3, "a"] });
  assert.deepEqual(template, copy);
  assert.equal(renderTemplate("{{body.n}}/{{body.ok}}/{{body.nil}}/{{body.list}}", context), '5/false/null/["a"]');
  assert.deepEqual(renderTemplate("{{query}}", context), { page: ["2", "3"] });
});

test("renderTemplate unresolved and no rescanning", () => {
  assert.deepEqual(
    renderTemplate(["{{body.missing}}", "x{{body.list.length}}y", "{{env.HOME}}", "{{body.toString}}"], context),
    [null, "xy", null, null],
  );
  assert.equal(renderTemplate("{{body.s}}!", context), "{{params.id}}!");
});

test("exampleFromSchema precedence", () => {
  assert.equal(exampleFromSchema({ type: "string", example: null, default: "d" }), null);
  assert.equal(exampleFromSchema({ type: "integer", default: 0, enum: [4] }), 0);
  assert.deepEqual(
    exampleFromSchema({ properties: { e: { enum: ["b", "a"] }, o: { oneOf: [{ type: "boolean" }], anyOf: [{ type: "null" }] }, a: { anyOf: [{ type: ["null", "number"], maximum: -2 }] }, u: {} } }),
    { e: "b", o: true, a: -2, u: null },
  );
});

test("exampleFromSchema types", () => {
  assert.deepEqual(
    ["date-time", "date", "email", "uuid"].map((format) => exampleFromSchema({ type: "string", format, maxLength: 2 })),
    ["1970-01-01T00:00:00Z", "1970-01-01", "user@example.com", "00000000-0000-0000-0000-000000000000"],
  );
  assert.deepEqual(
    [exampleFromSchema({ type: "string", minLength: 8, format: "other" }), exampleFromSchema({ type: "string", maxLength: 3 })],
    ["stringxx", "str"],
  );
  assert.deepEqual(exampleFromSchema({ items: { type: "integer", minimum: 1 }, minItems: 2 }), [1, 1]);
  assert.deepEqual(
    [{ type: "array", items: { type: "boolean" }, maxItems: 0 }, { type: "array" }, { type: "object" }].map((s) => exampleFromSchema(s)),
    [[], [], {}],
  );
});

test("exampleFromSchema refs", () => {
  const schemas = {
    Id: { type: "integer" },
    Node: { type: "object", properties: { a: ref("Id"), b: ref("Id"), next: ref("Node") } },
  };
  assert.deepEqual(exampleFromSchema(ref("Node"), schemas), { a: 0, b: 0, next: null });
  assert.throws(() => exampleFromSchema(ref("Nope"), schemas), Error);
  assert.throws(() => exampleFromSchema({ $ref: "#/definitions/Id" }, schemas), Error);
});

test("nextResponse sequences", () => {
  const r: { status: number; repeat?: number }[] = [{ status: 500, repeat: 2 }, { status: 200 }];
  assert.deepEqual(
    [nextResponse(r, 1), nextResponse(r, 9), nextResponse(r, 4, "cycle"), nextResponse(r, 5, "cycle")].map((x) => r.indexOf(x)),
    [0, 1, 0, 1],
  );
});

test("nextResponse errors", () => {
  assert.throws(() => nextResponse([], 0), RangeError);
  assert.throws(() => nextResponse([{}], -1), RangeError);
  assert.throws(() => nextResponse([{}], 1.5), RangeError);
});
