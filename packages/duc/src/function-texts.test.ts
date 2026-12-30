// SPDX-License-Identifier: Apache-2.0
// The functions an emitted file carries are written as tsc builds them (function-texts.ts), not as
// the running build's `toString()`: the packed CLI's bundle renames and reprints them, and its
// emitted text, and every seeded readable text's key made from it, differed from the workspace's
// (#2348, the gate's `first-fetch-fast`).
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  C_LEAF_TEXTS,
  C_MEMORY_TEXT,
  FUNCTION_TEXTS_SOURCE,
  RUNTIME_TEXTS,
} from "./function-texts.js";
import { C_LEAVES_JS } from "./raise-c.js";
import * as runtime from "./runtime.js";

const script = pathToFileURL(
  join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "function-texts.mjs"),
).href;

describe("function texts (#2348)", () => {
  it("are made from the sources as they are (else: pnpm build, then scripts/function-texts.mjs --write)", async () => {
    const { functionSourcesSha } = await import(script);
    expect(FUNCTION_TEXTS_SOURCE).toBe(functionSourcesSha());
  });

  it("name every runtime primitive and every C value leaf, and only those", () => {
    const fns = (o: Record<string, unknown>) =>
      Object.keys(o)
        .filter((k) => typeof o[k] === "function")
        .sort();
    expect(Object.keys(RUNTIME_TEXTS).sort()).toEqual(fns(runtime));
    expect(Object.keys(C_LEAF_TEXTS).sort()).toEqual(fns(C_LEAVES_JS));
  });

  it("are each one function that behaves as the one it is the text of", () => {
    const leaf = (n: string) => new Function(`return (${C_LEAF_TEXTS[n]});`)();
    expect(leaf("__ykI32Mul")(0x7fffffff, 3)).toBe(C_LEAVES_JS.__ykI32Mul(0x7fffffff, 3));
    expect(leaf("__ykF64Bits")(1.5)).toBe(C_LEAVES_JS.__ykF64Bits(1.5));
    const rest = new Function(`return (${RUNTIME_TEXTS.__yakccObjectRest});`)();
    expect(rest({ a: 1, b: 2, c: 3 }, ["a"], "c")).toEqual({ b: 2 });
    expect(C_MEMORY_TEXT.startsWith("function createCMemory()")).toBe(true);
  });

  it("keep an own __proto__ key an own key in an object's rest, as JavaScript does (lane:c's audit, #1667 12-30)", () => {
    const rest = new Function(`return (${RUNTIME_TEXTS.__yakccObjectRest});`)();
    const out = rest(JSON.parse('{"a": 1, "__proto__": {"x": 1}}'), ["a"]);
    const { a: _, ...native } = JSON.parse('{"a": 1, "__proto__": {"x": 1}}');
    expect(Object.hasOwn(out, "__proto__")).toBe(true);
    expect(out.x).toBeUndefined();
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(Object.hasOwn(native, "__proto__")).toBe(true);
  });
});
