// SPDX-License-Identifier: Apache-2.0
// #2128: how a graph uses a value. Only static member reads narrow; anything else reads it whole.
import { describe, expect, it } from "vitest";
import { liftAtom } from "./lift.js";
import { exportWritesOf, freeValuesOf, memberUses, requireCallsOf } from "./member-uses.js";
import type { DucGraph, ValueId } from "./types.js";

/** The graph of a function and the value of its first parameter. */
function firstParam(src: string): { g: DucGraph; v: ValueId } {
  const g = liftAtom(src);
  const p = g.nodes.find((n) => n.kind === "param-source" && n.label === "0");
  return { g, v: p?.outputs[0] as ValueId };
}

const uses = (src: string) => {
  const { g, v } = firstParam(src);
  const u = memberUses(g, [v]);
  return { members: [...u.members].sort(), whole: u.whole };
};

describe("memberUses (#2128)", () => {
  it("member reads, optional ones, and calls of members narrow", () => {
    expect(uses("function f(m) { return m.a(1) + m.b + (m?.c ?? 0); }")).toEqual({
      members: ["a", "b", "c"],
      whole: false,
    });
  });

  it("follows a value captured by a closure and read in a loop", () => {
    expect(uses("function f(m) { return () => m.c; }")).toEqual({ members: ["c"], whole: false });
    expect(
      uses("function f(m, n) { let s = 0; for (let i = 0; i < n; i++) s += m.d; return s; }"),
    ).toEqual({ members: ["d"], whole: false });
  });

  it("anything else reads it whole: passed, returned, a computed key, a write", () => {
    expect(uses("function f(m) { return g(m); }").whole).toBe(true);
    expect(uses("function f(m) { return m; }").whole).toBe(true);
    expect(uses("function f(m, k) { return m[k]; }").whole).toBe(true);
    expect(uses("function f(m) { m.a = 1; return 0; }").whole).toBe(true);
    expect(uses("function f(m) { return { ...m }; }").whole).toBe(true);
  });
});

describe("require calls and export writes (#2128)", () => {
  it("finds a literal require's value, and only a literal one", () => {
    const g = liftAtom("function f(x) { return require('./m').a + require(x); }");
    const calls = requireCallsOf(g);
    expect([...calls.keys()]).toEqual(["./m"]);
    expect(memberUses(g, calls.get("./m") ?? [])).toMatchObject({ whole: false });
    expect([...memberUses(g, calls.get("./m") ?? []).members]).toEqual(["a"]);
  });

  it("names the exports a statement writes, by assignment or by a getter", () => {
    const g = liftAtom(
      'function f() { exports.a = 1; module.exports.b = 2; Object.defineProperty(exports, "c", { get: function () { return 3; } }); }',
    );
    expect([...(exportWritesOf(g) ?? [])].sort()).toEqual(["a", "b", "c"]);
    expect(freeValuesOf(g, "exports").length).toBeGreaterThan(0);
  });

  it("does not name what replaces the exports or writes them by a computed key", () => {
    expect(exportWritesOf(liftAtom("function f() { module.exports = { a: 1 }; }"))).toBeUndefined();
    expect(exportWritesOf(liftAtom("function f(k) { exports[k] = 1; }"))).toBeUndefined();
    expect(exportWritesOf(liftAtom("function f() { g(exports); }"))).toBeUndefined();
  });
});
