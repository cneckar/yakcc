import { test } from "node:test";
import assert from "node:assert/strict";
import * as g from "../src/index.ts";

const ref = (x: string) => ({ $ref: `#/components/schemas/${x}` });
const S = { type: "string" as const };
const N = { type: "number" as const };

test("case conversion", () => {
  assert.deepEqual(["user_profile-list", "HTTPServer error", "user2Name", "ABC"].map((s) => g.toPascalCase(s)),
    ["UserProfileList", "HttpServerError", "User2Name", "Abc"]);
  assert.deepEqual(["Get-User2Name", "XMLHttp", "version2beta"].map((s) => g.toCamelCase(s)), ["getUser2Name", "xmlHttp", "version2beta"]);
  assert.deepEqual([g.toPascalCase("--"), g.toCamelCase(""), g.toPascalCase("2fa"), g.toCamelCase("2-fa")], ["_", "_", "_2fa", "_2Fa"]);
  assert.deepEqual([g.toCamelCase("delete"), g.toCamelCase("New"), g.toPascalCase("delete")], ["delete_", "new_", "Delete"]);
});

test("resolveRef", () => {
  const doc = { c: { Pet: S, Alias: { $ref: "#/c/Pet" }, A: { $ref: "#/c/B" }, B: { $ref: "#/c/A" }, X: { $ref: "other.json#/a" } }, "a/b": [10, 20], "m~1": 3 };
  assert.deepEqual(g.resolveRef(doc, "#/c/Alias"), S);
  assert.deepEqual([g.resolveRef(doc, "#/a~1b/1"), g.resolveRef(doc, "#/m~01")], [20, 3]);
  for (const bad of ["#/c/nope", "c/Pet", "#/c/Pet/type/x", "#/c/toString", "#/c/A", "#/c/X"]) {
    assert.throws(() => g.resolveRef(doc, bad), (e: unknown) => e instanceof Error && e.message.includes(bad));
  }
});

test("schemaToType basics", () => {
  const cases: g.Schema[] = [S, N, { type: "integer" }, { type: "boolean" }, { type: "null" }, { type: "string", format: "binary" }, {}];
  assert.deepEqual(cases.map((s) => g.schemaToType(s)), ["string", "number", "number", "boolean", "null", "Blob", "unknown"]);
  assert.equal(g.schemaToType({ $ref: "#/components/schemas/pet~1base", type: "string" }), "PetBase");
  assert.equal(g.schemaToType({ enum: ["a\"b", 1, true, null, 1], type: "string" }), '"a\\"b" | 1 | true | null');
  assert.equal(g.schemaToType({ enum: [] }), "never");
});

test("schemaToType arrays and objects", () => {
  assert.deepEqual([
    g.schemaToType({ type: "array" }),
    g.schemaToType({ type: "array", items: { type: "array", items: S } }),
    g.schemaToType({ type: "array", items: { type: "string", nullable: true } }),
    g.schemaToType({ type: "array", items: { allOf: [ref("A"), ref("B")] } }),
    g.schemaToType({ type: "array", items: { oneOf: [S, S] } }),
  ], ["unknown[]", "string[][]", "(string | null)[]", "(A & B)[]", "string[]"]);
  assert.equal(g.schemaToType({ properties: { id: { type: "integer", description: "x" }, "x-tag": { enum: ["a", "b"] } }, required: ["id"], additionalProperties: S }),
    '{ id: number; "x-tag"?: "a" | "b" }');
  assert.deepEqual([
    g.schemaToType({ type: "object" }),
    g.schemaToType({ type: "object", properties: {}, additionalProperties: true }),
    g.schemaToType({ additionalProperties: false }),
    g.schemaToType({ additionalProperties: { anyOf: [S, N] } }),
  ], ["Record<string, unknown>", "Record<string, unknown>", "Record<string, never>", "Record<string, string | number>"]);
});

test("schemaToType unions, intersections, nullable", () => {
  assert.equal(g.schemaToType({ oneOf: [{ anyOf: [S, N] }, S, { type: "boolean" }] }), "string | number | boolean");
  assert.equal(g.schemaToType({ oneOf: [S], anyOf: [N] }), "string");
  assert.equal(g.schemaToType({ allOf: [ref("P"), { oneOf: [S, N] }, { allOf: [ref("P"), ref("Q")] }] }), "P & (string | number) & Q");
  assert.equal(g.schemaToType({ oneOf: [{ allOf: [ref("A"), ref("B")] }, S], nullable: true }), "A & B | string | null");
  assert.deepEqual([
    g.schemaToType({ enum: ["a", null], nullable: true }),
    g.schemaToType({ nullable: true }),
    g.schemaToType({ $ref: "#/x/Y", nullable: true }),
  ], ['"a" | null', "unknown", "Y | null"]);
});

