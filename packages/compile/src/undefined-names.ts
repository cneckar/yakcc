// SPDX-License-Identifier: Apache-2.0
//
// The names a compiled module reads that nothing defines (#1667, 04:35 UTC 01-02). A stored block
// is its source as shaved: a function that reads what its module gave it (a `require`'s binding, a
// module constant) reads a name the block does not carry. Written alone, that code cannot run, so
// `yakcc compile`, `yakcc build` and MCP `yakcc_compile` refuse it by name instead of writing it
// (refuse, do not guess).

import { Project, ScriptKind, ts } from "ts-morph";
import type { Artifact } from "./assemble.js";

/**
 * The names `source` reads as values that it does not declare, that the ECMAScript library does
 * not declare, and that the running Node does not have as a global. Each once, in first-read order.
 * A name read only in a type is not counted: it does not make the code fail to run.
 */
export function undefinedNames(source: string): string[] {
  const project = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: { allowJs: true, noEmit: true, lib: ["lib.es2022.d.ts"] },
  });
  const file = project.createSourceFile("module.ts", source, { scriptKind: ScriptKind.TS });
  const checker = project.getProgram().compilerObject.getTypeChecker();
  const seen = new Set<string>();
  const out: string[] = [];
  const visit = (n: ts.Node): void => {
    // A class's `extends X` is a value read, though the compiler counts its node as a type.
    if (
      ts.isExpressionWithTypeArguments(n) &&
      ts.isHeritageClause(n.parent) &&
      n.parent.token === ts.SyntaxKind.ExtendsKeyword &&
      ts.isClassLike(n.parent.parent)
    ) {
      visit(n.expression);
      return;
    }
    if (ts.isTypeNode(n)) return;
    if (ts.isIdentifier(n) && readsValue(n)) {
      const name = n.text;
      const parent = n.parent;
      const symbol = ts.isShorthandPropertyAssignment(parent)
        ? checker.getShorthandAssignmentValueSymbol(parent)
        : checker.getSymbolAtLocation(n);
      if (symbol === undefined && !(name in globalThis) && !seen.has(name)) {
        seen.add(name);
        out.push(name);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(file.compilerNode);
  return out;
}

/** Whether an identifier is a read of a binding, not a name a declaration, member or label gives. */
function readsValue(id: ts.Identifier): boolean {
  const p = id.parent;
  if (ts.isShorthandPropertyAssignment(p)) return p.name === id;
  // A member's name, a declaration's own name, a property's key: `.name === id` for all of them.
  if ((p as { name?: ts.Node }).name === id) return false;
  if ((p as { propertyName?: ts.Node }).propertyName === id) return false;
  if (ts.isQualifiedName(p)) return false;
  if (
    (ts.isLabeledStatement(p) || ts.isBreakStatement(p) || ts.isContinueStatement(p)) &&
    p.label === id
  )
    return false;
  return !ts.isMetaProperty(p);
}

/**
 * Why an assembled module cannot run, or undefined when it reads no name that nothing defines: the
 * names, and the `yakcc emit` of the entry's contract, which writes the function with what it reads
 * from the links the shave recorded. One text, for every command that assembles.
 */
export function undefinedNamesRefusal(artifact: Artifact): string | undefined {
  const missing = undefinedNames(artifact.source);
  if (missing.length === 0) return undefined;
  const names = missing.map((n) => `\`${n}\``).join(", ");
  const entry = artifact.manifest.entries.find(
    (e) => e.blockMerkleRoot === artifact.manifest.entry,
  );
  return [
    `refused: the compiled module reads ${names}, which no block in it defines (the block is its source as shaved, without what its module gave it), so it cannot run`,
    ...(entry === undefined
      ? []
      : [`\`yakcc emit ${entry.specHash}\` writes it with what it reads, from its links`]),
  ].join("; ");
}
