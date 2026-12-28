// SPDX-License-Identifier: Apache-2.0
/**
 * A root's declarations record, read from its package's declaration (DEC-CONTRACT-DECLARATIONS-001;
 * the steward's ruling 1 on #1667, 09:45 UTC 12-27): the declared call signature as the `.d.ts`
 * writes it, type parameters kept, and the declarations of every type it names, closed and in
 * dependency order. Written for a root whose declaration is generic or names a type its package
 * declares, and for any other whose declared signature differs from its contract's surface in any
 * way, its parameters' names included (the steward, #1667 12-27 20:45 cause 3); a root whose
 * declaration names only TypeScript's own types and states what its contract states needs none. A
 * TypeScript source package is its own declaration: its named types are closed over as a `.d.ts`'s
 * are, and a return it leaves unannotated is the type the checker infers (cause 5; 21:45). What
 * cannot be written exactly is refused with its reason, never approximated.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { DeclarationsRecord } from "@yakcc/contracts";
import { ts } from "ts-morph";
import { declarationOf, declarationProject, declarationsOfRoot } from "./declared-types.js";
import type { RootName } from "./root-names.js";

/**
 * A root's record, or why its declaration cannot give one. `plain`: a record written only because
 * the declared signature differs from the contract's surface (no type parameter, no declaration);
 * the receive check refusing it leaves the root as it was, with no record and no refusal.
 */
export type DeclaredRecord =
  | { readonly record: DeclarationsRecord; readonly plain?: true }
  | { readonly refused: string };

/** The contract's surface a plain declaration is compared with: its parameters and its result. */
export interface ContractSurface {
  readonly inputs: readonly {
    readonly name: string;
    readonly type: string;
    readonly optional?: boolean | undefined;
    readonly rest?: boolean | undefined;
  }[];
  readonly output: string;
}

/** The contract's surface as the record writes a signature: `(name?: type, ...) => result`. */
export function surfaceText(s: ContractSurface): string {
  const params = s.inputs.map(
    (i) => `${i.rest === true ? "..." : ""}${i.name}${i.optional === true ? "?" : ""}: ${i.type}`,
  );
  return `(${params.join(", ")}) => ${s.output}`;
}

/** What one declaration gives, before it is compared with its contract. */
type Found =
  | { readonly record: DeclarationsRecord; readonly plain: boolean }
  | { readonly refused: string; readonly plain: boolean };

/** The most declarations one record closes over: a bound on a package's type graph. */
const MAX_DECLARED = 200;

/** The directory of the package a file is in: the nearest one above it with a package.json. */
function packageDirOf(file: string): string | undefined {
  for (let d = dirname(file); ; d = dirname(d)) {
    if (existsSync(join(d, "package.json"))) return d;
    if (dirname(d) === d) return undefined;
  }
}

/** Whether `file` is in `dir`, outside every node_modules below it. */
const within = (dir: string, file: string): boolean => {
  const rel = relative(dir, file);
  return !rel.startsWith("..") && !rel.split(/[\\/]/).includes("node_modules");
};

/**
 * A node's text, each qualified type name in it that the record declares (`bytes.BytesOptions`, an
 * interface its package declares in a namespace) written by its own name, as the record declares it.
 */
function textOf(node: ts.Node, sf: ts.SourceFile, qualified: ReadonlyMap<ts.Node, string>): string {
  const start = node.getStart(sf);
  let text = node.getText(sf);
  const inside = [...qualified]
    .filter(([q]) => q.getSourceFile() === sf && q.getStart(sf) >= start && q.end <= node.end)
    .sort(([a], [b]) => b.getStart(sf) - a.getStart(sf));
  for (const [q, name] of inside)
    text = text.slice(0, q.getStart(sf) - start) + name + text.slice(q.end - start);
  return text;
}

/**
 * The record of one exported function's declaration, by its symbol: null when it is not a function.
 * `plain` when it names only TypeScript's own types and no type parameter. `source`: the file is a
 * TypeScript source, whose unannotated return is the type the checker infers.
 */
