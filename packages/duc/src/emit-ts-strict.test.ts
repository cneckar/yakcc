// SPDX-License-Identifier: Apache-2.0
import { Project, ts } from "ts-morph";
import { describe, expect, it } from "vitest";
import { STRICT_OPTIONS, StrictTypeScriptError, strictTypeScript } from "./emit-ts-strict.js";
import { liftAtom } from "./lift.js";
import { packGraph } from "./store.js";

/** The strict checker's errors on a text. */
function errors(text: string): string[] {
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: STRICT_OPTIONS });
  return project
    .createSourceFile("t.ts", text)
    .getPreEmitDiagnostics()
    .filter((d) => d.getCategory() === ts.DiagnosticCategory.Error)
    .map((d) => `TS${d.getCode()}`);
}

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

  it("leaves text the checker accepts unchanged", () => {
    const text = "export function f(x: number): number {\n  return x + 1;\n}\n";
    expect(strictTypeScript(text)).toBe(text);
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
      "function f(cb) { return setTimeout(cb, 1); }\n",
      // A call short of arguments, and a loop over values the checker cannot type.
      "function f(a) { function g(x, y) { return [x, y]; } return g(a); }\n",
      "function f(o) { let s; s = o.items; let n = 0; for (const x of s) { n += x.size; } return n; }\n",
      // Functions their own return expressions reach, whose return type the checker cannot infer.
      "function f(n) { function z(t) { return t.next ? z(t.next) : t; } return z(n); }\n",
      "function f(n) { const z = (t) => (t.next ? z(t.next) : t); return z(n); }\n",
    ]) {
      const out = strictTypeScript(text);
      // Checked as in a Node project, where Node's types declare its globals.
      expect(errors(`declare var setTimeout: any;\n${out}`), out).toEqual([]);
      expect(packGraph(liftAtom(out)).identity, out).toBe(packGraph(liftAtom(text)).identity);
    }
    // The host's global is declared beside the text, not in it.
    expect(strictTypeScript("function f(cb) { return setTimeout(cb, 1); }\n")).not.toMatch(
      /declare/,
    );
  });
});
