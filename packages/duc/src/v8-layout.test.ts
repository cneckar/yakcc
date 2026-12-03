// SPDX-License-Identifier: Apache-2.0
/**
 * `v8-layout.ts` is what V8's headers give now (#1563, DEC-DUC-V8-VALUES-001 stage 0): the probe
 * in `__fixtures__/v8-layout-probe.ts` is compiled against vendor/v8 and run. Needs clang.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { layoutModuleSource, probeV8Layout } from "./__fixtures__/v8-layout-probe.js";
import { V8_INSTANCE_TYPE, V8_LAYOUT, V8_TAGGING } from "./v8-layout.js";

const hasClang = (() => {
  try {
    execFileSync("clang++", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe("V8's object layouts (#1563)", () => {
  it.skipIf(!hasClang)(
    "v8-layout.ts equals what V8's headers give now",
    () => {
      const committed = readFileSync(new URL("./v8-layout.ts", import.meta.url), "utf8");
      // biome formats the committed file; compare what it says, not its line breaks.
      const norm = (s: string) => s.replace(/\s+/g, "").replace(/,([}\]])/g, "$1");
      expect(norm(committed)).toBe(norm(layoutModuleSource(probeV8Layout())));
    },
    300_000,
  );

  it("is the layout the runtime's shaved V8 code already assumes", () => {
    // HeapObject and JSObject headers, as raise-turbofan.ts's built-ins read them.
    expect(V8_LAYOUT.HeapObject.map).toBe(0);
    expect(V8_LAYOUT.JSObject.elements).toBe(16);
    // A Smi is 32 bits in the upper half of a word; a heap pointer has low bit 1.
    expect(V8_TAGGING.smiShiftSize + V8_TAGGING.smiTagSize).toBe(32);
    expect(V8_TAGGING.heapObjectTag).toBe(1);
    // BigInt's digits start after its bit field, where src/objects/bigint.cc reads them.
    expect(V8_LAYOUT.BigInt.digits).toBe(16);
    expect(V8_INSTANCE_TYPE.ODDBALL_TYPE).toBe(131);
  });
});