function recordOf(
  symbol: ts.Symbol,
  checker: ts.TypeChecker,
  program: ts.Program,
  pkgRoot: string,
  dts: string,
  source: boolean,
): Found | null {
  const decl = symbol.valueDeclaration ?? symbol.declarations?.[0];
  if (decl === undefined) return null;
  const sigs = checker.getTypeOfSymbolAtLocation(symbol, decl).getCallSignatures();
  if (sigs.length === 0) return null;
  const lib = (d: ts.Node): boolean => program.isSourceFileDefaultLibrary(d.getSourceFile());
  // The package's own declarations: its files, or the declaration's own package where that is
  // another (`@types/<name>` installed beside it).
  const typesDir = packageDirOf(dts);
  const own = (file: string): boolean =>
    within(pkgRoot, file) || (typesDir !== undefined && within(typesDir, file));
  const qualified = new Map<ts.Node, string>();
  // A type TypeScript's own library declares in a namespace (`Intl.Segmenter`): written by its own
  // name, as a package's namespaced type is, with `type Segmenter = Intl.Segmenter;` declared.
  const aliases = new Map<string, string>();
  const declarations: ts.Declaration[] = [];
  const seen = new Set<ts.Symbol>();
  const names = new Map<string, ts.Symbol>();
  let refused: string | undefined;
  // Whether the declaration names anything but TypeScript's own types and its own type parameters.
  let named = false;
  // A declaration with type parameters: a generic type, which an alias without them cannot name.
  const generic = (d: ts.Declaration): boolean =>
    (ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d) || ts.isClassDeclaration(d)) &&
    (d.typeParameters?.length ?? 0) > 0;
  // A type its package declares: its declarations, after those they name (dependency order).
  const take = (s: ts.Symbol, shown: string): void => {
    if (s.flags & ts.SymbolFlags.TypeParameter || seen.has(s)) return;
    const ds = s.declarations ?? [];
    if (ds.length > 0 && ds.every(lib)) return;
    named = true;
    seen.add(s);
    const file = ds[0]?.getSourceFile().fileName ?? "";
    if (!own(file)) {
      named = true;
      refused = `${shown} is declared by another package`;
      return;
    }
    const other = names.get(s.name);
    if (other !== undefined && other !== s) {
      named = true;
      refused = `two types are named ${s.name}`;
      return;
    }
    names.set(s.name, s);
    for (const d of ds) {
      if (ts.isEnumDeclaration(d)) {
        named = true;
        refused = `enum ${s.name} has a value at run time`;
        return;
      }
      if (
        !ts.isInterfaceDeclaration(d) &&
        !ts.isTypeAliasDeclaration(d) &&
        !ts.isClassDeclaration(d)
      ) {
        named = true;
        refused = `${s.name} is a ${ts.SyntaxKind[d.kind]}, not a type declaration`;
        return;
      }
      ts.forEachChild(d, visit);
      declarations.push(d);
    }
    if (declarations.length > MAX_DECLARED) refused = `it names over ${MAX_DECLARED} declarations`;
  };
  // The types an inferred type names: its alias, an interface or class, and what it is made of.
  const takeType = (t: ts.Type, depth: number): void => {
    if (refused !== undefined || depth > 8) return;
    const object = t.flags & ts.TypeFlags.Object ? (t as ts.ObjectType).objectFlags : 0;
    const named =
      t.aliasSymbol ??
      (object & (ts.ObjectFlags.Interface | ts.ObjectFlags.Class | ts.ObjectFlags.Reference)
        ? t.symbol
        : undefined);
    if (named !== undefined) take(named, named.name);
    if (t.isUnionOrIntersection()) for (const m of t.types) takeType(m, depth + 1);
    for (const a of t.aliasTypeArguments ?? []) takeType(a, depth + 1);
    if (object & ts.ObjectFlags.Reference)
      for (const a of checker.getTypeArguments(t as ts.TypeReference)) takeType(a, depth + 1);
  };
  // Each type a node names, its declarations first (dependency order; a cycle is written once).
  const visit = (node: ts.Node): void => {
    if (refused !== undefined) return;
    if (ts.isTypeQueryNode(node)) {
      // `typeof Uint8Array.of`: a value TypeScript's own library declares is one the record's
      // reader has too. Any other value is not a type the record can declare.
      let left: ts.EntityName = node.exprName;
      while (ts.isQualifiedName(left)) left = left.left;
      const vs = checker.getSymbolAtLocation(left)?.declarations ?? [];
      if (vs.length === 0 || !vs.every(lib)) {
        named = true;
        refused = `it names the type of a value (${node.getText()})`;
      }
      return;
    }
    if (ts.isImportTypeNode(node)) {
      named = true;
      refused = `it names a type by import (${node.getText()})`;
      return;
    }
    const typeName = ts.isTypeReferenceNode(node)
      ? node.typeName
      : ts.isExpressionWithTypeArguments(node)
        ? node.expression
        : undefined;
    if (typeName !== undefined) {
      if (!ts.isIdentifier(typeName) && !ts.isQualifiedName(typeName)) {
        named = true;
        refused = `it names a type by an expression (${typeName.getText()})`;
        return;
      }
      let s = checker.getSymbolAtLocation(ts.isQualifiedName(typeName) ? typeName.right : typeName);
      if (s !== undefined && s.flags & ts.SymbolFlags.Alias) s = checker.getAliasedSymbol(s);
      const shown = typeName.getText();
      if (s === undefined) {
        named = true;
        refused = `${shown} is not declared`;
        return;
      }
      // A qualified name is written by the type's own name, which the record declares; one naming
      // a type of TypeScript's own in a namespace too, declared as an alias of it; a generic one of
      // TypeScript's own is kept as it is.
      const ds = s.declarations ?? [];
      if (ts.isQualifiedName(typeName) && !ds.every(lib)) qualified.set(typeName, s.name);
      else if (ts.isQualifiedName(typeName) && ds.length > 0 && !ds.some(generic)) {
        const other = names.get(s.name);
        if (other !== undefined && other !== s) {
          named = true;
          refused = `two types are named ${s.name}`;
          return;
        }
        named = true;
        names.set(s.name, s);
        qualified.set(typeName, s.name);
        aliases.set(s.name, typeName.getText());
      }
      take(s, shown);
      if (refused !== undefined) return;
    }
    ts.forEachChild(node, visit);
  };
  // One signature, or an overloaded function's overloads in their declared order (the steward, #1667
  // 12-27 11:45 ruling 1). Overloads are typed in the contract only without type parameters
  // (overloadUnion), so an overloaded generic has no contract overloads to be checked against.
  const nodes: ts.SignatureDeclaration[] = [];
  for (const g of sigs) {
    const d = g.getDeclaration() as ts.SignatureDeclaration | undefined;
    if (d === undefined) return null;
    if (sigs.length > 1 && (d.typeParameters?.length ?? 0) > 0)
      return { refused: "an overloaded generic", plain: false };
    nodes.push(d);
  }
  const isGeneric = nodes.some((n) => (n.typeParameters?.length ?? 0) > 0);
  for (const n of nodes) ts.forEachChild(n, visit);
  // A source's unannotated returns: the types the checker infers, and the types they name.
  const inferred = new Map<ts.SignatureDeclaration, string>();
  if (source)
    for (const [k, node] of nodes.entries()) {
      if (node.type !== undefined || refused !== undefined) continue;
      const t = checker.getReturnTypeOfSignature(sigs[k] as ts.Signature);
      const text = checker.typeToString(t, node, ts.TypeFormatFlags.NoTruncation);
      if (/\bany\b|import\(|\btypeof\b|unique symbol/.test(text)) {
        refused = `its return is inferred as ${text}`;
        break;
      }
      takeType(t, 0);
      inferred.set(node, text);
    }
  const plain = !isGeneric && !named;
  if (refused !== undefined) return { refused, plain };
  const signature: string[] = [];
  for (const node of nodes) {
    const sf = node.getSourceFile();
    const params: string[] = [];
    for (const p of node.parameters) {
      if (ts.isIdentifier(p.name) && p.name.text === "this")
        return { refused: "it declares a type for this", plain };
      // A source's parameter with a default and no annotation: the type the checker gives it.
      let typed = p.type !== undefined ? textOf(p.type, sf, qualified) : undefined;
      if (typed === undefined && source && p.initializer !== undefined) {
        const t = checker.getTypeAtLocation(p);
        const text = checker.typeToString(t, p, ts.TypeFormatFlags.NoTruncation);
        if (/\bany\b|import\(|\btypeof\b|unique symbol/.test(text))
          return { refused: `parameter ${p.name.getText(sf)} is inferred as ${text}`, plain };
        typed = text;
      }
      if (typed === undefined)
        return { refused: `parameter ${p.name.getText(sf)} has no type`, plain };
      const name = ts.isIdentifier(p.name) ? p.name.text : `arg${params.length}`;
      const optional = p.questionToken !== undefined || p.initializer !== undefined;
      params.push(
        `${p.dotDotDotToken !== undefined ? "..." : ""}${name}${optional ? "?" : ""}: ${typed}`,
      );
    }
    const returns = node.type !== undefined ? textOf(node.type, sf, qualified) : inferred.get(node);
    if (returns === undefined) return { refused: "its return has no type", plain };
    const typeParams =
      (node.typeParameters?.length ?? 0) > 0
        ? `<${(node.typeParameters ?? []).map((t) => textOf(t, sf, qualified)).join(", ")}>`
        : "";
    signature.push(`${typeParams}(${params.join(", ")}) => ${returns}`);
  }
  const texts = declarations.map((d) => {
    const text = textOf(d, d.getSourceFile(), qualified).replace(
      /^(?:(?:export|default|declare)\s+)+/,
      "",
    );
    return ts.isClassDeclaration(d) ? `declare ${text}` : text;
  });
  texts.unshift(...[...aliases].map(([name, of]) => `type ${name} = ${of};`));
  return {
    record: {
      signature,
      declarations: texts.join("\n"),
      source: relative(pkgRoot, dts),
    },
    plain,
  };
}

/**
 * Each export of a declaration file, or of a TypeScript source (`source`), to its record (or
 * refusal), by the names a root matches.
 */
function exportedRecords(pkgRoot: string, dts: string, source: boolean): Map<string, Found | null> {
  const out = new Map<string, Found | null>();
  const project = declarationProject();
  for (const f of project.getSourceFiles()) project.removeSourceFile(f);
  project.addSourceFileAtPath(dts);
  project.resolveSourceFileDependencies();
  const program = project.getProgram().compilerObject;
  const checker = program.getTypeChecker();
  const sf = program.getSourceFile(dts);
  const module = sf === undefined ? undefined : checker.getSymbolAtLocation(sf);
  if (sf === undefined || module === undefined) return out;
  const resolved = (s: ts.Symbol): ts.Symbol =>
    s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s;
  const add = (key: string, target: ts.Symbol) => {
    const r = recordOf(target, checker, program, pkgRoot, dts, source);
    out.set(key, r);
    // `export default function f` / `export = f`: also by the function's own name.
    const own = target.valueDeclaration;
    if (own !== undefined && ts.isFunctionDeclaration(own) && own.name !== undefined)
      if (!out.has(own.name.text)) out.set(own.name.text, r);
  };
  for (const e of checker.getExportsOfModule(module)) add(e.name, resolved(e));
  const assigned = module.exports?.get("export=" as ts.__String);
  if (assigned !== undefined) add("=", resolved(assigned));
  return out;
}

/** A file's syntax, or undefined when it cannot be read. */
function syntaxOf(file: string): ts.SourceFile | undefined {
  try {
    return ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  } catch {
    return undefined;
  }
}

/** `exports.K` / `module.exports.K`: K, or undefined. */
function exportsMember(e: ts.Expression): string | undefined {
  return ts.isPropertyAccessExpression(e) && /^(?:module\.)?exports$/.test(e.expression.getText())
    ? e.name.text
    : undefined;
}

/**
 * The names a CommonJS file exports its binding `local` under: `exports.K = local`, or through one
 * alias, `var _default = local; exports.default = _default` (Babel's default export).
 */
function exportNamesOf(file: string, local: string): string[] {
  const sf = syntaxOf(file);
  if (sf === undefined) return [];
  const aliases = new Set([local]);
  for (const st of sf.statements)
    if (ts.isVariableStatement(st))
      for (const d of st.declarationList.declarations)
        if (
          ts.isIdentifier(d.name) &&
          d.initializer !== undefined &&
          ts.isIdentifier(d.initializer)
        )
          if (d.initializer.text === local) aliases.add(d.name.text);
  const out: string[] = [];
  for (const st of sf.statements) {
    if (!ts.isExpressionStatement(st) || !ts.isBinaryExpression(st.expression)) continue;
    const e = st.expression;
    if (e.operatorToken.kind !== ts.SyntaxKind.EqualsToken || !ts.isIdentifier(e.right)) continue;
    const k = exportsMember(e.left);
    if (k !== undefined && aliases.has(e.right.text)) out.push(k);
  }
  return out;
}

/** The most files of one directory read for Babel's re-exports. */
const MAX_GETTER_FILES = 200;

/**
 * Babel's re-exports by getter in the files of `dir` a declaration pairs with
 * (`Object.defineProperty(exports, "K", { enumerable: true, get: function () { return _f.default;
 * } })`, `_f` bound to `require("./f.js")`, through `_interopRequireDefault` or not): for each
 * re-exported file, by the name it exports, the declaration and the name that declares it. Read for
 * the record alone: a contract's types do not follow it before the candidate (#1667 12-27 21:45: no
 * contract text changes).
 */
function getterReexports(
  pkgRoot: string,
  dir: string,
): Map<string, Map<string, { dts: string; key: string }[]>> {
  const out = new Map<string, Map<string, { dts: string; key: string }[]>>();
  let entries: string[];
  try {
    entries = readdirSync(dir).filter((f) => /\.(c|m)?js$/.test(f));
  } catch {
    return out;
  }
  for (const name of entries.slice(0, MAX_GETTER_FILES)) {
    const entry = join(dir, name);
    const dts = declarationOf(pkgRoot, relative(pkgRoot, entry));
    if (dts === undefined) continue;
    const sf = syntaxOf(entry);
    if (sf === undefined) continue;
    // `var _f = require("./f.js")` or `var _f = _interopRequireDefault(require("./f.js"))`.
    const required = new Map<string, string>();
    for (const st of sf.statements) {
      if (!ts.isVariableStatement(st)) continue;
      for (const d of st.declarationList.declarations) {
        let init = d.initializer;
        if (
          init !== undefined &&
          ts.isCallExpression(init) &&
          ts.isIdentifier(init.expression) &&
          init.expression.text === "_interopRequireDefault" &&
          init.arguments.length === 1
        )
          init = init.arguments[0];
        if (
          !ts.isIdentifier(d.name) ||
          init === undefined ||
          !ts.isCallExpression(init) ||
          !ts.isIdentifier(init.expression) ||
          init.expression.text !== "require" ||
          init.arguments.length !== 1 ||
          !ts.isStringLiteral(init.arguments[0] as ts.Expression)
        )
          continue;
        const spec = (init.arguments[0] as ts.StringLiteral).text;
        if (!spec.startsWith(".")) continue;
        const target = resolve(dir, spec);
        if (existsSync(target)) required.set(d.name.text, target);
      }
    }
    for (const st of sf.statements) {
      // Object.defineProperty(exports, "K", { …, get: function () { return _f.N; } })
      if (!ts.isExpressionStatement(st) || !ts.isCallExpression(st.expression)) continue;
      const c = st.expression;
      const [target, key, desc] = c.arguments;
      if (
        c.expression.getText() !== "Object.defineProperty" ||
        c.arguments.length !== 3 ||
        target === undefined ||
        !/^(?:module\.)?exports$/.test(target.getText()) ||
        key === undefined ||
        !ts.isStringLiteral(key) ||
        desc === undefined ||
        !ts.isObjectLiteralExpression(desc)
      )
        continue;
      const get = desc.properties.find((p) => p.name?.getText() === "get");
      const fn =
        get !== undefined && ts.isPropertyAssignment(get)
          ? get.initializer
          : get !== undefined && ts.isMethodDeclaration(get)
            ? get
            : undefined;
      const body =
        fn !== undefined &&
        (ts.isFunctionExpression(fn) || ts.isMethodDeclaration(fn)) &&
        fn.body !== undefined
          ? fn.body.statements
          : undefined;
      const ret = body?.length === 1 ? body[0] : undefined;
      const read =
        ret !== undefined && ts.isReturnStatement(ret) && ret.expression !== undefined
          ? ret.expression
          : undefined;
      if (
        read === undefined ||
        !ts.isPropertyAccessExpression(read) ||
        !ts.isIdentifier(read.expression)
      )
        continue;
      const file = required.get(read.expression.text);
      if (file === undefined) continue;
      const byName = out.get(file) ?? new Map<string, { dts: string; key: string }[]>();
      out.set(file, byName);
      byName.set(read.name.text, [...(byName.get(read.name.text) ?? []), { dts, key: key.text }]);
    }
  }
  return out;
}

/** A TypeScript source, not a declaration: `.ts`, `.mts` or `.cts`. */
const tsSource = (file: string): boolean =>
  /\.(c|m)?ts$/.test(file) && !/\.d\.(c|m)?ts$/.test(file);

/**
 * Each exported root's declarations record, by id, for the roots that need one; a root whose
 * declaration needs a record that cannot be written has its reason. Matched as declaredSignatures
 * matches: the names that reach a root must agree. A root of a TypeScript source is declared by
 * its source. `surfaceOf` gives a root's contract surface: a plain declaration is written only
 * where it differs from it, and never without it.
 */
export function declaredRecords(
  pkgRoot: string,
  names: readonly RootName[],
  surfaceOf?: (id: string) => ContractSurface | undefined,
): Map<string, DeclaredRecord> {
  const out = new Map<string, DeclaredRecord>();
  const byDts = new Map<string, Map<string, Found | null>>();
  const getters = new Map<string, ReturnType<typeof getterReexports>>();
  // A root its own file exports, declared only by a Babel entry's getter re-export.
  const byGetter = (n: RootName): { dts: string; keys: string[] }[] => {
    if (!n.exported) return [];
    const file = resolve(pkgRoot, n.file);
    const dir = dirname(file);
    let g = getters.get(dir);
    if (g === undefined) {
      g = getterReexports(pkgRoot, dir);
      getters.set(dir, g);
    }
    const byName = g.get(file);
    if (byName === undefined) return [];
    const found = new Map<string, Set<string>>();
    for (const k of exportNamesOf(file, n.name))
      for (const { dts, key } of byName.get(k) ?? [])
        found.set(dts, (found.get(dts) ?? new Set()).add(key));
    return [...found].map(([dts, ks]) => ({ dts, keys: [...ks] }));
  };
  for (const n of names) {
    const source = tsSource(n.file);
    if (!source && !/\.(c|m)?js$/.test(n.file)) continue;
    const keys = [n.name, ...(n.exportedAs ?? [])].flatMap((k) =>
      k === "default" || k === "=" ? ["default", "="] : [k],
    );
    const declaring = source
      ? n.exported
        ? [{ dts: resolve(pkgRoot, n.file), keys: [...new Set(keys)] }]
        : []
      : declarationsOfRoot(pkgRoot, n);
    if (declaring.length === 0 && !source) declaring.push(...byGetter(n));
    const found: Found[] = [];
    for (const { dts, keys: ks } of declaring) {
      let recs = byDts.get(dts);
      if (recs === undefined) {
        try {
          recs = exportedRecords(pkgRoot, dts, source);
        } catch {
          recs = new Map();
        }
        byDts.set(dts, recs);
      }
      for (const k of ks) {
        const r = recs.get(k);
        if (r !== undefined && r !== null) found.push(r);
      }
    }
    const texts = new Set(found.map((r) => JSON.stringify(r)));
    const r = found[0];
    if (texts.size > 1) {
      if (!found.every((f) => f.plain))
        out.set(n.id, { refused: "its names reach different declarations" });
      continue;
    }
    if (r === undefined) continue;
    if (!r.plain) {
      out.set(n.id, "record" in r ? { record: r.record } : { refused: r.refused });
      continue;
    }
    // Plain: written where the declared signature is not the contract's, never refused.
    if (!("record" in r)) continue;
    const surface = surfaceOf?.(n.id);
    if (surface === undefined) continue;
    if (r.record.signature.length === 1 && r.record.signature[0] === surfaceText(surface)) continue;
    out.set(n.id, { record: r.record, plain: true });
  }
  return out;
}
