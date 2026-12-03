// SPDX-License-Identifier: MIT
//
// shave-raised-route.ts — `yakcc shave` of C, C++ and Rust (#1652): a front end raises, shave
// decomposes.
//
// @decision DEC-CLI-SHAVE-RAISED-ROUTE-001
// @title A raised unit is persisted function by function, each under its own name, calls linked
// @status accepted (#1652)
// @rationale
//   `raisePath` (@yakcc/duc, lane:c) gives each function of a C/C++ file, a compilation database,
//   a Cargo crate or rustc's IR as the TypeScript of its atom (`export function f(…)`), calling the
//   others by their C names. Each function, renamed to its own name with its C signature as its doc
//   comment, is persisted as one atom by shave's persistRaisedUnit (DEC-SHAVE-RAISED-ATOMS-001):
//   intent, contract, the conservation gate, storeBlock keyed on its graph, storeDucImplementation;
//   a call between them is linked to the callee's contract. Names nothing here defines (the C
//   library's) stay unlinked. Refusals are the front end's and the persist path's, with reasons.

import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { RaiseResult } from "@yakcc/duc";
import { collectShaveSources } from "./shave-dir.js";

/** Paths the raised route takes: C and C++ sources, rustc's IR, a compilation database, a crate. */
const RAISED_FILE = /\.(c|cc|cpp|cxx|c\+\+|C|mm|ll)$/;

/** Whether `yakcc shave <path>` goes through a front end's `raise` rather than the TS walk. */
export function isRaisedInput(path: string): boolean {
  try {
    if (statSync(path).isDirectory()) {
      if (existsSync(join(path, "Cargo.toml")) || existsSync(join(path, "compile_commands.json")))
        return true;
      // A directory of C and C++ sources, with no TypeScript, JavaScript or Python of its own.
      const { ts, py } = collectShaveSources(path);
      return ts.length === 0 && py.length === 0 && hasCSources(path);
    }
  } catch {
    return false;
  }
  return basename(path) === "compile_commands.json" || RAISED_FILE.test(extname(path) || path);
}

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

const C_SOURCE = /\.(c|cc|cpp|cxx|c\+\+)$/;

function hasCSources(dir: string): boolean {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".") || e.name === "node_modules") continue;
    if (e.isFile() && C_SOURCE.test(e.name)) return true;
    if (e.isDirectory() && hasCSources(join(dir, e.name))) return true;
  }
  return false;
}

/**
 * A raised unit's atoms: each function `export function <name>(…)` with its C signature as its doc
 * comment, the runtime leaves they use, and the functions whose name is not an identifier, refused.
 */
export function raisedAtoms(result: RaiseResult): {
  atoms: { name: string; source: string }[];
  leaves: string[];
  refused: { name: string; reason: string }[];
} {
  const atoms: { name: string; source: string }[] = [];
  const refused: { name: string; reason: string }[] = [];
  for (const fn of result.functions) {
    if (!IDENT.test(fn.name)) {
      refused.push({ name: fn.name, reason: "shave: the name is not a TypeScript identifier" });
      continue;
    }
    const renamed = fn.typescript.replace(/^export function f\(/m, `export function ${fn.name}(`);
    if (renamed === fn.typescript) {
      refused.push({ name: fn.name, reason: "shave: not an `export function f` atom" });
      continue;
    }
    const sig = fn.signature?.spelled;
    const doc = `${fn.name}, a ${result.language} function${sig !== undefined ? `: ${sig}` : ""}.`;
    atoms.push({
      name: fn.name,
      source: `/** ${doc.replace(/\*\//g, "* /")} */\n${renamed.trim()}\n`,
    });
  }
  // The C memory model's leaves (`__ykLoad32`, `__ykNumToBig`, …) are the runtime's primitives.
  const leaves = [
    ...new Set(atoms.flatMap((a) => a.source.match(/\b__yk[A-Za-z0-9_]*\b/g) ?? [])),
  ].sort();
  return { atoms, leaves, refused };
}

/** The counts a raised shave reports. */
export interface RaisedReport {
  readonly language: string;
  readonly seen: number;
  readonly raised: number;
  readonly stored: number;
  readonly refused: readonly { readonly name: string; readonly reason: string }[];
  readonly externals: number;
}

/**
 * Raise a path and persist its functions with `persist` (one atom each, DEC-SHAVE-RAISED-ATOMS-001).
 * Throws when the front end cannot read the input at all (no clang, a build error).
 */
export async function shaveRaisedPath(
  path: string,
  raisePath: (path: string) => RaiseResult,
  persist: (
    atoms: readonly { name: string; source: string }[],
    language: "c" | "c++" | "rust",
    leaves: readonly string[],
  ) => Promise<{
    stored: readonly unknown[];
    refused: readonly { name: string; reason: string }[];
  }>,
): Promise<RaisedReport> {
  const result = raisePath(path);
  const refused = result.refused.map((r) => ({
    name: r.file !== undefined ? `${basename(r.file)}:${r.name}` : r.name,
    reason: `raise: ${(r.reason.split("\n")[0] ?? r.reason).slice(0, 160)}`,
  }));
  const unit = raisedAtoms(result);
  refused.push(...unit.refused);
  // The unit's externals (the C library's `memcpy`, `malloc`, …) are recorded, not refused: like
  // the runtime's leaves, they are names the conservation gate is told the atoms may use.
  const persisted = await persist(unit.atoms, result.language, [
    ...unit.leaves,
    ...result.externals,
  ]);
  refused.push(...persisted.refused);
  return {
    language: result.language,
    seen: result.counts.seen,
    raised: result.functions.length,
    stored: persisted.stored.length,
    refused,
    externals: result.externals.length,
  };
}
