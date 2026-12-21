// SPDX-License-Identifier: Apache-2.0
// Single-use values written where they are used (#2348): the text lifts to the same graph and
// computes the same, and a value is not moved where moving it would change what runs.
import { ts } from "ts-morph";
import { describe, expect, it } from "vitest";
import { EMIT_CASES } from "./__fixtures__/emit-cases.js";
import { runnable } from "./__fixtures__/runnable.js";
import { graphIdentity } from "./canonical.js";
import { inlineSingleUse } from "./emit-ts-inline.js";
import { emitTypeScript } from "./emit-ts.js";
import { liftAtom } from "./lift.js";

function run(code: string, args: readonly unknown[]): unknown {
  const fn = new Function(`${runnable(code)}; return f;`)() as (...a: unknown[]) => unknown;
  return fn(...args);
}

function runSource(source: string, args: readonly unknown[]): unknown {
  const js = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;
  return run(js, args);
}

/** The emitted text of `source`, inlined; checked to lift to the same graph as the source. */
function inlined(source: string): string {
  const g = liftAtom(source);
  const code = inlineSingleUse(emitTypeScript(g));
  expect(graphIdentity(liftAtom(code)), code).toBe(graphIdentity(g));
  return code;
}

describe("single-use values written where they are used (#2348)", () => {
  for (const tc of EMIT_CASES) {
    it(`round-trips and computes the same: ${tc.name}`, () => {
      const code = inlined(tc.source);
      for (const args of tc.args)
        expect(run(code, structuredClone(args)), `${JSON.stringify(args)}\n${code}`).toEqual(
          runSource(tc.source, structuredClone(args)),
        );
    });
  }

  it("writes a chain of values as the one expression the source wrote", () => {
    const code = inlined("export function f(s) { return String(s).trim().length * 2; }");
    expect(code).not.toMatch(/const \$v/);
    expect(code).toContain("return String($v0).trim().length * (2);");
  });

  it("does not move a value past a call that runs before its use", () => {
    // `g()` runs between the two reads of `o.x`; moved, the first read would see g's write.
    const code = inlined("export function f(o, g) { const a = o.x; g(); return a + o.x; }");
    expect(run(code, [{ x: 1 }, () => {}])).toBe(2);
    const o = { x: 1 };
    expect(
      run(code, [
        o,
        () => {
          o.x = 5;
        },
      ]),
    ).toBe(6);
  });

  it("does not write a member read as a callee, which would pass its object as `this`", () => {
    const source = "export function f(o) { const m = o.m; return m(); }";
    const code = inlined(source);
    expect(code).not.toMatch(/o\.m\(\)/);
    const o = {
      m() {
        return this === undefined;
      },
    };
    expect(run(code, [o])).toBe(runSource(source, [o]));
  });

  it("does not write a value into the right of a short circuit, which may not run it", () => {
    const source = "export function f(a, g) { const v = g(); return a && v; }";
    const code = inlined(source);
    let calls = 0;
    run(code, [false, () => calls++]);
    expect(calls).toBe(1);
  });

  it("keeps a literal a short circuit reads as a name: written in, the lifter folds it", () => {
    inlined("function g() { let h = false; if (h && x) {} }");
  });

  it("writes a function only as an argument, where it takes no name", () => {
    const code = inlined("export function f(xs) { return xs.map((x) => x + 1); }");
    expect(code).toContain(".map(");
    expect(run(code, [[1, 2]])).toEqual([2, 3]);
  });
});
