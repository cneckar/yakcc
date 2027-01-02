import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parsePrefer, negotiate, exampleFromSchema, renderTemplate, pickFromSequence, redactExchange,
} from "../src/index.ts";

test("parsePrefer", () => {
  assert.deepStrictEqual(parsePrefer(undefined), {});
  assert.deepStrictEqual(parsePrefer(' CODE = 404 , example="Not Found"'), { code: 404, example: "Not Found" });
  assert.deepStrictEqual(parsePrefer("code=600, code=201, code=500, delay=-1, example=, dynamic=TRUE"), { code: 201 });
  assert.deepStrictEqual(parsePrefer("dynamic, delay=250, foo=1"), { dynamic: true, delay: 250 });
  assert.deepStrictEqual(parsePrefer("dynamic=false, dynamic"), { dynamic: false });
});

test("negotiate basics", () => {
  const a = ["text/html", "application/json"];
  assert.equal(negotiate("  ", a), "text/html");
  assert.equal(negotiate("*/*", []), null);
  assert.equal(negotiate("text/*;q=0.5, APPLICATION/JSON", a), "application/json");
  assert.equal(negotiate("application/json;q=0, */*", ["application/json", "text/plain"]), "text/plain");
  assert.equal(negotiate("image/png, */json, garbage", a), null);
});

test("negotiate quality and ties", () => {
  const a = ["text/html", "application/json"];
  assert.equal(negotiate("*/*, application/json", a), "application/json");
  assert.equal(negotiate("*/*", a), "text/html");
  assert.equal(negotiate("text/html;q=2, application/json;level=1;Q=0.1", a), "application/json");
  assert.equal(negotiate("text/html;q=0.2, text/html;q=1, application/json;q=0.5", a), "application/json");
});

test("schema precedence and scalars", () => {
  assert.equal(exampleFromSchema({ type: "string", example: null, default: "d" }), null);
  assert.equal(exampleFromSchema({ default: false, const: true }), false);
  assert.equal(exampleFromSchema({ enum: ["b", "a"] }), "b");
  assert.equal(exampleFromSchema({ oneOf: [{ type: "boolean" }], anyOf: [{ type: "integer" }] }), true);
  assert.deepStrictEqual(
    exampleFromSchema({ properties: {
      a: { type: "string", minLength: 8 }, b: { type: "string", maxLength: 3 },
      c: { type: "string", format: "date", maxLength: 2 }, d: { type: "number", maximum: -4 },
      e: { type: "integer", maximum: 10 }, f: {}, g: { type: "object" },
    } }),
    { a: "stringst", b: "str", c: "2000-01-01", d: -4, e: 0, f: null, g: {} },
  );
});

test("schema arrays and refs", () => {
  assert.deepStrictEqual(exampleFromSchema({ items: { type: "integer", minimum: 5 }, minItems: 3 }), [5, 5, 5]);
  assert.deepStrictEqual(exampleFromSchema({ type: "array", items: { type: "null" }, maxItems: 0 }), []);
  assert.deepStrictEqual(exampleFromSchema({ type: "array" }), []);
  const definitions = { N: { properties: { next: { $ref: "#/definitions/N" } } }, S: { type: "boolean" } };
  assert.deepStrictEqual(
    exampleFromSchema({
      properties: {
        x: { $ref: "#/definitions/S", example: 1 },
        y: { $ref: "#/definitions/S" },
        n: { $ref: "#/definitions/N" },
      },
      definitions,
    }),
    { x: true, y: true, n: { next: null } },
  );
  assert.throws(() => exampleFromSchema({ $ref: "#/definitions/Missing" }), Error);
});

test("renderTemplate", () => {
  const ctx = { params: { id: 7 }, body: { tags: ["a", "b"], n: null, s: "{{params.id}}" } };
  assert.deepStrictEqual(
    renderTemplate({ "{{params.id}}": "{{ params.id }}", m: "User {{params.id}}!", k: [1, true, null] }, ctx),
    { "{{params.id}}": 7, m: "User 7!", k: [1, true, null] },
  );
  assert.deepStrictEqual(
    renderTemplate(["{{body.tags.1}}", "x={{nope}};", "{{nope}}", "{{body.tags.length}}", "{{params.toString}}"], ctx),
    ["b", "x=;", null, null, null],
  );
  assert.deepStrictEqual(
    renderTemplate(["{{body.tags}}", "t={{body.tags}} {{body.n}}", " {{params.id}}"], ctx),
    [["a", "b"], 't=["a","b"] null', " 7"],
  );
  assert.deepStrictEqual(renderTemplate(["{{}}", "{{a b}}", "{{body.s}}"], ctx), ["{{}}", "{{a b}}", "{{params.id}}"]);
});

test("pickFromSequence", () => {
  const s = [{ response: "fail", times: 2 }, { response: "ok" }];
  assert.deepStrictEqual([0, 1, 2, 9].map((i) => pickFromSequence(s, i, "stick")), ["fail", "fail", "ok", "ok"]);
  assert.deepStrictEqual([3, 5].map((i) => pickFromSequence(s, i, "cycle")), ["fail", "ok"]);
  assert.equal(pickFromSequence(s, 3, "exhaust"), null);
  assert.equal(pickFromSequence([], 0, "cycle"), null);
  assert.throws(() => pickFromSequence(s, -1, "stick"), RangeError);
  assert.throws(() => pickFromSequence(s, 1.5, "stick"), RangeError);
  assert.throws(() => pickFromSequence([{ response: 1 }, { response: 2, times: 0 }], 0, "stick"), RangeError);
});

test("redactExchange", () => {
  const input = {
    request: {
      method: "POST", url: "/a?token=abc&Token=k&token=&token&x=a%20b#token=z",
      headers: { Authorization: "Bearer z", Accept: "*/*" },
      body: { list: [{ Password: { v: 1 } }], user: "a" },
    },
    response: { status: 200, headers: { "SET-COOKIE": "s=1" }, body: "password=1" },
  };
  const copy = structuredClone(input);
  const out = redactExchange(input, {
    headers: ["authorization", "set-cookie"], queryParams: ["token"], bodyKeys: ["password"],
  });
  assert.deepStrictEqual(out, {
    request: {
      method: "POST", url: "/a?token=[REDACTED]&Token=k&token=[REDACTED]&token&x=a%20b#token=z",
      headers: { Authorization: "[REDACTED]", Accept: "*/*" },
      body: { list: [{ Password: "[REDACTED]" }], user: "a" },
    },
    response: { status: 200, headers: { "SET-COOKIE": "[REDACTED]" }, body: "password=1" },
  });
  assert.deepStrictEqual(input, copy);
  const bare = { request: { method: "GET", url: "/p", headers: {} }, response: { status: 204, headers: {} } };
  assert.deepStrictEqual(redactExchange(bare, { bodyKeys: ["a"] }), bare);
});
