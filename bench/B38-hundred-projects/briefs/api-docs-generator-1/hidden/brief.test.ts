import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDocComment, extractExports, formatType, formatSignature, assignAnchors, resolveLinks, groupSymbols } from "../src/index.ts";

const n = (name: string, args?: any[]) => ({ kind: "name" as const, name, ...(args ? { args } : {}) });
const union = (...types: any[]) => ({ kind: "union" as const, types });
const inter = (...types: any[]) => ({ kind: "intersection" as const, types });
const arr = (element: any) => ({ kind: "array" as const, element });
const obj = (...properties: any[]) => ({ kind: "object" as const, properties });
const fnT = { kind: "function" as const, params: [{ name: "a", type: n("A") }, { name: "b", type: n("B"), optional: true }], returns: union(n("R"), n("S")) };

test("parseDocComment: summary, description, params, returns", () => {
  assert.deepEqual(parseDocComment("/**\n * Adds two\n * numbers.\n *\n * Works:\n *\n *   indented\n * @param a - first\n * @param\n * @param b second\n *   value\n * @param c\n * @return old\n * @since 1.0\n *  ignored\n * @returns the sum\n */"), {
    summary: "Adds two numbers.", description: "Works:\n\n  indented",
    params: [{ name: "a", description: "first" }, { name: "b", description: "second value" }, { name: "c", description: "" }],
    returns: "the sum", deprecated: null, examples: [],
  });
});

test("parseDocComment: deprecated and examples", () => {
  assert.deepEqual(parseDocComment("/** @deprecated */"), { summary: "", description: "", params: [], returns: null, deprecated: "", examples: [] });
  const r = parseDocComment("/**\n * @example\n * ```ts\n * @dec\n *   go();\n * ```\n *\n * @example run()\n * @example\n * @deprecated use\n *   other\n */");
  assert.deepEqual(r.examples, ["```ts\n@dec\n  go();\n```", "run()"]);
  assert.equal(r.deprecated, "use other");
});

test("parseDocComment: rejects other comments", () => {
  assert.throws(() => parseDocComment("/* no */"), TypeError);
  assert.throws(() => parseDocComment("// no"), TypeError);
});

test("extractExports: kinds and ignored lines", () => {
  const src = [
    "export default abstract class Base {}", "export * from './x';", "export { a, b };", "export type { T } from './t';",
    "export declare const enum Color {}", "export function* gen() {}", "export interface I {}", "export type T = string;",
    "export enum E {}", "export let a = 1, b = 2;", "export var v;", "  export const inner = 1;", "const local = 1;",
    "export default function () {}", "/*", "export const hidden = 1;", "*/",
  ].join("\n");
  assert.deepEqual(extractExports(src).map((d) => [d.name, d.kind, d.line]), [
    ["Base", "class", 1], ["Color", "enum", 5], ["gen", "function", 6], ["I", "interface", 7], ["T", "type", 8],
    ["E", "enum", 9], ["a", "variable", 10], ["v", "variable", 11],
  ]);
});

test("extractExports: comment attachment", () => {
  const src = "  /**\n   * Doc.\n   */  \nexport const a = 1;\n/** gap */\n\nexport const b = 1;\n/* plain */\nexport const c = 1;";
  assert.deepEqual(extractExports(src).map((d) => d.comment), ["/**\n   * Doc.\n   */", null, null]);
});

test("extractExports: overloads", () => {
  const src = "export function f(a: string): void;\n/** Second. */\nexport function f(a: number): void;\n/** Third. */\nexport function f(a: any) {}";
  assert.deepEqual(extractExports(src), [{ name: "f", kind: "function", line: 1, comment: "/** Second. */" }]);
});

test("formatType: names, arrays, functions", () => {
  assert.equal(formatType(n("Map", [n("string"), n("T")])), "Map<string, T>");
  assert.equal(formatType(n("X", [])), "X");
  assert.equal(formatType(fnT), "(a: A, b?: B) => R | S");
  assert.equal(formatType(arr(union(n("a"), n("b")))), "(a | b)[]");
  assert.equal(formatType(arr(inter(n("a"), n("b")))), "(a & b)[]");
  assert.equal(formatType(arr(union(n("a")))), "a[]");
});

