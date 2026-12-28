// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { warmHeapMb } from "./modules.js";
import { runnableKey, runnableText } from "./warm-emit.js";

describe("the warm-up's emits on a worker (#1667 12-27 12:45)", () => {
  it("keys a root as a lookup always has: its name and closure, so the worker's cache entries are the server's", () => {
    const closure = { roots: ["abc"], blocks: { abc: { op: "js.return" } } };
    const before = createHash("sha256")
      .update("")
      .update("parse")
      .update("\0")
      .update(JSON.stringify(closure))
      .digest("hex");
    expect(runnableKey("parse", closure)).toBe(before);
    expect(runnableKey("parse", closure)).not.toBe(runnableKey("format", closure));
  });

  it("writes the candidates' text without its exports, as a lookup always has", () => {
    const text = [
      "const a = 1;",
      "export const b = () => a;",
      "export function c() { return b(); }",
      "export async function d() {}",
      "export { a };",
      "",
    ].join("\n");
    expect(runnableText(text)).toBe(
      [
        "const a = 1;",
        "const b = () => a;",
        "function c() { return b(); }",
        "async function d() {}",
        "",
      ].join("\n"),
    );
  });

  it("caps the worker's heap at YAKCC_WARM_HEAP_MB, 256 MB unset", () => {
    const was = process.env.YAKCC_WARM_HEAP_MB;
    try {
      delete process.env.YAKCC_WARM_HEAP_MB;
      expect(warmHeapMb()).toBe(256);
      process.env.YAKCC_WARM_HEAP_MB = "384";
      expect(warmHeapMb()).toBe(384);
      for (const bad of ["", "0", "-5", "lots"]) {
        process.env.YAKCC_WARM_HEAP_MB = bad;
        expect(warmHeapMb()).toBe(256);
      }
    } finally {
      if (was === undefined) delete process.env.YAKCC_WARM_HEAP_MB;
      else process.env.YAKCC_WARM_HEAP_MB = was;
    }
  });
});
