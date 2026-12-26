// SPDX-License-Identifier: Apache-2.0
// READABLE_VERSION is the sha256 of the readable passes' sources (#2348, the steward 12-26 01:10):
// a seeded readable text is served only under the key it was built with, so a change to a pass
// that leaves the version alone would serve an older emitter's text.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { READABLE_SOURCES, READABLE_VERSION, readableKey } from "./readable-version.js";

describe("READABLE_VERSION (#2348)", () => {
  it("is the sha256 of the readable passes' sources", () => {
    const src = dirname(fileURLToPath(import.meta.url));
    const h = createHash("sha256");
    for (const n of READABLE_SOURCES)
      h.update(n)
        .update("\0")
        .update(readFileSync(join(src, n)))
        .update("\0");
    expect(
      READABLE_VERSION,
      "a readable pass changed: run `node packages/duc/scripts/readable-version.mjs --write`",
    ).toBe(h.digest("hex"));
  });

  it("keys a text by everything it is made from", () => {
    const k = readableKey("f", "raw", [{ name: "f" }], { atoms: [] });
    expect(readableKey("f", "raw", [{ name: "f" }], { atoms: [] })).toBe(k);
    expect(readableKey("g", "raw", [{ name: "f" }], { atoms: [] })).not.toBe(k);
    expect(readableKey("f", "raw2", [{ name: "f" }], { atoms: [] })).not.toBe(k);
    expect(readableKey("f", "raw", [{ name: "g" }], { atoms: [] })).not.toBe(k);
    expect(readableKey("f", "raw", [{ name: "f" }], { atoms: [1] })).not.toBe(k);
  });
});
