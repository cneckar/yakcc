// SPDX-License-Identifier: Apache-2.0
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
//   a call between them is linked to the callee's contract. Refusals are the front end's and the
//   persist path's, with reasons.
//
// @decision DEC-CLI-SHAVE-RAISED-LIBC-001
// @title A raised unit's calls into the C library are linked to musl's atoms, stored with it
// @status accepted (#1652)
// @rationale
//   A unit's externals (`memcpy`, `malloc`) were names the conservation gate allowed, with no link:
//   the local store admitted the atoms, and a receiver refused them as not closed (zlib: 17 of 101
//   on `federation mirror`). The evidence already runs those calls as musl's (C_LIBRARY); the
//   registry now holds the same: each external musl defines, and what it calls, is persisted with
//   the unit as an atom of its own, and the unit's calls link to it. Their static data and startup
//   are read through the runtime's leaves (`__ykStatic`), as the unit's own statics are.

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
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

/** A comment's text: its markers, leading `*`s and rulers (`/* ====` lines) gone, one line. */
function commentText(lines: readonly string[]): string {
  return lines
    .map((l) =>
      l
        .replace(/^\s*(?:\/\*+|\/\/\/?!?|\*+(?!\/))/, "")
        .replace(/\*+\/\s*$/, "")
        .replace(/[=*\-#~]{4,}/g, ""),
    )
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The comment written directly above a C or C++ function's definition (its first line, or the line
 * before when that holds its return type alone, `static int\nname(…)`): a block comment ending
 * there, or the `//` lines there. Undefined when there is none.
 */
export function cComment(text: string, line: number): string | undefined {
  const lines = text.split("\n");
  let at = line - 2; // (the line above the definition's, 0-based)
  const lone = lines[at]?.trim() ?? "";
  if (lone !== "" && /^[A-Za-z_][\w\s*:<>,]*$/.test(lone) && !/[;{}]$/.test(lone)) at--;
  const above = lines[at]?.trim() ?? "";
  if (above.endsWith("*/")) {
    let start = at;
    while (start >= 0 && !(lines[start] ?? "").includes("/*")) start--;
    if (start < 0) return undefined;
    const body = lines.slice(start, at + 1);
    body[0] = (body[0] as string).slice((body[0] as string).indexOf("/*"));
    return commentText(body) || undefined;
  }
  if (above.startsWith("//")) {
    let start = at;
    while (start > 0 && (lines[start - 1] ?? "").trim().startsWith("//")) start--;
    return commentText(lines.slice(start, at + 1)) || undefined;
  }
  return undefined;
}

/**
 * A Rust function's `///` doc comment, found by its name in the crate's sources (rustc's IR carries
 * no source location without debug information): the lines above `fn <name>`, its attributes
 * (`#[no_mangle]`) skipped. Undefined when no source defines one function of that name.
 */
export function rustDoc(sources: readonly string[], name: string): string | undefined {
  const fn = new RegExp(
    `^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(?:(?:const|async|unsafe|extern\\s+"[^"]*")\\s+)*fn\\s+${name.replace(/\$/g, "\\$")}\\b`,
  );
  const found: string[] = [];
  for (const text of sources) {
    const lines = text.split("\n");
    lines.forEach((l, i) => {
      if (!fn.test(l)) return;
      let at = i - 1;
      while (at >= 0 && /^\s*#!?\[/.test(lines[at] ?? "")) at--;
      const doc: string[] = [];
      while (at >= 0 && /^\s*\/\/\/(?!\/)/.test(lines[at] ?? ""))
        doc.unshift(lines[at--] as string);
      found.push(commentText(doc));
    });
  }
  return found.length === 1 && found[0] !== "" ? found[0] : undefined;
}

/** A crate's or a Rust file's sources: the file, or the `.rs` files under the crate's `src`. */
function rustSources(path: string): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".") || e.name === "target") continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".rs")) files.push(p);
    }
  };
  try {
    if (statSync(path).isDirectory())
      walk(existsSync(join(path, "src")) ? join(path, "src") : path);
    else if (path.endsWith(".rs")) files.push(path);
  } catch {
    return [];
  }
  return files.map((f) => readFileSync(f, "utf8"));
}

