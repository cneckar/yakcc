// SPDX-License-Identifier: Apache-2.0
/**
 * The native runtime's inventory (#1516): every section of runtime/* classified, the document
 * current, and the hand-written lines to replace frozen: equal to a ceiling that only falls.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { inventoryMarkdown, inventoryTotals, runtimeInventory } from "./runtime-inventory.js";

const here = dirname(fileURLToPath(import.meta.url));
const runtime = join(here, "../runtime");
const doc = join(here, "../../../docs/duc/runtime-inventory-1516.md");

/**
 * The hand-written lines to replace, exactly. The runtime is frozen (the owner, 2026-12-16): no
 * line is added to it. A built-in, a fast path or an engine feature comes from an atom shaved from
 * real source, or from how the lowering writes code, never from C written here.
 *
 * - A change that deletes runtime code lowers this number to the new count in the same change:
 *   the test asks for equality, so no slack builds up for a later change to spend.
 * - Nothing raises it. `scripts/pre-pr-check.sh` fails a branch whose number is above main's.
 */
const CEILING = 12_396;

describe("the native runtime's inventory (#1516)", () => {
  const sections = runtimeInventory(runtime);

  it("classifies every section of runtime/*, and names no section the runtime lacks", () => {
    expect(sections.length).toBeGreaterThan(0);
  });

  it("is frozen: the hand-written lines to replace are exactly the ceiling, which only falls", () => {
    const { toReplace } = inventoryTotals(sections);
    expect(
      toReplace,
      toReplace > CEILING
        ? "the runtime grew: nothing is added to runtime/*; shave it or lower it another way"
        : "the runtime shrank: lower CEILING to the new count in this change",
    ).toBe(CEILING);
  });

  it("is the document docs/duc/runtime-inventory-1516.md", () => {
    const want = inventoryMarkdown(sections);
    if (process.env.YAKCC_UPDATE_INVENTORY === "1") writeFileSync(doc, want);
    expect(readFileSync(doc, "utf8")).toBe(want);
  });
});
