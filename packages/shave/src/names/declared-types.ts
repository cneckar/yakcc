// SPDX-License-Identifier: Apache-2.0
/**
 * A JavaScript root typed from its package's own declarations (#2348, DEC-SHAVE-DECLARED-TYPES-001).
 *
 * @decision DEC-SHAVE-DECLARED-TYPES-001
 * @title A JavaScript root is shaved with the parameter and return types its package declares
 * @status accepted (#2348)
 * @rationale
 *   An exported function of a JavaScript file has no types in its source, so its contract said
 *   `unknown` for each parameter and the emit wrote `(x: any)`, though the package's own `.d.ts`
 *   declares `(local: string) => string` and admission checks the body against that. Writing the
 *   declared types at emit alone would change the graph: a parameter declared a primitive lifts with
 *   the label `:prim` (#1370), and operators on it then skip the ordering an object's conversion
 *   would need. That is meaning, so it stays in identity; the declaration is instead applied when
 *   the root is shaved. Its source is given the declared types (`function f(local: string): string`),
 *   from which the contract takes its types and the lifter its graph, and the emit writes the
 *   contract's types, which lift back to the same graph.
 *
 *   Where the declaration is read, as the starter pack's surface stage reads it: a `.d.ts` beside
 *   the root's file, one the package's `exports` map or `main`/`types` pair with it, else the
 *   package's types entry for its main file. The root is matched by its names: its own, and those
 *   its module exports it under (`default` and `=`: the module's own export). Only a declaration of
 *   exactly one call signature, with no type parameters, is applied; a parameter declared `any`, or
 *   with no type, stays untyped, and so does the root when its parameters and the declaration's do
 *   not correspond one to one (count, rest). A root whose typed source does not lift keeps its
 *   untyped one.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ts } from "ts-morph";
import type { RootName } from "./root-names.js";

/** One declared parameter: its type as TypeScript writes it, and whether it is optional or rest. */
export interface DeclaredParameter {
  readonly type: string | undefined;
  readonly optional: boolean;
  readonly rest: boolean;
}

/** A root's declared call signature. `returns` undefined: the return is not typed. */
export interface DeclaredSignature {
  readonly params: readonly DeclaredParameter[];
  readonly returns: string | undefined;
}

const OPTIONS: ts.CompilerOptions = {
  noEmit: true,
  skipLibCheck: true,
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  allowJs: false,
};

const readJson = (file: string): Record<string, unknown> | undefined => {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
};

/** The declaration file of a JavaScript file beside it (`x.d.ts` for `x.js`), if there is one. */
export function besideDeclaration(file: string): string | undefined {
  const base = file.replace(/\.(c|m)?js$/, "");
  for (const ext of [".d.ts", ".d.cts", ".d.mts"]) if (existsSync(base + ext)) return base + ext;
  return undefined;
}

/**
 * The declaration file the package pairs with a JavaScript file in another directory: a conditions
 * object of its `exports` map naming `types: T` beside a file F types F's directory from T's, as
 * `main` beside `types` does.
 */
