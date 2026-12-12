// SPDX-License-Identifier: Apache-2.0
// A function's and a class's name in the graph (#1825, graph format 6): the name `f.name` reads is
// structure, lifted where ECMAScript gives it, part of identity, kept by every form a graph is stored
// or written in, and written back by the TypeScript lowering so that it is the same name.
import { ts } from "ts-morph";
import { describe, expect, it } from "vitest";
import { runnable } from "./__fixtures__/runnable.js";
import { graphIdentity } from "./canonical.js";
import { decodeGraph, encodeGraph } from "./compact.js";
import { EmitError, emitTypeScript } from "./emit-ts.js";
import { liftAtom } from "./lift.js";
import { parseLineForm, printLineForm } from "./line-form.js";
import type { DucGraph } from "./types.js";

/** The names of a graph's closures and classes, `""` for none, in node order, closures within. */
function names(g: DucGraph): string[] {
  return g.nodes.flatMap((n) => [
    ...(n.closure !== undefined || n.label?.startsWith("class:") === true ? [n.name ?? ""] : []),
    ...(n.closure !== undefined ? names(n.closure) : []),
  ]);
}

const nameOf = (source: string): string[] => names(liftAtom(source)).filter((n) => n !== "");

/** What `f()` returns, run from emitted code (untyped, so valid JavaScript once the export is dropped). */
function run(code: string): unknown {
  return (new Function(`${runnable(code)}; return f;`)() as () => unknown)();
}

function runSource(source: string): unknown {
  const js = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;
  return run(js);
}

describe("the lifter gives a function the name ECMAScript gives it (#1825)", () => {
  it.each([
    [
      "a declaration's own",
      "export function f() { function inner() { return 1; } return inner; }",
      ["inner"],
    ],
    [
      "the const an arrow initializes",
      "export function f() { const g = () => 1; return g; }",
      ["g"],
    ],
    [
      "a named function expression's own, not the binding's",
      "export function f() { const g = function h() { return 1; }; return g; }",
      ["h"],
    ],
    [
      "the identifier it is assigned to",
      "export function f() { let x; x = () => 1; return x; }",
      ["x"],
    ],
    [
      "the parameter it is the default of",
      "export function f(cb = () => 1) { return cb; }",
      ["cb"],
    ],
    [
      "through TypeScript's `as`",
      "export function f() { const g = (() => 1) as () => number; return g; }",
      ["g"],
    ],
    [
      "a property's key: identifier, string, number",
      'export function f() { return { p: () => 1, "q r": function () { return 2; }, 0x10: () => 3 }; }',
      ["p", "16", "q r"],
    ],
    [
      "a class's own, and a class expression's binding",
      "export function f() { class C {} const D = class {}; return [C, D]; }",
      ["C", "D"],
    ],
    [
      "a field's key, private too",
      "export function f() { class E { h = () => 1; #p = () => 2; } return E; }",
      ["E", "#p", "h"],
    ],
  ])("%s", (_, source, expected) => {
    expect(nameOf(source).sort()).toEqual([...expected].sort());
  });

  it("none for an argument, and none on a method's node: its key names it", () => {
    expect(
      nameOf("export function f(a: (x: () => number) => number) { return a(() => 1); }"),
    ).toEqual([]);
    expect(nameOf("export function f() { return { m() { return 1; } }; }")).toEqual([]);
  });

  it("an object entry's computed key names its function when the code runs: the node says so", () => {
    const g = liftAtom("export function f(k: string) { return { [k]: () => 1 }; }");
    const closure = g.nodes.find((n) => n.closure !== undefined);
    expect(closure?.namedByKey).toBe(1);
    expect(closure?.name).toBeUndefined();
    // A class field's computed key is not: that function is not lifted, an opaque closure.
    const field = liftAtom("export function f(k: string) { class A { [k] = () => 1; } return A; }");
    const labels = (h: DucGraph): string[] =>
      h.nodes.flatMap((n) => [
        n.label ?? "",
        ...(n.closure !== undefined ? labels(n.closure) : []),
      ]);
    expect(labels(field).some((l) => l.startsWith("Closure#"))).toBe(true);
  });

  it("`({ k: <function> })[k]` is the function, named by the key", () => {
    const keyed = liftAtom(
      'export function f() { const g = ({ "q r": () => 1 })["q r"]; return g; }',
    );
    expect(names(keyed)).toEqual(["q r"]);
    // Only that: another key read, or a second property, is the object it is.
    expect(names(liftAtom('export function f() { return ({ "q": () => 1 })["r"]; }'))).toEqual([
      "q",
    ]);
    expect(
      liftAtom("export function f() { return ({ q: () => 1, r: 2 }).q; }").nodes.some((n) =>
        n.label?.startsWith("object:"),
      ),
    ).toBe(true);
  });
});

