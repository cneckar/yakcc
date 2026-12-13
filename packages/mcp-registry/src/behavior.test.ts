// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { call, loadFunction } from "./behavior.js";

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

  it("still returns a synchronous result", () => {
    const f = loadFunction("function g(n) { return n + 1; }", "g");
    expect(call(f, [2]).ok).toBe(true);
  });
});
