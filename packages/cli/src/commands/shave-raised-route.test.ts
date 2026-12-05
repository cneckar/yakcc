// SPDX-License-Identifier: MIT
// shaveRaisedPath (#1652): a function calling one of its unit's that is not stored (the front
// end refused it, or its evidence differs) is refused with that reason, up its callers, rather
// than left to the conservation gate as an unresolved name.
import type { RaiseResult } from "@yakcc/duc";
import { describe, expect, it } from "vitest";
import { libraryAtoms, shaveRaisedPath } from "./shave-raised-route.js";

const fn = (name: string, links: string[]) => ({
  name,
  typescript: "export function f(): number {\n  return 0;\n}\n",
  links,
});

describe("shaveRaisedPath: callers of what is not stored", () => {
  it("refuses them, transitively, with the callee named", async () => {
    const result = {
      language: "c",
      functions: [
        fn("leaf", []),
        fn("calls_refused", ["broken"]),
        fn("calls_caller", ["calls_refused", "leaf"]),
        fn("differs", []),
        fn("calls_differs", ["differs", "memcpy"]),
        fn("fine", ["leaf", "memcpy"]),
      ],
      roots: [],
      refused: [{ name: "broken", reason: "the statement GCCAsmStmt is not raised yet" }],
      statics: new Map(),
      externals: ["memcpy"],
      counts: { seen: 7, roots: 7 },
    } as unknown as RaiseResult;
    let persisted: string[] = [];
    const report = await shaveRaisedPath(
      "unit.c",
      () => result,
      async (atoms) => {
        persisted = atoms.map((a) => a.name);
        return { stored: atoms, refused: [] };
      },
      () =>
        new Map([["differs", { differs: "differs from the native original on 3 of 3 vectors" }]]),
    );
    // memcpy, which the unit calls and does not define, is musl's: stored with it, and linked
    // (DEC-CLI-SHAVE-RAISED-LIBC-001). It is not counted as the unit's.
    expect(persisted.sort()).toEqual(["fine", "leaf", "memcpy"]);
    expect(report.stored).toBe(2);
    expect(report.library).toBe(1);
    expect(report.refused.map((r) => `${r.name}: ${r.reason}`)).toEqual([
      "broken: raise: the statement GCCAsmStmt is not raised yet",
      "differs: evidence: differs from the native original on 3 of 3 vectors",
      "calls_refused: calls broken, which is not stored",
      "calls_differs: calls differs, which is not stored",
      "calls_caller: calls calls_refused, which is not stored",
    ]);
  });
});

describe("libraryAtoms (DEC-CLI-SHAVE-RAISED-LIBC-001)", () => {
  it("gives musl's functions a unit calls, with what they call, named for themselves", () => {
    const lib = libraryAtoms(["malloc", "memcpy", "not_in_musl"], new Set(["unit_fn"]));
    const names = lib.atoms.map((a) => a.name);
    expect(names).toContain("malloc");
    expect(names).toContain("memcpy");
    // malloc's closure: its helpers, and the system calls it makes, through leaves.
    expect(names.length).toBeGreaterThan(10);
    for (const a of lib.atoms) expect(a.source).toContain(`export function ${a.name}(`);
    expect(lib.leaves.every((l) => l.startsWith("__yk"))).toBe(true);
    expect(lib.missing).toEqual(["not_in_musl"]);
  });

  it("leaves out an external whose closure reaches a name the unit defines", () => {
    const lib = libraryAtoms(["memcpy", "calloc"], new Set(["memset"]));
    expect(lib.atoms.map((a) => a.name)).toEqual(["memcpy"]);
    expect(lib.missing).toEqual(["calloc"]);
  });
});
