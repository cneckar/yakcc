// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { ALWAYS_LOADED, listedTools } from "./tool-list.js";

describe("tools/list (#1854)", () => {
  it("marks the module tools to load upfront, and only them", () => {
    const tools = listedTools([
      { name: "yakcc_find_modules", description: "find", inputSchema: {} },
      { name: "yakcc_get_module", description: "get", inputSchema: {} },
      { name: "yakcc_resolve", description: "resolve", inputSchema: {} },
    ]);
    const marked = tools.filter((t) => "_meta" in t).map((t) => t.name);
    expect(marked.sort()).toEqual([...ALWAYS_LOADED].sort());
    for (const t of tools.filter((x) => ALWAYS_LOADED.has(x.name))) {
      expect(t).toMatchObject({ _meta: { "anthropic/alwaysLoad": true } });
      // Claude Code's limit for a tool loaded upfront.
      expect(t.description.length).toBeLessThan(4096);
    }
  });
});
