// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { ALWAYS_LOADED, COMPACT_TOOLS, listedTools, servedTools } from "./tool-list.js";

describe("tools/list (#1854)", () => {
  it("marks the module tools to load upfront, and only them", () => {
    const tools = listedTools([
      { name: "yakcc_lookup", description: "lookup", inputSchema: {} },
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

describe("which tools are served (#2347)", () => {
  const all = [
    "yakcc_lookup",
    "yakcc_resolve",
    "yakcc_find_modules",
    "yakcc_get_module",
    "yakcc_feedback",
  ].map((name) => ({ name }));
  const names = (w: string | undefined) => servedTools(all, w).map((t) => t.name);

  it("serves the compact surface unset (#2347 change 2), and the old default for legacy", () => {
    expect(names(undefined)).toEqual(["yakcc_lookup", "yakcc_get_module"]);
    expect(names("")).toEqual(names(undefined));
    expect(names("default")).toEqual(names(undefined));
    expect(names("legacy")).toEqual([
      "yakcc_resolve",
      "yakcc_find_modules",
      "yakcc_get_module",
      "yakcc_feedback",
    ]);
  });

  it("serves the lookup and the fetch for compact", () => {
    expect(names("compact")).toEqual(["yakcc_lookup", "yakcc_get_module"]);
    expect([...COMPACT_TOOLS].sort()).toEqual(["yakcc_get_module", "yakcc_lookup"]);
  });

  it("serves every tool for all, the aliases included", () => {
    expect(names("all")).toEqual(all.map((t) => t.name));
  });

  it("serves a comma list of names, with or without the yakcc_ prefix", () => {
    expect(names("lookup, yakcc_feedback")).toEqual(["yakcc_lookup", "yakcc_feedback"]);
  });
});
