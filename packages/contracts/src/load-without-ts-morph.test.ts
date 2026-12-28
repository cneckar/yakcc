// SPDX-License-Identifier: Apache-2.0
/**
 * Loading the contracts reads nothing from ts-morph (#1667). The hook build stands a lazy
 * ts-morph in for the real one (packages/cli/src/lazy-ts-morph.ts), so the TypeScript compiler
 * loads only when code is parsed; a module that reads a ts-morph export at its top level (a
 * constant built from `ts.ScriptTarget`, say) loads it at every hook's start instead. Here every
 * ts-morph export throws when read, and the package's index must still load.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("ts-morph", () => {
  const touched = (key: string) =>
    new Proxy(function stand() {}, {
      get: (_t, p) => {
        throw new Error(`ts-morph's ${key}.${String(p)} was read while loading`);
      },
      apply: () => {
        throw new Error(`ts-morph's ${key} was called while loading`);
      },
      construct: () => {
        throw new Error(`ts-morph's ${key} was constructed while loading`);
      },
    });
  return new Proxy({}, { get: (_t, key) => (key === "then" ? undefined : touched(String(key))) });
});

describe("loading @yakcc/contracts", () => {
  it("reads no ts-morph export at load", async () => {
    const mod = await import("./index.js");
    expect(typeof mod.declarationsRefusal).toBe("function");
  });
});
