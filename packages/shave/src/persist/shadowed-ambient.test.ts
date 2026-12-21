// SPDX-License-Identifier: Apache-2.0
/**
 * A name the atom's module declares is that binding, though a platform's global too (#2128): a
 * module's `var self = …` or `var global = …`, read by its function. Lifted as the platform's, its
 * read did not link to the module's statement, and the emitted root read the global.
 */
import { unpackGraph } from "@yakcc/duc";
import { describe, expect, it } from "vitest";
import { ducImplementationOf } from "./atom-persist.js";

const SPEC = {
  inputs: [{ name: "x", type: "unknown" }],
  outputs: [{ name: "r", type: "unknown" }],
} as const;
const linksOf = (row: NonNullable<ReturnType<typeof ducImplementationOf>>) =>
  unpackGraph({
    formatVersion: row.formatVersion,
    structure: row.structure,
    links: row.links as never,
  })
    .nodes.flatMap((n) => (n.diamond !== undefined ? [n.diamond] : []))
    .map((d) => [d.symbol, d.reason, d.spec ?? null]);

describe("a module's name that a platform global shares (#2128)", () => {
  const src = "function tag(x) { return self.prefix + x + '#' + global.count + Math.max(1, 2); }";

  it("links to the module's statement when the module declares it", () => {
    const declared = new Map([
      ["self", "a".repeat(64)],
      ["global", "b".repeat(64)],
    ]);
    const row = ducImplementationOf(src, "c".repeat(64), null, SPEC, undefined, [], declared);
    expect(row).toBeDefined();
    const links = linksOf(row as NonNullable<typeof row>);
    expect(links).toContainEqual(["self", "free-identifier", "a".repeat(64)]);
    expect(links).toContainEqual(["global", "free-identifier", "b".repeat(64)]);
    // A global the module does not declare is still the platform's.
    expect(links.filter(([s]) => s === "Math").map(([, r]) => r)).toEqual(["platform-primitive"]);
  });

  it("is the platform's when the module does not declare it", () => {
    const row = ducImplementationOf(src, "c".repeat(64), null, SPEC, undefined, [], new Map());
    const links = linksOf(row as NonNullable<typeof row>);
    expect(links.filter(([s]) => s === "self" || s === "global").map(([, r, l]) => [r, l])).toEqual(
      [
        ["platform-primitive", null],
        ["platform-primitive", null],
      ],
    );
  });
});
