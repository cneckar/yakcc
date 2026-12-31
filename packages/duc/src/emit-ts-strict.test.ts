// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { graphIdentity } from "./canonical.js";
import { StrictTypeScriptError, strictDiagnostics, strictTypeScript } from "./emit-ts-strict.js";
import { emitTypeScript } from "./emit-ts.js";
import { liftAtom } from "./lift.js";
import { packGraph } from "./store.js";

/** The strict checker's errors on a text, checked as in a Node project. */
const errors = (text: string): string[] => strictDiagnostics(text).map((d) => `TS${d.code}`);

describe("strictTypeScript (#2348)", () => {
  it("types what the checker cannot infer as any, and nothing else", () => {
    const text = [
      "export function f(x, ...rest) {",
      "  let s;",
      "  if (x) { s = 1; } else { s = 'a'; }",
      "  const o = {};",
      "  o.k = rest.length;",
      "  try { x(); } catch (e) { return e.message; }",
      "  let c;",
      "  { c = 1; }",
      "  function read() { return c; }",
      "  const n = 2;",
      "  return [s, o, n, read];",
      "}",
      "export function g() { return this.v; }",
      "export const h = (0, function () { return 1; });",
      "export const i = ((0), function () { return 2; });",
      "export function j(x: unknown): unknown { return x.length; }",
      "",
    ].join("\n");
    expect(errors(text).length).toBeGreaterThan(0);
    const out = strictTypeScript(text);
    expect(errors(out)).toEqual([]);
    expect(out).toContain("function f(x: any, ...rest: any[])");
    // A `let` a hoisted function reads is any where TypeScript cannot follow it (TS7034); one it
    // can follow keeps its inferred type.
    expect(out).toContain("let c: any;");
    expect(out).toContain("let s;");
    expect(out).toContain("const o: any = {};");
    expect(out).toContain("catch (e: any)");
    expect(out).toContain("function g(this: any)");
    expect(out).toContain("(0 as any, function");
    expect(out).toContain("((0 as any), function");
    // A contract's `unknown` ("not known") read as a value is written `any`.
    expect(out).toContain("function j(x: any): unknown");
    // A declaration the checker infers is left as it is.
    expect(out).toContain("const n = 2;");
  });

  it("types a join's variable any when a later value does not fit the type of its first", () => {
    // The lowering's join: the variable starts from one side's value and the other side assigns
    // an object whose member has another type than the first value's (magic-bytes' `merge`).
    const text = [
      "export function merge(c: boolean, m: unknown) {",
      "  const first = { matches: undefined, bytes: {} };",
      "  let v$ = first;",
      "  if (c) {",
      "    v$ = { matches: [m], bytes: {} };",
      "  }",
      "  return v$;",
      "}",
      "",
    ].join("\n");
    expect(errors(text)).toContain("TS2322");
    const out = strictTypeScript(text);
    expect(errors(out)).toEqual([]);
    expect(out).toContain("let v$: any = first;");
    expect(out).toContain("const first = { matches: undefined, bytes: {} };");
  });

  it("types an object's declaration any where a property's value read from it does not fit", () => {
    // email-validator's `findingOfStatus`: a module's `const CODES = {..}`, which R writes flat
    // (no longer a `let CODES: any` cell), widens its values to `string`, where the declared
    // return type wants a union of literals.
    const text = [
      'type Code = "mailbox_invalid" | "mailbox_unknown";',
      "interface Finding { code: Code; status: string }",
      'const CODES = { invalid: "mailbox_invalid", unknown: "mailbox_unknown" };',
      'export function findingOf(status: "invalid" | "unknown"): Finding {',
      "  return { code: CODES[status], status: status };",
      "}",
      "",
    ].join("\n");
    expect(errors(text)).toContain("TS2322");
    const out = strictTypeScript(text);
    expect(errors(out)).toEqual([]);
    expect(out).toContain('const CODES: any = { invalid: "mailbox_invalid"');
  });

  it("types a class field with neither type nor initializer any, as it does a bare let", () => {
    // ts-xxhash's `class Uint32 { value; constructor(v) { this.value = BigInt(v) & mask32; } }`.
    const g = liftAtom(
      "export function f(v) { class U { value; static s; #p; constructor(v) { this.value = BigInt(v) & 255n; this.#p = 1; } get p() { return this.#p; } } const u = new U(v); return [String(u.value), U.s, u.p]; }",
    );
    const text = emitTypeScript(g);
    expect(errors(text)).toContain("TS7008");
    const out = strictTypeScript(text);
    expect(errors(out)).toEqual([]);
    expect(out).toMatch(/^\s+value: any;$/m);
    expect(out).toMatch(/^\s+static s: any;$/m);
  });

  it("types an array pattern any where a name it binds is read as what its union is not", () => {
    // @justrelate/slugify's `transforms.forEach(([charCode, targets]) => targets.match(..))`.
    const text =
      "export function f(xs: (string | number)[][]): number { let n = 0; xs.forEach((x) => { const [c, t] = x; n += c + t.match(/a/g).length; }); return n; }";
    expect(errors(text)).toContain("TS2339");
    const out = strictTypeScript(text);
    expect(errors(out)).toEqual([]);
    expect(out).toContain("const [c, t]: any = x;");
  });

  it("types a parameter's array pattern any where a name it binds is read as what its union is not", () => {
    // The same, once the pattern is written back in the parameter (#2348, `$` parameters).
    const text =
      "export function f(xs: (string | number)[][]): number { let n = 0; xs.forEach(([c, t]) => { n += c + t.match(/a/g).length; }); return n; }";
    expect(errors(text)).toContain("TS2339");
    const out = strictTypeScript(text);
    expect(errors(out)).toEqual([]);
    expect(out).toContain("xs.forEach(([c, t]: any) => {");
  });

  it("types a parameter's object pattern any where a name it binds has no type", () => {
    // @pnpm/deps.graph-sequencer's `internNodes`, its `interned` read as `{ indexOf }` (#1667).
    const text = "export function f({ indexOf }) { return indexOf.get(1); }";
    expect(errors(text)).toContain("TS7031");
    const out = strictTypeScript(text);
    expect(errors(out)).toEqual([]);
    expect(out).toContain("function f({ indexOf }: any)");
  });

  it("reads a member of a value the library types as possibly undefined as any", () => {
    // safe-stable-stringify: `Object.getOwnPropertyDescriptor(p, k).get`, no declaration to type.
    const text = [
      "export function getter(p: object, k: PropertyKey) {",
      "  return Object.getOwnPropertyDescriptor(p, k).get;",
      "}",
      "",
    ].join("\n");
    expect(errors(text)).toContain("TS2532");
    const out = strictTypeScript(text);
    expect(errors(out)).toEqual([]);
    expect(out).toContain("(Object.getOwnPropertyDescriptor(p, k) as any).get");
  });

  it("writes a short circuit its source wrote as one, so the checker narrows through it", () => {
    // bytes' `format`: `options && options.decimalPlaces !== undefined`, written as an if that
    // assigns a name, left `options.decimalPlaces` possibly undefined against its declaration.
    const source = [
      "export function places(options: any): any {",
      "  const p = options && options.decimalPlaces !== undefined ? options.decimalPlaces : 2;",
      "  const sep = (options && options.unitSeparator) || '';",
      "  return [p, sep];",
      "}",
      "",
    ].join("\n");
    const g = liftAtom(source);
    const code = emitTypeScript(g);
    expect(graphIdentity(liftAtom(code)), code).toBe(graphIdentity(g));
    expect(code).toMatch(/const \$v\d+ = \$v0 && \(undefined !== \$v0\.decimalPlaces\);/);
    expect(code).toMatch(/const \$v\d+ = \$v0 && \$v0\.unitSeparator;/);
    expect(code).not.toContain("if (");
    // Its parameter typed as a declaration types it: the reads check.
    const typed = code.replace(
      "function f($v0)",
      "function f($v0: { decimalPlaces?: number; unitSeparator?: string } | undefined)",
    );
    expect(errors(typed)).toEqual([]);
  });

  it("reads a base or callee as any where a spread passes what its parameters do not take", () => {
    // diff's `LineDiff extends Diff`, written flat: `super(...arguments)` to a base whose
    // constructor declares no parameters (TS2556). JavaScript passes them all.
    const text = [
      "let Diff;",
      "{",
      "  const $v = class Diff { constructor() {} diff(a) { return a; } };",
      "  Diff = $v;",
      "}",
      "export const LineDiff = class LineDiff extends Diff {",
      "  constructor() {",
      "    super(...arguments);",
      "  }",
      "};",
      "function none() { return 1; }",
      "export function call(xs) { return none(...xs); }",
      "",
    ].join("\n");
    expect(errors(text)).toContain("TS2556");
    const out = strictTypeScript(text);
    expect(errors(out)).toEqual([]);
    expect(out).toContain("class LineDiff extends (Diff as any) {");
    expect(out).toContain("super(...arguments);");
    expect(out).toContain("(none as any)(...xs)");
  });

  it("reads a member of a function of the text that is set where it runs as any", () => {
    // fnv1a: `hash.BASE = …` set through another name (as the lowering writes it), read as a
    // parameter's default.
    const text = [
      "function hash(s: string, h = hash.BASE): number {",
      "  return (h ^ s.length) >>> 0;",
      "}",
      "{",
      "  let $v1$: any = hash;",
      "  $v1$.BASE = 2166136261;",
      "}",
      "export { hash };",
      "",
    ].join("\n");
    expect(errors(text)).toContain("TS2339");
    const out = strictTypeScript(text);
    expect(errors(out)).toEqual([]);
    expect(out).toContain("= (hash as any).BASE)");
  });

  it("leaves text the checker accepts unchanged", () => {
    const text = "export function f(x: number): number {\n  return x + 1;\n}\n";
    expect(strictTypeScript(text)).toBe(text);
  });

  it("reads a test of a function the library types as always defined as any", () => {
    // TypeScript's `__setModuleDefault`, written as its value (#2348): `Object.create ? f : g`.
    const text = [
      "export function pick(f: () => number, g: () => number) {",
      "  return Object.create ? f : g;",
      "}",
      "",
    ].join("\n");
    expect(errors(text)).toContain("TS2774");
    const out = strictTypeScript(text);
    expect(errors(out)).toEqual([]);
    expect(out).toContain("(Object.create as any) ? f : g");
    expect(packGraph(liftAtom(out)).identity).toBe(packGraph(liftAtom(text)).identity);
  });

  it("refuses an error no untyped declaration explains", () => {
    expect(() => strictTypeScript('export const n: number = "s";\n')).toThrow(
      StrictTypeScriptError,
    );
  });

  it("annotations it adds do not change the graph the text lifts to", () => {
    const text = "function f(x) { let t; if (x) { t = x + 1; } else { t = 0; } return t; }\n";
    const out = strictTypeScript(text);
    expect(out).not.toBe(text);
    expect(packGraph(liftAtom(out)).identity).toBe(packGraph(liftAtom(text)).identity);
  });

  it("writes a sequence's unused name, a called literal and a host global so the checker accepts them, and lifts the same", () => {
    // `(i, j)` evaluates `i` for nothing; `(0)()` is the lifter's TypeError; `setTimeout` is Node's.
    for (const text of [
      "function f(i, j) { const k = (i, j); return k; }\n",
      "function f(x) { if (x === null) { (0)(); } return x; }\n",
      "function f(x) { if (x === null) { 0(); } return x; }\n",
      "function f(cb) { return setTimeout(cb, 1); }\n",
      // A call short of arguments, and a loop over values the checker cannot type.
      "function f(a) { function g(x, y) { return [x, y]; } return g(a); }\n",
      "function f(o) { let s; s = o.items; let n = 0; for (const x of s) { n += x.size; } return n; }\n",
      // Functions their own return expressions reach, whose return type the checker cannot infer.
      "function f(n) { function z(t) { return t.next ? z(t.next) : t; } return z(n); }\n",
      "function f(n) { const z = (t) => (t.next ? z(t.next) : t); return z(n); }\n",
      // A member of an empty object or a parameter, read through a conditional.
      "function f(o = undefined) { const d = {}; return (o === undefined ? d : o).encode; }\n",
      // A class whose members its constructor sets, read through `this`.
      "function f() { const C = class { constructor() { this.map = new Map(); } get(k) { return this.map.get(k); } }; return new C(); }\n",
      // A value narrowed to such a class, its members set through another name (semver's `Range`).
      "function f() { const C = class C { constructor(r, o) { const self = this; const K = C; if (r instanceof K) { return r.loose === o.loose ? r : new C(r.raw, o); } self.loose = !!o.loose; self.raw = r; } }; return C; }\n",
      // An argument its parameter's type refuses, and a receiver typed `never[]`.
      "function f(x) { function g(a = undefined) { return a; } return g(false) || x; }\n",
      "function f(x) { const o = { items: [] }; o.items.push(x); return o; }\n",
      // A call with more arguments than its function names.
      "function f(x) { function g() { return 1; } return g(x); }\n",
      // Operators over types the checker finds apart.
      "function f(x) { const s = String(x); return [s !== false, 2 * 3n]; }\n",
      // A global by its web name, through globalThis, and by a near name.
      "function f(k) { return [globalThis.crypto, globalThis[k], Buffer]; }\n",
      // An element of an object whose type has no index signature.
      "function f(k) { const o = { a: 1 }; return o[k]; }\n",
      // A regular expression with the `v` flag.
      "function f(s) { return /[\\p{L}--[a-z]]/v.test(s); }\n",
      // A private member set on what `super()` returns.
      "function f() { class B {} class C extends B { #m = 1; constructor() { const v = super(); v.#m = 2; } } return new C(); }\n",
      // A member a host gives a language global, and the value of a `yield`.
      "function f(e) { if (Error.captureStackTrace) Error.captureStackTrace(e, f); return e; }\n",
      "function f(x) { function* g() { const v = yield x; const w = yield v; return w; } return g(); }\n",
      // A web global Node gives too.
      "function f() { return typeof navigator !== 'undefined' && navigator.platform; }\n",
    ]) {
      const out = strictTypeScript(text);
      // Checked as in a Node project, where Node's types declare its globals.
      expect(errors(out), out).toEqual([]);
      expect(packGraph(liftAtom(out)).identity, out).toBe(packGraph(liftAtom(text)).identity);
    }
    // Node's globals are Node's types', not declared in the text.
    expect(strictTypeScript("function f(cb) { return setTimeout(cb, 1); }\n")).not.toMatch(
      /declare/,
    );
    // A global no Node type declares, which a Node project's checker refuses too.
    expect(() =>
      strictTypeScript("function f() { return typeof window === 'object' && window.name; }\n"),
    ).toThrow(StrictTypeScriptError);
  });

  it("writes any on a spread value not known to be an object and on a join a typed return reads (#2348)", () => {
    // pretty-bytes' `{ ...defaults, ...options }` with options untyped by its contract, and
    // femver's parse returning a join the checker thinks may be unset.
    const spread = strictTypeScript(
      "export function f(n: number, options: unknown): number {\n  const o = { bits: false, ...options };\n  return n + (o.bits ? 1 : 0);\n}\n",
    );
    expect(spread).toContain("options: any");
    const joined = strictTypeScript(
      "export function f(s: string): { n: number } {\n  let v;\n  let r$ = undefined;\n  if (s === '') {\n    throw new Error('empty');\n  } else {\n    r$ = { n: v };\n  }\n  return r$;\n}\n",
    );
    expect(joined).toContain("let r$: any = undefined");
  });
});
