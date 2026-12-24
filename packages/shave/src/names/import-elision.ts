// SPDX-License-Identifier: Apache-2.0
// Which of a TypeScript module's imports run (the steward, cneckar/yakcc#2348 08:40 12-24).
//
// `tsc` drops an import specifier whose name no expression reads, and an import declaration whose
// specifiers are all dropped: the module is then neither run nor read. Whether it does is the
// package's compiler setting, not ours, so a module record follows, in order:
//   1. the package's tsconfig, where it sets `verbatimModuleSyntax` or `preserveValueImports` (every
//      import that is not type-only is kept) or `importsNotUsedAsValues` "preserve"/"error" (names
//      dropped as by default, every declaration still run);
//   2. the compiled JavaScript the package ships for the module, found by a source map of that one
//      source: a declaration is kept exactly when the compiled file requests its module;
//   3. otherwise the compiler's default, and the record says it was assumed.
// `import type` and `import { type X }` are dropped always. The default is TypeScript's own:
// `transpileModule` elides as `tsc` does, by what a value position reads, without types.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { ts } from "ts-morph";

/** How a module's imports were decided. */
export type ElisionBasis = "tsconfig" | "compiled" | "assumed";

export interface ImportElision {
  readonly basis: ElisionBasis;
  /**
   * For each import declaration of the module, in source order (type-only ones included), whether
   * it runs its module, and the local names it binds that are kept.
   */
  readonly declarations: readonly {
    readonly runs: boolean;
    readonly locals: ReadonlySet<string>;
  }[];
}

/** A TypeScript source, not a declaration file. */
export function isTypeScriptSource(file: string): boolean {
  return /\.(?:c|m)?tsx?$/.test(file) && !/\.d\.(?:c|m)?ts$/.test(file);
}

/** The nearest directory at or above `dir` that holds a package.json, if any. */
function packageDirOf(dir: string): string | undefined {
  for (let d = dir; ; d = dirname(d)) {
    if (existsSync(join(d, "package.json"))) return d;
    if (dirname(d) === d) return undefined;
  }
}

type Setting = "verbatim" | "preserve-declarations" | undefined;

/** The import setting of a tsconfig file and the files it extends within reach, if one is set. */
function settingOf(configPath: string, depth = 0): Setting | "unknown" {
  if (depth > 8) return "unknown";
  let text: string;
  try {
    text = readFileSync(configPath, "utf8");
  } catch {
    return "unknown";
  }
  const parsed = ts.parseConfigFileTextToJson(configPath, text);
  if (parsed.error !== undefined || typeof parsed.config !== "object" || parsed.config === null)
    return "unknown";
  const options = (parsed.config as { compilerOptions?: Record<string, unknown> }).compilerOptions;
  if (options?.verbatimModuleSyntax === true || options?.preserveValueImports === true)
    return "verbatim";
  const notUsed = options?.importsNotUsedAsValues;
  if (typeof notUsed === "string" && /^(?:preserve|error)$/i.test(notUsed))
    return "preserve-declarations";
  if (
    options !== undefined &&
    ("verbatimModuleSyntax" in options || "importsNotUsedAsValues" in options)
  )
    return undefined;
  // `extends`: a relative file is read; a package's shared config is not here to read.
  const ext = (parsed.config as { extends?: unknown }).extends;
  const bases = typeof ext === "string" ? [ext] : Array.isArray(ext) ? ext : [];
  let found: Setting | "unknown" = undefined;
  for (const b of bases) {
    if (typeof b !== "string") continue;
    if (!b.startsWith(".")) {
      found = "unknown";
      continue;
    }
    const at = resolve(dirname(configPath), b);
    const s = settingOf(existsSync(at) ? at : `${at}.json`, depth + 1);
    if (s !== undefined) found = s;
  }
  return found;
}

/** The tsconfig that governs a file: the nearest one at or above it, within its package. */
function tsconfigSetting(file: string): Setting | "unknown" | "none" {
  const pkgDir = packageDirOf(dirname(file));
  for (let d = dirname(file); ; d = dirname(d)) {
    const at = join(d, "tsconfig.json");
    if (existsSync(at)) return settingOf(at);
    if (d === pkgDir || dirname(d) === d) return "none";
  }
}

const MAX_MAPS = 4000;
const compiledCache = new Map<string, Map<string, string>>();

/** Each source a package compiles one to one, to its compiled file, by the package's source maps. */
function compiledFiles(pkgDir: string): Map<string, string> {
  const cached = compiledCache.get(pkgDir);
  if (cached !== undefined) return cached;
  const out = new Map<string, string>();
  const twice = new Set<string>();
  let seen = 0;
  const walk = (dir: string) => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (seen >= MAX_MAPS) return;
      const at = join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== "node_modules" && !e.name.startsWith(".")) walk(at);
        continue;
      }
      if (!/\.(?:c|m)?js\.map$/.test(e.name)) continue;
      seen++;
      let map: { sources?: unknown; sourceRoot?: unknown; file?: unknown };
      try {
        map = JSON.parse(readFileSync(at, "utf8"));
      } catch {
        continue;
      }
      // One source only: a bundle's map has many, and a bundle inlines what it imports.
      if (!Array.isArray(map.sources) || map.sources.length !== 1) continue;
      const [only] = map.sources;
      if (typeof only !== "string") continue;
      const root = typeof map.sourceRoot === "string" ? map.sourceRoot : "";
      const source = resolve(dir, root, only);
      const compiled = at.slice(0, -".map".length);
      if (!existsSync(compiled)) continue;
      if (out.has(source) && out.get(source) !== compiled) twice.add(source);
      else out.set(source, compiled);
    }
  };
  walk(pkgDir);
  for (const s of twice) out.delete(s);
  compiledCache.set(pkgDir, out);
  return out;
}

