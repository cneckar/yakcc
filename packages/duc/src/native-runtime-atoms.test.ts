// SPDX-License-Identifier: Apache-2.0
// The runtime's atoms compiled in parts (#1681): which functions run only when the module is loaded.
import { describe, expect, it } from "vitest";
import { loadOnly } from "./native-runtime-atoms.js";

describe("the functions only the initializers call (#1681)", () => {
  const sources = new Map([
    ["__yk_init_flags", "function __yk_init_flags() { FlagsC1(flags); }"],
    ["FlagsC1", "function FlagsC1(p) { FlagC1(p, 1); FlagC1(p, 2); shared(p); }"],
    ["FlagC1", "function FlagC1(p, v) { p[0] = v; }"],
    ["shared", "function shared(p) { return p; }"],
    ["ToString", "function ToString(x) { return shared(x); }"],
    ["unused", "function unused() { return 0; }"],
  ]);

  it("are the initializers and what only they reach, transitively", () => {
    expect([...loadOnly(sources, ["__yk_init_flags"])].sort()).toEqual([
      "FlagC1",
      "FlagsC1",
      "__yk_init_flags",
    ]);
  });

  it("leave out a function anything else calls, and one nothing calls", () => {
    const once = loadOnly(sources, ["__yk_init_flags"]);
    expect(once.has("shared")).toBe(false);
    expect(once.has("unused")).toBe(false);
  });

  it("are none without initializers", () => {
    expect(loadOnly(sources, []).size).toBe(0);
  });
});