test("formatType: unions and intersections", () => {
  assert.equal(formatType(union(n("a"), fnT, n("a"))), "a | ((a: A, b?: B) => R | S)");
  assert.equal(formatType(inter(union(n("a"), n("b")), n("c"))), "(a | b) & c");
  assert.equal(formatType(union(inter(n("a"), n("b")), n("c"))), "a & b | c");
  assert.equal(formatType(union()), "never");
  assert.equal(formatType(inter()), "unknown");
});

test("formatType: objects", () => {
  assert.equal(formatType(obj()), "{}");
  assert.equal(formatType(obj({ name: "a", type: n("A"), readonly: true, optional: true }, { name: "x-y", type: n("B") })), '{ readonly a?: A; "x-y": B }');
});

test("formatSignature", () => {
  const fn = {
    name: "f", typeParams: [{ name: "T", constraint: n("object"), default: n("Base") }, { name: "U" }],
    params: [{ name: "a", type: n("T"), optional: true }, { name: "b", type: n("U"), optional: true, defaultValue: "x" }], returns: n("void"),
  };
  const one = "function f<T extends object = Base, U>(a?: T, b: U = x): void";
  assert.equal(formatSignature(fn, one.length), one);
  assert.equal(formatSignature(fn, one.length - 1), "function f<T extends object = Base, U>(\n  a?: T,\n  b: U = x,\n): void");
  assert.equal(formatSignature({ name: "join", params: [{ name: "parts", type: arr(n("string")), rest: true }], returns: n("string") }, 10), "function join(\n  ...parts: string[]\n): string");
  assert.equal(formatSignature({ name: "x".repeat(90), params: [], returns: n("void") }), `function ${"x".repeat(90)}(): void`);
  const long = { name: "g", params: [{ name: "p".repeat(61), type: n("T") }], returns: n("void") };
  assert.equal(formatSignature(long), `function g(\n  ${"p".repeat(61)}: T,\n): void`);
});

test("assignAnchors", () => {
  assert.deepEqual(assignAnchors(["a", "A", "a-1", "$"]), ["a", "a-1", "a-1-1", "symbol"]);
  assert.deepEqual(assignAnchors(["__My  Type__", "x", "x", "x"]), ["my-type", "x", "x-1", "x-2"]);
});

test("resolveLinks", () => {
  assert.deepEqual(resolveLinks("{@link User} {@link User|the user} {@link User a user} {@link User| }", { User: "user-1" }),
    { text: "[User](#user-1) [the user](#user-1) [a user](#user-1) [User](#user-1)", unresolved: [] });
  assert.deepEqual(resolveLinks("{@link B} {@link toString|ts} {@link B | bee}", {}), { text: "B ts bee", unresolved: ["B", "toString"] });
  assert.deepEqual(resolveLinks("`{@link A}` {@link http://x.dev} ` {@link C}", {}),
    { text: "`{@link A}` [http://x.dev](http://x.dev) ` C", unresolved: ["C"] });
});

test("groupSymbols", () => {
  const input = [
    { name: "v", kind: "variable" as const }, { name: "run", kind: "function" as const }, { name: "E", kind: "enum" as const },
    { name: "a", kind: "type" as const, deprecated: true }, { name: "b", kind: "type" as const }, { name: "B", kind: "type" as const },
    { name: "_z", kind: "type" as const }, { name: "I", kind: "interface" as const }, { name: "App", kind: "class" as const },
  ];
  const copy = structuredClone(input);
  assert.deepEqual(groupSymbols(input), [
    { title: "Classes", names: ["App"] }, { title: "Interfaces", names: ["I"] }, { title: "Types", names: ["_z", "B", "b", "a"] },
    { title: "Enums", names: ["E"] }, { title: "Functions", names: ["run"] }, { title: "Variables", names: ["v"] },
  ]);
  assert.deepEqual(input, copy);
  assert.deepEqual(groupSymbols([]), []);
});
