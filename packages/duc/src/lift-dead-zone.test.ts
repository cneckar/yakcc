// SPDX-License-Identifier: Apache-2.0
// A `let`, `const` or class referred to before its declaration has run throws in JavaScript; the
// lift refuses it rather than reading the outer binding of the same name (#2895).
import { describe, expect, it } from "vitest";
import { DucLiftError, liftAtom } from "./lift.js";

const refused = (src: string): boolean => {
  try {
    liftAtom(src);
    return false;
  } catch (e) {
    if (e instanceof DucLiftError && /before its declaration/.test(e.message)) return true;
    throw e;
  }
};

describe("a binding referred to in its temporal dead zone is refused (#2895)", () => {
  it("refuses a read the source makes before the declaration runs", () => {
    // The issue's case: the inner `x` read in its own initializer, not the outer one.
    expect(
      refused("function f(a) { let x = 1; if (a) { const x = x + 1; return x; } return x; }"),
    ).toBe(true);
    // b2a's `atob` as a draft emitter once wrote it.
    expect(
      refused(
        "function f(c, x) { let bs = 0; while (c()) { { const bs = (c() ? bs * 64 + x : x); x = bs; } } return bs; }",
      ),
    ).toBe(true);
    // An earlier statement in the block, a write, `typeof`, and a later declarator's name.
    expect(refused("function f() { let y = 1; { g(y); let y = 2; return y; } }")).toBe(true);
    expect(refused("function f() { let y = 1; { y = 3; let y = 2; return y; } }")).toBe(true);
    expect(refused("function f() { { const t = typeof z; let z = 1; return t + z; } }")).toBe(true);
    expect(refused("function f() { const a = b, b = 1; return a; }")).toBe(true);
    expect(refused("function f() { const o = new K(); class K {} return o; }")).toBe(true);
  });

  it("lifts what runs after the declaration, or later", () => {
    // A function reads the name when it is called.
    expect(refused("function f() { function g() { return x; } let x = 1; return g(); }")).toBe(
      false,
    );
    expect(refused("function f() { const g = () => x; let x = 1; return g(); }")).toBe(false);
    // An earlier declarator of the same list, and a read after the declaration.
    expect(refused("function f() { const a = 1, b = a + 1; return b; }")).toBe(false);
    expect(
      refused("function f(a) { let x = 1; if (a) { const y = x + 1; return y; } return x; }"),
    ).toBe(false);
    // A shadowing `const` whose initializer reads another binding, and a property named alike.
    expect(refused("function f(o) { let x = 1; { const x = o.x + 1; return x; } }")).toBe(false);
    expect(refused("function f() { const o = { x: 1 }; let x = o.x; return x; }")).toBe(false);
    // A class reads its own name in its methods; a `var` is hoisted.
    expect(refused("function f() { class K { m() { return K; } } return new K().m(); }")).toBe(
      false,
    );
    expect(refused("function f() { g(v); var v = 1; return v; }")).toBe(false);
  });
});