/**
 * A raised unit's atoms: each function `export function <name>(…)` with its source's doc comment,
 * when it has one, then its C signature as its doc comment; the runtime leaves they use; and the
 * functions whose name is not an identifier, refused. (The doc's first sentence is the atom's
 * intent: the source's own words, `yakcc query` finding a function by them, #1652.)
 */
export function raisedAtoms(
  result: RaiseResult,
  path?: string,
): {
  atoms: { name: string; source: string }[];
  leaves: string[];
  refused: { name: string; reason: string }[];
} {
  const atoms: { name: string; source: string }[] = [];
  const refused: { name: string; reason: string }[] = [];
  const texts = new Map<string, string | undefined>();
  const textOf = (file: string): string | undefined => {
    if (!texts.has(file))
      try {
        texts.set(file, readFileSync(file, "utf8"));
      } catch {
        texts.set(file, undefined);
      }
    return texts.get(file);
  };
  const rust = result.language === "rust" && path !== undefined ? rustSources(path) : [];
  const sourceDoc = (fn: RaiseResult["functions"][number]): string | undefined => {
    if (result.language === "rust") return rustDoc(rust, fn.name);
    if (fn.source === undefined) return undefined;
    const text = textOf(fn.source.file);
    return text === undefined ? undefined : cComment(text, fn.source.line);
  };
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
    const own = sourceDoc(fn);
    const doc = `${own !== undefined ? `${own.replace(/[.\s]*$/, "")}. ` : ""}${fn.name}, a ${result.language} function${sig !== undefined ? `: ${sig}` : ""}.`;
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
  /** The C library's functions stored with the unit (its calls into musl, and what they call). */
  readonly library?: number;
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
    stored: readonly { readonly name: string; readonly merkleRoot?: string }[];
    refused: readonly { name: string; reason: string }[];
  }>,
  evidenceOf: (path: string, result: RaiseResult) => RaisedEvidence = raisedEvidence,
  storeUnit?: (unit: RaisedUnit) => Promise<void>,
  /** The unit's roots for the catalog (DEC-CLI-SHAVE-RAISED-ROOTS-001). */
  storeRoots?: (roots: readonly RaisedRoot[]) => Promise<void>,
): Promise<RaisedReport> {
  const result = raisePath(path);
  let evidenceSkipped: string | undefined;
  const refused = result.refused.map((r) => ({
    name: r.file !== undefined ? `${basename(r.file)}:${r.name}` : r.name,
    reason: `raise: ${(r.reason.split("\n")[0] ?? r.reason).slice(0, 160)}`,
  }));
  const unit = raisedAtoms(result, path);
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
  // What the unit calls from the C library is musl's (C_LIBRARY): those atoms, and what they call,
  // are stored with the unit, so its calls are linked and its closure is whole in any registry
  // (DEC-CLI-SHAVE-RAISED-LIBC-001). An external musl does not define stays a name the
  // conservation gate is told the atoms may use, like the runtime's leaves.
  const library = libraryAtoms(
    result.externals,
    new Set([...result.functions.map((f) => f.name), ...result.refused.map((r) => r.name)]),
  );
  const persisted = await persist([...atoms, ...library.atoms], result.language, [
    ...new Set([...unit.leaves, ...library.leaves, ...library.missing]),
  ]);
  refused.push(...persisted.refused);
  const libraryNames = new Set(library.atoms.map((a) => a.name));
  // The unit's statics and initializers, stored beside its functions (DEC-DUC-C-UNIT-RECORD-001):
  // what a function reading a static needs to be replayed elsewhere.
  if (storeUnit !== undefined) {
    const own = persisted.stored.filter((a) => !libraryNames.has(a.name));
    if (own.length > 0)
      await storeUnit({
        id: `${result.language}:${basename(path)}`,
        functions: own,
        statics: result.statics,
        initializers: result.initializers ?? [],
      });
  }
  if (storeRoots !== undefined)
    await storeRoots(
      raisedRoots(
        result,
        path,
        persisted.stored,
        new Map([...atoms, ...library.atoms].map((a) => [a.name, a.source])),
        libraryNames,
      ),
    );
  return {
    language: result.language,
    seen: result.counts.seen,
    raised: result.functions.length,
    stored: persisted.stored.filter((a) => !libraryNames.has(a.name)).length,
    conforming: atoms.filter((a) => "evidence" in a && a.evidence !== undefined).length,
    ...(evidenceSkipped !== undefined ? { evidenceSkipped } : {}),
    refused,
    externals: result.externals.length,
    library: persisted.stored.filter((a) => libraryNames.has(a.name)).length,
  };
}

