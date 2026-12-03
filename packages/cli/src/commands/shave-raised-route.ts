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

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import {
  C_LIBRARY,
  type NativeOriginal,
  type RaiseResult,
  checkVectors,
  compileCommands,
  differentialVectors,
  linkRaised,
} from "@yakcc/duc";
import { collectShaveSources } from "./shave-dir.js";

/** Paths the raised route takes: C and C++ sources, rustc's IR, a compilation database, a crate. */
const RAISED_FILE = /\.(c|cc|cpp|cxx|c\+\+|C|mm|ll|rs)$/;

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
const CXX_SOURCE = /\.(cc|cpp|cxx|c\+\+)$/;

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
  /** Atoms stored with the front end's vectors as their evidence (trust level `conforming`). */
  readonly conforming: number;
  /** Why no evidence was computed, when the original did not build. */
  readonly evidenceSkipped?: string;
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
    atoms: readonly {
      name: string;
      source: string;
      evidence?: { evidence: string; trustLevel: "conforming" };
    }[],
    language: "c" | "c++" | "rust",
    leaves: readonly string[],
  ) => Promise<{
    stored: readonly unknown[];
    refused: readonly { name: string; reason: string }[];
  }>,
  evidenceOf: (path: string, result: RaiseResult) => RaisedEvidence = raisedEvidence,
): Promise<RaisedReport> {
  const result = raisePath(path);
  let evidenceSkipped: string | undefined;
  const refused = result.refused.map((r) => ({
    name: r.file !== undefined ? `${basename(r.file)}:${r.name}` : r.name,
    reason: `raise: ${(r.reason.split("\n")[0] ?? r.reason).slice(0, 160)}`,
  }));
  const unit = raisedAtoms(result);
  refused.push(...unit.refused);
  // Each function's evidence (#1652 item 4): one that differs from its original is not stored.
  let evidence: RaisedEvidence = new Map();
  try {
    evidence = evidenceOf(path, result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    evidenceSkipped = `the native original did not build: ${(msg.split("\n")[0] ?? msg).slice(0, 160)}`;
  }
  let atoms = [];
  for (const a of unit.atoms) {
    const e = evidence.get(a.name);
    if (e !== undefined && "differs" in e) {
      refused.push({ name: a.name, reason: `evidence: ${e.differs}` });
      continue;
    }
    atoms.push(e !== undefined ? { ...a, evidence: e } : a);
  }
  // A function that calls one of the unit's that is not stored (refused by the front end, by its
  // evidence, or as not an identifier) cannot link that call: refused with the reason, and so on
  // up its callers, rather than left to the conservation gate as an unresolved name.
  const own = new Set([
    ...result.functions.map((f) => f.name),
    ...result.refused.map((r) => r.name),
  ]);
  const linksOf = new Map(result.functions.map((f) => [f.name, f.links]));
  for (let changed = true; changed; ) {
    changed = false;
    const kept = new Set(atoms.map((a) => a.name));
    const next = [];
    for (const a of atoms) {
      const missing = (linksOf.get(a.name) ?? []).find(
        (l) => l !== a.name && own.has(l) && !kept.has(l),
      );
      if (missing === undefined) next.push(a);
      else {
        refused.push({ name: a.name, reason: `calls ${missing}, which is not stored` });
        changed = true;
      }
    }
    atoms = next;
  }
  // The unit's externals (the C library's `memcpy`, `malloc`, …) are recorded, not refused: like
  // the runtime's leaves, they are names the conservation gate is told the atoms may use.
  const persisted = await persist(atoms, result.language, [...unit.leaves, ...result.externals]);
  refused.push(...persisted.refused);
  return {
    language: result.language,
    seen: result.counts.seen,
    raised: result.functions.length,
    stored: persisted.stored.length,
    conforming: atoms.filter((a) => "evidence" in a && a.evidence !== undefined).length,
    ...(evidenceSkipped !== undefined ? { evidenceSkipped } : {}),
    refused,
    externals: result.externals.length,
  };
}

/** What the front end's differential check said about each function, by atom name. */
export type RaisedEvidence = ReadonlyMap<
  string,
  { readonly evidence: string; readonly trustLevel: "conforming" } | { readonly differs: string }
>;

/** The original a raised path is built from natively, for its differential vectors. */
export function nativeOriginalOf(path: string): NativeOriginal | undefined {
  const isDir = statSync(path).isDirectory();
  if (isDir && existsSync(join(path, "Cargo.toml"))) return { kind: "cargo", dir: path };
  const db = isDir
    ? existsSync(join(path, "compile_commands.json"))
      ? join(path, "compile_commands.json")
      : undefined
    : basename(path) === "compile_commands.json"
      ? path
      : undefined;
  if (db !== undefined) {
    const entries = compileCommands(db);
    return {
      kind: "c",
      files: entries.map((e) => e.file),
      args: (f) => entries.find((e) => e.file === f)?.args ?? [],
    };
  }
  if (!isDir && path.endsWith(".ll")) return { kind: "llvm-ir", ir: [readFileSync(path, "utf8")] };
  if (!isDir && path.endsWith(".rs")) return { kind: "rust", file: path };
  if (!isDir)
    return {
      kind: "c",
      files: [path],
      args: ["-I", dirname(path), ...(CXX_SOURCE.test(path) ? ["-std=c++20"] : [])],
    };
  const files: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith(".") || e.name === "node_modules") continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (C_SOURCE.test(e.name)) files.push(p);
    }
  };
  walk(path);
  // (Compiled as raisePath raises it: C++ as C++20.)
  return {
    kind: "c",
    files: files.sort(),
    args: (f) => ["-I", dirname(f), "-I", path, ...(CXX_SOURCE.test(f) ? ["-std=c++20"] : [])],
  };
}

/**
 * The front end's evidence for a raised unit (#1652 item 4): each function of a scalar signature
 * run natively and as its atom on the same vectors. One that reproduces every vector has them as its
 * conformance evidence; one that does not differs from its original and is not stored. What the
 * unit calls from the C library is musl's (C_LIBRARY). Functions the front end gives no vectors
 * (records, a call outside the unit and the C library) are absent.
 */
export function raisedEvidence(path: string, result: RaiseResult): RaisedEvidence {
  const original = nativeOriginalOf(path);
  if (original === undefined) return new Map();
  // (What the unit calls from the C library, memcmp or malloc, is musl's, shaved: C_LIBRARY. Every
  // function stored is vectored, a method or an inline one too, not only the unit's roots.)
  const { vectors } = differentialVectors(original, result, {
    library: C_LIBRARY,
    only: result.functions.map((f) => f.name),
  });
  const linked = linkRaised(result, C_LIBRARY);
  const out = new Map<
    string,
    { evidence: string; trustLevel: "conforming" } | { differs: string }
  >();
  for (const fv of vectors) {
    if (fv.vectors.length === 0) continue;
    const check = checkVectors(linked, fv);
    if (check.failures.length > 0) {
      out.set(fv.name, {
        differs: `differs from the native original on ${check.failures.length} of ${fv.vectors.length} vectors`,
      });
      continue;
    }
    // (A vector outside the memory model, a garbage pointer dereferenced, is not evidence.)
    if (check.reproduced.length === 0) continue;
    out.set(fv.name, {
      evidence: JSON.stringify(check.reproduced.map((v) => ({ inputs: v.args, output: v.result }))),
      trustLevel: "conforming",
    });
  }
  return out;
}
