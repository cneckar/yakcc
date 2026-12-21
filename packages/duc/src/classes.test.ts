// SPDX-License-Identifier: Apache-2.0
// Classes (#1276): a class is one operation over its members' closures, and a member reads its own
// class as `class-self`. A field, a write through `super`, or a member that is not a closure keeps it opaque.
import { describe, expect, it } from "vitest";
import { graphIdentity } from "./canonical.js";
import { GoEmitError, emitGo } from "./emit-go.js";
import { PyEmitError, emitPython } from "./emit-py.js";
import { emitTypeScript } from "./emit-ts.js";
import { liftAtom } from "./lift.js";
import { parseLineForm, printLineForm } from "./line-form.js";
import type { DucGraph } from "./types.js";

const opaque = (src: string): boolean =>
  liftAtom(src).nodes.some((n) => (n.label ?? "").startsWith("Class#"));

const run = (code: string): ((...a: unknown[]) => unknown) =>
  new Function(`${code.replace("export ", "")}; return f;`)() as (...a: unknown[]) => unknown;

describe("classes (#1276)", () => {
  const counter =
    "export function f(n: number) { class Counter { constructor(start: number) { this.n = start; } step() { this.n = this.n + 1; return this; } get value() { return this.n; } static of(k: number) { return new Counter(k); } } return Counter.of(n).step().step().value; }";

  it("a class with a constructor, methods, an accessor and a static method lifts, and computes the same", () => {
    expect(opaque(counter)).toBe(false);
    const g = liftAtom(counter);
    const code = emitTypeScript(g);
    expect(run(code)(4)).toBe(6);
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
    expect(graphIdentity(parseLineForm(printLineForm(g)))).toBe(graphIdentity(g));
  });

  it("the class's own name inside a member is the class, whatever it is called", () => {
    const renamed = counter.replace(/Counter/g, "Tally");
    // The class's name is in the graph (format 6, #1825), so the two differ, and only there:
    // without it they are one graph, the member's read of the class being `class-self`.
    const nameless = (g: DucGraph): DucGraph => ({
      ...g,
      nodes: g.nodes.map((n) => ({
        ...n,
        name: undefined,
        ...(n.closure ? { closure: nameless(n.closure) } : {}),
      })),
    });
    const [a, b] = [liftAtom(renamed), liftAtom(counter)];
    expect(graphIdentity(a)).not.toBe(graphIdentity(b));
    expect(graphIdentity(nameless(a))).toBe(graphIdentity(nameless(b)));
  });

  it("a class expression lifts as a class declaration does", () => {
    const src =
      "export function f(x: number) { const Box = class { constructor(v: number) { this.v = v; } get() { return this.v * 2; } }; return new Box(x).get(); }";
    expect(opaque(src)).toBe(false);
    const g = liftAtom(src);
    const code = emitTypeScript(g);
    expect(run(code)(5)).toBe(10);
    expect(graphIdentity(liftAtom(code))).toBe(graphIdentity(g));
  });

  it("a class that extends another: the parent is an input, and super(..) makes the receiver", () => {
    const src =
      "export function f(m: string, k: number) { class E extends Error { constructor(x: string, ...rest: any[]) { if (k > 1) x = x + '!'; super(x); const g = () => this.message; this.code = k + rest.length; this.g = g; } } const e = new E(m, 1, 2); return [e.message, e.code, e.g(), e instanceof Error]; }";
    const g = liftAtom(src);
    expect(opaque(src)).toBe(false);
    const code = emitTypeScript(g);
    expect(code).toContain("extends");
    expect(graphIdentity(liftAtom(code)), code).toBe(graphIdentity(g));
    expect(run(code)("boom", 2)).toEqual(["boom!", 4, "boom!", true]);
    // Which parent it extends is structure.
    expect(graphIdentity(liftAtom(src.replace("extends Error", "extends TypeError")))).not.toBe(
      graphIdentity(g),
    );
  });

  it("super.x in a derived class's member is structure: the parent's member, with the receiver (#1294)", () => {
    expect(
      opaque(
        "export function f(m: string) { class E extends Error { describe() { const up = () => super.toString(); return up() + super.message; } } return new E(m); }",
      ),
    ).toBe(false);
  });

  it("super.x in a base class's member is Object.prototype's, or Function.prototype's in a static one (#1611)", () => {
    // A base class's member has the class as its home object as a derived one's does, so `super` is
    // the prototype above it: lifted since #1611, and exact, since the member stays in its class.
    const src =
      "export function f(m: string) { class E { constructor(v: string) { this.v = v; } describe() { return [super.toString(), super.hasOwnProperty.call(this, 'v'), super.constructor === Object]; } static k() { return [super.name, super.constructor === Function]; } } return [new E(m).describe(), E.k()]; }";
    expect(opaque(src)).toBe(false);
    const g = liftAtom(src);
    const code = emitTypeScript(g);
    expect(code).toContain("super.");
    expect(run(code)("m")).toEqual([
      ["[object Object]", true, true],
      ["", true],
    ]);
    expect(run(code)("m")).toEqual(run(src.replace(": string", "").replace(": string", ""))("m"));
    expect(graphIdentity(liftAtom(code)), code).toBe(graphIdentity(g));
  });

  it("super.x in a try's block or its catch lifts: the block's arrow sees the method's super (#2128)", async () => {
    // less-loader's `WebpackFileManager.loadFile`: `await super.loadFile(…)` in a try, and
    // `return super.loadFile(…)` in its catch. The try lowers to closures (lowerTry); each is an
    // arrow written inside the method, so its `super` is the method's.
    const src =
      "export function f(k: number) { class B { m(x: number) { return x + 1; } async load(x: number) { if (x < 0) throw new Error('neg'); return x * 2; } } class W extends B { m(x: number) { try { if (x > 5) throw new Error('big'); return 0; } catch (e) { return super.m(x); } } async load(x: number) { let r; try { r = await super.load(x); } catch (e) { r = -1; } return r; } } const w = new W(); return Promise.all([w.m(k), w.load(k), w.load(-k)]); }";
    const g = liftAtom(src);
    expect(JSON.stringify(g)).not.toContain("Closure#");
    const code = emitTypeScript(g);
    expect(code).toContain("super.m(");
    const { __yakccTry, __yakccTryAsync } = await import("./runtime.js");
    const body = code.replace(/^import .*$/m, "").replace("export ", "");
    const emitted = new Function("__yakccTry", "__yakccTryAsync", `${body}; return f;`)(
      __yakccTry,
      __yakccTryAsync,
    ) as (k: number) => Promise<unknown>;
    const plain = run(src.replace(/: number/g, "")) as (k: number) => Promise<unknown>;
    for (const k of [3, 9]) expect(await emitted(k)).toEqual(await plain(k));
    expect(await emitted(9)).toEqual([10, 18, -1]);
  });

  it("super anywhere else stays opaque: a write through it, this before super(..)", () => {
    expect(
      opaque(
        "export function f(m: string) { class A {} class E extends A { set(v: number) { super.x = v; } } return new E(); }",
      ),
    ).toBe(true);
    expect(
      opaque(
        "export function f(m: string) { class E extends Error { constructor(x: string) { this.a = 1; super(x); } } return new E(m); }",
      ),
    ).toBe(true);
  });

  it("Python and Go refuse a class with a reason, not a guess", () => {
    const g = liftAtom(counter);
    // The first construct either lowering has no form for: a member's receiver, or the class.
    expect(() => emitPython(g)).toThrow(PyEmitError);
    expect(() => emitGo(g)).toThrow(GoEmitError);
  });
});

