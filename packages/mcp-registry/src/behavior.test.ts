// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { adapt, asPostcondition, call, loadFunction } from "./behavior.js";

describe("a candidate that returns a promise (B22 stage 2, #2023)", () => {
  it("is the failure async, and its rejection does not reach the host", async () => {
    let unhandled = 0;
    const count = () => {
      unhandled++;
    };
    process.on("unhandledRejection", count);
    try {
      const f = loadFunction("async function f(n) { return crypto.getRandomValues(n); }", "f");
      expect(call(f, [3])).toEqual({ ok: false, error: "async" });
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toBe(0);
    } finally {
      process.off("unhandledRejection", count);
    }
  });

  it("is the failure async through an adapter that runs it per element (B22 stage 1 rerun)", async () => {
    let unhandled = 0;
    const count = () => {
      unhandled++;
    };
    process.on("unhandledRejection", count);
    try {
      // As bcryptjs' compare: a promise whose executor throws.
      const f = loadFunction(
        "function f(s) { return new Promise(function () { throw new TypeError('x'); }); }",
        "f",
      );
      for (const each of ["filter", "map"] as const)
        expect(call(adapt(f, { each }), [["a", "b"]])).toEqual({ ok: false, error: "async" });
      expect(call(adapt(f, {}), ["a"])).toEqual({ ok: false, error: "async" });
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toBe(0);
    } finally {
      process.off("unhandledRejection", count);
    }
  });

  it("still returns a synchronous result", () => {
    const f = loadFunction("function g(n) { return n + 1; }", "g");
    expect(call(f, [2]).ok).toBe(true);
  });
});

describe("code that defines the require it calls (#2022)", () => {
  // An emitted closure: its CommonJS module calls the closure's own require over its table.
  const closure = [
    "function __yk_require(table) { return (s) => table[s]().exports; }",
    "const require = __yk_require({ './k': () => ({ exports: { k: 3 } }) });",
    "function f(x) { return x * require('./k').k; }",
  ].join("\n");

  it("loads with ownRequire, and runs", () => {
    const f = loadFunction(closure, "f", { ownRequire: true });
    expect(call(f, [2])).toMatchObject({ ok: true, key: JSON.stringify(6) });
  });

  it("is refused without it, and a require of a module outside it always is", () => {
    expect(() => loadFunction(closure, "f")).toThrow(/no imports/);
    expect(() =>
      loadFunction("function g() { return require('fs'); }", "g", { ownRequire: true }),
    ).toThrow(/no imports/);
  });
});

describe("asPostcondition (held-out set 2, 12-25)", () => {
  it("keeps a function expression as it is", () => {
    expect(asPostcondition("(out) => out > 0")).toBe("(out) => out > 0");
  });
  it("wraps a bare expression over out and args", () => {
    expect(asPostcondition("out.length === args[0].length")).toBe(
      "(out, ...args) => (out.length === args[0].length)",
    );
  });
  it("refuses statements and what does not parse", () => {
    expect(asPostcondition("out > 0; out < 9")).toBeUndefined();
    expect(asPostcondition("return out")).toBeUndefined();
  });
});