describe("the name is structure (#1825)", () => {
  const g = liftAtom("export function f() { const compare = () => 1; return compare; }");
  const h = liftAtom("export function f() { const other = () => 1; return other; }");

  it("two functions that differ only in their name are two graphs", () => {
    expect(graphIdentity(g)).not.toBe(graphIdentity(h));
  });

  it("the compact encoding and the line form keep it", () => {
    expect(names(decodeGraph(encodeGraph(g)))).toEqual(["compare"]);
    expect(graphIdentity(decodeGraph(encodeGraph(g)))).toBe(graphIdentity(g));
    const text = printLineForm(g);
    expect(text).toContain('named "compare"');
    expect(graphIdentity(parseLineForm(text))).toBe(graphIdentity(g));
    const keyed = liftAtom("export function f(k: string) { return { [k]: () => 1 }; }");
    expect(printLineForm(keyed)).toContain("named [key]");
    expect(graphIdentity(parseLineForm(printLineForm(keyed)))).toBe(graphIdentity(keyed));
    expect(graphIdentity(decodeGraph(encodeGraph(keyed)))).toBe(graphIdentity(keyed));
    const spaced = liftAtom('export function f() { return { "q r": () => 1 }; }');
    expect(graphIdentity(parseLineForm(printLineForm(spaced)))).toBe(graphIdentity(spaced));
  });

  it("a graph with no name encodes as before: no 11th element", () => {
    const anonymous = liftAtom(
      "export function f(a: (x: () => number) => number) { return a(() => 1); }",
    );
    expect(encodeGraph(anonymous).n.every((node) => node.length === 10)).toBe(true);
  });
});

describe("the TypeScript lowering writes each name back (#1825)", () => {
  it.each([
    ["a const's", "export function f() { const g = () => 1; return g.name; }"],
    [
      "an argument's, none",
      "export function f() { const id = (x: () => number) => x; return id(() => 1).name; }",
    ],
    [
      "a declaration's",
      "export function f() { function inner() { return 1; } return inner.name; }",
    ],
    [
      "keys no binding can be",
      'export function f() { const o = { "q r": () => 1, 3: () => 2, default: () => 3 }; return [o["q r"].name, o[3].name, o.default.name]; }',
    ],
    [
      "two functions of one name",
      "export function f() { const a = { p: () => 1 }; const b = { p: () => 2 }; return [a.p.name, b.p.name]; }",
    ],
    [
      "a recursive arrow",
      "export function f() { const fact = (n: number): number => (n <= 1 ? 1 : n * fact(n - 1)); return [fact.name, fact(5)]; }",
    ],
    [
      "a recursive declaration",
      "export function f() { function fib(n: number): number { return n < 2 ? n : fib(n - 1) + fib(n - 2); } return [fib.name, fib(10)]; }",
    ],
    [
      "classes",
      'export function f() { class C {} const D = class {}; const o = { "x y": class {} }; return [C.name, D.name, o["x y"].name]; }',
    ],
    ["a field's", "export function f() { class E { h = () => 1; } return new E().h.name; }"],
    [
      "a computed key's",
      'export function f() { const k = "dyn"; const o = { [k]: () => 1, [Symbol.iterator]: function () { return 2; } }; return [o[k].name, o[Symbol.iterator].name]; }',
    ],
  ])("%s", (_, source) => {
    const g = liftAtom(source);
    const code = emitTypeScript(g);
    expect(graphIdentity(liftAtom(code)), code).toBe(graphIdentity(g));
    expect(run(code), code).toEqual(runSource(source));
  });

  it("a module statement's recursive arrow is made under its declared name (zod's getDiscriminator)", () => {
    const src =
      "const depth = (t) => { if (t === undefined) return 0; return 1 + depth(t.x); };\nconst k = depth({ x: { x: undefined } });";
    const g = liftAtom(src);
    const code = emitTypeScript(g);
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
    const run = new Function(
      `${code.replace(/^export \{[^}]*\};$/gm, "")}; return [k, depth.name];`,
    );
    expect(run()).toEqual([2, "depth"]);
  });

  it("refuses a recursive function whose name is one the emitter writes for a value", () => {
    // It reads itself as `$v1`, and `$v1` is a value's name in the emitted code: refused, not renamed.
    const g = liftAtom(
      "export function f() { function $v1(n: number): number { return n < 1 ? 0 : $v1(n - 1); } return $v1; }",
    );
    expect(names(g)).toEqual(["$v1"]);
    expect(() => emitTypeScript(g)).toThrow(EmitError);
    expect(() => emitTypeScript(g)).toThrow(/reads itself/);
  });
});

describe("the Go, Rust and Python lowerings carry the name to raising (#1825)", () => {
  it("a note after a named closure, read back by the raise writer", async () => {
    const { emitGo } = await import("./emit-go.js");
    const { emitRust } = await import("./emit-rust.js");
    const { emitPython } = await import("./emit-py.js");
    const g = liftAtom(
      "export function f(n: number) { const step = (x: number) => x + n; return step(1); }",
    );
    for (const code of [emitGo(g), emitRust(g), emitPython(g)])
      expect(code).toContain('yakcc:name=\\"step\\"');
  });

  it("a function its object entry's computed key names has no form there: refused", async () => {
    const { emitGo, GoEmitError } = await import("./emit-go.js");
    const g = liftAtom("export function f(k: string) { return { [k]: () => 1 }; }");
    expect(() => emitGo(g)).toThrow(GoEmitError);
  });
});
