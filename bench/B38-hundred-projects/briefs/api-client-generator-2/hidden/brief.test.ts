import { test } from "node:test";
import assert from "node:assert/strict";
import {
  serializeQuery, selectMediaType, classifyResponses, mergeAllOf,
  discriminatedUnion, orderSchemas, formatDocComment,
} from "../src/index.ts";

test("serializeQuery form style and encoding", () => {
  assert.equal(serializeQuery([{ name: "q", value: "a b!" }, { name: "id", value: [1, 2] }]), "q=a%20b%21&id=1&id=2");
  assert.equal(serializeQuery([
    { name: "a", value: ["x,y", "*"], explode: false },
    { name: "o", value: { k: 1, z: null, m: 2 }, explode: false },
    { name: "p", value: { r: "é" } },
  ]), "a=x%2Cy,%2A&o=k,1,m,2&r=%C3%A9");
  assert.equal(serializeQuery([
    { name: "a", value: null }, { name: "b", value: [] }, { name: "c", value: { x: undefined } },
    { name: "d", value: "" }, { name: "e", value: undefined, style: "deepObject" },
  ]), "d=");
});

test("serializeQuery other styles", () => {
  assert.equal(serializeQuery([
    { name: "f", value: { a: "x", b: true }, style: "deepObject", explode: false },
    { name: "t", value: ["x", "y"], style: "pipeDelimited" },
  ]), "f[a]=x&f[b]=true&t=x|y");
  assert.equal(serializeQuery([
    { name: "s", value: ["x", "y"], style: "spaceDelimited" },
    { name: "e", value: [1, 2], style: "pipeDelimited", explode: true },
    { name: "n", value: 3, style: "spaceDelimited" },
  ]), "s=x%20y&e=1&e=2&n=3");
  assert.throws(() => serializeQuery([{ name: "a", value: { b: 1 }, style: "pipeDelimited" }]), TypeError);
  assert.throws(() => serializeQuery([{ name: "a", value: [1], style: "deepObject" }]), TypeError);
});

test("selectMediaType", () => {
  assert.deepEqual(selectMediaType(["text/plain", "application/problem+json", "Application/JSON; charset=utf-8"]),
    { mediaType: "Application/JSON; charset=utf-8", kind: "json" });
  assert.deepEqual(selectMediaType(["image/png", "multipart/form-data"]),
    { mediaType: "multipart/form-data", kind: "multipart" });
  assert.deepEqual(selectMediaType(["multipart/mixed", "application/x-www-form-urlencoded"]),
    { mediaType: "application/x-www-form-urlencoded", kind: "form" });
  assert.deepEqual(selectMediaType(["application/pdf", "text/csv", "text/plain"]), { mediaType: "text/csv", kind: "text" });
  assert.deepEqual(selectMediaType(["image/png", "image/gif"]), { mediaType: "image/png", kind: "binary" });
  assert.equal(selectMediaType([]), null);
});

test("classifyResponses", () => {
  assert.deepEqual(classifyResponses({ "200": "User", "204": null, "404": "Problem", default: "Problem" }),
    { success: "User | void", error: "Problem" });
  assert.deepEqual(classifyResponses({ default: "Pet" }), { success: "Pet", error: "never" });
  assert.deepEqual(classifyResponses({ default: "D", "4xx": "R", "500": "B", "302": "A", "2XX": "Ok" }),
    { success: "Ok", error: "A | B | R | D" });
  assert.deepEqual(classifyResponses({ "404": "E", default: "F" }), { success: "F", error: "E" });
  assert.deepEqual(classifyResponses({}), { success: "void", error: "never" });
  assert.throws(() => classifyResponses({ "600": "X" }), Error);
});

test("mergeAllOf", () => {
  assert.deepStrictEqual(mergeAllOf([
    { properties: { id: { type: "string" } }, required: ["id"], additionalProperties: true },
    { properties: { age: { type: "number" } }, additionalProperties: false, required: ["ghost", "id"] },
  ]), {
    properties: { id: { type: "string" }, age: { type: "number" } },
    required: ["id", "ghost"],
    additionalProperties: false,
  });
  assert.deepStrictEqual(mergeAllOf([
    { allOf: [{ properties: { a: { type: "string", nullable: true } } }], required: ["a"] },
    { properties: { a: { type: "string" }, b: { type: "string", nullable: true } } },
  ]), { properties: { a: { type: "string" }, b: { type: "string", nullable: true } }, required: ["a"] });
  const nested = mergeAllOf([{
    allOf: [{ allOf: [{ properties: { x: { type: "string" } } }], properties: { y: { type: "string" } } }],
    properties: { z: { type: "string" } },
  }]);
  assert.deepEqual(Object.keys(nested.properties!), ["x", "y", "z"]);
  assert.deepStrictEqual(mergeAllOf([]), { properties: {}, required: [] });
  assert.throws(() => mergeAllOf([
    { properties: { size: { type: "string" } } },
    { properties: { size: { type: "number" } } },
  ]), /size/);
});

test("discriminatedUnion", () => {
  assert.equal(discriminatedUnion({
    propertyName: "kind",
    variants: ["#/components/schemas/Cat", "Dog"],
    mapping: { dog: "Dog", puppy: "#/components/schemas/Dog" },
  }), '(Cat & { kind: "Cat" }) | (Dog & { kind: "dog" | "puppy" })');
  assert.equal(discriminatedUnion({ propertyName: "pet-type", variants: ["Fish"] }), '(Fish & { "pet-type": "Fish" })');
  assert.equal(discriminatedUnion({ propertyName: "t", variants: [] }), "never");
  assert.throws(() => discriminatedUnion({ propertyName: "t", variants: ["A"], mapping: { b: "B" } }), Error);
  assert.throws(() => discriminatedUnion({ propertyName: "t", variants: ["A", "#/components/schemas/A"] }), Error);
  assert.throws(() => discriminatedUnion({ propertyName: "t", variants: ["A", "B"], mapping: { A: "B" } }), Error);
});

test("orderSchemas", () => {
  assert.deepEqual(orderSchemas({ User: ["Address"], Address: [], Admin: ["User", "User"] }),
    { order: ["Address", "User", "Admin"], recursive: [] });
  assert.deepEqual(orderSchemas({ A: ["C"], C: ["B"], B: ["C"], D: ["D"] }),
    { order: ["B", "C", "A", "D"], recursive: ["B", "C", "D"] });
  assert.deepEqual(orderSchemas({ a: [], Z: [], b: ["a"] }), { order: ["Z", "a", "b"], recursive: [] });
  assert.throws(() => orderSchemas({ A: ["Missing"] }), /Missing/);
});

test("formatDocComment", () => {
  assert.equal(formatDocComment({ summary: "Get a user." }, 2), "  /** Get a user. */");
  assert.equal(formatDocComment({
    summary: "List", description: "All of them.",
    params: [{ name: "limit", description: "Max\n items" }], deprecated: true,
  }, 0), "/**\n * List\n *\n * All of them.\n *\n * @param limit Max items\n * @deprecated\n */");
  assert.equal(formatDocComment({ summary: "Same", description: "\nSame  \n\n" }, 0), "/** Same */");
  assert.equal(formatDocComment({ description: "\r\none  \r\n\r\n  two */\r" }, 1),
    " /**\n  * one\n  *\n  *   two *\\/\n  */");
  assert.equal(formatDocComment({ summary: "  ", params: [{ name: "a" }, { name: "b", description: " \n " }] }, 4), "");
});
