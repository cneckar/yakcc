// SPDX-License-Identifier: Apache-2.0
/**
 * A root's declarations record, read from its package's declaration (DEC-CONTRACT-DECLARATIONS-001;
 * the steward's ruling 1 on #1667, 09:45 UTC 12-27): the declared call signature as the `.d.ts`
 * writes it, type parameters kept, and the declarations of every type it names, closed and in
 * dependency order. Written for a root whose declaration is generic or names a type its package
 * declares; a root whose declaration names only TypeScript's own types needs none. What cannot be
 * written exactly is refused with its reason, never approximated.
 */
import { existsSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { DeclarationsRecord } from "@yakcc/contracts";
import { ts } from "ts-morph";
import { declarationProject, declarationsOfRoot } from "./declared-types.js";
import type { RootName } from "./root-names.js";

/** A root's record, or why its declaration cannot give one. */
export type DeclaredRecord = { readonly record: DeclarationsRecord } | { readonly refused: string };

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
 * The record of one exported function's declaration, by its symbol: null when it needs none (not a
 * function, or naming only TypeScript's own types and no type parameter).
 */
function recordOf(
  symbol: ts.Symbol,
  checker: ts.TypeChecker,
  program: ts.Program,
  pkgRoot: string,
  dts: string,
): DeclaredRecord | null {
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
  const declarations: ts.Declaration[] = [];
  const seen = new Set<ts.Symbol>();
  const names = new Map<string, ts.Symbol>();
  let refused: string | undefined;
  // Each type a node names, its declarations first (dependency order; a cycle is written once).
  const visit = (node: ts.Node): void => {
    if (refused !== undefined) return;
    if (ts.isTypeQueryNode(node)) {
      // `typeof Uint8Array.of`: a value TypeScript's own library declares is one the record's
      // reader has too. Any other value is not a type the record can declare.
      let left: ts.EntityName = node.exprName;
      while (ts.isQualifiedName(left)) left = left.left;
      const vs = checker.getSymbolAtLocation(left)?.declarations ?? [];
      if (vs.length === 0 || !vs.every(lib))
        refused = `it names the type of a value (${node.getText()})`;
      return;
    }
    if (ts.isImportTypeNode(node)) {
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
        refused = `it names a type by an expression (${typeName.getText()})`;
        return;
      }
      let s = checker.getSymbolAtLocation(ts.isQualifiedName(typeName) ? typeName.right : typeName);
      if (s !== undefined && s.flags & ts.SymbolFlags.Alias) s = checker.getAliasedSymbol(s);
      const shown = typeName.getText();
      if (s === undefined) {
        refused = `${shown} is not declared`;
        return;
      }
      // A qualified name is written by the type's own name, which the record declares; one naming
      // TypeScript's own type is kept as it is.
      if (ts.isQualifiedName(typeName) && !(s.declarations ?? []).every(lib))
        qualified.set(typeName, s.name);
      if (!(s.flags & ts.SymbolFlags.TypeParameter) && !seen.has(s)) {
        const ds = s.declarations ?? [];
        if (ds.length === 0 || !ds.every(lib)) {
          seen.add(s);
          const file = ds[0]?.getSourceFile().fileName ?? "";
          if (!own(file)) {
            refused = `${shown} is declared by another package`;
            return;
          }
          const other = names.get(s.name);
          if (other !== undefined && other !== s) {
            refused = `two types are named ${s.name}`;
            return;
          }
          names.set(s.name, s);
          for (const d of ds) {
            if (ts.isEnumDeclaration(d)) {
              refused = `enum ${s.name} has a value at run time`;
              return;
            }
            if (
              !ts.isInterfaceDeclaration(d) &&
              !ts.isTypeAliasDeclaration(d) &&
              !ts.isClassDeclaration(d)
            ) {
              refused = `${s.name} is a ${ts.SyntaxKind[d.kind]}, not a type declaration`;
              return;
            }
            ts.forEachChild(d, visit);
            declarations.push(d);
          }
          if (declarations.length > MAX_DECLARED) {
            refused = `it names over ${MAX_DECLARED} declarations`;
            return;
          }
        }
      }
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
      return { refused: "an overloaded generic" };
    nodes.push(d);
  }
  const generic = nodes.some((n) => (n.typeParameters?.length ?? 0) > 0);
  for (const n of nodes) ts.forEachChild(n, visit);
  if (!generic && declarations.length === 0 && refused === undefined) return null;
  if (refused !== undefined) return { refused };
  const signature: string[] = [];
  for (const node of nodes) {
    const sf = node.getSourceFile();
    const params: string[] = [];
    for (const p of node.parameters) {
      if (ts.isIdentifier(p.name) && p.name.text === "this")
        return { refused: "it declares a type for this" };
      if (p.type === undefined) return { refused: `parameter ${p.name.getText(sf)} has no type` };
      const name = ts.isIdentifier(p.name) ? p.name.text : `arg${params.length}`;
      const optional = p.questionToken !== undefined || p.initializer !== undefined;
      params.push(
        `${p.dotDotDotToken !== undefined ? "..." : ""}${name}${optional ? "?" : ""}: ${textOf(p.type, sf, qualified)}`,
      );
    }
    if (node.type === undefined) return { refused: "its return has no type" };
    const typeParams =
      (node.typeParameters?.length ?? 0) > 0
        ? `<${(node.typeParameters ?? []).map((t) => textOf(t, sf, qualified)).join(", ")}>`
        : "";
    signature.push(`${typeParams}(${params.join(", ")}) => ${textOf(node.type, sf, qualified)}`);
  }
  const texts = declarations.map((d) => {
    const text = textOf(d, d.getSourceFile(), qualified).replace(
      /^(?:(?:export|default|declare)\s+)+/,
      "",
    );
    return ts.isClassDeclaration(d) ? `declare ${text}` : text;
  });
  return {
    record: {
      signature,
      declarations: texts.join("\n"),
      source: relative(pkgRoot, dts),
    },
  };
}

/** Each export of a declaration file to its record (or refusal), by the names a root matches. */
function exportedRecords(pkgRoot: string, dts: string): Map<string, DeclaredRecord | null> {
  const out = new Map<string, DeclaredRecord | null>();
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
    const r = recordOf(target, checker, program, pkgRoot, dts);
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

/**
 * Each exported root's declarations record, by id, for the roots that need one; a root whose
 * declaration needs a record that cannot be written has its reason. Matched as declaredSignatures
 * matches: the names that reach a root must agree.
 */
export function declaredRecords(
  pkgRoot: string,
  names: readonly RootName[],
): Map<string, DeclaredRecord> {
  const out = new Map<string, DeclaredRecord>();
  const byDts = new Map<string, Map<string, DeclaredRecord | null>>();
  for (const n of names) {
    if (!/\.(c|m)?js$/.test(n.file)) continue;
    const found: DeclaredRecord[] = [];
    for (const { dts, keys } of declarationsOfRoot(pkgRoot, n)) {
      let recs = byDts.get(dts);
      if (recs === undefined) {
        try {
          recs = exportedRecords(pkgRoot, dts);
        } catch {
          recs = new Map();
        }
        byDts.set(dts, recs);
      }
      for (const k of keys) {
        const r = recs.get(k);
        if (r !== undefined && r !== null) found.push(r);
      }
    }
    const texts = new Set(found.map((r) => JSON.stringify(r)));
    if (texts.size === 1) out.set(n.id, found[0] as DeclaredRecord);
    else if (texts.size > 1) out.set(n.id, { refused: "its names reach different declarations" });
  }
  return out;
}
