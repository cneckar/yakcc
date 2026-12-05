// SPDX-License-Identifier: Apache-2.0
// shaveRaisedPath (#1652): a function calling one of its unit's that is not stored (the front
// end refused it, or its evidence differs) is refused with that reason, up its callers, rather
// than left to the conservation gate as an unresolved name.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RaiseResult } from "@yakcc/duc";
import { describe, expect, it } from "vitest";
import {
  cComment,
  libraryAtoms,
  raisedAtoms,
  rustDoc,
  shaveRaisedPath,
} from "./shave-raised-route.js";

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

describe("a raised atom's doc: its source's own comment, then its C signature (#1652)", () => {
  it("reads the comment directly above a C definition, its rulers and markers dropped", () => {
    const zlib = [
      "/* ===========================================================================",
      " * Check if the data type is TEXT or BINARY, using the following algorithm:",
      " */",
      "local int detect_data_type(deflate_state *s) {",
    ].join("\n");
    expect(cComment(zlib, 4)).toBe(
      "Check if the data type is TEXT or BINARY, using the following algorithm:",
    );
    // (Its return type on the line before: GNU's style.)
    expect(cComment("// Adds one.\n// Wraps.\nstatic int\ninc(int x)\n{", 4)).toBe(
      "Adds one. Wraps.",
    );
    // (A comment that ends a line further up is another's, or a section's.)
    expect(cComment("/* the section */\n\nint f(void) {", 3)).toBeUndefined();
    expect(cComment("int g;\nint f(void) {", 2)).toBeUndefined();
  });

  it("reads a Rust function's /// lines by its name, its attributes skipped", () => {
    const lib = [
      "/// Fletcher-16 checksum of a byte buffer.",
      "/// Sums modulo 255.",
      "#[no_mangle]",
      'pub extern "C" fn fletcher16(data: *const u8, len: usize) -> u16 {',
      "}",
      "#[no_mangle]",
      'pub extern "C" fn gcd(a: u64, b: u64) -> u64 { a }',
      "//// not a doc",
      "fn quiet() {}",
    ].join("\n");
    expect(rustDoc([lib], "fletcher16")).toBe(
      "Fletcher-16 checksum of a byte buffer. Sums modulo 255.",
    );
    expect(rustDoc([lib], "gcd")).toBeUndefined();
    expect(rustDoc([lib], "quiet")).toBeUndefined();
    // (Two functions of the name: neither is known to be the atom's.)
    expect(rustDoc([lib, lib], "fletcher16")).toBeUndefined();
  });

  it("puts the comment first, so that it is the atom's intent", () => {
    const dir = mkdtempSync(join(tmpdir(), "yakcc-raised-doc-"));
    try {
      writeFileSync(
        join(dir, "lib.rs"),
        '/// Greatest common divisor.\n#[no_mangle]\npub extern "C" fn gcd(a: u64, b: u64) -> u64 { a }\n',
      );
      const result = {
        language: "rust",
        functions: [
          {
            name: "gcd",
            typescript: "export function f(a: bigint, b: bigint): bigint {\n  return a;\n}\n",
            links: [],
            signature: { spelled: "uint64_t (uint64_t, uint64_t)" },
          },
        ],
      } as unknown as RaiseResult;
      const [atom] = raisedAtoms(result, join(dir, "lib.rs")).atoms;
      expect(atom?.source.split("\n")[0]).toBe(
        "/** Greatest common divisor. gcd, a rust function: uint64_t (uint64_t, uint64_t). */",
      );
      expect(raisedAtoms(result).atoms[0]?.source.split("\n")[0]).toBe(
        "/** gcd, a rust function: uint64_t (uint64_t, uint64_t). */",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
