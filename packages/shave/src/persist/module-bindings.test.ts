// SPDX-License-Identifier: Apache-2.0
/**
 * moduleBindingsOf finds each top-level binding's mutation sites in one walk of the module's
 * identifiers, whatever the number of bindings (#2128). It walked the whole module once per
 * binding: quadratic in a bundle's size, 224 s and most of 4 GB on rollup's 1 MB node-entry.js.
 */
import { Node, SyntaxKind } from "ts-morph";
import { afterEach, describe, expect, it, vi } from "vitest";
import { moduleBindingsOf } from "./module-bindings.js";

afterEach(() => vi.restoreAllMocks());

describe("moduleBindingsOf", () => {
  it("classifies each binding by its own sites", () => {
    const m = moduleBindingsOf(
      [
        "const a = 1;",
        "let c = {};",
        "c = {};",
        "function f() { return a; }",
        "const e = new Map();",
        "g(e);",
      ].join("\n"),
    );
    expect(m.get("a")?.binding).toBe("pure");
    expect(m.get("a")?.reassigned).toBeUndefined();
    expect(m.get("c")?.reassigned).toBe(true);
    expect(m.get("f")?.binding).toBe("pure");
    // (Handed to a call: what the callee does with it is not known.)
    expect(m.get("e")?.binding).toBe("mutable");
  });

  it("walks the module's identifiers once, not once per binding", () => {
    const walk = vi.spyOn(Node.prototype, "getDescendantsOfKind");
    const bindings = 200;
    const source = Array.from(
      { length: bindings },
      (_, i) => `const v${i} = [${i}];\nfunction f${i}() { return v${i}; }`,
    ).join("\n");
    const m = moduleBindingsOf(source);
    expect(m.size).toBe(2 * bindings);
    const identifierWalks = walk.mock.calls.filter(([kind]) => kind === SyntaxKind.Identifier);
    expect(identifierWalks.length).toBe(1);
  });
});