/**
 * The C library's atoms a unit reaches (DEC-CLI-SHAVE-RAISED-LIBC-001): each external musl defines
 * (C_LIBRARY), and what those call, as atoms named for their functions, with the runtime leaves
 * they use; and the externals musl does not define. An external whose closure reaches a name the
 * unit itself defines is left out with its closure (the unit's function is not the library's), and
 * counted as missing.
 */
export function libraryAtoms(
  externals: readonly string[],
  unitNames: ReadonlySet<string>,
): { atoms: { name: string; source: string }[]; leaves: string[]; missing: string[] } {
  const sources = C_LIBRARY.atoms;
  const missing: string[] = [];
  const chosen = new Set<string>();
  for (const ext of [...externals].sort()) {
    if (Object.hasOwn(sources, ext) === false) {
      missing.push(ext);
      continue;
    }
    const closure = new Set<string>();
    const todo = [ext];
    while (todo.length > 0) {
      const name = todo.pop() as string;
      if (closure.has(name)) continue;
      closure.add(name);
      for (const m of (sources[name]?.source ?? "").matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)) {
        const callee = m[1] as string;
        if (callee !== "f" && Object.hasOwn(sources, callee)) todo.push(callee);
      }
    }
    if ([...closure].some((n) => unitNames.has(n))) {
      missing.push(ext);
      continue;
    }
    for (const n of closure) chosen.add(n);
  }
  const atoms = [...chosen].sort().map((name) => {
    const ts = (sources[name] as { source: string }).source;
    const renamed = ts.replace(/^export function f\(/m, `export function ${name}(`);
    return {
      name,
      source: `/** ${name}, a function of musl's C library. */\n${renamed.trim()}\n`,
    };
  });
  const leaves = [
    ...new Set(atoms.flatMap((a) => a.source.match(/\b__yk[A-Za-z0-9_]*\b/g) ?? [])),
  ].sort();
  return { atoms, leaves, missing };
}

/** A raised unit as its record is made from it (DEC-DUC-C-UNIT-RECORD-001). */
export interface RaisedUnit {
  readonly id: string;
  /** The unit's own functions stored (not the C library's), with their blocks. */
  readonly functions: readonly { readonly name: string; readonly merkleRoot?: string }[];
  readonly statics: RaiseResult["statics"];
  readonly initializers: readonly string[];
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
      // (In the C front end's encoding, said so: a receiver does not read it as the graph's values,
      // DEC-DUC-RECEIVE-EVIDENCE-ENCODING-001.)
      evidence: JSON.stringify(
        check.reproduced.map((v) => ({
          inputs: v.args,
          output: v.result,
          encoding: "c",
          signature: fv.signature,
        })),
      ),
      trustLevel: "conforming",
    });
  }
  return out;
}

/**
 * A raised unit's roots for the catalog (#1819, DEC-CLI-SHAVE-RAISED-ROOTS-001): each of its own
 * stored functions that no other function stored in the same shave calls (a call of itself does
 * not count), with its closure over the stored functions and the C library's atoms stored with it.
 *
 * @decision DEC-CLI-SHAVE-RAISED-ROOTS-001
 * @title A raised unit's uncalled functions are its roots in the catalog
 * @status accepted (#1819)
 * @rationale
 *   The root catalog (`yakcc roots`, `GET /v1/roots`, `yakcc_find_modules`) held only definitions
 *   of shaved TypeScript packages, so a function raised from C, C++, Rust or Python could be found
 *   by `query` but not listed with its graph root. A raised unit has no exports to read, so its
 *   entry points are the functions nothing else in it calls: what a caller outside would call. The
 *   catalog's package is the unit's file (a compilation database's or crate's directory). Its
 *   rendering holds what the front end knows: the name, the C signature's kinds, the doc comment
 *   and the name's words; not loops or effects, which it does not compute.
 */
