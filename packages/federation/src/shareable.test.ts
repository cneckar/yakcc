// SPDX-License-Identifier: Apache-2.0
// DEC-SERVE-SHAREABLE-001 (#1652): an atom of a shave that its links do not close is not offered.
import { graphRoot, liftAtom, linkReferences, packGraph } from "@yakcc/duc";
import type { DucImplementationRow } from "@yakcc/registry";
import { describe, expect, it } from "vitest";
import { isOffered } from "./serve.js";

const rowOf = (
  source: string,
  link?: (symbol: string) => string | undefined,
): DucImplementationRow => {
  const lifted = liftAtom(source);
  const graph = link !== undefined ? linkReferences(lifted, (l) => link(l.symbol)) : lifted;
  const packed = packGraph(graph);
  return {
    specHash: "a".repeat(64),
    graphIdentity: packed.identity,
    graphRoot: packed.root ?? graphRoot(graph),
    formatVersion: packed.formatVersion,
    lifterVersion: packed.lifterVersion,
    structure: packed.structure,
    links: packed.links,
  } as unknown as DucImplementationRow;
};

describe("isOffered", () => {
  it("offers an atom its links close, and not one that reads names nothing links", () => {
    const closed = rowOf("export function f(x: number): number { return x + 1; }");
    expect(isOffered(closed, true)).toBe(true);
    const fragment = rowOf("let mod = a % b;");
    expect(isOffered(fragment, true)).toBe(false);
    const statement = rowOf("const Range = require('./range');");
    expect(isOffered(statement, true)).toBe(false);
  });

  it("offers an atom whose names are all linked, and anything with no block", () => {
    const linked = rowOf("export function g(n: number): number { return h(n) * 2; }", (s) =>
      s === "h" ? "b".repeat(64) : undefined,
    );
    expect(isOffered(linked, true)).toBe(true);
    expect(isOffered(rowOf("let mod = a % b;"), false)).toBe(true);
  });
});
