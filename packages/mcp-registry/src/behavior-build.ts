/**
 * Build a package's behavior fingerprints at shave time (#1658).
 *
 * @decision DEC-MCP-BEHAVIOR-BUILD-001
 * @title Behavior fingerprints are recorded by `yakcc shave` and stored in the registry
 * @status decided (lane:reuse, #1658)
 * @rationale
 *   yakcc_check_duplicates compares new code with stored definitions' recorded outputs on fixed
 *   probe inputs (DEC-MCP-BEHAVIOR-001). Until #1658 that record came from a side file built by
 *   scripts/build-behavior-index.mjs out of B12's bench harness, which no install had. Here the
 *   same record is built from a shaved package's own sources: each source file is transpiled to
 *   CommonJS with its relative requires resolved within the package, every top-level function
 *   (exported or not, as B12's cards count them: a stored helper is reusable code) is loaded under the same sandbox rules as new code (no host globals, a timeout on
 *   every call; loadStored) and run on probeArgs(arity). The stored code goes into the fragment
 *   too, so stored roots can later be run on a caller's examples (B15). Source file keys are
 *   prefixed with the package name, so fragments of several packages merge into one index.
 *   Requires of packages outside the shaved one are not resolvable: such a file does not load
 *   and its roots get no fingerprint (they are left out rather than recorded wrong).
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { ts } from "ts-morph";
import {
  type BehaviorEntry,
  type BehaviorIndex,
  type StoredFile,
  call,
  loadStored,
  probeArgs,
} from "./behavior.js";

/** One definition to fingerprint: its file (relative to the package root) and name. */
export interface BehaviorDef {
  readonly file: string;
  readonly name: string;
  /** Its description, for text search (e.g. the root catalog's rendered name). */
  readonly text?: string;
  /** Its catalog id; defaults to `file#name`. */
  readonly id?: string;
  /** The root it is stored under, when it is a block of its own (an atom; #1342). */
  readonly root?: string;
}

/** A package's fingerprints: the behavior index's entries and stored files. */
export interface BehaviorBuild {
  readonly entries: readonly BehaviorEntry[];
  readonly files: Readonly<Record<string, StoredFile>>;
  /** Definitions that could not be fingerprinted, with why. */
  readonly skipped: readonly { readonly id: string; readonly reason: string }[];
}

const toPosix = (p: string): string => p.split(sep).join("/");

/** The names a source file declares at its top level (functions, classes, variables). */
export function topLevelNames(source: string): string[] {
  const sf = ts.createSourceFile("m.ts", source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const names: string[] = [];
  for (const st of sf.statements) {
    if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name)
      names.push(st.name.text);
    else if (ts.isVariableStatement(st))
      for (const d of st.declarationList.declarations)
        if (ts.isIdentifier(d.name)) names.push(d.name.text);
  }
  return names;
}

/** Where a relative require resolves inside the package (absolute path), or null. */
export function resolveInPackage(pkgRoot: string, fromFile: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null;
  const base = resolve(dirname(fromFile), spec);
  if (relative(pkgRoot, base).startsWith("..")) return null;
  const candidates = [
    base,
    `${base}.js`,
    `${base}.cjs`,
    `${base}.mjs`,
    `${base}.ts`,
    join(base, "index.js"),
    join(base, "index.ts"),
  ];
  // TypeScript sources import "./x.js" for a file that is "./x.ts".
  if (base.endsWith(".js")) candidates.push(`${base.slice(0, -3)}.ts`);
  return candidates.find((c) => existsSync(c) && statSync(c).isFile()) ?? null;
}

/**
 * The stored code of the given files and everything they require within the package: CommonJS,
 * ending with the pick of each file's top-level bindings. Keys are `${pkg}/${relative path}`.
 */
export function storedFiles(
  pkgRoot: string,
  pkg: string,
  files: readonly string[],
): Record<string, StoredFile> {
  const key = (abs: string): string => `${pkg}/${toPosix(relative(pkgRoot, abs))}`;
  const out: Record<string, StoredFile> = {};
  const todo = files.map((f) => resolve(pkgRoot, f));
  while (todo.length > 0) {
    const abs = todo.pop() as string;
    const k = key(abs);
    if (out[k]) continue;
    let source: string;
    try {
      source = readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    // A file the transpiler cannot emit is left out; its definitions get no fingerprint.
    let js: string;
    try {
      js = ts.transpileModule(source, {
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.CommonJS,
          allowJs: true,
          esModuleInterop: true,
        },
        fileName: abs,
      }).outputText;
    } catch {
      continue;
    }
    const pick = topLevelNames(source)
      .map(
        (n) =>
          `${JSON.stringify(n)}: (function(){ try { return ${n}; } catch (e) { return undefined; } })()`,
      )
      .join(",");
    const deps: Record<string, string> = {};
    for (const m of js.matchAll(/require\((["'])([^"']+)\1\)/g)) {
      const spec = m[2] as string;
      const target = resolveInPackage(pkgRoot, abs, spec);
      if (target) {
        deps[spec] = key(target);
        todo.push(target);
      }
    }
    out[k] = { js: `${js}\n;module.__picked = {${pick}};`, deps };
  }
  return out;
}

/** Fingerprint the given definitions of the package at pkgRoot. */
export function buildPackageBehavior(
  pkgRoot: string,
  pkg: string,
  defs: readonly BehaviorDef[],
): BehaviorBuild {
  const files = storedFiles(pkgRoot, pkg, [...new Set(defs.map((d) => d.file))]);
  const index: BehaviorIndex = { version: 1, entries: [], files };
  const entries: BehaviorEntry[] = [];
  const skipped: { id: string; reason: string }[] = [];
  for (const d of defs) {
    const id = d.id ?? `${d.file}#${d.name}`;
    const sourceFile = `${pkg}/${toPosix(d.file)}`;
    const f = loadStored(index, sourceFile, d.name);
    if (!f) {
      skipped.push({ id, reason: files[sourceFile] ? "not a loadable function" : "no source" });
      continue;
    }
    if (/^class\b/.test(Function.prototype.toString.call(f.fn))) {
      skipped.push({ id, reason: "class" });
      continue;
    }
    entries.push({
      id,
      pkg,
      name: d.name,
      sourceFile,
      arity: f.arity,
      text: d.text ?? "",
      probes: probeArgs(f.arity).map((args) => call(f, args)),
      examples: [],
      ...(d.root !== undefined ? { root: d.root } : {}),
    });
  }
  // Keep only the files the entries need (each entry's file and what it requires).
  const kept: Record<string, StoredFile> = {};
  const todo = entries.map((e) => e.sourceFile);
  while (todo.length > 0) {
    const k = todo.pop() as string;
    const file = files[k];
    if (!file || kept[k]) continue;
    kept[k] = file;
    todo.push(...Object.values(file.deps));
  }
  return { entries, files: kept, skipped };
}

/** Merge per-package fragments into one behavior index (later packages do not shadow earlier). */
export function mergeBehavior(
  fragments: readonly { readonly entries: string; readonly files: string }[],
): BehaviorIndex {
  const entries: BehaviorEntry[] = [];
  const files: Record<string, StoredFile> = {};
  for (const f of fragments) {
    entries.push(...(JSON.parse(f.entries) as BehaviorEntry[]));
    for (const [k, v] of Object.entries(JSON.parse(f.files) as Record<string, StoredFile>))
      files[k] ??= v;
  }
  return { version: 1, entries, files };
}