export interface RaisedRoot {
  readonly name: string;
  /** The file it is defined in, relative to the unit's directory, or the unit's file. */
  readonly file: string;
  /** That file's path as the front end read it, when it says (#2130: source identity). */
  readonly sourcePath?: string;
  readonly line: number;
  readonly source: string;
  readonly merkleRoot?: string;
  readonly callees: readonly string[];
  /** The stored functions it reaches, not counting itself, sorted. */
  readonly closure: readonly string[];
  readonly closureChars: number;
  /** Each parameter's type, by its kind (C, C++, Rust); empty when not known. */
  readonly params: readonly string[];
  readonly returns: string | null;
  /** The parameters' names, when the source gives them (Python). */
  readonly paramNames?: readonly string[];
}

export function raisedRoots(
  result: RaiseResult,
  path: string,
  stored: readonly { readonly name: string; readonly merkleRoot?: string }[],
  sources: ReadonlyMap<string, string>,
  library: ReadonlySet<string>,
): RaisedRoot[] {
  const linksOf = new Map(result.functions.map((f) => [f.name, f.links]));
  const fnOf = new Map(result.functions.map((f) => [f.name, f]));
  const storedNames = new Set(stored.map((s) => s.name));
  const own = stored.filter((s) => !library.has(s.name));
  const called = new Set<string>();
  for (const s of own)
    for (const l of linksOf.get(s.name) ?? []) if (l !== s.name && !library.has(l)) called.add(l);
  const dir = statSync(path).isDirectory() ? path : dirname(path);
  const reach = (name: string): string[] => {
    const seen = new Set<string>();
    const stack = [...(linksOf.get(name) ?? [])];
    while (stack.length > 0) {
      const n = stack.pop() as string;
      if (n === name || seen.has(n) || !storedNames.has(n)) continue;
      seen.add(n);
      stack.push(...(linksOf.get(n) ?? []), ...libraryLinks(n, sources));
    }
    return [...seen].sort();
  };
  return own
    .filter((s) => !called.has(s.name))
    .map((s) => {
      const fn = fnOf.get(s.name);
      const closure = reach(s.name);
      const sig = fn?.signature;
      const file = fn?.source !== undefined ? relativeTo(dir, fn.source.file) : basename(path);
      return {
        name: s.name,
        file,
        ...(fn?.source !== undefined ? { sourcePath: resolve(fn.source.file) } : {}),
        line: fn?.source?.line ?? 0,
        source: sources.get(s.name) ?? "",
        ...(s.merkleRoot !== undefined ? { merkleRoot: s.merkleRoot } : {}),
        callees: [...new Set(linksOf.get(s.name) ?? [])]
          .filter((l) => l !== s.name && storedNames.has(l))
          .sort(),
        closure,
        closureChars: [s.name, ...closure].reduce((n, c) => n + (sources.get(c)?.length ?? 0), 0),
        params: sig?.params.map((p) => String(p)) ?? [],
        returns: sig?.ret !== undefined ? String(sig.ret) : null,
      };
    });
}

/** The names a C library atom's source calls (it has no RaisedFunction): its identifiers stored. */
function libraryLinks(name: string, sources: ReadonlyMap<string, string>): string[] {
  const src = sources.get(name);
  if (src === undefined) return [];
  return [...new Set(src.match(/\b[A-Za-z_][A-Za-z0-9_]*(?=\()/g) ?? [])].filter(
    (n) => n !== name && sources.has(n),
  );
}

function relativeTo(dir: string, file: string): string {
  const rel = relative(dir, file);
  return rel.startsWith("..") || isAbsolute(rel) ? basename(file) : rel;
}