/** A module specifier as compiled and source files both write it: no extension, no `/index`. */
function sameModule(spec: string): string {
  return spec.replace(/\.(?:c|m)?(?:j|t)sx?$/, "").replace(/\/index$/, "");
}

/** The module specifiers a compiled file requests: ESM imports and re-exports, and `require`s. */
function requestedBy(compiled: string): Set<string> | undefined {
  let text: string;
  try {
    text = readFileSync(compiled, "utf8");
  } catch {
    return undefined;
  }
  const sf = ts.createSourceFile(compiled, text, ts.ScriptTarget.Latest, true);
  const out = new Set<string>();
  const visit = (n: ts.Node) => {
    if (
      (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) &&
      n.moduleSpecifier !== undefined &&
      ts.isStringLiteral(n.moduleSpecifier)
    )
      out.add(sameModule(n.moduleSpecifier.text));
    else if (
      ts.isCallExpression(n) &&
      ts.isIdentifier(n.expression) &&
      n.expression.text === "require" &&
      n.arguments.length === 1 &&
      ts.isStringLiteral(n.arguments[0] as ts.Expression)
    )
      out.add(sameModule((n.arguments[0] as ts.StringLiteral).text));
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

interface SourceImport {
  readonly spec: string;
  readonly typeOnly: boolean;
  readonly bare: boolean;
  /** Local names it binds as values (a type-only specifier's excluded). */
  readonly locals: readonly string[];
}

function importsOf(sf: ts.SourceFile): SourceImport[] {
  const out: SourceImport[] = [];
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
    const clause = st.importClause;
    const locals: string[] = [];
    if (clause !== undefined && !clause.isTypeOnly) {
      if (clause.name !== undefined) locals.push(clause.name.text);
      const nb = clause.namedBindings;
      if (nb !== undefined && ts.isNamespaceImport(nb)) locals.push(nb.name.text);
      else if (nb !== undefined)
        for (const el of nb.elements) if (!el.isTypeOnly) locals.push(el.name.text);
    }
    out.push({
      spec: st.moduleSpecifier.text,
      typeOnly: clause?.isTypeOnly === true,
      bare: clause === undefined,
      locals,
    });
  }
  return out;
}

/**
 * Which of a TypeScript module's imports run, and which names they bind; undefined for a file that
 * is not a TypeScript source (its imports are as written). `path` is the module's file on disk, for
 * its package's tsconfig and compiled files.
 */
export function importElision(path: string, source: string): ImportElision | undefined {
  if (!isTypeScriptSource(path)) return undefined;
  const sf = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const imports = importsOf(sf);
  // The package's settings and compiled files are read from disk only for a file with a place there.
  const onDisk = isAbsolute(path);
  const setting = onDisk ? tsconfigSetting(path) : "none";
  if (setting === "verbatim")
    return {
      basis: "tsconfig",
      declarations: imports.map((i) => ({ runs: !i.typeOnly, locals: new Set(i.locals) })),
    };
  // The names a value position reads, as `tsc` elides by default.
  const out = ts.transpileModule(source, {
    fileName: path.replace(/^.*[\\/]/, ""),
    reportDiagnostics: false,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ESNext,
      jsx: ts.JsxEmit.Preserve,
      isolatedModules: true,
      verbatimModuleSyntax: false,
    },
  });
  const read = new Set<string>();
  for (const i of importsOf(ts.createSourceFile("out.js", out.outputText, ts.ScriptTarget.Latest)))
    for (const l of i.locals) read.add(l);
  const kept = (i: SourceImport) => new Set(i.locals.filter((l) => read.has(l)));
  if (setting === "preserve-declarations")
    return {
      basis: "tsconfig",
      declarations: imports.map((i) => ({ runs: !i.typeOnly, locals: kept(i) })),
    };
  const pkgDir = onDisk ? packageDirOf(dirname(path)) : undefined;
  const compiled = pkgDir !== undefined ? compiledFiles(pkgDir).get(resolve(path)) : undefined;
  const requested = compiled !== undefined ? requestedBy(compiled) : undefined;
  if (requested !== undefined)
    return {
      basis: "compiled",
      declarations: imports.map((i) => {
        const runs = !i.typeOnly && requested.has(sameModule(i.spec));
        return { runs, locals: runs ? kept(i) : new Set<string>() };
      }),
    };
  return {
    basis: "assumed",
    declarations: imports.map((i) => {
      const locals = kept(i);
      return { runs: !i.typeOnly && (i.bare || locals.size > 0), locals };
    }),
  };
}