describe("object literal methods and accessors (#1276)", () => {
  const src =
    "export function f(k: number, key: string) { const o = { a: k, get double() { return this.a * 2; }, set double(v: number) { this.a = v / 2; }, add(x: number) { this.a = this.a + x; return this; }, [key]: 1 }; o.add(3).double = 20; return [o.a, o.double, o[key]]; }";

  it("a method or accessor is a closure, not an opaque summary", () => {
    const g = liftAtom(src);
    expect(g.nodes.some((n) => (n.label ?? "").startsWith("Closure#"))).toBe(false);
    expect(g.nodes.some((n) => (n.label ?? "").includes('{"get":"double"}'))).toBe(true);
  });

  it("round-trips, written in place, and computes the same", () => {
    const g = liftAtom(src);
    const code = emitTypeScript(g);
    expect(code).toContain('get "double"()');
    expect(graphIdentity(liftAtom(code)), code).toBe(graphIdentity(g));
    expect(run(code)(1, "z")).toEqual([10, 20, 1]);
  });

  it("a getter and a method with the same body are different entries", () => {
    expect(
      graphIdentity(liftAtom("export function f() { return { get a() { return 1; } }; }")),
    ).not.toBe(graphIdentity(liftAtom("export function f() { return { a() { return 1; } }; }")));
  });
});