test("emitDeclaration", () => {
  const pet: g.Schema = {
    type: "object",
    description: "A pet.",
    properties: { id: { type: "integer" }, "nick-name": { type: "string", description: "  Short\n\n name */ " } },
    required: ["id"],
  };
  assert.equal(g.emitDeclaration("pet", pet), [
    "/** A pet. */",
    "export interface Pet {",
    "  id: number;",
    "  /** Short name *\\/ */",
    '  "nick-name"?: string;',
    "}",
  ].join("\n"));
  assert.equal(g.emitDeclaration("pet-id", { type: "string", description: " \n " }), "export type PetId = string;");
  assert.equal(g.emitDeclaration("empty", { type: "object", description: "E" }), "/** E */\nexport type Empty = Record<string, unknown>;");
  assert.equal(g.emitDeclaration("m", { properties: { a: S }, nullable: true }), "export type M = { a?: string } | null;");
  assert.equal(g.emitDeclaration("u", { properties: { a: S }, allOf: [ref("B")] }), "export type U = B;");
});

test("operationName and uniqueNames", () => {
  assert.equal(g.operationName("GET", "/users/{userId}/posts"), "getUsersByUserIdPosts");
  assert.deepEqual([g.operationName("post", "/users", "Create_User"), g.operationName("PUT", "/a-b/", "--"), g.operationName("DELETE", "/")],
    ["createUser", "putAB", "delete_"]);
  assert.deepEqual(g.uniqueNames(["get", "get", "x", "get"]), ["get", "get2", "x", "get3"]);
  assert.deepEqual(g.uniqueNames(["a", "a", "a2"]), ["a", "a3", "a2"]);
});

test("buildPathExpression", () => {
  assert.equal(g.buildPathExpression("/users/{id}/x/{id}", ["id", "unused"]),
    "`/users/${encodeURIComponent(String(params.id))}/x/${encodeURIComponent(String(params.id))}`");
  assert.equal(g.buildPathExpression("/f/{file-name}.json", ["file-name"]), '`/f/${encodeURIComponent(String(params["file-name"]))}.json`');
  assert.equal(g.buildPathExpression("/a`b\\c", []), "`/a\\`b\\\\c`");
  assert.throws(() => g.buildPathExpression("/u/{uid}", ["id"]), (e: unknown) => e instanceof Error && e.message.includes("uid"));
  for (const bad of ["/{}", "/{id", "/id}", "/{{id}}"]) assert.throws(() => g.buildPathExpression(bad, ["id", ""]), Error);
});

test("mergeParameters", () => {
  assert.deepEqual(g.mergeParameters(
    [{ name: "c", in: "cookie" }, { name: "v", in: "query", required: true }, { name: "id", in: "path", required: false, schema: S }],
    [{ name: "h", in: "header", required: true }, { name: "id", in: "query" }, { name: "v", in: "query", schema: { type: "integer" } }],
  ), [
    { name: "id", in: "path", required: true, type: "string" },
    { name: "v", in: "query", required: false, type: "number" },
    { name: "id", in: "query", required: false, type: "unknown" },
    { name: "h", in: "header", required: true, type: "unknown" },
    { name: "c", in: "cookie", required: false, type: "unknown" },
  ]);
});

test("orderSchemas", () => {
  assert.deepEqual(g.orderSchemas({ A: { type: "array", items: ref("B") }, B: S }), ["B", "A"]);
  assert.deepEqual(g.orderSchemas({ A: ref("B"), B: ref("A"), C: S }), ["B", "A", "C"]);
  assert.deepEqual(g.orderSchemas({
    A: { properties: { p: { oneOf: [ref("F")] }, q: { anyOf: [ref("E")] } }, additionalProperties: { allOf: [ref("D~1x")] } },
    "D/x": S, E: ref("E"), F: { items: ref("Missing") }, b: S, Z: { $ref: "#/components/responses/b" },
  }), ["D/x", "E", "F", "A", "Z", "b"]);
});