function pairedDeclaration(pkgRoot: string, file: string): string | undefined {
  const pkg = readJson(join(pkgRoot, "package.json"));
  if (pkg === undefined) return undefined;
  const pairs: [string, string][] = [];
  const walk = (e: unknown): void => {
    if (e === null || typeof e !== "object") return;
    if (Array.isArray(e)) {
      for (const x of e) walk(x);
      return;
    }
    const o = e as Record<string, unknown>;
    if (typeof o.types === "string")
      for (const k of ["default", "require", "import", "node"])
        if (typeof o[k] === "string") pairs.push([o[k] as string, o.types]);
    for (const v of Object.values(o)) walk(v);
  };
  walk(pkg.exports);
  const types = pkg.types ?? pkg.typings;
  if (typeof pkg.main === "string" && typeof types === "string") pairs.push([pkg.main, types]);
  for (const [js, dts] of pairs) {
    const jsDir = dirname(join(pkgRoot, js));
    const dtsDir = dirname(join(pkgRoot, dts));
    if (jsDir === dtsDir || !file.startsWith(`${jsDir}/`)) continue;
    const found = besideDeclaration(join(dtsDir, file.slice(jsDir.length + 1)));
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The package's main JavaScript file and its types entry, when it has both. */
function mainTypes(pkgRoot: string): { main: string; types: string } | undefined {
  const pkg = readJson(join(pkgRoot, "package.json"));
  if (pkg === undefined) return undefined;
  const pick = (e: unknown, js: boolean): string | undefined => {
    if (typeof e === "string")
      return js === /\.(c|m)?js$/.test(e) && (js || /\.d\.[cm]?ts$/.test(e)) ? e : undefined;
    if (e === null || typeof e !== "object") return undefined;
    if (Array.isArray(e)) return e.map((x) => pick(x, js)).find((x) => x !== undefined);
    const o = e as Record<string, unknown>;
    for (const k of js
      ? ["require", "node", "import", "default"]
      : ["types", "require", "node", "import", "default"])
      if (k in o) {
        const v = pick(o[k], js);
        if (v !== undefined) return v;
      }
    return undefined;
  };
  const ex = pkg.exports;
  const dot =
    ex !== undefined && ex !== null && typeof ex === "object" && !Array.isArray(ex) && "." in ex
      ? (ex as Record<string, unknown>)["."]
      : ex;
  const main = pick(dot, true) ?? (typeof pkg.main === "string" ? pkg.main : "index.js");
  const types =
    pick(dot, false) ??
    (typeof pkg.types === "string" ? pkg.types : undefined) ??
    (typeof pkg.typings === "string" ? pkg.typings : undefined) ??
    "index.d.ts";
  const mainFile = resolve(pkgRoot, main);
  const typesFile = resolve(pkgRoot, types);
  return existsSync(typesFile) ? { main: mainFile, types: typesFile } : undefined;
}

/**
 * For a package that ships no declarations: `@types/<name>` installed beside it, where a TypeScript
 * project would resolve it (each `node_modules` above the package), typing its main file.
 */
function definitelyTypedMain(pkgRoot: string): { main: string; types: string } | undefined {
  const pkg = readJson(join(pkgRoot, "package.json"));
  const name = typeof pkg?.name === "string" ? pkg.name : undefined;
  if (name === undefined) return undefined;
  const typesName = `@types/${name.startsWith("@") ? name.slice(1).replace("/", "__") : name}`;
  for (let dir = dirname(pkgRoot); ; dir = dirname(dir)) {
    const base = dir.endsWith("node_modules") ? dir : join(dir, "node_modules");
    const at = join(base, typesName);
    if (existsSync(join(at, "package.json"))) {
      const types = mainTypes(at)?.types;
      const main = typeof pkg?.main === "string" ? pkg.main : "index.js";
      if (types !== undefined) return { main: resolve(pkgRoot, main), types };
    }
    if (dirname(dir) === dir) return undefined;
  }
}

/** The declaration file a JavaScript file of the package is declared by, if it has one. */
export function declarationOf(pkgRoot: string, file: string): string | undefined {
  const abs = resolve(pkgRoot, file);
  const found = besideDeclaration(abs) ?? pairedDeclaration(pkgRoot, abs);
  if (found !== undefined) return found;
  const mt = mainTypes(pkgRoot) ?? definitelyTypedMain(pkgRoot);
  const same = (a: string, b: string) =>
    a.replace(/\.(c|m)?js$/, "") === b.replace(/\.(c|m)?js$/, "");
  return mt !== undefined && same(mt.main, abs) ? mt.types : undefined;
}

/** A declaration file's exported call signatures, by export name (`=` for `export =`). */
function exportedSignatures(dts: string): Map<string, DeclaredSignature | null> {
  const out = new Map<string, DeclaredSignature | null>();
  const program = ts.createProgram([dts], OPTIONS);
  const checker = program.getTypeChecker();
  const sf = program.getSourceFile(dts);
  const module = sf === undefined ? undefined : checker.getSymbolAtLocation(sf);
  if (sf === undefined || module === undefined) return out;
  const resolved = (s: ts.Symbol): ts.Symbol =>
    s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s;
  const signatureOf = (symbol: ts.Symbol): DeclaredSignature | null => {
    const decl = symbol.valueDeclaration ?? symbol.declarations?.[0];
    if (decl === undefined) return null;
    const sigs = checker.getTypeOfSymbolAtLocation(symbol, decl).getCallSignatures();
    // One call signature with no type parameters: overloads and generics are not one surface.
    const sig = sigs.length === 1 ? sigs[0] : undefined;
    if (sig === undefined || (sig.getTypeParameters()?.length ?? 0) > 0) return null;
    const text = (t: ts.Type): string | undefined =>
      t.flags & ts.TypeFlags.Any
        ? undefined
        : checker.typeToString(t, undefined, ts.TypeFormatFlags.NoTruncation);
    const params = sig.getParameters().map((p): DeclaredParameter => {
      const pd = p.valueDeclaration;
      const optional =
        pd !== undefined &&
        ts.isParameter(pd) &&
        (pd.questionToken !== undefined || pd.initializer !== undefined);
      const rest = pd !== undefined && ts.isParameter(pd) && pd.dotDotDotToken !== undefined;
      let t = checker.getTypeOfSymbolAtLocation(p, decl);
      // An optional parameter's type, as the checker gives it, includes undefined; it is written
      // with `?` instead.
      if (optional && t.isUnion()) {
        const kept = t.types.filter((x) => !(x.flags & ts.TypeFlags.Undefined));
        if (kept.length === 1) t = kept[0] as ts.Type;
        else if (kept.length < t.types.length)
          return {
            type: kept.map((x) => text(x)).every((x) => x !== undefined)
              ? kept.map((x) => text(x)).join(" | ")
              : undefined,
            optional,
            rest,
          };
      }
      return { type: text(t), optional, rest };
    });
    return { params, returns: text(sig.getReturnType()) };
  };
  for (const e of checker.getExportsOfModule(module)) {
    const target = resolved(e);
    const sig = signatureOf(target);
    out.set(e.name, sig);
    // `export default function prettyBytes(…)`: also by the function's own name, which the root
    // beside it has.
    const own = target.valueDeclaration;
    if (
      own !== undefined &&
      ts.isFunctionDeclaration(own) &&
      own.name !== undefined &&
      own.name.text !== e.name &&
      !out.has(own.name.text)
    )
      out.set(own.name.text, sig);
  }
  // `export = f`: the module is the function, which a CommonJS require returns.
  const assigned = module.exports?.get("export=" as ts.__String);
  if (assigned !== undefined) {
    const target = resolved(assigned);
    const sig = signatureOf(target);
    out.set("=", sig);
    // `declare function bytes(…); export = bytes;`: also by the function's own name, which the
    // root of `module.exports = bytes` has.
    const own = target.valueDeclaration;
    if (
      own !== undefined &&
      ts.isFunctionDeclaration(own) &&
      own.name !== undefined &&
      !out.has(own.name.text)
    )
      out.set(own.name.text, sig);
  }
  return out;
}

/**
 * Each exported root of a package's JavaScript files with a declared signature, by id. A root's
 * names are its own and those its module exports it under; `default` and `=` are the module's own
 * export, matched with either.
 */
export function declaredSignatures(
  pkgRoot: string,
  names: readonly RootName[],
): Map<string, DeclaredSignature> {
  const out = new Map<string, DeclaredSignature>();
  const byDts = new Map<string, Map<string, DeclaredSignature | null>>();
  for (const n of names) {
    if (!n.exported || !/\.(c|m)?js$/.test(n.file)) continue;
    const dts = declarationOf(pkgRoot, n.file);
    if (dts === undefined) continue;
    let sigs = byDts.get(dts);
    if (sigs === undefined) {
      try {
        sigs = exportedSignatures(dts);
      } catch {
        sigs = new Map();
      }
      byDts.set(dts, sigs);
    }
    const keys = [n.name, ...(n.exportedAs ?? [])].flatMap((k) =>
      k === "default" || k === "=" ? ["default", "="] : [k],
    );
    const found = [...new Set(keys)]
      .map((k) => sigs.get(k))
      .filter((s): s is DeclaredSignature => s !== undefined && s !== null);
    // The names must agree: one signature, however many names reach it.
    const texts = new Set(found.map((s) => JSON.stringify(s)));
    if (texts.size === 1) out.set(n.id, found[0] as DeclaredSignature);
  }
  return out;
}

/** The function a root's source defines, as the statement that is its definition holds it. */
function definedFunction(
  sf: ts.SourceFile,
  name: string,
): ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction | undefined {
  const isFn = (e: ts.Node | undefined): e is ts.FunctionExpression | ts.ArrowFunction =>
    e !== undefined && (ts.isFunctionExpression(e) || ts.isArrowFunction(e));
  const unparen = (e: ts.Expression): ts.Expression =>
    ts.isParenthesizedExpression(e) ? unparen(e.expression) : e;
  const found: (ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction)[] = [];
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name?.text === name && st.body !== undefined)
      found.push(st);
    else if (ts.isVariableStatement(st)) {
      const ds = st.declarationList.declarations;
      const d = ds.length === 1 ? ds[0] : undefined;
      const init = d?.initializer !== undefined ? unparen(d.initializer) : undefined;
      if (d !== undefined && ts.isIdentifier(d.name) && d.name.text === name && isFn(init))
        found.push(init);
    } else if (
      ts.isExpressionStatement(st) &&
      ts.isBinaryExpression(st.expression) &&
      st.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      const rhs = unparen(st.expression.right);
      if (isFn(rhs)) found.push(rhs);
    }
  }
  return found.length === 1 ? found[0] : undefined;
}

