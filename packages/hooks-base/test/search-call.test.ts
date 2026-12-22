// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { searchCall } from "../src/search-call.js";

describe("searchCall (#2347)", () => {
  it("names the lookup on the default, compact and all surfaces", () => {
    for (const v of [undefined, "", "compact", "all", "default"])
      expect(searchCall({ YAKCC_MCP_TOOLS: v })).toBe("yakcc_lookup({ need, examples })");
  });
  it("names find_modules on the legacy surface, which serves no lookup", () => {
    expect(searchCall({ YAKCC_MCP_TOOLS: "legacy" })).toBe(
      "yakcc_find_modules({ spec: { need, examples } })",
    );
    expect(searchCall({ YAKCC_MCP_TOOLS: " Legacy " })).toContain("yakcc_find_modules");
  });
});