/**
 * The root's source with its declared parameter and return types written in (DEC-SHAVE-DECLARED-
 * TYPES-001); undefined when it cannot be typed exactly from the declaration: no one function
 * defined, a parameter already typed, or parameters that do not correspond to the declaration's.
 */
export function typedRootSource(
  source: string,
  name: string,
  sig: DeclaredSignature,
): string | undefined {
  const sf = ts.createSourceFile("root.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const fn = definedFunction(sf, name);
  if (fn === undefined || fn.type !== undefined || fn.typeParameters !== undefined)
    return undefined;
  const params = fn.parameters.filter((p) => !(ts.isIdentifier(p.name) && p.name.text === "this"));
  if (params.length !== fn.parameters.length || params.some((p) => p.type !== undefined))
    return undefined;
  if (params.length > sig.params.length) return undefined;
  const edits: { at: number; text: string }[] = [];
  let typedAny = false;
  for (const [i, p] of params.entries()) {
    const d = sig.params[i] as DeclaredParameter;
    if ((p.dotDotDotToken !== undefined) !== d.rest) return undefined;
    if (d.type === undefined) continue;
    const q = d.optional && p.initializer === undefined && p.questionToken === undefined ? "?" : "";
    edits.push({ at: p.name.end, text: `${q}: ${d.type}` });
    typedAny = true;
  }
  // The declaration's parameters the source does not name: each optional, or the source reads them
  // through `arguments`, which a type cannot say.
  for (const d of sig.params.slice(params.length)) if (!d.optional && !d.rest) return undefined;
  // An arrow's one bare parameter takes parentheses to be typed: `x => …` becomes `(x: T) => …`.
  const parenless =
    ts.isArrowFunction(fn) &&
    !fn.getChildren(sf).some((c) => c.kind === ts.SyntaxKind.OpenParenToken);
  const close = parenless
    ? undefined
    : fn.getChildren(sf).find((c) => c.kind === ts.SyntaxKind.CloseParenToken)?.end;
  if (parenless) {
    const p = params[0];
    if (p === undefined || params.length !== 1) return undefined;
    edits.unshift({ at: p.getStart(sf), text: "(" });
    edits.push({ at: p.end, text: ")" });
  } else if (close === undefined) return undefined;
  if (sig.returns !== undefined)
    edits.push({ at: close ?? (params[0] as ts.Node).end, text: `: ${sig.returns}` });
  else if (!typedAny) return undefined;
  let out = source;
  // Right to left, so each offset is the original's; at one offset, in the order pushed.
  const ordered = edits.map((e, i) => ({ ...e, i })).sort((a, b) => b.at - a.at || b.i - a.i);
  for (const e of ordered) out = out.slice(0, e.at) + e.text + out.slice(e.at);
  // Written in, it parses: else the declaration's text is not one TypeScript reads here.
  const check = ts.createSourceFile(
    "typed.ts",
    out,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TS,
  );
  const diagnostics = (check as unknown as { parseDiagnostics?: readonly unknown[] })
    .parseDiagnostics;
  return diagnostics === undefined || diagnostics.length === 0 ? out : undefined;
}
